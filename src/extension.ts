import { canvasBackground, initCanvas, saveCanvas, clearCanvasFallback } from './canvas';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
	buildEffectiveTsqxArgs,
	CompilationResult,
	compileTsqx,
	getOutputPaths,
	isOutputStale,
	normalizeExtraArgs,
	PdfEngineSetting,
	shouldUseTypescriptTranspiler,
	TranspilerBackendSetting,
	transpileTsqxFile,
	runWithConcurrency,
} from './compiler';
import { parseTranspilerArgs, transpileTsqx } from './transpiler';
import { createDiagnosticEntries, createSourceLintDiagnostics } from './diagnostics';
import { CompileCoordinator } from './compileCoordinator';
import { resolveOutputDirectory } from './outputDirectory';
import { shadowChoices, diagramThemes, canvasChoices, TsqxSidebarProvider } from './sidebarProvider';
import { registerSnippetView } from './snippetView';
import { registerLanguageFeatures } from './languageFeatures';
import { openFigureTemplate } from './templates';
import { convertPdf, ExportFormat } from './pdfConverter';
import { PreviewManager } from './previewManager';
import {
	createFreePointDragSession,
	DIAGNOSTIC_CODES,
	getSemanticStyleCatalog,
	inspectTsqxObject,
	type ConstraintCheckReport,
	type DegeneracyFinding,
	type FreePointDragSession,
} from './core';
import { applyLabelDirectionEdit } from './labelSync';
import { applyFreePointEdit } from './pointSync';
import { applyDrawStyleEdit } from './styleSync';
import { ArtifactCache, computeArtifactCacheKey } from './artifactCache';
import { BatchCompileJob, compileBatchWithAsyPool, WarmAsyWorker } from './asyWorkerPool';
import { evaluateTsqxNative, renderNativeSvg } from './nativeEngine';
import { TexGlyphCache } from './texGlyphCache';
import { InstantPreviewResult, LiveCheckResult, renderInstantPreview } from './livePreviewEngine';
import {
	DEFAULT_LDGEO_PATH,
	invalidateThemeCache,
	normalizeScaleSetting,
	normalizeThemeSetting,
	readLdgeoCached,
	resolveEffectiveTheme,
	resolvePythonPath,
	resolveThemeScriptPath,
} from './themes';

const execFileAsync = promisify(execFile);

let diagnosticCollection: vscode.DiagnosticCollection;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
const compileDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lintDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const instantPreviewDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const activeFreePointDrags = new Map<string, { session: FreePointDragSession; documentVersion: number }>();
const selectedInspectorTargets = new Map<string, string>();
type PreviewCompilationResult = CompilationResult & { isPreviewCurrent: () => boolean };
const compileCoordinator = new CompileCoordinator<PreviewCompilationResult | undefined>();
const activeCompiles = new Set<string>();
const compiledPreviewSourceHashes = new Map<string, string>();
let statusResetTimer: ReturnType<typeof setTimeout> | undefined;
let previewManager: PreviewManager;
let extensionContext: vscode.ExtensionContext;
let artifactCache: ArtifactCache;
let warmAsyWorker: WarmAsyWorker;
let texGlyphCache: TexGlyphCache;

function isTsqxFile(doc: vscode.TextDocument): boolean {
	return doc.languageId === 'tsqx' || doc.uri.fsPath.endsWith('.tsqx');
}

function getConfig(uri?: vscode.Uri) {
	return vscode.workspace.getConfiguration('tsqx', uri);
}

function getAutoCompileDelay(uri?: vscode.Uri): number {
	return Math.max(0, getConfig(uri).get<number>('autoCompileDelay', 0));
}

function getTranspilerBackend(config: vscode.WorkspaceConfiguration): TranspilerBackendSetting {
	const value = config.get<string>('transpilerBackend', 'typescript');
	return value === 'python' || value === 'auto' ? value : 'typescript';
}

function getPdfEngine(config: vscode.WorkspaceConfiguration): PdfEngineSetting {
	return config.get<string>('pdfEngine', 'asymptote') === 'fast' ? 'fast' : 'asymptote';
}

function getWarmWorker(asyPath: string, ldgeoPath: string): WarmAsyWorker | undefined {
	const config = getConfig();
	const defaultAsyPath = config.get<string>('asyPath', 'asy');
	const defaultLdgeoPath = config.get<string>('customLdgeoPath', '').trim() || DEFAULT_LDGEO_PATH;
	if (asyPath !== defaultAsyPath || ldgeoPath !== defaultLdgeoPath) {
		return undefined;
	}
	warmAsyWorker.updateConfig({ asyPath, ldgeoPath });
	return warmAsyWorker;
}

export function activate(context: vscode.ExtensionContext) {
	initCanvas(context.globalState);
	extensionContext = context;
	// Output channel for detailed logs
	outputChannel = vscode.window.createOutputChannel(vscode.l10n.t('TSQX Compiler'));
	context.subscriptions.push(outputChannel);

	// Diagnostics
	diagnosticCollection = vscode.languages.createDiagnosticCollection('tsqx');
	context.subscriptions.push(diagnosticCollection);

	// Status bar
	statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
	context.subscriptions.push(statusBarItem);
	updateStatusBar();
	updateStatusBarVisibility(vscode.window.activeTextEditor);

	// --- Sidebar ---
	const settingsView = new TsqxSidebarProvider('tsqx-tools');
	context.subscriptions.push(settingsView, vscode.window.registerTreeDataProvider('tsqx-tools', settingsView));
	for (const view of ['tsqx-commands', 'tsqx-preview-export'] as const) {
		const provider = new TsqxSidebarProvider(view);
		context.subscriptions.push(provider, vscode.window.registerTreeDataProvider(view, provider));
	}
	registerSnippetView(context);
	registerLanguageFeatures(context);
	previewManager = new PreviewManager();
	previewManager.onDidClickLine((sourcePath, line) => {
		const editor = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === sourcePath);
		if (editor) {
			const pos = new vscode.Position(Math.max(0, line - 1), 0);
			editor.selection = new vscode.Selection(pos, pos);
			editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
		}
	});
	previewManager.onDidEditLabel(async (sourcePath, request) => {
		const uri = vscode.Uri.file(sourcePath);
		const doc = findOpenSource(sourcePath) ?? await vscode.workspace.openTextDocument(uri);
		let extraArgs: string[];
		try {
			extraArgs = normalizeExtraArgs(getConfig(uri).get<unknown>('extraTsqxArgs', ['-p']));
		} catch {
			extraArgs = [];
		}
		const outcome = await applyLabelDirectionEdit(doc, request, extraArgs);
		if (!outcome.applied) {
			if (outcome.reason === 'stale-version' || outcome.reason === 'precondition-failed') {
				const pending = instantPreviewDebounceTimers.get(sourcePath);
				if (pending) {
					clearTimeout(pending);
				}
				refreshInstantPreview(doc);
			}
			if (outcome.message) {
				previewManager.notifyEditStatus(sourcePath, outcome.message, true);
			}
			return;
		}
		if (outcome.changed) {
			const pending = instantPreviewDebounceTimers.get(sourcePath);
			if (pending) {
				clearTimeout(pending);
			}
			refreshInstantPreview(doc);
		}
	});
	previewManager.onDidClose((sourcePath) => {
		activeFreePointDrags.delete(sourcePath);
		selectedInspectorTargets.delete(sourcePath);
	});
	previewManager.onDidSelectObject(async (sourcePath, message) => {
		if (!message.targetId) {
			selectedInspectorTargets.delete(sourcePath);
			previewManager.postInspector(sourcePath, { object: null, catalog: [] });
			return;
		}
		selectedInspectorTargets.set(sourcePath, message.targetId);
		const doc = findOpenSource(sourcePath) ?? await vscode.workspace.openTextDocument(vscode.Uri.file(sourcePath));
		refreshInspectorForDocument(doc);
	});
	previewManager.onDidEditDrawStyle(async (sourcePath, request) => {
		const uri = vscode.Uri.file(sourcePath);
		const doc = findOpenSource(sourcePath) ?? await vscode.workspace.openTextDocument(uri);
		let rawExtraArgs: string[];
		try {
			rawExtraArgs = normalizeExtraArgs(getConfig(uri).get<unknown>('extraTsqxArgs', ['-p']));
		} catch {
			rawExtraArgs = [];
		}
		const clearTimer = () => {
			const pending = instantPreviewDebounceTimers.get(sourcePath);
			if (pending) {
				clearTimeout(pending);
			}
		};
		const outcome = await applyDrawStyleEdit(doc, request, rawExtraArgs);
		if (!outcome.applied) {
			if (outcome.reason === 'stale-version' || outcome.reason === 'precondition-failed') {
				clearTimer();
				refreshInstantPreview(doc);
			}
			if (outcome.message) {
				previewManager.notifyEditStatus(sourcePath, outcome.message, true);
			}
			return;
		}
		if (outcome.changed) {
			clearTimer();
			refreshInstantPreview(doc);
		} else {
			refreshInspectorForDocument(doc);
		}
	});
	previewManager.onDidDragFreePoint(async (sourcePath, message) => {
		const uri = vscode.Uri.file(sourcePath);
		const doc = findOpenSource(sourcePath) ?? await vscode.workspace.openTextDocument(uri);
		const config = getConfig(uri);
		let rawExtraArgs: string[];
		try {
			rawExtraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
		} catch {
			rawExtraArgs = [];
		}
		const effectiveExtraArgs = buildEffectiveTsqxArgs(
			rawExtraArgs,
			normalizeScaleSetting(config.get<string>('scale', 'default'))
		);

		const clearTimer = () => {
			const pending = instantPreviewDebounceTimers.get(sourcePath);
			if (pending) {
				clearTimeout(pending);
			}
		};

		if (message.action === 'cancel') {
			activeFreePointDrags.delete(sourcePath);
			clearTimer();
			refreshInstantPreview(doc);
			return;
		}

		if (message.action === 'start') {
			if (message.documentVersion !== undefined && doc.version !== message.documentVersion) {
				activeFreePointDrags.delete(sourcePath);
				clearTimer();
				refreshInstantPreview(doc);
				previewManager.notifyEditStatus(
					sourcePath,
					vscode.l10n.t('Point edit skipped because the source changed. Preview refreshed.'),
					true
				);
				return;
			}
			const source = doc.getText();
			const themeSetting = normalizeThemeSetting(config.get<string>('theme', 'auto'));
			const workspaceRoot = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
			const theme = resolveEffectiveTheme(themeSetting, source, sourcePath, workspaceRoot, true);
			const created = createFreePointDragSession(source, message.targetId, {
				theme,
				extraArgs: effectiveExtraArgs,
				glyphProvider: texGlyphCache,
			});
			if (!created.ok) {
				activeFreePointDrags.delete(sourcePath);
				previewManager.notifyEditStatus(
					sourcePath,
					vscode.l10n.t('This point is read-only and cannot be dragged from the preview.'),
					true
				);
				return;
			}
			activeFreePointDrags.set(sourcePath, { session: created.session, documentVersion: doc.version });
			return;
		}

		const active = activeFreePointDrags.get(sourcePath);
		if (!active || active.session.targetId !== message.targetId) {
			return;
		}

		if (active.documentVersion !== doc.version || (message.documentVersion !== undefined && doc.version !== message.documentVersion)) {
			activeFreePointDrags.delete(sourcePath);
			clearTimer();
			refreshInstantPreview(doc);
			previewManager.notifyEditStatus(
				sourcePath,
				vscode.l10n.t('Point edit skipped because the source changed. Preview refreshed.'),
				true
			);
			return;
		}

		if (message.action === 'move') {
			if (message.worldX === undefined || message.worldY === undefined) {
				return;
			}
			const frame = active.session.previewAt(message.worldX, message.worldY, { fineStep: message.fineStep });
			if (!frame.ok) {
				previewManager.postDragPreview(sourcePath, {
					status: 'degenerate',
					targetId: message.targetId,
					pointName: active.session.pointName,
					displayText: frame.displayText,
					svg: frame.lastValidSvg,
					message: frame.message,
					line: frame.line,
					checks: toLiveChecks(frame.allChecks),
					degeneracies: frame.degeneracies,
				});
				return;
			}
			const firstSwitch = frame.branchSwitches[0];
			previewManager.postDragPreview(sourcePath, {
				status: frame.status,
				targetId: message.targetId,
				pointName: active.session.pointName,
				displayText: frame.displayText,
				svg: frame.svg,
				checks: toLiveChecks(frame.allChecks),
				degeneracies: frame.degeneracies,
				branchSwitch: firstSwitch ? { op: firstSwitch.op, line: firstSwitch.sourceLine } : undefined,
			});
			return;
		}

		// message.action === 'commit'
		activeFreePointDrags.delete(sourcePath);
		if (message.worldX === undefined || message.worldY === undefined) {
			clearTimer();
			refreshInstantPreview(doc);
			return;
		}
		const commitRes = active.session.buildCommitIntent(message.worldX, message.worldY, { fineStep: message.fineStep });
		if (!commitRes.ok) {
			clearTimer();
			refreshInstantPreview(doc);
			previewManager.notifyEditStatus(
				sourcePath,
				vscode.l10n.t('Point drag reverted because the target position causes a degenerate construction.'),
				true
			);
			return;
		}
		const outcome = await applyFreePointEdit(doc, {
			targetId: message.targetId,
			value: commitRes.value,
			documentVersion: message.documentVersion,
			sourceLine: message.sourceLine,
		}, rawExtraArgs);
		clearTimer();
		refreshInstantPreview(doc);
		if (!outcome.applied && outcome.message) {
			previewManager.notifyEditStatus(sourcePath, outcome.message, true);
		}
	});
	context.subscriptions.push(previewManager);

	artifactCache = new ArtifactCache(path.join(context.globalStorageUri.fsPath, 'artifact-cache'));
	texGlyphCache = new TexGlyphCache(path.join(context.globalStorageUri.fsPath, 'glyph-cache'));
	context.subscriptions.push(texGlyphCache);
	const initConfig = getConfig();
	warmAsyWorker = new WarmAsyWorker({
		asyPath: initConfig.get<string>('asyPath', 'asy'),
		ldgeoPath: initConfig.get<string>('customLdgeoPath', '').trim() || DEFAULT_LDGEO_PATH,
	});
	context.subscriptions.push(warmAsyWorker);

	// --- Commands ---

	// Compile: tsqx → asy → pdf (no preview)
	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.showOutput', () => {
			outputChannel.show(true);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.compile', async (uri?: vscode.Uri) => {
			const filePath = resolveFilePath(uri);
			if (!filePath) { return; }
			const result = await compileFile(filePath);
			// If PDF preview is already open, refresh it
			if (result && result.success) {
				await refreshOpenPreview(filePath, result);
			}
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.allSettings', () =>
			vscode.commands.executeCommand('workbench.action.openSettings', '@ext:LYDT.tsqx-compiler')),
		vscode.commands.registerCommand('tsqx.choosePngDpi', async () => {
			const config = getConfig();
			const current = config.get<number>('pngDpi', 900);
			const presets = [
				{ dpi: 900, description: vscode.l10n.t('Teaching and print') },
				{ dpi: 1200, description: vscode.l10n.t('Fine linework') },
				{ dpi: 600, description: vscode.l10n.t('High quality') },
				{ dpi: 300, description: vscode.l10n.t('Small files') },
				{ dpi: 144, description: vscode.l10n.t('Screen') },
			].map(item => ({ ...item, label: (current === item.dpi ? '$(check) ' : '') + item.dpi + ' DPI' }));
			const pick = await vscode.window.showQuickPick([
				...presets, { dpi: 0, label: vscode.l10n.t('Custom…'), description: '72–1200 DPI' },
			], { title: vscode.l10n.t('PNG Resolution') });
			if (!pick) { return; }
			const dpi = pick.dpi || Number(await vscode.window.showInputBox({
				title: vscode.l10n.t('PNG Resolution'), value: String(current),
				validateInput: value => /^\d+$/.test(value) && Number(value) >= 72 && Number(value) <= 1200
					? undefined : vscode.l10n.t('Enter an integer from 72 to 1200.'),
			}));
			if (!dpi || dpi === current) { return; }
			await config.update('pngDpi', dpi, config.inspect('pngDpi')?.workspaceValue === undefined);
		}),
		vscode.commands.registerCommand('tsqx.canvasShadow', async () => {
			const pick = await vscode.window.showQuickPick(shadowChoices(), { title: vscode.l10n.t('Canvas Shadow') });
			if (!pick) { return; }
			const config = vscode.workspace.getConfiguration('tsqx');
			await config.update('canvasShadow', pick.value, config.inspect('canvasShadow')?.workspaceValue === undefined);
		}),
		vscode.commands.registerCommand('tsqx.copyPreview', async () => {
			const file = previewManager.activeSource() ?? resolveFilePath();
			if (!file) { return; }
			const pick = await vscode.window.showQuickPick(['TSQX', 'Asymptote'], { title: vscode.l10n.t('Copy source') });
			if (!pick) { return; }
			const doc = findOpenSource(file) ?? await vscode.workspace.openTextDocument(vscode.Uri.file(file));
			if (pick === 'TSQX') { return vscode.env.clipboard.writeText(doc.getText()); }
			if (doc.isDirty) { return vscode.window.showWarningMessage(vscode.l10n.t('Save the source first.')); }
			await exportStandaloneAsy(doc.uri, true);
		}),
		vscode.commands.registerCommand('tsqx.exportPreview', async () => {
			const file = previewManager.activeSource() ?? resolveFilePath();
			if (!file) { return; }
			const pick = await vscode.window.showQuickPick(['SVG', 'PNG', 'PDF', 'Asymptote', 'TSQX'], { title: vscode.l10n.t('Export figure') });
			if (!pick) { return; }
			if (pick === 'TSQX') { return vscode.commands.executeCommand('tsqx.saveVersion', vscode.Uri.file(file)); }
			if (findOpenSource(file)?.isDirty) { return vscode.window.showWarningMessage(vscode.l10n.t('Save the source first.')); }
			if (pick === 'Asymptote') { return exportStandaloneAsy(vscode.Uri.file(file)); }
			if (pick === 'PDF') {
				const dest = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(file + '.pdf'), filters: { PDF: ['pdf'] } });
				if (!dest || !dest.fsPath.toLowerCase().endsWith('.pdf')) { return; }
				const result = await compileFile(file);
				if (result?.success && result.pdfPath !== dest.fsPath) {
					await vscode.workspace.fs.copy(vscode.Uri.file(result.pdfPath), dest, { overwrite: true });
				}
				return;
			}
			return exportFigure(pick === 'PNG' ? 'png' : 'svg', vscode.Uri.file(file));
		}),
		vscode.commands.registerCommand('tsqx.editFigure', async () => {
			const file = previewManager.activeSource() ?? resolveFilePath();
			if (!file) { return; }
			const editing = previewManager.isEditing(file);
			const pick = await vscode.window.showQuickPick([
				{ label: vscode.l10n.t('Read-only'), edit: false, description: editing ? '' : '$(check)' },
				{ label: vscode.l10n.t('Editing'), edit: true, description: editing ? '$(check)' : '', detail: vscode.l10n.t('Drag points and labels') },
			], { title: vscode.l10n.t('Preview Mode') });
			if (!pick) { return; }
			if (!pick.edit && previewManager.isOpen(file)) { previewManager.preferEditing(file, false); return; }
			const doc = findOpenSource(file) ?? await vscode.workspace.openTextDocument(vscode.Uri.file(file));
			const preview = computeInstantPreview(file, doc.getText());
			if (!preview.supported || !preview.svg) {
				void vscode.window.showWarningMessage(vscode.l10n.t('This drawing cannot be edited interactively.'));
				return;
			}
			previewManager.showInstant(file, preview, path.dirname(getPreviewSvgPath(file)), doc.version);
			previewManager.preferEditing(file, pick.edit);
		}),
		vscode.commands.registerCommand('tsqx.saveVersion', async (uri?: vscode.Uri) => {
			const file = uri?.fsPath ?? previewManager.activeSource() ?? resolveFilePath();
			if (!file) { return; }
			const parsed = path.parse(file);
			const target = await vscode.window.showSaveDialog({
				defaultUri: vscode.Uri.file(path.join(parsed.dir, parsed.name + '-copy.tsqx')),
				filters: { TSQX: ['tsqx'] },
			});
			if (!target) { return; }
			if (target.scheme !== 'file' || !target.fsPath.toLowerCase().endsWith('.tsqx') || findOpenSource(target.fsPath)) {
				void vscode.window.showWarningMessage(vscode.l10n.t('Choose a new .tsqx filename.'));
				return;
			}
			try {
				const doc = findOpenSource(file) ?? await vscode.workspace.openTextDocument(vscode.Uri.file(file));
				await fs.promises.writeFile(target.fsPath, doc.getText(), { flag: 'wx' });
				void vscode.window.showInformationMessage(vscode.l10n.t('Saved a copy to {0}', target.fsPath));
			} catch (error) {
				void vscode.window.showErrorMessage(vscode.l10n.t('Could not save a copy: {0}', String(error)));
			}
		})
	);

	// Preview: open instant SVG preview beside editor immediately when supported,
	// then upgrade to exact Asymptote SVG in background (or compile synchronously on fallback)
	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.preview', async (uri?: vscode.Uri) => {
			const filePath = uri?.fsPath ?? previewManager.activeSource() ?? resolveFilePath();
			if (filePath) { previewManager.preferEditing(filePath, false); }
			if (!filePath) { return; }
			const pdfPath = getPdfPath(filePath);
			const config = getConfig(vscode.Uri.file(filePath));
			const instantEnabled = config.get<boolean>('instantLivePreview', true);
			const openDoc = findOpenSource(filePath);
			const isPreviewCurrent = capturePreviewVersion(filePath);

			if (instantEnabled) {
				try {
					const source = openDoc ? openDoc.getText() : await fs.promises.readFile(filePath, 'utf8');
					const preview = computeInstantPreview(filePath, source);
					if (preview.supported || openDoc?.isDirty) {
						previewManager.showInstant(filePath, preview, path.dirname(getPreviewSvgPath(filePath)), openDoc?.version);
						if (isPreviewCurrent()) {
							if (await isPreviewOutputStale(filePath, pdfPath)) {
								void compileFile(filePath, false, false).then((result) => {
									if (result?.success) {
										return refreshOpenPreview(filePath, result);
									}
								});
							} else {
								void showLivePreview(filePath, pdfPath, false, isPreviewCurrent);
							}
						}
						return;
					}
				} catch {
					// Fall back to standard Asymptote compilation preview.
				}
			}

			if (await isPreviewOutputStale(filePath, pdfPath)) {
				const result = await compileFile(filePath);
				if (result?.success) {
					await showLivePreview(filePath, result.pdfPath, true, result.isPreviewCurrent, result.cacheKey);
				}
			} else {
				await showLivePreview(filePath, pdfPath, true, isPreviewCurrent);
			}
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.openPdf', async (uri?: vscode.Uri) => {
			const filePath = resolveFilePath(uri);
			if (!filePath) { return; }
			const pdfPath = getPdfPath(filePath);
			if (await isOutputStale(filePath, pdfPath)) {
				const result = await compileFile(filePath);
				if (!result?.success) { return; }
			}
			openPdfPreview(pdfPath);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.exportSvg', async (uri?: vscode.Uri) => {
			await exportFigure('svg', uri);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.exportPng', async (uri?: vscode.Uri) => {
			await exportFigure('png', uri);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.openGeneratedAsy', async (uri?: vscode.Uri) => {
			const filePath = resolveFilePath(uri);
			if (!filePath) { return; }
			const asyPath = getAsyPath(filePath);
			if (await isOutputStale(filePath, asyPath)) {
				const fileUri = vscode.Uri.file(filePath);
				const config = getConfig(fileUri);
				const result = await transpileTsqxFile(filePath, {
					timeout: config.get<number>('compilationTimeout', 30),
					tsqxPath: config.get<string>('tsqxPath', 'tsqx'),
					transpilerBackend: getTranspilerBackend(config),
					extraArgs: normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p'])),
					outputDirectory: getConfiguredOutputDirectory(filePath),
					theme: normalizeThemeSetting(config.get<string>('theme', 'auto')),
					scale: normalizeScaleSetting(config.get<string>('scale', 'default')),
					ldgeoPath: config.get<string>('customLdgeoPath', '').trim() || DEFAULT_LDGEO_PATH,
					themeScriptPath: config.get<string>('themeScriptPath', '').trim() || undefined,
					pythonPath: config.get<string>('pythonPath', '').trim() || undefined,
					workspaceRoot: vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath,
					useThemeCache: true,
				});
				if (!result.success || !fs.existsSync(result.asyPath)) {
					vscode.window.showErrorMessage(
						vscode.l10n.t('Failed to generate ASY: {0}', result.errors[0] || vscode.l10n.t('unknown error'))
					);
					return;
				}
			}
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(asyPath));
			await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.exportStandaloneAsy', async (uri?: vscode.Uri) => {
			await exportStandaloneAsy(uri);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.canvasBackground', async () => {
			const current = canvasBackground();
			const items = canvasChoices().map(item => ({ ...item, label: (item.value === current ? '$(check) ' : '') + item.label }));
			const picked = await vscode.window.showQuickPick(items, { title: vscode.l10n.t('Canvas Background') });
			if (!picked || picked.value === current) { return; }
			await saveCanvas(picked.value);
			previewManager.updateCanvasBackground();
			settingsView.refresh();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.selectTheme', async () => {
			await selectDiagramTheme(settingsView);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.diagnoseToolchain', async () => {
			await diagnoseToolchain();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.newFigure', async () => {
			await openFigureTemplate();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.setup', async () => {
			await runSetupWizard(context);
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.compileWorkspace', async () => {
			await compileWorkspace();
		})
	);

	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.cleanArtifacts', async (uri?: vscode.Uri) => {
			await cleanArtifacts(uri);
		})
	);

	// Toggle auto-compile
	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.toggleAutoCompile', async () => {
			const config = getConfig(vscode.window.activeTextEditor?.document.uri);
			const current = config.get<boolean>('autoCompileOnSave', true);
			const target = vscode.workspace.workspaceFolders
				? vscode.ConfigurationTarget.Workspace
				: vscode.ConfigurationTarget.Global;
			await config.update('autoCompileOnSave', !current, target);
			vscode.window.showInformationMessage(
				!current
					? vscode.l10n.t('TSQX auto-compile on save: enabled')
					: vscode.l10n.t('TSQX auto-compile on save: disabled')
			);
			settingsView.refresh();
		})
	);

	// Set current TXT file as TSQX language
	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.setLanguage', async () => {
			const editor = vscode.window.activeTextEditor;
			if (editor) {
				await vscode.languages.setTextDocumentLanguage(editor.document, 'tsqx');
				refreshSourceLint(editor.document);
				vscode.window.showInformationMessage(vscode.l10n.t('File language set to TSQX'));
			}
		})
	);

	// --- Live static lint + 60 FPS Tier 1 preview & geometric invariant assertions ---
	const refreshSourceLint = (doc: vscode.TextDocument) => {
		if (!isTsqxFile(doc)) { return; }
		const existing = (diagnosticCollection.get(doc.uri) ?? []).filter(
			d => d.source !== 'TSQX Compiler (lint)'
		);
		diagnosticCollection.set(doc.uri, [...createSourceLintDiagnostics(doc.getText()), ...existing]);
	};
	const scheduleSourceLint = (doc: vscode.TextDocument) => {
		if (!isTsqxFile(doc)) { return; }
		const key = doc.uri.toString();
		const prev = lintDebounceTimers.get(key);
		if (prev) {
			clearTimeout(prev);
		}
		lintDebounceTimers.set(key, setTimeout(() => {
			lintDebounceTimers.delete(key);
			refreshSourceLint(doc);
		}, getConfig().get<number>('lintDelay', 120)));
	};
	context.subscriptions.push(
		vscode.workspace.onDidOpenTextDocument(doc => {
			refreshSourceLint(doc);
			scheduleInstantPreview(doc);
		}),
		vscode.workspace.onDidChangeTextDocument(event => {
			scheduleSourceLint(event.document);
			if (event.contentChanges.length > 0 && isTsqxFile(event.document)) {
				activeFreePointDrags.delete(event.document.uri.fsPath);
				previewManager.invalidateExact(event.document.uri.fsPath);
				scheduleInstantPreview(event.document);
			}
		}),
		vscode.workspace.onDidCloseTextDocument(doc => {
			const key = doc.uri.toString();
			clearTimeout(lintDebounceTimers.get(key));
			lintDebounceTimers.delete(key);
			clearTimeout(instantPreviewDebounceTimers.get(doc.uri.fsPath));
			instantPreviewDebounceTimers.delete(doc.uri.fsPath);
		})
	);
	for (const doc of vscode.workspace.textDocuments) {
		refreshSourceLint(doc);
	}

	// --- Watch project theme config files to invalidate discovery cache ---
	const themeConfigWatcher = vscode.workspace.createFileSystemWatcher('**/{.tsqxrc.json,project.yaml}');
	context.subscriptions.push(
		themeConfigWatcher,
		themeConfigWatcher.onDidChange(() => invalidateThemeCache()),
		themeConfigWatcher.onDidCreate(() => invalidateThemeCache()),
		themeConfigWatcher.onDidDelete(() => invalidateThemeCache())
	);

	// --- Auto-compile on save ---
	context.subscriptions.push(
		vscode.workspace.onDidSaveTextDocument(async (doc) => {
			if (!isTsqxFile(doc)) { return; }
			const filePath = doc.uri.fsPath;
			if (!getConfig(doc.uri).get<boolean>('autoCompileOnSave', true)) { return; }
			const autoCompileDelay = getAutoCompileDelay(doc.uri);

			const existingTimer = compileDebounceTimers.get(filePath);
			if (existingTimer) {
				clearTimeout(existingTimer);
				compileDebounceTimers.delete(filePath);
			}
			const runSaveCompile = async () => {
				const result = await compileFile(filePath, true);
				if (result && result.success) {
					await refreshOpenPreview(filePath, result);
				}
			};
			if (autoCompileDelay === 0) {
				void runSaveCompile();
				return;
			}
			const timer = setTimeout(() => {
				compileDebounceTimers.delete(filePath);
				void runSaveCompile();
			}, autoCompileDelay);
			compileDebounceTimers.set(filePath, timer);
		})
	);

	// --- Configuration changes ---
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (!e.affectsConfiguration('tsqx')) { return; }
			const keys = Object.keys(context.extension.packageJSON.contributes.configuration.properties);
			const changed = keys.filter(key => e.affectsConfiguration(key));
			if (changed.includes('tsqx.canvasBackground')) {
				void clearCanvasFallback().then(() => {
					previewManager.updateCanvasBackground();
					settingsView.refresh();
				});
			} else if (changed.some(key => /^tsqx\.(canvasShadow|canvasPadding|zoomStep|wheelSensitivity|checksHeight|feedbackDuration)$/.test(key))) {
				previewManager.updateCanvasBackground();
			}
			settingsView.refresh();
			if (changed.every(key => /^tsqx\.(canvasBackground|canvasShadow|pngDpi|canvasPadding|previewZoom|zoomStep|wheelSensitivity|previewDelay|lintDelay|compileConcurrency|checksHeight|feedbackDuration)$/.test(key))) { return; }
			invalidateThemeCache();
			updateStatusBar();
			for (const doc of vscode.workspace.textDocuments) {
				if (e.affectsConfiguration('tsqx.extraTsqxArgs', doc.uri)) { refreshSourceLint(doc); }
				if (isTsqxFile(doc) && previewManager.isOpen(doc.uri.fsPath)) {
					scheduleInstantPreview(doc, 0);
				}
			}
		})
	);

	// --- Status bar visibility ---
	context.subscriptions.push(
		vscode.window.onDidChangeActiveTextEditor((editor) => {
			updateStatusBarVisibility(editor);
			settingsView.refresh();
			void maybeOfferSetup(context, editor);
		})
	);

	outputChannel.appendLine('TSQX Compiler extension activated');
	void maybeOfferSetup(context, vscode.window.activeTextEditor);
}

/** Resolve file path from URI argument or active editor */
function resolveFilePath(uri?: vscode.Uri): string | undefined {
	if (uri) {
		return uri.fsPath;
	}
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		vscode.window.showWarningMessage(vscode.l10n.t('No file is open'));
		return undefined;
	}
	const filePath = editor.document.uri.fsPath;
	if (path.extname(filePath).toLowerCase() !== '.tsqx' && editor.document.languageId !== 'tsqx') {
		vscode.window.showWarningMessage(
			vscode.l10n.t('Current file is not a TSQX file. Use "TSQX: Set Current File as TSQX" to mark it.')
		);
		return undefined;
	}
	return filePath;
}

/** Get the expected PDF path for a given TSQX file */
function getPdfPath(tsqxFilePath: string): string {
	return getConfiguredOutputPaths(tsqxFilePath).pdfPath;
}

function getAsyPath(tsqxFilePath: string): string {
	return getConfiguredOutputPaths(tsqxFilePath).asyPath;
}

function getConfiguredOutputPaths(tsqxFilePath: string) {
	const outputDirectory = getConfiguredOutputDirectory(tsqxFilePath);
	return getOutputPaths(tsqxFilePath, outputDirectory);
}

function getConfiguredOutputDirectory(tsqxFilePath: string): string {
	const uri = vscode.Uri.file(tsqxFilePath);
	const configured = getConfig(uri).get<string>('outputDirectory', '');
	const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
	return resolveOutputDirectory(tsqxFilePath, configured, workspaceFolder);
}

/** Compile a TSQX file and return the result */
async function compileFile(
	filePath: string,
	rerunIfBusy = false,
	notifyUser = true,
	externalSignal?: AbortSignal
) {
	return compileCoordinator.run(
		filePath,
		coordinatorSignal => {
			const signal = externalSignal
				? AbortSignal.any([coordinatorSignal, externalSignal])
				: coordinatorSignal;
			return performCompile(filePath, notifyUser, signal);
		},
		rerunIfBusy
	);
}

function findOpenSource(filePath: string): vscode.TextDocument | undefined {
	return vscode.workspace.textDocuments.find(doc => doc.uri.fsPath === filePath);
}

function capturePreviewVersion(filePath: string): () => boolean {
	const doc = findOpenSource(filePath);
	const version = doc?.version;
	const wasDirty = doc?.isDirty;
	return () => {
		const current = findOpenSource(filePath);
		return !wasDirty && current === doc && current?.version === version && !current?.isDirty;
	};
}

async function performCompile(
	filePath: string,
	notifyUser: boolean,
	signal?: AbortSignal
): Promise<PreviewCompilationResult | undefined> {
	const isPreviewCurrent = capturePreviewVersion(filePath);
	activeCompiles.add(filePath);
	updateStatusBar('compiling');
	outputChannel.appendLine(`Compiling: ${filePath}`);

	const fileUri = vscode.Uri.file(filePath);
	const config = getConfig(fileUri);
	const timeout = config.get<number>('compilationTimeout', 30);
	const tsqxPath = config.get<string>('tsqxPath', 'tsqx');
	const asyPath = config.get<string>('asyPath', 'asy');
	const extraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	const outputDirectory = getConfiguredOutputDirectory(filePath);
	const theme = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const scale = normalizeScaleSetting(config.get<string>('scale', 'default'));
	const customLdgeo = config.get<string>('customLdgeoPath', '').trim();
	const ldgeoPath = customLdgeo || DEFAULT_LDGEO_PATH;
	const workspaceRoot = vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath;
	let finalState: 'success' | 'error' = 'error';

	try {
		const sourceText = await fs.promises.readFile(filePath, 'utf8').catch(() => undefined);
		const result = await compileTsqx(filePath, {
			timeout,
			tsqxPath,
			transpilerBackend: getTranspilerBackend(config),
			asyPath,
			extraArgs,
			outputDirectory,
			theme,
			scale,
			ldgeoPath,
			themeScriptPath: config.get<string>('themeScriptPath', '').trim() || undefined,
			pythonPath: config.get<string>('pythonPath', '').trim() || undefined,
			workspaceRoot,
			useThemeCache: true,
			artifactCache,
			warmWorker: getWarmWorker(asyPath, ldgeoPath),
			pdfEngine: getPdfEngine(config),
			signal,
			sourceText,
		});

		if (result.cancelled) {
			finalState = 'success';
			outputChannel.appendLine(`↺ Cancelled superseded compilation: ${filePath}`);
			return { ...result, isPreviewCurrent };
		}

		const diagnosticEntries = createDiagnosticEntries(filePath, result, sourceText);
		for (const [targetPath, diagnostics] of diagnosticEntries) {
			diagnosticCollection.set(vscode.Uri.file(targetPath), diagnostics);
		}

		if (result.success) {
			if (sourceText !== undefined) {
				compiledPreviewSourceHashes.set(result.pdfPath, previewSourceHash(sourceText));
			}
			finalState = 'success';
			const themeTag = result.theme && result.theme !== 'none' ? ` [theme: ${result.theme}]` : '';
			const engineTag = result.engine ? ` [${result.engine}]` : '';
			outputChannel.appendLine(`✓ Compiled successfully in ${result.durationMs}ms${themeTag}${engineTag} → ${result.pdfPath}`);
		} else {
			updateStatusBar('error');
			// Keep the last successful diagram visible, but mark it as stale.
			if (isPreviewCurrent()) {
				previewManager.showError(
					filePath,
					vscode.l10n.t('Compilation failed — showing the previous successful preview. Check Problems or Compiler Output.')
				);
			}
			outputChannel.appendLine(`✗ Compilation failed`);
			for (const err of result.errors) {
				outputChannel.appendLine(`  Error: ${err}`);
			}
			if (notifyUser) {
				const showOutputLabel = vscode.l10n.t('Show Output');
				vscode.window.showErrorMessage(
					vscode.l10n.t('TSQX compilation failed: {0}', result.errors[0] || vscode.l10n.t('unknown error')),
					showOutputLabel
				).then(choice => {
					if (choice === showOutputLabel) {
						outputChannel.show();
					}
				});
			}
		}

		for (const warn of result.warnings) {
			outputChannel.appendLine(`  Warning: ${warn}`);
		}

		return { ...result, isPreviewCurrent };
	} catch (e: any) {
		if (isPreviewCurrent()) {
			previewManager.showError(
				filePath,
				vscode.l10n.t('Compilation failed — showing the previous successful preview. Check Compiler Output.')
			);
		}
		outputChannel.appendLine(`✗ Unexpected error: ${e.message}`);
		if (notifyUser) {
			vscode.window.showErrorMessage(vscode.l10n.t('TSQX error: {0}', e.message));
		}
		return undefined;
	} finally {
		activeCompiles.delete(filePath);
		updateStatusBar(activeCompiles.size > 0 ? 'compiling' : finalState);
	}
}

async function compileWorkspace(): Promise<void> {
	if (!vscode.workspace.workspaceFolders) {
		vscode.window.showWarningMessage(vscode.l10n.t('Open a folder or workspace before compiling all TSQX files.'));
		return;
	}
	const files = await vscode.workspace.findFiles(
		'**/*.tsqx',
		'**/{.git,node_modules}/**'
	);
	if (files.length === 0) {
		vscode.window.showInformationMessage(vscode.l10n.t('No TSQX files were found in this workspace.'));
		return;
	}

	const startedAt = Date.now();
	let succeeded = 0;
	let cachedCount = 0;
	const concurrency = Math.max(1, Math.min(os.cpus().length || 2, getConfig().get<number>('compileConcurrency', 4)));
	let failed = 0;
	let cancelled = false;

	await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: vscode.l10n.t('Compiling TSQX workspace'),
		cancellable: true,
	}, async (progress, token) => {
		const workspaceAbort = new AbortController();
		const cancelSub = token.onCancellationRequested(() => workspaceAbort.abort());
		try {
			interface PreparedEntry {
				file: vscode.Uri;
				filePath: string;
				pdfPath: string;
				asyPath: string;
				asySource: string;
				theme: ReturnType<typeof normalizeThemeSetting> extends infer _ ? import('./themes').TsqxThemePreset : never;
				cacheKey: string;
				sourceHash: string;
				isPreviewCurrent: () => boolean;
			}

			const uncachedEntries: PreparedEntry[] = [];
			const fallbackFiles: vscode.Uri[] = [];
			const baseConfig = getConfig();
			const asyPath = baseConfig.get<string>('asyPath', 'asy');
			const timeoutMs = baseConfig.get<number>('compilationTimeout', 30) * 1000;
			const ldgeoPath = baseConfig.get<string>('customLdgeoPath', '').trim() || DEFAULT_LDGEO_PATH;

			// Phase A: Fast in-process transpile + Tier 0 cache materialization
			for (const file of files) {
				if (token.isCancellationRequested) {
					break;
				}
				const filePath = file.fsPath;
				const config = getConfig(file);
				if (getPdfEngine(config) === 'fast') {
					fallbackFiles.push(file);
					continue;
				}
				const outputDirectory = getConfiguredOutputDirectory(filePath);
				const { asyPath, pdfPath } = getOutputPaths(filePath, outputDirectory);
				const fileLdgeoPath = config.get<string>('customLdgeoPath', '').trim() || DEFAULT_LDGEO_PATH;
				const isPreviewCurrent = capturePreviewVersion(filePath);
				const sourceText = await fs.promises.readFile(filePath, 'utf8').catch(() => undefined);
				if (sourceText === undefined) {
					fallbackFiles.push(file);
					continue;
				}
				const sourceHash = previewSourceHash(sourceText);
				const transpiled = await transpileTsqxFile(filePath, {
					sourceText,
					timeout: config.get<number>('compilationTimeout', 30),
					tsqxPath: config.get<string>('tsqxPath', 'tsqx'),
					transpilerBackend: getTranspilerBackend(config),
					extraArgs: normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p'])),
					outputDirectory,
					theme: normalizeThemeSetting(config.get<string>('theme', 'auto')),
					scale: normalizeScaleSetting(config.get<string>('scale', 'default')),
					ldgeoPath: fileLdgeoPath,
					themeScriptPath: config.get<string>('themeScriptPath', '').trim() || undefined,
					pythonPath: config.get<string>('pythonPath', '').trim() || undefined,
					workspaceRoot: vscode.workspace.getWorkspaceFolder(file)?.uri.fsPath,
					useThemeCache: true,
					signal: workspaceAbort.signal,
				});

				if (token.isCancellationRequested) {
					break;
				}
				if (!transpiled.success || !transpiled.asySource || transpiled.needsSourceDirectory || transpiled.asyAlreadyThemed) {
					fallbackFiles.push(file);
					continue;
				}

				const ldgeoHash = transpiled.theme !== 'none' && fs.existsSync(fileLdgeoPath)
					? readLdgeoCached(fileLdgeoPath).sha256
					: 'none';
				const cacheKey = computeArtifactCacheKey({
					asySource: transpiled.asySource,
					theme: transpiled.theme,
					ldgeoHash,
					standalone: false,
					themeScriptHash: transpiled.themeScriptHash,
				});

				if (await artifactCache.materializePdf(cacheKey, pdfPath)) {
					succeeded += 1;
					cachedCount += 1;
					diagnosticCollection.delete(vscode.Uri.file(asyPath));
					compiledPreviewSourceHashes.set(pdfPath, sourceHash);
					await refreshOpenPreview(filePath, { pdfPath, cacheKey, isPreviewCurrent });
					progress.report({
						message: vscode.l10n.t('{0} (cached)', vscode.workspace.asRelativePath(file)),
						increment: 100 / files.length,
					});
				} else if (fileLdgeoPath === ldgeoPath && config.get<string>('asyPath', 'asy') === asyPath) {
					uncachedEntries.push({
						file,
						filePath,
						pdfPath,
						asyPath,
						asySource: transpiled.asySource,
						theme: transpiled.theme,
						cacheKey,
						sourceHash,
						isPreviewCurrent,
					});
				} else {
					fallbackFiles.push(file);
				}
			}

			// Phase B: Parallel multi-core batched Asymptote compilation for uncached entries
			if (!token.isCancellationRequested && uncachedEntries.length > 0) {
				const entryById = new Map(uncachedEntries.map(entry => [entry.filePath, entry]));
				const batchJobs: BatchCompileJob[] = uncachedEntries.map(entry => ({
					id: entry.filePath,
					asySource: entry.asySource,
					targetPdfPath: entry.pdfPath,
					theme: entry.theme,
				}));

				const { succeededIds, failedIds } = await compileBatchWithAsyPool(batchJobs, {
					asyPath,
					ldgeoPath,
					timeoutMs,
					maxWorkers: concurrency,
					isCancelled: () => token.isCancellationRequested,
					onJobDone: (id) => {
						const entry = entryById.get(id);
						if (entry) {
							progress.report({
								message: vscode.workspace.asRelativePath(entry.file),
								increment: 100 / files.length,
							});
						}
					},
				});

				for (const id of succeededIds) {
					const entry = entryById.get(id)!;
					succeeded += 1;
					diagnosticCollection.delete(vscode.Uri.file(entry.asyPath));
					await artifactCache.putPdf(entry.cacheKey, entry.pdfPath).catch(() => undefined);
					compiledPreviewSourceHashes.set(entry.pdfPath, entry.sourceHash);
					await refreshOpenPreview(entry.filePath, entry);
				}

				for (const id of failedIds) {
					const entry = entryById.get(id);
					if (entry) {
						fallbackFiles.push(entry.file);
					}
				}
			}

			// Phase C: Isolated per-file fallback for failed slices or custom-configured files
			await runWithConcurrency(fallbackFiles, concurrency, async file => {
				progress.report({
					message: vscode.workspace.asRelativePath(file),
					increment: 100 / files.length,
				});
				const result = await compileFile(file.fsPath, false, false, workspaceAbort.signal);
				if (result?.cancelled) {
					return;
				}
				if (result?.success) {
					succeeded += 1;
					await refreshOpenPreview(file.fsPath, result);
				} else {
					failed += 1;
				}
			}, () => token.isCancellationRequested);
		} finally {
			cancelSub.dispose();
			cancelled = token.isCancellationRequested;
		}
	});

	const elapsedMs = Date.now() - startedAt;
	const cacheNote = cachedCount > 0 ? vscode.l10n.t(' ({0} cached)', cachedCount) : '';
	const summary = cancelled
		? vscode.l10n.t('{0} succeeded{1}, {2} failed, cancelled in {3}ms.', succeeded, cacheNote, failed, elapsedMs)
		: vscode.l10n.t('{0} succeeded{1}, {2} failed in {3}ms.', succeeded, cacheNote, failed, elapsedMs);
	const logCacheNote = cachedCount > 0 ? ` (${cachedCount} cached)` : '';
	outputChannel.appendLine(`Workspace compilation: ${succeeded} succeeded${logCacheNote}, ${failed} failed${cancelled ? ', cancelled' : ''} in ${elapsedMs}ms.`);
	if (failed > 0) {
		const showOutputLabel = vscode.l10n.t('Show Output');
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('TSQX workspace compilation finished: {0}', summary),
			showOutputLabel
		);
		if (choice === showOutputLabel) {
			outputChannel.show(true);
		}
	} else {
		vscode.window.showInformationMessage(vscode.l10n.t('TSQX workspace compilation finished: {0}', summary));
	}
}

async function cleanArtifacts(uri?: vscode.Uri): Promise<void> {
	const filePath = resolveFilePath(uri);
	if (!filePath) {
		return;
	}
	const { asyPath, pdfPath } = getConfiguredOutputPaths(filePath);
	const existing = [asyPath, pdfPath].filter(file => fs.existsSync(file));
	if (existing.length === 0) {
		vscode.window.showInformationMessage(vscode.l10n.t('No generated TSQX artifacts were found for this file.'));
		return;
	}
	const relativeNames = existing.map(file => vscode.workspace.asRelativePath(file)).join(', ');
	const deleteLabel = vscode.l10n.t('Delete');
	const confirmation = await vscode.window.showWarningMessage(
		vscode.l10n.t('Delete generated artifacts: {0}?', relativeNames),
		{ modal: true },
		deleteLabel
	);
	if (confirmation !== deleteLabel) {
		return;
	}
	await Promise.all(existing.map(file => fs.promises.rm(file, { force: true })));
	diagnosticCollection.delete(vscode.Uri.file(asyPath));
	previewManager.close(filePath);
	await fs.promises.rm(getPreviewSvgPath(filePath), { force: true });
	vscode.window.showInformationMessage(vscode.l10n.t('Deleted {0} generated TSQX artifact(s).', existing.length));
}

async function runSetupWizard(context: vscode.ExtensionContext): Promise<void> {
	outputChannel.clear();
	outputChannel.appendLine('TSQX First-Use Setup');
	const config = getConfig();
	const tsqxPath = config.get<string>('tsqxPath', 'tsqx');
	const asyPath = config.get<string>('asyPath', 'asy');
	const pdfConverterPath = config.get<string>('pdfConverterPath', 'pdftocairo');
	const [tsqxCheck, asyCheck, converterCheck] = await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: vscode.l10n.t('Checking TSQX toolchain'),
	}, () => Promise.all([
		checkTranspiler(config, tsqxPath),
		runToolCheck('asy', asyPath, ['--version']),
		runToolCheck('pdftocairo', pdfConverterPath, ['-v']),
	]));
	logToolCheck(tsqxCheck);
	logToolCheck(asyCheck);
	logToolCheck(converterCheck);

	if (!tsqxCheck.ok || !asyCheck.ok) {
		outputChannel.show(true);
		const openSettingsLabel = vscode.l10n.t('Open Settings');
		const installGuideLabel = vscode.l10n.t('Installation Guide');
		const choice = await vscode.window.showWarningMessage(
			vscode.l10n.t('TSQX setup found a problem with the selected transpiler or Asymptote. See "TSQX Compiler" output for details.'),
			openSettingsLabel,
			installGuideLabel
		);
		if (choice === openSettingsLabel) {
			await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:LYDT.tsqx-compiler');
		} else if (choice === installGuideLabel) {
			await vscode.env.openExternal(vscode.Uri.parse('https://github.com/YZDame/tsqx-compiler#requirements'));
		}
		return;
	}

	const outputChoice = await vscode.window.showQuickPick([
		{
			label: vscode.l10n.t('Beside each source file'),
			description: vscode.l10n.t('Keep generated ASY and PDF files next to their TSQX source'),
			value: '',
		},
		{
			label: vscode.l10n.t('Workspace .tsqx-build folder'),
			description: vscode.l10n.t('Keep generated files together while preserving source subfolders'),
			value: '.tsqx-build',
		},
		{
			label: vscode.l10n.t('Configure a custom directory'),
			description: vscode.l10n.t('Open extension settings'),
			value: 'custom',
		},
	], {
		title: vscode.l10n.t('Choose where TSQX should write generated files'),
	});
	if (!outputChoice) {
		return;
	}
	if (outputChoice.value === 'custom') {
		await vscode.commands.executeCommand('workbench.action.openSettings', 'tsqx.outputDirectory');
		return;
	}
	const target = vscode.workspace.workspaceFolders
		? vscode.ConfigurationTarget.Workspace
		: vscode.ConfigurationTarget.Global;
	await config.update('outputDirectory', outputChoice.value, target);

	const autoCompileChoice = await vscode.window.showQuickPick([
		{ label: vscode.l10n.t('Enable auto-compile on save'), value: true },
		{ label: vscode.l10n.t('Compile manually'), value: false },
	], { title: vscode.l10n.t('Choose the default compilation behavior') });
	if (!autoCompileChoice) {
		return;
	}
	await config.update('autoCompileOnSave', autoCompileChoice.value, target);
	await context.globalState.update('setupCompleted', true);
	const setupMessage = converterCheck.ok
		? vscode.l10n.t('TSQX setup completed. Compilation, live preview, and export checks passed.')
		: vscode.l10n.t('TSQX setup completed. Compilation works; install or configure pdftocairo for live preview and export.');
	const showDetailsLabel = vscode.l10n.t('Show Details');
	const setupChoice = await vscode.window.showInformationMessage(setupMessage, showDetailsLabel);
	if (setupChoice === showDetailsLabel) {
		outputChannel.show(true);
	}
}

async function maybeOfferSetup(
	context: vscode.ExtensionContext,
	editor?: vscode.TextEditor
): Promise<void> {
	if (!editor || !isTsqxFile(editor.document)) {
		return;
	}
	if (context.globalState.get('setupCompleted') || context.globalState.get('setupPromptShown')) {
		return;
	}
	await context.globalState.update('setupPromptShown', true);
	const runSetupLabel = vscode.l10n.t('Run Setup');
	const laterLabel = vscode.l10n.t('Later');
	const choice = await vscode.window.showInformationMessage(
		vscode.l10n.t('Set up the TSQX compiler toolchain and output location?'),
		runSetupLabel,
		laterLabel
	);
	if (choice === runSetupLabel) {
		await runSetupWizard(context);
	}
}

async function selectDiagramTheme(settingsView: TsqxSidebarProvider): Promise<void> {
	const uri = vscode.window.activeTextEditor?.document.uri;
	const config = getConfig(uri);
	const current = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const choices = diagramThemes().filter(item => item.value !== 'okabe-ito-v1');
	const picked = await vscode.window.showQuickPick(choices, {
		title: vscode.l10n.t('Select TSQX Diagram Theme (current: {0})', diagramThemes().find(item => item.value === current)?.label ?? current),
	});
	if (!picked) {
		return;
	}
	const target = vscode.workspace.workspaceFolders
		? vscode.ConfigurationTarget.Workspace
		: vscode.ConfigurationTarget.Global;
	await config.update('theme', picked.value, target);
	settingsView.refresh();
	vscode.window.showInformationMessage(vscode.l10n.t('TSQX diagram theme set to "{0}".', picked.label));

	const editor = vscode.window.activeTextEditor;
	if (editor && isTsqxFile(editor.document)) {
		const filePath = editor.document.uri.fsPath;
		const result = await compileFile(filePath);
		if (result?.success) {
			await refreshOpenPreview(filePath, result);
		}
	}
}

async function exportStandaloneAsy(uri?: vscode.Uri, copy = false): Promise<void> {
	const filePath = resolveFilePath(uri);
	if (!filePath) {
		return;
	}
	const fileUri = vscode.Uri.file(filePath);
	const config = getConfig(fileUri);
	const defaultTarget = path.join(
		path.dirname(filePath),
		`${path.basename(filePath, path.extname(filePath))}.standalone.asy`
	);
	const destination = copy ? fileUri : await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.file(defaultTarget),
		filters: { [vscode.l10n.t('Asymptote source')]: ['asy'] },
		title: vscode.l10n.t('Export standalone Asymptote file (with theme inlined)'),
	});
	if (!destination) {
		return;
	}

	const timeout = config.get<number>('compilationTimeout', 30);
	const tsqxPath = config.get<string>('tsqxPath', 'tsqx');
	const extraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	const theme = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const scale = normalizeScaleSetting(config.get<string>('scale', 'default'));
	const customLdgeo = config.get<string>('customLdgeoPath', '').trim();
	const ldgeoPath = customLdgeo || DEFAULT_LDGEO_PATH;
	const workspaceRoot = vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath;

	const result = await transpileTsqxFile(filePath, {
		timeout,
		tsqxPath,
		transpilerBackend: getTranspilerBackend(config),
		extraArgs,
		theme,
		scale,
		ldgeoPath,
		themeScriptPath: config.get<string>('themeScriptPath', '').trim() || undefined,
		pythonPath: config.get<string>('pythonPath', '').trim() || undefined,
		workspaceRoot,
		standalone: true,
		writeToDisk: false,
		useThemeCache: true,
	});
	if (!result.success || !result.asySource) {
		vscode.window.showErrorMessage(
			vscode.l10n.t('Standalone ASY export failed: {0}', result.errors[0] || vscode.l10n.t('unknown error'))
		);
		return;
	}
	if (copy) { await vscode.env.clipboard.writeText(result.asySource); return; }
	await fs.promises.writeFile(destination.fsPath, result.asySource, 'utf8');
	const doc = await vscode.workspace.openTextDocument(destination);
	await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
	vscode.window.showInformationMessage(
		vscode.l10n.t('Exported standalone ASY (theme: {0}) → {1}', result.theme ?? 'none', destination.fsPath)
	);
}

async function diagnoseToolchain(): Promise<void> {
	const config = getConfig();
	const tsqxPath = config.get<string>('tsqxPath', 'tsqx');
	const asyPath = config.get<string>('asyPath', 'asy');
	const pdfConverterPath = config.get<string>('pdfConverterPath', 'pdftocairo');
	const extraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	const timeout = config.get<number>('compilationTimeout', 30);
	const autoCompileOnSave = config.get<boolean>('autoCompileOnSave', true);
	const autoCompileDelay = getAutoCompileDelay();
	const outputDirectory = config.get<string>('outputDirectory', '');
	const theme = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const scale = normalizeScaleSetting(config.get<string>('scale', 'default'));
	const customLdgeo = config.get<string>('customLdgeoPath', '').trim();
	const ldgeoPath = customLdgeo || DEFAULT_LDGEO_PATH;
	const configuredThemeScript = config.get<string>('themeScriptPath', '').trim();
	const pythonPath = resolvePythonPath(config.get<string>('pythonPath', ''));
	const workspaceFolders = vscode.workspace.workspaceFolders?.map(folder => folder.uri.fsPath) ?? [];
	const activeFilePath = vscode.window.activeTextEditor?.document.uri.fsPath;
	const resolvedThemeScript = resolveThemeScriptPath(configuredThemeScript, activeFilePath, workspaceFolders[0]);

	outputChannel.clear();
	outputChannel.appendLine('TSQX Toolchain Diagnosis');
	outputChannel.appendLine(`Timestamp: ${new Date().toISOString()}`);
	outputChannel.appendLine('');
	outputChannel.appendLine('Configuration');
	outputChannel.appendLine(`- transpilerBackend: ${getTranspilerBackend(config)}`);
	outputChannel.appendLine(`- tsqxPath: ${tsqxPath}`);
	outputChannel.appendLine(`- asyPath: ${asyPath}`);
	outputChannel.appendLine(`- pdfConverterPath: ${pdfConverterPath}`);
	outputChannel.appendLine(`- extraTsqxArgs: ${JSON.stringify(extraArgs)}`);
	outputChannel.appendLine(`- theme: ${theme}`);
	outputChannel.appendLine(`- scale: ${scale}`);
	outputChannel.appendLine(`- pythonPath: ${pythonPath}`);
	outputChannel.appendLine(`- themeScriptPath: ${resolvedThemeScript ? `${resolvedThemeScript} (${fs.existsSync(resolvedThemeScript) ? 'found' : 'missing'})` : '(not configured; using bundled ldgeo.asy fallback)'}`);
	outputChannel.appendLine(`- ldgeo.asy: ${ldgeoPath} (${fs.existsSync(ldgeoPath) ? 'found' : 'missing'})`);
	outputChannel.appendLine(`- compilationTimeout: ${timeout}s`);
	outputChannel.appendLine(`- autoCompileOnSave: ${autoCompileOnSave}`);
	outputChannel.appendLine(`- autoCompileDelay: ${autoCompileDelay}ms`);
	outputChannel.appendLine(`- outputDirectory: ${outputDirectory || '(beside source file)'}`);
	outputChannel.appendLine(`- workspaceFolders: ${workspaceFolders.length > 0 ? workspaceFolders.join(', ') : '(none)'}`);
	outputChannel.appendLine('');

	const checksToRun: Promise<ToolCheckResult>[] = [
		checkTranspiler(config, tsqxPath),
		runToolCheck('asy', asyPath, ['--version']),
		runToolCheck('pdftocairo', pdfConverterPath, ['-v']),
	];
	if (resolvedThemeScript) {
		checksToRun.push(runToolCheck('tsqx_theme.py', pythonPath, [resolvedThemeScript, '--list-themes']));
	}
	const results = await Promise.all(checksToRun);
	for (const check of results) {
		logToolCheck(check);
	}

	outputChannel.show(true);

	const failedChecks = results.filter(check => !check.ok);
	if (failedChecks.length === 0) {
		vscode.window.showInformationMessage(vscode.l10n.t('TSQX toolchain diagnosis passed. See "TSQX Compiler" output for details.'));
	} else {
		vscode.window.showWarningMessage(
			vscode.l10n.t('TSQX toolchain diagnosis found {0} problem(s). See "TSQX Compiler" output for details.', failedChecks.length)
		);
	}
}

interface ToolCheckResult {
	label: string;
	ok: boolean;
	command: string;
	args: string[];
	summary: string;
	details: string[];
	resolvedPath?: string;
}

async function checkTranspiler(config: vscode.WorkspaceConfiguration, tsqxPath: string): Promise<ToolCheckResult> {
	const backend = getTranspilerBackend(config);
	const extraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	if (shouldUseTypescriptTranspiler(backend, extraArgs)) {
		try {
			transpileTsqx('A = (0,0)', parseTranspilerArgs(extraArgs));
			return {
				label: 'tsqx',
				ok: true,
				command: `built-in TypeScript (${backend})`,
				args: [],
				summary: 'Built-in in-process TypeScript transpiler active.',
				details: [],
				resolvedPath: 'built-in',
			};
		} catch (error) {
			return {
				label: 'tsqx',
				ok: false,
				command: `built-in TypeScript (${backend})`,
				args: [],
				summary: error instanceof Error ? error.message : String(error),
				details: [],
				resolvedPath: 'built-in',
			};
		}
	}
	return runToolCheck('tsqx', tsqxPath, ['--version']);
}

async function runToolCheck(label: string, command: string, args: string[]): Promise<ToolCheckResult> {
	const resolvedPath = await resolveExecutablePath(command);
	try {
		const { stdout, stderr } = await execFileAsync(command, args, { timeout: 10_000 });
		const mergedOutput = [stdout, stderr].filter(Boolean).join('\n');
		const summary = firstUsefulLine(mergedOutput) || 'Command executed successfully.';
		return {
			label,
			ok: true,
			command,
			args,
			summary,
			details: formatOutputDetails(mergedOutput),
			resolvedPath,
		};
	} catch (error: any) {
		const mergedOutput = [error.stdout, error.stderr, error.message].filter(Boolean).join('\n');
		return {
			label,
			ok: false,
			command,
			args,
			summary: firstUsefulLine(mergedOutput) || 'Command failed.',
			details: formatOutputDetails(mergedOutput),
			resolvedPath,
		};
	}
}

function logToolCheck(result: ToolCheckResult): void {
	outputChannel.appendLine(`${result.ok ? '[OK]' : '[FAIL]'} ${result.label}`);
	outputChannel.appendLine(`- command: ${result.command} ${result.args.join(' ')}`.trim());
	outputChannel.appendLine(`- resolved path: ${result.resolvedPath || '(not found on PATH)'}`);
	outputChannel.appendLine(`- summary: ${result.summary}`);
	if (result.details.length > 0) {
		outputChannel.appendLine('- details:');
		for (const line of result.details) {
			outputChannel.appendLine(`  ${line}`);
		}
	}
	outputChannel.appendLine('');
}

async function resolveExecutablePath(command: string): Promise<string | undefined> {
	if (path.isAbsolute(command) || command.includes('/') || command.includes('\\')) {
		const resolved = path.resolve(command);
		try {
			await fs.promises.access(resolved, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
			return resolved;
		} catch {
			return undefined;
		}
	}
	try {
		const locator = process.platform === 'win32' ? 'where.exe' : 'which';
		const { stdout } = await execFileAsync(locator, [command], { timeout: 5000 });
		return stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean);
	} catch {
		return undefined;
	}
}

function firstUsefulLine(output: string): string | undefined {
	return output
		.split(/\r?\n/)
		.map(line => line.trim())
		.find(line => line.length > 0);
}

function formatOutputDetails(output: string): string[] {
	return output
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(line => line.length > 0)
		.slice(0, 5);
}

/** Open PDF in a side column (preview only, no compile) */
function openPdfPreview(pdfPath: string) {
	if (!fs.existsSync(pdfPath)) {
		vscode.window.showWarningMessage(vscode.l10n.t('PDF not found: {0}', pdfPath));
		return;
	}
	vscode.commands.executeCommand(
		'vscode.open',
		vscode.Uri.file(pdfPath),
		{ viewColumn: vscode.ViewColumn.Beside, preview: true }
	);
}

function previewSourceHash(source: string): string {
	return crypto.createHash('sha256').update(source).digest('hex');
}

async function isPreviewOutputStale(sourcePath: string, pdfPath: string): Promise<boolean> {
	if (await isOutputStale(sourcePath, pdfPath)) {
		return true;
	}
	const compiledHash = compiledPreviewSourceHashes.get(pdfPath);
	if (compiledHash === undefined) {
		return false;
	}
	const source = await fs.promises.readFile(sourcePath, 'utf8').catch(() => undefined);
	return source === undefined || previewSourceHash(source) !== compiledHash;
}

async function showLivePreview(
	sourcePath: string,
	pdfPath: string,
	reveal: boolean,
	isPreviewCurrent: () => boolean,
	cacheKey?: string
): Promise<void> {
	if (!isPreviewCurrent()) { return; }
	const svgPath = getPreviewSvgPath(sourcePath);
	try {
		const hit = cacheKey && await artifactCache.materializeSvg(cacheKey, svgPath, isPreviewCurrent);
		if (!hit && isPreviewCurrent()) {
			await convertPdf(pdfPath, svgPath, 'svg', {
				...getConversionOptions(sourcePath),
				shouldPublish: isPreviewCurrent,
			});
			if (cacheKey && isPreviewCurrent()) {
				await artifactCache.putSvgFromFile(cacheKey, svgPath).catch(() => undefined);
			}
		}
		if (!isPreviewCurrent()) { return; }
		const pendingInstant = instantPreviewDebounceTimers.get(sourcePath);
		const currentDoc = findOpenSource(sourcePath);
		if (pendingInstant && currentDoc) {
			clearTimeout(pendingInstant);
			refreshInstantPreview(currentDoc);
		}
		if (reveal) {
			previewManager.show(sourcePath, svgPath);
		} else {
			previewManager.refresh(sourcePath, svgPath);
		}
	} catch (error) {
		if (!isPreviewCurrent()) { return; }
		const rawMessage = `Live preview conversion failed: ${formatError(error)}`;
		const message = vscode.l10n.t('Live preview conversion failed: {0}', formatError(error));
		outputChannel.appendLine(`✗ ${rawMessage}`);
		if (previewManager.isOpen(sourcePath)) {
			previewManager.showError(sourcePath, message);
		}
		if (reveal) {
			const showOutputLabel = vscode.l10n.t('Show Output');
			const choice = await vscode.window.showWarningMessage(
				vscode.l10n.t('{0}. Opening the generated PDF instead.', message),
				showOutputLabel
			);
			if (choice === showOutputLabel) {
				outputChannel.show(true);
			}
			openPdfPreview(pdfPath);
		}
	}
}

async function refreshOpenPreview(
	sourcePath: string,
	result: Pick<PreviewCompilationResult, 'pdfPath' | 'isPreviewCurrent' | 'cacheKey'>
): Promise<void> {
	if (previewManager.isOpen(sourcePath)) {
		await showLivePreview(sourcePath, result.pdfPath, false, result.isPreviewCurrent, result.cacheKey);
	}
}

async function exportFigure(format: ExportFormat, uri?: vscode.Uri): Promise<void> {
	const sourcePath = resolveFilePath(uri);
	if (!sourcePath) {
		return;
	}
	let pdfPath = getPdfPath(sourcePath);
	if (await isOutputStale(sourcePath, pdfPath)) {
		const result = await compileFile(sourcePath);
		if (!result?.success) {
			return;
		}
		pdfPath = result.pdfPath;
	}
	const defaultPath = path.join(
		path.dirname(pdfPath),
		`${path.basename(sourcePath, path.extname(sourcePath))}.${format}`
	);
	const destination = await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.file(defaultPath),
		filters: format === 'svg'
			? { [vscode.l10n.t('SVG image')]: ['svg'] }
			: { [vscode.l10n.t('PNG image')]: ['png'] },
		title: vscode.l10n.t('Export TSQX figure as {0}', format.toUpperCase()),
	});
	if (!destination) {
		return;
	}
	const destinationPath = destination.fsPath.toLowerCase().endsWith(`.${format}`)
		? destination.fsPath
		: `${destination.fsPath}.${format}`;
	const destinationUri = vscode.Uri.file(destinationPath);

	try {
		await vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: vscode.l10n.t('Exporting TSQX as {0}', format.toUpperCase()),
		}, () => convertPdf(pdfPath, destinationPath, format, getConversionOptions(sourcePath)));
		const revealFileLabel = vscode.l10n.t('Reveal File');
		const choice = await vscode.window.showInformationMessage(
			vscode.l10n.t('Exported {0}', destinationPath),
			revealFileLabel
		);
		if (choice === revealFileLabel) {
			await vscode.commands.executeCommand('revealFileInOS', destinationUri);
		}
	} catch (error) {
		outputChannel.appendLine(`✗ ${format.toUpperCase()} export failed: ${formatError(error)}`);
		const showOutputLabel = vscode.l10n.t('Show Output');
		const choice = await vscode.window.showErrorMessage(
			vscode.l10n.t('{0} export failed: {1}', format.toUpperCase(), formatError(error)),
			showOutputLabel
		);
		if (choice === showOutputLabel) {
			outputChannel.show(true);
		}
	}
}

function getConversionOptions(sourcePath: string) {
	const config = getConfig(vscode.Uri.file(sourcePath));
	return {
		command: config.get<string>('pdfConverterPath', 'pdftocairo'),
		timeoutMs: config.get<number>('compilationTimeout', 30) * 1000,
		pngDpi: config.get<number>('pngDpi', 900),
	};
}

function getPreviewSvgPath(sourcePath: string): string {
	const hash = crypto.createHash('sha256').update(sourcePath).digest('hex').slice(0, 20);
	return path.join(extensionContext.globalStorageUri.fsPath, 'previews', `${hash}.svg`);
}

function formatError(error: unknown): string {
	if (error && typeof error === 'object') {
		const details = (error as { stderr?: string }).stderr?.trim();
		if (details) {
			return details.split(/\r?\n/).slice(0, 3).join('; ');
		}
	}
	return error instanceof Error ? error.message : String(error);
}

function updateStatusBar(state?: 'compiling' | 'success' | 'error'): void {
	const config = getConfig(vscode.window.activeTextEditor?.document.uri);
	const autoCompile = config.get<boolean>('autoCompileOnSave', true);
	if (statusResetTimer) {
		clearTimeout(statusResetTimer);
		statusResetTimer = undefined;
	}

	switch (state) {
		case 'compiling':
			statusBarItem.text = vscode.l10n.t('$(sync~spin) TSQX Compiling...');
			statusBarItem.command = undefined;
			statusBarItem.backgroundColor = undefined;
			statusBarItem.tooltip = vscode.l10n.t('Compilation in progress');
			break;
		case 'success':
			statusBarItem.text = '$(check) TSQX';
			statusBarItem.backgroundColor = undefined;
			statusBarItem.tooltip = vscode.l10n.t('Last compilation succeeded');
			statusBarItem.command = 'tsqx.toggleAutoCompile';
			statusResetTimer = setTimeout(() => updateStatusBar(), 3000);
			break;
		case 'error':
			statusBarItem.text = '$(error) TSQX';
			statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
			statusBarItem.tooltip = vscode.l10n.t('Last compilation failed. Click for details.');
			statusBarItem.command = 'tsqx.showOutput';
			break;
		default:
			statusBarItem.text = autoCompile ? vscode.l10n.t('$(eye) TSQX Auto') : '$(eye-closed) TSQX';
			try {
				normalizeExtraArgs(config.get('extraTsqxArgs', ['-p']));
			} catch {
				statusBarItem.text += vscode.l10n.t(' (invalid arguments)');
			}
			statusBarItem.backgroundColor = undefined;
			statusBarItem.tooltip = autoCompile
				? vscode.l10n.t('Auto-compile on save: ON (click to toggle)')
				: vscode.l10n.t('Auto-compile on save: OFF (click to toggle)');
			statusBarItem.command = 'tsqx.toggleAutoCompile';
			break;
	}
}

function updateStatusBarVisibility(editor?: vscode.TextEditor): void {
	if (editor && isTsqxFile(editor.document)) {
		updateStatusBar();
		statusBarItem.show();
	} else {
		statusBarItem.hide();
	}
}

function toLiveChecks(checks: readonly ConstraintCheckReport[]): LiveCheckResult[] {
	return checks.map(c => ({
		name: c.check,
		message: c.passed ? c.label : c.message,
		passed: c.passed,
		line: c.line,
		residual: c.residual,
		tolerance: c.tolerance,
		condition: c.condition,
		verificationKind: 'numerical',
		remediationHint: c.remediationHint,
		detail: c.residual !== undefined
			? `err=${c.residual.toExponential(2)} / tol=${c.tolerance.toExponential(0)}`
			: undefined,
	}));
}

function makeDiagnosticRange(line: number, span?: { start: number; end: number }): vscode.Range {
	const index = Math.max(0, line - 1);
	return span
		? new vscode.Range(index, Math.max(0, span.start), index, Math.max(span.start + 1, span.end))
		: new vscode.Range(index, 0, index, Number.MAX_SAFE_INTEGER);
}

function computeInstantPreview(filePath: string, source: string, renderSvg = true): InstantPreviewResult {
	const fileUri = vscode.Uri.file(filePath);
	const config = getConfig(fileUri);
	const themeSetting = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const workspaceRoot = vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath;
	const theme = resolveEffectiveTheme(themeSetting, source, filePath, workspaceRoot, true);
	const args = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	if (!config.get<boolean>('livePreviewOnType', true)) {
		try {
			return renderInstantPreview(source, { theme, ...parseTranspilerArgs(args) });
		} catch (error) {
			return { supported: false, reason: String(error), theme, checks: [], points: {}, elapsedMs: 0 };
		}
	}

	const startedAt = performance.now();
	const extraArgs = buildEffectiveTsqxArgs(args, normalizeScaleSetting(config.get<string>('scale', 'default')));
	const native = evaluateTsqxNative(source, { theme, extraArgs });
	const rendered = renderSvg && native.supported && native.scene ? renderNativeSvg(native.scene, texGlyphCache) : undefined;
	const allChecks = native.checks ?? [];
	const degeneracies: readonly DegeneracyFinding[] = native.degeneracies ?? [];
	const checks = toLiveChecks(allChecks);

	const diagnostics: vscode.Diagnostic[] = [];
	for (const check of allChecks) {
		if (check.passed) {
			continue;
		}
		const baseText = check.residual !== undefined
			? `${check.message} [${check.condition}; err=${check.residual.toExponential(2)} / tol=${check.tolerance.toExponential(0)}]`
			: `${check.message} [${check.condition}]`;
		const message = vscode.l10n.t('{0} (numerical check, not a formal proof)', baseText);
		const diagnostic = new vscode.Diagnostic(
			makeDiagnosticRange(check.line, check.span),
			message,
			vscode.DiagnosticSeverity.Error
		);
		diagnostic.code = DIAGNOSTIC_CODES.EVAL_ASSERTION_FAILED;
		diagnostic.source = 'TSQX Compiler (live check)';
		diagnostics.push(diagnostic);
	}
	for (const finding of degeneracies) {
		const diagnostic = new vscode.Diagnostic(
			makeDiagnosticRange(finding.line ?? 1, finding.span),
			`${finding.message} ${finding.remediationHint}`,
			finding.severity === 'error'
				? vscode.DiagnosticSeverity.Error
				: vscode.DiagnosticSeverity.Warning
		);
		diagnostic.code = finding.code;
		diagnostic.source = 'TSQX Compiler (live check)';
		diagnostics.push(diagnostic);
	}
	const existing = (diagnosticCollection.get(fileUri) ?? []).filter(d => d.source !== 'TSQX Compiler (live check)');
	diagnosticCollection.set(fileUri, [...existing, ...diagnostics]);

	const doc = findOpenSource(filePath);
	if (doc?.isDirty && rendered?.missingLabels.length) {
		const version = doc.version;
		texGlyphCache.prefetch(rendered.missingLabels, rendered.fontSizePt, {
			pdfConverterPath: config.get<string>('pdfConverterPath', 'pdftocairo'),
		}, () => {
			if (!doc.isClosed && doc.isDirty && doc.version === version) {
				scheduleInstantPreview(doc, 0);
			}
		});
	}

	return {
		supported: Boolean(rendered),
		reason: native.reason,
		svg: rendered?.svg,
		checks,
		degeneracies,
		points: native.scene?.points ?? {},
		theme,
		elapsedMs: performance.now() - startedAt,
	};
}

function scheduleInstantPreview(doc: vscode.TextDocument, delayMs?: number): void {
	if (!isTsqxFile(doc)) { return; }
	const filePath = doc.uri.fsPath;
	const config = getConfig(doc.uri);
	if (!config.get<boolean>('instantLivePreview', true)) { return; }
	if (!previewManager.isOpen(filePath) && !config.get<boolean>('livePreviewOnType', true)) { return; }

	const existing = instantPreviewDebounceTimers.get(filePath);
	if (existing) {
		clearTimeout(existing);
	}
	const timer = setTimeout(() => refreshInstantPreview(doc), delayMs ?? config.get<number>('previewDelay', 16));
	instantPreviewDebounceTimers.set(filePath, timer);
}

function refreshInspectorForDocument(doc: vscode.TextDocument): void {
	const filePath = doc.uri.fsPath;
	if (!previewManager.isOpen(filePath)) {
		return;
	}
	const targetId = selectedInspectorTargets.get(filePath);
	if (!targetId) {
		return;
	}
	const fileUri = doc.uri;
	const config = getConfig(fileUri);
	const source = doc.getText();
	const themeSetting = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const workspaceRoot = vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath;
	const theme = resolveEffectiveTheme(themeSetting, source, filePath, workspaceRoot, true);
	let rawExtraArgs: string[];
	try {
		rawExtraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	} catch {
		rawExtraArgs = [];
	}
	const effectiveExtraArgs = buildEffectiveTsqxArgs(
		rawExtraArgs,
		normalizeScaleSetting(config.get<string>('scale', 'default'))
	);
	const inspected = inspectTsqxObject(source, targetId, {
		theme,
		extraArgs: effectiveExtraArgs,
	});
	if (!inspected) {
		selectedInspectorTargets.delete(filePath);
	}
	previewManager.postInspector(filePath, {
		object: inspected ?? null,
		catalog: getSemanticStyleCatalog(theme),
	});
}

function refreshInstantPreview(doc: vscode.TextDocument): void {
	const filePath = doc.uri.fsPath;
	instantPreviewDebounceTimers.delete(filePath);
	const currentDoc = findOpenSource(filePath) ?? doc;
	if (currentDoc.isClosed || !getConfig(currentDoc.uri).get<boolean>('instantLivePreview', true)) { return; }
	const isOpen = previewManager.isOpen(filePath);
	if (!isOpen && !getConfig(currentDoc.uri).get<boolean>('livePreviewOnType', true)) { return; }
	const preview = computeInstantPreview(filePath, currentDoc.getText(), isOpen);
	if (isOpen) {
		previewManager.refreshInstant(filePath, preview, currentDoc.version);
		refreshInspectorForDocument(currentDoc);
	}
}

export function deactivate() {
	for (const timer of compileDebounceTimers.values()) {
		clearTimeout(timer);
	}
	compileDebounceTimers.clear();
	for (const timer of lintDebounceTimers.values()) {
		clearTimeout(timer);
	}
	lintDebounceTimers.clear();
	for (const timer of instantPreviewDebounceTimers.values()) {
		clearTimeout(timer);
	}
	instantPreviewDebounceTimers.clear();
	activeFreePointDrags.clear();
	selectedInspectorTargets.clear();
	if (statusResetTimer) {
		clearTimeout(statusResetTimer);
	}
	warmAsyWorker?.dispose();
	texGlyphCache?.dispose();
}
