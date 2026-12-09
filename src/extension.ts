import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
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
} from './compiler';
import { parseTranspilerArgs, transpileTsqx } from './transpiler';
import { createDiagnosticEntries, createSourceLintDiagnostics } from './diagnostics';
import { CompileCoordinator } from './compileCoordinator';
import { resolveOutputDirectory } from './outputDirectory';
import { TsqxSidebarProvider } from './sidebarProvider';
import { registerSnippetView } from './snippetView';
import { registerLanguageFeatures } from './languageFeatures';
import { openFigureTemplate } from './templates';
import { convertPdf, ExportFormat } from './pdfConverter';
import { PreviewManager } from './previewManager';
import { ArtifactCache, computeArtifactCacheKey } from './artifactCache';
import { BatchCompileJob, compileBatchWithAsyPool, WarmAsyWorker } from './asyWorkerPool';
import { evaluateTsqxNative, renderNativeSvg } from './nativeEngine';
import { TexGlyphCache } from './texGlyphCache';
import {
	DEFAULT_LDGEO_PATH,
	invalidateThemeCache,
	normalizeScaleSetting,
	normalizeThemeSetting,
	readLdgeoCached,
	resolveEffectiveTheme,
	TsqxThemeSetting,
} from './themes';

const execFileAsync = promisify(execFile);

let diagnosticCollection: vscode.DiagnosticCollection;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
const compileDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lintDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const livePreviewTimers = new Map<string, ReturnType<typeof setTimeout>>();
const nativePreviewActive = new Set<string>();
const compileCoordinator = new CompileCoordinator<CompilationResult | undefined>();
const activeCompiles = new Set<string>();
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
	const value = config.get<string>('transpilerBackend', 'auto');
	return value === 'python' || value === 'typescript' ? value : 'auto';
}

function getPdfEngine(config: vscode.WorkspaceConfiguration): PdfEngineSetting {
	return config.get<string>('pdfEngine', 'asymptote') === 'fast' ? 'fast' : 'asymptote';
}

function getWarmWorker(uri?: vscode.Uri): WarmAsyWorker {
	const config = getConfig(uri);
	const asyPath = config.get<string>('asyPath', 'asy');
	const customLdgeo = config.get<string>('customLdgeoPath', '').trim();
	const ldgeoPath = customLdgeo || DEFAULT_LDGEO_PATH;
	warmAsyWorker.updateConfig({ asyPath, ldgeoPath });
	return warmAsyWorker;
}

export function activate(context: vscode.ExtensionContext) {
	extensionContext = context;
	// Output channel for detailed logs
	outputChannel = vscode.window.createOutputChannel('TSQX Compiler');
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
				await refreshOpenPreview(filePath, result.pdfPath, result.cacheKey);
			}
		})
	);

	// Preview: instant Tier 1 vector preview beside editor, with formal PDF compiled in background if stale
	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.preview', async (uri?: vscode.Uri) => {
			const filePath = resolveFilePath(uri);
			if (!filePath) { return; }
			const openDoc = vscode.workspace.textDocuments.find(d => d.uri.fsPath === filePath);
			const sourceText = openDoc
				? openDoc.getText()
				: await fs.promises.readFile(filePath, 'utf8').catch(() => undefined);
			if (sourceText !== undefined && tryRenderNativePreview(filePath, sourceText, true)) {
				const pdfPath = getPdfPath(filePath);
				if (await isOutputStale(filePath, pdfPath)) {
					void compileFile(filePath, false, false);
				}
				return;
			}
			const pdfPath = getPdfPath(filePath);
			if (await isOutputStale(filePath, pdfPath)) {
				// Missing or stale PDF — compile first
				const result = await compileFile(filePath);
				if (!result || !result.success) { return; }
				await showLivePreview(filePath, result.pdfPath, true, result.cacheKey);
				return;
			}
			await showLivePreview(filePath, pdfPath, true);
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
					workspaceRoot: vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath,
					useThemeCache: true,
				});
				if (!result.success || !fs.existsSync(result.asyPath)) {
					vscode.window.showErrorMessage(`Failed to generate ASY: ${result.errors[0] || 'unknown error'}`);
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
				`TSQX auto-compile on save: ${!current ? 'enabled' : 'disabled'}`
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
				vscode.window.showInformationMessage('File language set to TSQX');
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
	const scheduleLiveNativeUpdate = (doc: vscode.TextDocument) => {
		if (!isTsqxFile(doc)) { return; }
		if (!getConfig(doc.uri).get<boolean>('livePreviewOnType', true)) { return; }
		const filePath = doc.uri.fsPath;
		const prev = livePreviewTimers.get(filePath);
		if (prev) {
			clearTimeout(prev);
		}
		livePreviewTimers.set(filePath, setTimeout(() => {
			livePreviewTimers.delete(filePath);
			if (doc.isClosed) { return; }
			tryRenderNativePreview(filePath, doc.getText(), false);
		}, 16));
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
		}, 120));
	};
	context.subscriptions.push(
		vscode.workspace.onDidOpenTextDocument(doc => {
			refreshSourceLint(doc);
			if (isTsqxFile(doc) && getConfig(doc.uri).get<boolean>('livePreviewOnType', true)) {
				tryRenderNativePreview(doc.uri.fsPath, doc.getText(), false);
			}
		}),
		vscode.workspace.onDidChangeTextDocument(event => {
			scheduleSourceLint(event.document);
			scheduleLiveNativeUpdate(event.document);
		}),
		vscode.workspace.onDidCloseTextDocument(doc => {
			const key = doc.uri.toString();
			const prev = lintDebounceTimers.get(key);
			if (prev) {
				clearTimeout(prev);
				lintDebounceTimers.delete(key);
			}
			const livePrev = livePreviewTimers.get(doc.uri.fsPath);
			if (livePrev) {
				clearTimeout(livePrev);
				livePreviewTimers.delete(doc.uri.fsPath);
			}
			nativePreviewActive.delete(doc.uri.fsPath);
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
			// Refresh live preview instantaneously (~1ms) when supported by Tier 1
			if (previewManager.isOpen(filePath)) {
				tryRenderNativePreview(filePath, doc.getText(), false);
			}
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
					if (!nativePreviewActive.has(filePath)) {
						await refreshOpenPreview(filePath, result.pdfPath, result.cacheKey);
					} else {
						previewManager.clearError(filePath);
					}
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
			if (e.affectsConfiguration('tsqx')) {
				invalidateThemeCache();
				updateStatusBar();
				settingsView.refresh();
				const editor = vscode.window.activeTextEditor;
				if (editor && isTsqxFile(editor.document) && previewManager.isOpen(editor.document.uri.fsPath)) {
					tryRenderNativePreview(editor.document.uri.fsPath, editor.document.getText(), false);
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
		vscode.window.showWarningMessage('No file is open');
		return undefined;
	}
	const filePath = editor.document.uri.fsPath;
	if (path.extname(filePath).toLowerCase() !== '.tsqx' && editor.document.languageId !== 'tsqx') {
		vscode.window.showWarningMessage(
			'Current file is not a TSQX file. Use "TSQX: Set Current File as TSQX" to mark it.'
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
async function compileFile(filePath: string, rerunIfBusy = false, notifyUser = true) {
	return compileCoordinator.run(
		filePath,
		() => performCompile(filePath, notifyUser),
		rerunIfBusy
	);
}

async function performCompile(filePath: string, notifyUser: boolean): Promise<CompilationResult | undefined> {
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
			workspaceRoot,
			useThemeCache: true,
			artifactCache,
			warmWorker: getWarmWorker(fileUri),
			pdfEngine: getPdfEngine(config),
		});

		const diagnosticEntries = createDiagnosticEntries(filePath, result, sourceText);
		for (const [targetPath, diagnostics] of diagnosticEntries) {
			diagnosticCollection.set(vscode.Uri.file(targetPath), diagnostics);
		}

		if (result.success) {
			finalState = 'success';
			const themeTag = result.theme && result.theme !== 'none' ? ` [theme: ${result.theme}]` : '';
			const engineTag = result.engine ? ` [${result.engine}]` : '';
			outputChannel.appendLine(`✓ Compiled successfully in ${result.durationMs}ms${themeTag}${engineTag} → ${result.pdfPath}`);
		} else {
			updateStatusBar('error');
			// Keep the last successful diagram visible, but mark it as stale.
			previewManager.showError(
				filePath,
				'Compilation failed — showing the previous successful preview. Check Problems or Compiler Output.'
			);
			outputChannel.appendLine(`✗ Compilation failed`);
			for (const err of result.errors) {
				outputChannel.appendLine(`  Error: ${err}`);
			}
			if (notifyUser) {
				vscode.window.showErrorMessage(
					`TSQX compilation failed: ${result.errors[0] || 'unknown error'}`,
					'Show Output'
				).then(choice => {
					if (choice === 'Show Output') {
						outputChannel.show();
					}
				});
			}
		}

		for (const warn of result.warnings) {
			outputChannel.appendLine(`  Warning: ${warn}`);
		}

		return result;
	} catch (e: any) {
		previewManager.showError(
			filePath,
			'Compilation failed — showing the previous successful preview. Check Compiler Output.'
		);
		outputChannel.appendLine(`✗ Unexpected error: ${e.message}`);
		if (notifyUser) {
			vscode.window.showErrorMessage(`TSQX error: ${e.message}`);
		}
		return undefined;
	} finally {
		activeCompiles.delete(filePath);
		updateStatusBar(activeCompiles.size > 0 ? 'compiling' : finalState);
	}
}

async function compileWorkspace(): Promise<void> {
	if (!vscode.workspace.workspaceFolders) {
		vscode.window.showWarningMessage('Open a folder or workspace before compiling all TSQX files.');
		return;
	}
	const files = await vscode.workspace.findFiles(
		'**/*.tsqx',
		'**/{.git,node_modules}/**'
	);
	if (files.length === 0) {
		vscode.window.showInformationMessage('No TSQX files were found in this workspace.');
		return;
	}

	const startedAt = Date.now();
	let succeeded = 0;
	let cachedCount = 0;
	let failed = 0;
	let cancelled = false;

	await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: 'Compiling TSQX workspace',
		cancellable: true,
	}, async (progress, token) => {
		interface PreparedEntry {
			file: vscode.Uri;
			filePath: string;
			pdfPath: string;
			asyPath: string;
			asySource: string;
			theme: ReturnType<typeof normalizeThemeSetting> extends infer _ ? import('./themes').TsqxThemePreset : never;
			cacheKey: string;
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
				cancelled = true;
				break;
			}
			const filePath = file.fsPath;
			const config = getConfig(file);
			const outputDirectory = getConfiguredOutputDirectory(filePath);
			const { asyPath, pdfPath } = getOutputPaths(filePath, outputDirectory);
			const fileLdgeoPath = config.get<string>('customLdgeoPath', '').trim() || DEFAULT_LDGEO_PATH;
			const transpiled = await transpileTsqxFile(filePath, {
				timeout: config.get<number>('compilationTimeout', 30),
				tsqxPath: config.get<string>('tsqxPath', 'tsqx'),
				transpilerBackend: getTranspilerBackend(config),
				extraArgs: normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p'])),
				outputDirectory,
				theme: normalizeThemeSetting(config.get<string>('theme', 'auto')),
				scale: normalizeScaleSetting(config.get<string>('scale', 'default')),
				ldgeoPath: fileLdgeoPath,
				workspaceRoot: vscode.workspace.getWorkspaceFolder(file)?.uri.fsPath,
				useThemeCache: true,
			});

			if (!transpiled.success || !transpiled.asySource || transpiled.needsSourceDirectory) {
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
			});

			if (await artifactCache.materializePdf(cacheKey, pdfPath)) {
				succeeded += 1;
				cachedCount += 1;
				diagnosticCollection.delete(vscode.Uri.file(asyPath));
				await refreshOpenPreview(filePath, pdfPath, cacheKey);
				progress.report({
					message: `${vscode.workspace.asRelativePath(file)} (cached)`,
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
				});
			} else {
				fallbackFiles.push(file);
			}
		}

		// Phase B: Parallel multi-core batched Asymptote compilation for uncached entries
		if (!cancelled && uncachedEntries.length > 0) {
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
				await refreshOpenPreview(entry.filePath, entry.pdfPath, entry.cacheKey);
			}

			for (const id of failedIds) {
				const entry = entryById.get(id);
				if (entry) {
					fallbackFiles.push(entry.file);
				}
			}
		}

		// Phase C: Isolated per-file fallback for failed slices or custom-configured files
		for (const file of fallbackFiles) {
			if (token.isCancellationRequested) {
				cancelled = true;
				break;
			}
			progress.report({
				message: vscode.workspace.asRelativePath(file),
				increment: 100 / files.length,
			});
			const result = await compileFile(file.fsPath, false, false);
			if (result?.success) {
				succeeded += 1;
				await refreshOpenPreview(file.fsPath, result.pdfPath, result.cacheKey);
			} else {
				failed += 1;
			}
		}
	});

	const elapsedMs = Date.now() - startedAt;
	const cacheNote = cachedCount > 0 ? ` (${cachedCount} cached)` : '';
	const summary = `${succeeded} succeeded${cacheNote}, ${failed} failed${cancelled ? ', cancelled' : ''} in ${elapsedMs}ms.`;
	outputChannel.appendLine(`Workspace compilation: ${summary}`);
	if (failed > 0) {
		const choice = await vscode.window.showWarningMessage(`TSQX workspace compilation finished: ${summary}`, 'Show Output');
		if (choice === 'Show Output') {
			outputChannel.show(true);
		}
	} else {
		vscode.window.showInformationMessage(`TSQX workspace compilation finished: ${summary}`);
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
		vscode.window.showInformationMessage('No generated TSQX artifacts were found for this file.');
		return;
	}
	const relativeNames = existing.map(file => vscode.workspace.asRelativePath(file)).join(', ');
	const confirmation = await vscode.window.showWarningMessage(
		`Delete generated artifacts: ${relativeNames}?`,
		{ modal: true },
		'Delete'
	);
	if (confirmation !== 'Delete') {
		return;
	}
	await Promise.all(existing.map(file => fs.promises.rm(file, { force: true })));
	diagnosticCollection.delete(vscode.Uri.file(asyPath));
	previewManager.close(filePath);
	await fs.promises.rm(getPreviewSvgPath(filePath), { force: true });
	vscode.window.showInformationMessage(`Deleted ${existing.length} generated TSQX artifact(s).`);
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
		title: 'Checking TSQX toolchain',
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
		const choice = await vscode.window.showWarningMessage(
			'TSQX setup found a problem with the selected transpiler or Asymptote. See "TSQX Compiler" output for details.',
			'Open Settings',
			'Installation Guide'
		);
		if (choice === 'Open Settings') {
			await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:LYDT.tsqx-compiler');
		} else if (choice === 'Installation Guide') {
			await vscode.env.openExternal(vscode.Uri.parse('https://github.com/YZDame/tsqx-compiler#requirements'));
		}
		return;
	}

	const outputChoice = await vscode.window.showQuickPick([
		{
			label: 'Beside each source file',
			description: 'Keep generated ASY and PDF files next to their TSQX source',
			value: '',
		},
		{
			label: 'Workspace .tsqx-build folder',
			description: 'Keep generated files together while preserving source subfolders',
			value: '.tsqx-build',
		},
		{
			label: 'Configure a custom directory',
			description: 'Open extension settings',
			value: 'custom',
		},
	], {
		title: 'Choose where TSQX should write generated files',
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
		{ label: 'Enable auto-compile on save', value: true },
		{ label: 'Compile manually', value: false },
	], { title: 'Choose the default compilation behavior' });
	if (!autoCompileChoice) {
		return;
	}
	await config.update('autoCompileOnSave', autoCompileChoice.value, target);
	await context.globalState.update('setupCompleted', true);
	const setupMessage = converterCheck.ok
		? 'TSQX setup completed. Compilation, live preview, and export checks passed.'
		: 'TSQX setup completed. Compilation works; install or configure pdftocairo for live preview and export.';
	const setupChoice = await vscode.window.showInformationMessage(setupMessage, 'Show Details');
	if (setupChoice === 'Show Details') {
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
	if (context.globalState.get<boolean>('setupCompleted', false)) {
		return;
	}
	if (context.globalState.get<boolean>('setupPromptShown', false)) {
		return;
	}
	await context.globalState.update('setupPromptShown', true);
	const choice = await vscode.window.showInformationMessage(
		'Set up the TSQX compiler toolchain and output location?',
		'Run Setup',
		'Later'
	);
	if (choice === 'Run Setup') {
		await runSetupWizard(context);
	}
}

async function selectDiagramTheme(settingsView: TsqxSidebarProvider): Promise<void> {
	const uri = vscode.window.activeTextEditor?.document.uri;
	const config = getConfig(uri);
	const current = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const choices: Array<vscode.QuickPickItem & { value: TsqxThemeSetting }> = [
		{ label: 'auto', description: 'Detect .tsqxrc.json / project.yaml, or classic when semantic tokens appear', value: 'auto' },
		{ label: 'classic', description: 'Default olympiad handout theme (charcoal, academic blue, crimson)', value: 'classic' },
		{ label: 'print', description: 'Monochrome high-contrast exam theme (solid light grays, distinct dash styles)', value: 'print' },
		{ label: 'flexoki', description: 'Warm ink-on-paper low-glare palette', value: 'flexoki' },
		{ label: 'colormath', description: 'ColorMath LaTeX class palette (BNUBlue, Orange, SYUSGreen, THUPurple)', value: 'colormath' },
		{ label: 'slides', description: 'Bold 16:9 classroom projection palette (+40% stroke & 11pt labels)', value: 'slides' },
		{ label: 'none', description: 'Disable ldgeo.asy auto-import (vanilla upstream tsqx)', value: 'none' },
	];
	const picked = await vscode.window.showQuickPick(choices, {
		title: `Select TSQX Diagram Theme (current: ${current})`,
	});
	if (!picked) {
		return;
	}
	const target = vscode.workspace.workspaceFolders
		? vscode.ConfigurationTarget.Workspace
		: vscode.ConfigurationTarget.Global;
	await config.update('theme', picked.value, target);
	settingsView.refresh();
	vscode.window.showInformationMessage(`TSQX diagram theme set to "${picked.value}".`);

	const editor = vscode.window.activeTextEditor;
	if (editor && isTsqxFile(editor.document)) {
		const filePath = editor.document.uri.fsPath;
		const result = await compileFile(filePath);
		if (result?.success) {
			await refreshOpenPreview(filePath, result.pdfPath);
		}
	}
}

async function exportStandaloneAsy(uri?: vscode.Uri): Promise<void> {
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
	const destination = await vscode.window.showSaveDialog({
		defaultUri: vscode.Uri.file(defaultTarget),
		filters: { 'Asymptote source': ['asy'] },
		title: 'Export standalone Asymptote file (with theme inlined)',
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
		workspaceRoot,
		standalone: true,
		writeToDisk: false,
		useThemeCache: true,
	});
	if (!result.success || !result.asySource) {
		vscode.window.showErrorMessage(`Standalone ASY export failed: ${result.errors[0] || 'unknown error'}`);
		return;
	}
	await fs.promises.writeFile(destination.fsPath, result.asySource, 'utf8');
	const doc = await vscode.workspace.openTextDocument(destination);
	await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
	vscode.window.showInformationMessage(`Exported standalone ASY (theme: ${result.theme ?? 'none'}) → ${destination.fsPath}`);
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
	const workspaceFolders = vscode.workspace.workspaceFolders?.map(folder => folder.uri.fsPath) ?? [];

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
	outputChannel.appendLine(`- ldgeo.asy: ${ldgeoPath} (${fs.existsSync(ldgeoPath) ? 'found' : 'missing'})`);
	outputChannel.appendLine(`- compilationTimeout: ${timeout}s`);
	outputChannel.appendLine(`- autoCompileOnSave: ${autoCompileOnSave}`);
	outputChannel.appendLine(`- autoCompileDelay: ${autoCompileDelay}ms`);
	outputChannel.appendLine(`- outputDirectory: ${outputDirectory || '(beside source file)'}`);
	outputChannel.appendLine(`- workspaceFolders: ${workspaceFolders.length > 0 ? workspaceFolders.join(', ') : '(none)'}`);
	outputChannel.appendLine('');

	const [tsqxCheck, asyCheck, converterCheck] = await Promise.all([
		checkTranspiler(config, tsqxPath),
		runToolCheck('asy', asyPath, ['--version']),
		runToolCheck('pdftocairo', pdfConverterPath, ['-v']),
	]);

	logToolCheck(tsqxCheck);
	logToolCheck(asyCheck);
	logToolCheck(converterCheck);

	outputChannel.show(true);

	const failedChecks = [tsqxCheck, asyCheck, converterCheck].filter(check => !check.ok);
	if (failedChecks.length === 0) {
		vscode.window.showInformationMessage('TSQX toolchain diagnosis passed. See "TSQX Compiler" output for details.');
	} else {
		vscode.window.showWarningMessage(
			`TSQX toolchain diagnosis found ${failedChecks.length} problem(s). See "TSQX Compiler" output for details.`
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
	return runToolCheck('tsqx', tsqxPath, ['--help']);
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
		vscode.window.showWarningMessage(`PDF not found: ${pdfPath}`);
		return;
	}
	vscode.commands.executeCommand(
		'vscode.open',
		vscode.Uri.file(pdfPath),
		{ viewColumn: vscode.ViewColumn.Beside, preview: true }
	);
}

function tryRenderNativePreview(sourcePath: string, sourceText: string, reveal: boolean): boolean {
	const fileUri = vscode.Uri.file(sourcePath);
	const config = getConfig(fileUri);
	const extraArgs = buildEffectiveTsqxArgs(
		normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p'])),
		normalizeScaleSetting(config.get<string>('scale', 'default'))
	);
	const theme = resolveEffectiveTheme(
		normalizeThemeSetting(config.get<string>('theme', 'auto')),
		sourceText,
		sourcePath,
		vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath,
		true
	);

	const t0 = performance.now();
	const evalResult = evaluateTsqxNative(sourceText, { theme, extraArgs });

	// Update live geometric assertion diagnostics (`check_perp`, `check_cyclic`, etc.) immediately.
	const existing = (diagnosticCollection.get(fileUri) ?? []).filter(
		d => d.source !== 'TSQX Compiler (live check)'
	);
	const liveDiagnostics: vscode.Diagnostic[] = evalResult.assertions.map(failure => {
		const lineIdx = Math.max(0, failure.line - 1);
		const diag = new vscode.Diagnostic(
			new vscode.Range(lineIdx, 0, lineIdx, Number.MAX_SAFE_INTEGER),
			failure.message,
			vscode.DiagnosticSeverity.Error
		);
		diag.source = 'TSQX Compiler (live check)';
		return diag;
	});
	diagnosticCollection.set(fileUri, [...existing, ...liveDiagnostics]);

	if (!evalResult.supported || !evalResult.scene) {
		nativePreviewActive.delete(sourcePath);
		return false;
	}

	const isOpen = previewManager.isOpen(sourcePath);
	if (!reveal && !isOpen) {
		return true;
	}

	const svgOutput = renderNativeSvg(evalResult.scene, texGlyphCache);
	const elapsed = performance.now() - t0;
	const badge = `Live · ${elapsed < 1 ? elapsed.toFixed(2) : elapsed.toFixed(1)}ms`;

	nativePreviewActive.add(sourcePath);
	if (reveal) {
		previewManager.showInlineSvg(sourcePath, svgOutput.svg, badge);
	} else {
		previewManager.refreshInlineSvg(sourcePath, svgOutput.svg, badge);
	}

	if (evalResult.assertions.length > 0) {
		previewManager.showError(sourcePath, `Geometric assertion failed: ${evalResult.assertions[0].message}`);
	}

	if (svgOutput.missingLabels.length > 0) {
		texGlyphCache.prefetch(
			svgOutput.missingLabels,
			svgOutput.fontSizePt,
			{ pdfConverterPath: config.get<string>('pdfConverterPath', 'pdftocairo') },
			() => {
				if (!previewManager.isOpen(sourcePath)) { return; }
				const doc = vscode.workspace.textDocuments.find(d => d.uri.fsPath === sourcePath);
				const latest = doc ? doc.getText() : sourceText;
				tryRenderNativePreview(sourcePath, latest, false);
			}
		);
	}
	return true;
}

async function showLivePreview(
	sourcePath: string,
	pdfPath: string,
	reveal: boolean,
	cacheKey?: string
): Promise<void> {
	nativePreviewActive.delete(sourcePath);
	const svgPath = getPreviewSvgPath(sourcePath);
	try {
		const hit = cacheKey ? await artifactCache.materializeSvg(cacheKey, svgPath) : false;
		if (!hit) {
			await convertPdf(pdfPath, svgPath, 'svg', getConversionOptions(sourcePath));
			if (cacheKey) {
				await artifactCache.putSvgFromFile(cacheKey, svgPath).catch(() => undefined);
			}
		}
		if (reveal) {
			previewManager.show(sourcePath, svgPath, 'Asymptote');
		} else {
			previewManager.refresh(sourcePath, svgPath, 'Asymptote');
		}
	} catch (error) {
		const message = `Live preview conversion failed: ${formatError(error)}`;
		outputChannel.appendLine(`✗ ${message}`);
		if (previewManager.isOpen(sourcePath)) {
			previewManager.showError(sourcePath, message);
		}
		if (reveal) {
			const choice = await vscode.window.showWarningMessage(
				`${message}. Opening the generated PDF instead.`,
				'Show Output'
			);
			if (choice === 'Show Output') {
				outputChannel.show(true);
			}
			openPdfPreview(pdfPath);
		}
	}
}

async function refreshOpenPreview(sourcePath: string, pdfPath: string, cacheKey?: string): Promise<void> {
	if (previewManager.isOpen(sourcePath)) {
		await showLivePreview(sourcePath, pdfPath, false, cacheKey);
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
			? { 'SVG image': ['svg'] }
			: { 'PNG image': ['png'] },
		title: `Export TSQX figure as ${format.toUpperCase()}`,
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
			title: `Exporting TSQX as ${format.toUpperCase()}`,
		}, () => convertPdf(pdfPath, destinationPath, format, getConversionOptions(sourcePath)));
		const choice = await vscode.window.showInformationMessage(
			`Exported ${destinationPath}`,
			'Reveal File'
		);
		if (choice === 'Reveal File') {
			await vscode.commands.executeCommand('revealFileInOS', destinationUri);
		}
	} catch (error) {
		outputChannel.appendLine(`✗ ${format.toUpperCase()} export failed: ${formatError(error)}`);
		const choice = await vscode.window.showErrorMessage(
			`${format.toUpperCase()} export failed: ${formatError(error)}`,
			'Show Output'
		);
		if (choice === 'Show Output') {
			outputChannel.show(true);
		}
	}
}

function getConversionOptions(sourcePath: string) {
	const config = getConfig(vscode.Uri.file(sourcePath));
	return {
		command: config.get<string>('pdfConverterPath', 'pdftocairo'),
		timeoutMs: config.get<number>('compilationTimeout', 30) * 1000,
		pngDpi: config.get<number>('pngDpi', 144),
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
	const autoCompile = getConfig(vscode.window.activeTextEditor?.document.uri)
		.get<boolean>('autoCompileOnSave', true);
	if (statusResetTimer) {
		clearTimeout(statusResetTimer);
		statusResetTimer = undefined;
	}

	switch (state) {
		case 'compiling':
			statusBarItem.text = '$(sync~spin) TSQX Compiling...';
			statusBarItem.command = undefined;
			statusBarItem.backgroundColor = undefined;
			statusBarItem.tooltip = 'Compilation in progress';
			break;
		case 'success':
			statusBarItem.text = '$(check) TSQX';
			statusBarItem.backgroundColor = undefined;
			statusBarItem.tooltip = 'Last compilation succeeded';
			statusBarItem.command = 'tsqx.toggleAutoCompile';
			statusResetTimer = setTimeout(() => updateStatusBar(), 3000);
			break;
		case 'error':
			statusBarItem.text = '$(error) TSQX';
			statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
			statusBarItem.tooltip = 'Last compilation failed. Click for details.';
			statusBarItem.command = 'tsqx.showOutput';
			break;
		default:
			statusBarItem.text = autoCompile ? '$(eye) TSQX Auto' : '$(eye-closed) TSQX';
			statusBarItem.backgroundColor = undefined;
			statusBarItem.tooltip = autoCompile
				? 'Auto-compile on save: ON (click to toggle)'
				: 'Auto-compile on save: OFF (click to toggle)';
			statusBarItem.command = 'tsqx.toggleAutoCompile';
			break;
	}
}

function updateStatusBarVisibility(editor?: vscode.TextEditor): void {
	if (editor && isTsqxFile(editor.document)) {
		statusBarItem.show();
	} else {
		statusBarItem.hide();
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
	for (const timer of livePreviewTimers.values()) {
		clearTimeout(timer);
	}
	livePreviewTimers.clear();
	nativePreviewActive.clear();
	if (statusResetTimer) {
		clearTimeout(statusResetTimer);
	}
	warmAsyWorker?.dispose();
	texGlyphCache?.dispose();
}
