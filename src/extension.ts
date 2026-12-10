import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
	CompilationResult,
	compileTsqx,
	getOutputPaths,
	isOutputStale,
	normalizeExtraArgs,
	runWithConcurrency,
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
import { InstantPreviewResult, renderInstantPreview } from './livePreviewEngine';
import {
	DEFAULT_LDGEO_PATH,
	normalizeScaleSetting,
	normalizeThemeSetting,
	resolveEffectiveTheme,
	TsqxThemeSetting,
} from './themes';

const execFileAsync = promisify(execFile);

let diagnosticCollection: vscode.DiagnosticCollection;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
const compileDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const instantPreviewDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
type PreviewCompilationResult = CompilationResult & { isPreviewCurrent: () => boolean };
const compileCoordinator = new CompileCoordinator<PreviewCompilationResult | undefined>();
const activeCompiles = new Set<string>();
const compiledPreviewSourceHashes = new Map<string, string>();
let statusResetTimer: ReturnType<typeof setTimeout> | undefined;
let previewManager: PreviewManager;
let extensionContext: vscode.ExtensionContext;

function isTsqxFile(doc: vscode.TextDocument): boolean {
	return doc.languageId === 'tsqx' || doc.uri.fsPath.endsWith('.tsqx');
}

function getConfig(uri?: vscode.Uri) {
	return vscode.workspace.getConfiguration('tsqx', uri);
}

function getAutoCompileDelay(uri?: vscode.Uri): number {
	return Math.max(0, getConfig(uri).get<number>('autoCompileDelay', 1000));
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
	context.subscriptions.push(previewManager);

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

	// Preview: open instant SVG preview beside editor immediately when supported,
	// then upgrade to exact Asymptote SVG in background (or compile synchronously on fallback)
	context.subscriptions.push(
		vscode.commands.registerCommand('tsqx.preview', async (uri?: vscode.Uri) => {
			const filePath = resolveFilePath(uri);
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
						previewManager.showInstant(filePath, preview, path.dirname(getPreviewSvgPath(filePath)));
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
					await showLivePreview(filePath, result.pdfPath, true, result.isPreviewCurrent);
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
				const result = await compileFile(filePath);
				if (!result || !fs.existsSync(asyPath)) { return; }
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

	// --- Live static lint for parser traps ---
	const refreshSourceLint = (doc: vscode.TextDocument) => {
		if (!isTsqxFile(doc)) { return; }
		const existing = (diagnosticCollection.get(doc.uri) ?? []).filter(
			d => d.source !== 'TSQX Compiler (lint)'
		);
		diagnosticCollection.set(doc.uri, [...createSourceLintDiagnostics(doc.getText()), ...existing]);
	};
	context.subscriptions.push(
		vscode.workspace.onDidOpenTextDocument(refreshSourceLint),
		vscode.workspace.onDidChangeTextDocument((event) => {
			refreshSourceLint(event.document);
			if (event.contentChanges.length > 0 && isTsqxFile(event.document)) {
				previewManager.invalidateExact(event.document.uri.fsPath);
			}
			scheduleInstantPreview(event.document);
		})
	);
	for (const doc of vscode.workspace.textDocuments) {
		refreshSourceLint(doc);
	}

	// --- Auto-compile on save ---
	context.subscriptions.push(
		vscode.workspace.onDidSaveTextDocument(async (doc) => {
			if (!isTsqxFile(doc)) { return; }
			if (!getConfig(doc.uri).get<boolean>('autoCompileOnSave', true)) { return; }
			const autoCompileDelay = getAutoCompileDelay(doc.uri);

			const filePath = doc.uri.fsPath;
			const existingTimer = compileDebounceTimers.get(filePath);
			if (existingTimer) {
				clearTimeout(existingTimer);
			}
			const timer = setTimeout(async () => {
				compileDebounceTimers.delete(filePath);
				const result = await compileFile(filePath, true);
				if (result && result.success) {
					await refreshOpenPreview(filePath, result);
				}
			}, autoCompileDelay);
			compileDebounceTimers.set(filePath, timer);
		})
	);

	// --- Configuration changes ---
	context.subscriptions.push(
		vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('tsqx')) {
				updateStatusBar();
				settingsView.refresh();
				for (const doc of vscode.workspace.textDocuments) {
					if (isTsqxFile(doc) && previewManager.isOpen(doc.uri.fsPath)) {
						scheduleInstantPreview(doc, 0);
					}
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

const WORKSPACE_HASH_CACHE_KEY = 'tsqx.workspaceHashCache';

async function computeFileCompileFingerprint(filePath: string): Promise<string | undefined> {
	const fileUri = vscode.Uri.file(filePath);
	const config = getConfig(fileUri);
	const sourceText = await fs.promises.readFile(filePath, 'utf8').catch(() => undefined);
	if (sourceText === undefined) {
		return undefined;
	}
	const backend = config.get<'python' | 'typescript'>('transpilerBackend', 'typescript');
	const extraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	const outputDirectory = getConfiguredOutputDirectory(filePath);
	const theme = resolveEffectiveTheme(
		normalizeThemeSetting(config.get<string>('theme', 'auto')),
		sourceText,
		filePath,
		vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath
	);
	const scale = normalizeScaleSetting(config.get<string>('scale', 'default'));
	const customLdgeo = config.get<string>('customLdgeoPath', '').trim();
	const ldgeoPath = customLdgeo || DEFAULT_LDGEO_PATH;
	const ldgeo = theme === 'none' ? undefined : await fs.promises.readFile(ldgeoPath).catch(() => undefined);
	if (theme !== 'none' && !ldgeo) {
		return undefined;
	}
	const hasher = crypto.createHash('sha256');
	hasher.update(JSON.stringify({
		sourceText,
		backend,
		extraArgs,
		outputDirectory,
		theme,
		scale,
		ldgeoPath,
	}));
	if (ldgeo) {
		hasher.update(ldgeo);
	}
	return hasher.digest('hex');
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
			transpilerBackend: config.get<'python' | 'typescript'>('transpilerBackend', 'typescript'),
			asyPath,
			extraArgs,
			outputDirectory,
			theme,
			scale,
			ldgeoPath,
			workspaceRoot,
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
			outputChannel.appendLine(`✓ Compiled successfully in ${result.durationMs}ms${themeTag} → ${result.pdfPath}`);
		} else {
			updateStatusBar('error');
			// Keep the last successful diagram visible, but mark it as stale.
			if (isPreviewCurrent()) {
				previewManager.showError(
					filePath,
					'Compilation failed — showing the previous successful preview. Check Problems or Compiler Output.'
				);
			}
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

		return { ...result, isPreviewCurrent };
	} catch (e: any) {
		if (isPreviewCurrent()) {
			previewManager.showError(
				filePath,
				'Compilation failed — showing the previous successful preview. Check Compiler Output.'
			);
		}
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

	const hashCache: Record<string, string> = {
		...(extensionContext.workspaceState.get<Record<string, string>>(WORKSPACE_HASH_CACHE_KEY) ?? {}),
	};
	let succeeded = 0;
	let skipped = 0;
	let failed = 0;
	let cancelled = false;
	const concurrency = Math.max(1, Math.min(os.cpus().length || 2, 4));

	await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: 'Compiling TSQX workspace',
		cancellable: true,
	}, async (progress, token) => {
		const workspaceAbort = new AbortController();
		const cancelSub = token.onCancellationRequested(() => {
			cancelled = true;
			workspaceAbort.abort();
		});
		try {
			await runWithConcurrency(
				files,
				concurrency,
				async file => {
					const filePath = file.fsPath;
					progress.report({
						message: vscode.workspace.asRelativePath(file),
						increment: 100 / files.length,
					});

					const fingerprint = await computeFileCompileFingerprint(filePath);
					const { asyPath, pdfPath } = getConfiguredOutputPaths(filePath);
					const cachedFingerprint = hashCache[filePath];
					if (
						fingerprint
						&& cachedFingerprint === fingerprint
						&& !(await isOutputStale(filePath, pdfPath))
						&& !(await isOutputStale(filePath, asyPath))
					) {
						skipped += 1;
						return;
					}

					const result = await compileFile(filePath, false, false, workspaceAbort.signal);
					if (result?.cancelled) {
						return;
					}
					if (result?.success) {
						succeeded += 1;
						if (fingerprint) {
							hashCache[filePath] = fingerprint;
						}
						await refreshOpenPreview(filePath, result);
					} else {
						failed += 1;
					}
				},
				() => token.isCancellationRequested
			);
		} finally {
			cancelSub.dispose();
		}
	});

	await extensionContext.workspaceState.update(WORKSPACE_HASH_CACHE_KEY, hashCache);

	const skipSuffix = skipped > 0 ? ` (${skipped} up-to-date skipped)` : '';
	const summary = `${succeeded} succeeded${skipSuffix}, ${failed} failed${cancelled ? ', cancelled' : ''}.`;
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
			await refreshOpenPreview(filePath, result);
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
	const asyPath = config.get<string>('asyPath', 'asy');
	const extraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	const theme = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const scale = normalizeScaleSetting(config.get<string>('scale', 'default'));
	const customLdgeo = config.get<string>('customLdgeoPath', '').trim();
	const ldgeoPath = customLdgeo || DEFAULT_LDGEO_PATH;
	const workspaceRoot = vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath;

	const tempOutputDir = await fs.promises.mkdtemp(path.join(path.dirname(destination.fsPath), '.tsqx-standalone-'));
	try {
		const result = await compileTsqx(filePath, {
			timeout,
			tsqxPath,
			transpilerBackend: config.get<'python' | 'typescript'>('transpilerBackend', 'typescript'),
			asyPath,
			extraArgs,
			outputDirectory: tempOutputDir,
			theme,
			scale,
			ldgeoPath,
			workspaceRoot,
			standalone: true,
		});
		if (!result.success || !fs.existsSync(result.asyPath)) {
			vscode.window.showErrorMessage(`Standalone ASY export failed: ${result.errors[0] || 'unknown error'}`);
			return;
		}
		await fs.promises.copyFile(result.asyPath, destination.fsPath);
		const doc = await vscode.workspace.openTextDocument(destination);
		await vscode.window.showTextDocument(doc, { preview: true, viewColumn: vscode.ViewColumn.Beside });
		vscode.window.showInformationMessage(`Exported standalone ASY (theme: ${result.theme ?? 'none'}) → ${destination.fsPath}`);
	} finally {
		await fs.promises.rm(tempOutputDir, { recursive: true, force: true });
	}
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
	outputChannel.appendLine(`- transpilerBackend: ${config.get<string>('transpilerBackend', 'typescript')}`);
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

	const tsqxCheck = await checkTranspiler(config, tsqxPath);
	const asyCheck = await runToolCheck('asy', asyPath, ['--version']);
	const converterCheck = await runToolCheck('pdftocairo', pdfConverterPath, ['-v']);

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
	if (config.get<string>('transpilerBackend', 'typescript') === 'typescript') {
		try {
			transpileTsqx('A = (0,0)', parseTranspilerArgs(normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']))));
			return {
				label: 'tsqx',
				ok: true,
				command: 'built-in TypeScript',
				args: [],
				summary: 'Built-in transpiler available.',
				details: [],
				resolvedPath: 'built-in',
			};
		} catch (error) {
			return {
				label: 'tsqx',
				ok: false,
				command: 'built-in TypeScript',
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
	isPreviewCurrent: () => boolean
): Promise<void> {
	if (!isPreviewCurrent()) { return; }
	const svgPath = getPreviewSvgPath(sourcePath);
	try {
		await convertPdf(pdfPath, svgPath, 'svg', {
			...getConversionOptions(sourcePath),
			shouldPublish: isPreviewCurrent,
		});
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

async function refreshOpenPreview(sourcePath: string, result: PreviewCompilationResult): Promise<void> {
	if (previewManager.isOpen(sourcePath)) {
		await showLivePreview(sourcePath, result.pdfPath, false, result.isPreviewCurrent);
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

function computeInstantPreview(filePath: string, source: string): InstantPreviewResult {
	const fileUri = vscode.Uri.file(filePath);
	const config = getConfig(fileUri);
	const themeSetting = normalizeThemeSetting(config.get<string>('theme', 'auto'));
	const workspaceRoot = vscode.workspace.getWorkspaceFolder(fileUri)?.uri.fsPath;
	const theme = resolveEffectiveTheme(themeSetting, source, filePath, workspaceRoot);
	const extraArgs = normalizeExtraArgs(config.get<unknown>('extraTsqxArgs', ['-p']));
	const parsedArgs = parseTranspilerArgs(extraArgs);
	return renderInstantPreview(source, {
		theme,
		softLabel: Boolean(parsedArgs.softLabel),
	});
}

function scheduleInstantPreview(doc: vscode.TextDocument, delayMs = 40): void {
	if (!isTsqxFile(doc)) { return; }
	const filePath = doc.uri.fsPath;
	if (!previewManager.isOpen(filePath)) { return; }
	if (!getConfig(doc.uri).get<boolean>('instantLivePreview', true)) { return; }

	const existing = instantPreviewDebounceTimers.get(filePath);
	if (existing) {
		clearTimeout(existing);
	}
	const timer = setTimeout(() => refreshInstantPreview(doc), delayMs);
	instantPreviewDebounceTimers.set(filePath, timer);
}

function refreshInstantPreview(doc: vscode.TextDocument): void {
	const filePath = doc.uri.fsPath;
	instantPreviewDebounceTimers.delete(filePath);
	const currentDoc = findOpenSource(filePath) ?? doc;
	if (!previewManager.isOpen(filePath)) { return; }
	const preview = computeInstantPreview(filePath, currentDoc.getText());
	previewManager.refreshInstant(filePath, preview);
}

export function deactivate() {
	for (const timer of compileDebounceTimers.values()) {
		clearTimeout(timer);
	}
	compileDebounceTimers.clear();
	for (const timer of instantPreviewDebounceTimers.values()) {
		clearTimeout(timer);
	}
	instantPreviewDebounceTimers.clear();
	if (statusResetTimer) {
		clearTimeout(statusResetTimer);
	}
}
