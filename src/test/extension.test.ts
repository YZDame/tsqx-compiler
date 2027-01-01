import { canvasBackground, saveCanvas, clearCanvasFallback } from '../canvas';
import * as assert from 'assert';
import * as vscode from 'vscode';
import { createDiagnosticEntries } from '../diagnostics';
import { PreviewManager } from '../previewManager';
import { applyLabelDirectionEdit } from '../labelSync';
import { applyFreePointEdit } from '../pointSync';
import { applyDrawStyleEdit } from '../styleSync';
import { evaluateTsqxNative, renderNativeSvg } from '../nativeEngine';
import { TsqxSidebarProvider } from '../sidebarProvider';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

suite('Extension Test Suite', () => {
	test('registers TSQX commands on activation', async () => {
		const extension = vscode.extensions.getExtension('LYDT.tsqx-compiler');
		assert.ok(extension, 'Extension should be discoverable by id');

		await extension?.activate();

		const commands = await vscode.commands.getCommands(true);
		assert.ok(commands.includes('tsqx.compile'));
		assert.ok(commands.includes('tsqx.preview'));
		assert.ok(commands.includes('tsqx.canvasBackground'));
		assert.ok(commands.includes('tsqx.openPdf'));
		assert.ok(commands.includes('tsqx.exportSvg'));
		assert.ok(commands.includes('tsqx.exportPng'));
		assert.ok(commands.includes('tsqx.openGeneratedAsy'));
		assert.ok(commands.includes('tsqx.diagnoseToolchain'));
		assert.ok(commands.includes('tsqx.showOutput'));
		assert.ok(commands.includes('tsqx.setup'));
		assert.ok(commands.includes('tsqx.compileWorkspace'));
		assert.ok(commands.includes('tsqx.cleanArtifacts'));
		assert.ok(commands.includes('tsqx.newFigure'));
		assert.ok(commands.includes('tsqx.toggleAutoCompile'));
		assert.ok(commands.includes('tsqx.setLanguage'));
	});

	test('switches canvas when registered, missing or rejected', async () => {
		await vscode.extensions.getExtension('LYDT.tsqx-compiler')!.activate();
		const config = vscode.workspace.getConfiguration('tsqx');
		const previous = config.inspect('canvasBackground')?.globalValue;
		try {
			await saveCanvas('black');
			assert.strictEqual(vscode.workspace.getConfiguration('tsqx').get('canvasBackground'), 'black');
			await saveCanvas('transparent', { inspect: () => undefined } as unknown as vscode.WorkspaceConfiguration);
			assert.strictEqual(canvasBackground(), 'transparent');
			await saveCanvas('white', {
				inspect: () => ({}),
				update: async () => { throw new Error('unregistered'); },
			} as unknown as vscode.WorkspaceConfiguration);
			assert.strictEqual(canvasBackground(), 'white');
		} finally {
			await clearCanvasFallback();
			await config.update('canvasBackground', previous, vscode.ConfigurationTarget.Global);
		}
	});

	test('exposes default configuration values', () => {
		const config = vscode.workspace.getConfiguration('tsqx');

		assert.strictEqual(config.get('autoCompileOnSave'), true);
		assert.strictEqual(config.get('canvasBackground'), 'transparent');
		assert.strictEqual(config.get('autoCompileDelay'), 0);
		assert.strictEqual(config.get('compilationTimeout'), 30);
		assert.strictEqual(config.get('transpilerBackend'), 'typescript');
		assert.strictEqual(config.get('livePreviewOnType'), true);
		assert.strictEqual(config.get('pdfEngine'), 'asymptote');
		assert.deepStrictEqual(config.get('extraTsqxArgs'), ['-p']);
		assert.strictEqual(config.get('outputDirectory'), '');
		assert.strictEqual(config.get('pdfConverterPath'), 'pdftocairo');
		assert.strictEqual(config.get('pngDpi'), 900);
		assert.strictEqual(config.get('themeScriptPath'), '');
		assert.strictEqual(config.get('pythonPath'), '');
	});

	test('exposes separate sidebar views and keeps commands in their panels', () => {
		const extension = vscode.extensions.getExtension('LYDT.tsqx-compiler');
		const views = extension?.packageJSON.contributes.views['tsqx-explorer'];
		assert.deepStrictEqual(views.map((view: { name: string }) => view.name),
			['Build', 'Preview & Export', 'Snippets', 'Tools & Settings']);

		for (const [view, expected] of [
			['tsqx-commands', 'tsqx.compile'],
			['tsqx-preview-export', 'tsqx.preview'],
			['tsqx-preview-export', 'tsqx.editFigure'],
			['tsqx-preview-export', 'tsqx.saveVersion'],
			['tsqx-tools', 'tsqx.showOutput'],
			['tsqx-tools', 'tsqx.canvasBackground'],
			['tsqx-tools', 'tsqx.canvasShadow'],
			['tsqx-tools', 'tsqx.choosePngDpi'],
			['tsqx-tools', 'tsqx.allSettings'],
		] as const) {
			const provider = new TsqxSidebarProvider(view);
			try {
				assert.ok(provider.getChildren().some(item => item.command?.command === expected));
			} finally {
				provider.dispose();
			}
		}
	});

	test('inserts a sidebar snippet with editable and linked placeholders', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'tsqx' });
		await vscode.window.showTextDocument(document);
		try {
			await vscode.commands.executeCommand('tsqx.insertSnippet', 'tsqx-regular');
			assert.ok(document.getText().startsWith('~regular A B C D E'));
			assert.strictEqual(document.getText(vscode.window.activeTextEditor?.selection), 'A');
			await vscode.commands.executeCommand('type', { text: 'P' });
			assert.match(document.getText(), /~regular P B C D E\s+P--B/);
		} finally {
			await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
		}
	});

	test('routes generated Asymptote diagnostics to the ASY file and maps sourceLine when available', () => {
		const tsqxPath = '/tmp/figure.tsqx';
		const asyPath = '/tmp/figure.asy';
		const entries = createDiagnosticEntries(tsqxPath, {
			success: false,
			asyPath,
			pdfPath: '/tmp/figure.pdf',
			errors: ['syntax error'],
			warnings: [],
			durationMs: 10,
			issues: [{
				severity: 'error',
				stage: 'asy',
				message: 'syntax error',
				targetPath: asyPath,
				line: 4,
				column: 2,
			}],
		});
		const diagnostics = entries.get(asyPath);
		assert.strictEqual(diagnostics?.length, 1);
		assert.strictEqual(diagnostics?.[0].range.start.line, 3);
		assert.strictEqual(diagnostics?.[0].range.start.character, 1);
		assert.strictEqual(diagnostics?.[0].source, 'TSQX Compiler (asy)');

		const sourceDiagnostics = entries.get(tsqxPath);
		assert.strictEqual(sourceDiagnostics?.length, 1);
		assert.match(sourceDiagnostics?.[0].message ?? '', /generated ASY line 4/);
		assert.strictEqual(sourceDiagnostics?.[0].range.start.line, 0);
		assert.strictEqual(sourceDiagnostics?.[0].relatedInformation?.[0].location.range.start.line, 3);

		const mappedEntries = createDiagnosticEntries(tsqxPath, {
			success: false,
			asyPath,
			pdfPath: '/tmp/figure.pdf',
			errors: ['no matching variable'],
			warnings: [],
			durationMs: 10,
			issues: [{
				severity: 'error',
				stage: 'asy',
				message: 'no matching variable',
				targetPath: asyPath,
				line: 25,
				column: 1,
				sourceLine: 7,
			}],
		});
		assert.strictEqual(mappedEntries.get(tsqxPath)?.[0].range.start.line, 6);
	});

	test('does not invent ASY source mappings for TSQX-stage errors', () => {
		const source = '/tmp/failure.tsqx';
		const entries = createDiagnosticEntries(source, {
			success: false,
			asyPath: '/tmp/failure.asy',
			pdfPath: '/tmp/failure.pdf',
			errors: ['Invalid syntax'],
			warnings: [],
			durationMs: 5,
			issues: [{
				severity: 'error',
				stage: 'tsqx',
				message: 'Invalid syntax',
				targetPath: source,
			}],
		});
		assert.strictEqual(entries.get(source)?.length, 1);
		assert.strictEqual(entries.get(source)?.[0].source, 'TSQX Compiler (tsqx)');
	});

	test('compile command reports built-in transpiler errors on the offending line', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-diagnostics-'));
		const uri = vscode.Uri.file(path.join(directory, 'figure.tsqx'));
		const config = vscode.workspace.getConfiguration('tsqx', uri);
		const previousBackend = config.inspect<string>('transpilerBackend')?.globalValue;
		const target = vscode.ConfigurationTarget.Global;
		try {
			await fs.promises.writeFile(uri.fsPath, 'A = (0,0)\nB = (foot A B\n');
			await config.update('transpilerBackend', 'typescript', target);
			await vscode.commands.executeCommand('tsqx.compile', uri);

			const diagnostic = vscode.languages.getDiagnostics(uri)
				.find(item => item.source === 'TSQX Compiler (tsqx)');
			assert.ok(diagnostic);
			assert.strictEqual(diagnostic.range.start.line, 1);
			assert.match(diagnostic.message, /foot takes 3 arguments/);
		} finally {
			await config.update('transpilerBackend', previousBackend, target);
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('provides completion, hover, symbols, and definition navigation', async () => {
		const document = await vscode.workspace.openTextDocument({
			language: 'tsqx',
			content: 'A = dir 110\nP = refl A B C\nA--P / blue\n',
		});
		const completions = await vscode.commands.executeCommand<vscode.CompletionList>(
			'vscode.executeCompletionItemProvider',
			document.uri,
			new vscode.Position(1, 4)
		);
		for (const name of ['foot', 'second', 'refl', 'reflpoint']) {
			assert.ok(completions.items.some(item => item.label === name));
		}
		assert.ok(completions.items.some(item => item.label === 'A'));

		const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
			'vscode.executeHoverProvider',
			document.uri,
			new vscode.Position(1, 5)
		);
		assert.ok(hovers.length > 0);
		const builtinHover = hovers
			.flatMap(hover => hover.contents)
			.find(content => content instanceof vscode.MarkdownString);
		assert.ok(builtinHover instanceof vscode.MarkdownString);
		assert.ok(builtinHover.value.includes('yzdame.github.io/tsqx-guide/syntax.html'));
		assert.match(builtinHover.value, /refl P A B/);

		const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>(
			'vscode.executeDocumentSymbolProvider',
			document.uri
		);
		assert.deepStrictEqual(symbols.map(symbol => symbol.name), ['A', 'P']);

		const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
			'vscode.executeDefinitionProvider',
			document.uri,
			new vscode.Position(2, 0)
		);
		assert.strictEqual(definitions[0]?.range.start.line, 0);
	});

	test('loads file-backed SVG updates into an inline preview panel', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-preview-fallback-'));
		const sourcePath = path.join(directory, 'figure.tsqx');
		const outputDirectory = path.join(directory, 'output');
		const svgPath = path.join(outputDirectory, 'figure.svg');
		const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>';
		const manager = new PreviewManager();
		try {
			await fs.promises.mkdir(outputDirectory);
			await fs.promises.writeFile(svgPath, svg);
			manager.showInstant(sourcePath, {
				supported: true, svg, checks: [], points: {}, theme: 'none', elapsedMs: 0,
			});
			const panel = manager['panels'].get(sourcePath);
			assert.ok(panel);
			assert.doesNotMatch(panel.webview.html, /<button|zoomIn|zoomOut|getElementById\('(?:actual|fit)'\)/);
			assert.match(panel.webview.html, /id="viewport" tabindex="0"/);
			assert.strictEqual(panel.webview.options.localResourceRoots?.length, 1);
			manager.refresh(sourcePath, svgPath);
			assert.strictEqual(manager['panels'].get(sourcePath), panel);
			assert.deepStrictEqual(
				panel.webview.options.localResourceRoots?.map(uri => uri.fsPath),
				[outputDirectory]
			);
		} finally {
			manager.dispose();
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('keeps one persistent preview panel per TSQX source', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-preview-test-'));
		const svgPath = path.join(directory, 'figure.svg');
		await fs.promises.writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>');
		const manager = new PreviewManager();
		try {
			manager.show('/tmp/figure.tsqx', svgPath);
			assert.strictEqual(manager.isOpen('/tmp/figure.tsqx'), true);
			manager.refresh('/tmp/figure.tsqx', svgPath);
			manager.showError('/tmp/figure.tsqx', 'test error');
			manager.close('/tmp/figure.tsqx');
			assert.strictEqual(manager.isOpen('/tmp/figure.tsqx'), false);
		} finally {
			manager.dispose();
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('keeps a read-only preference set before the preview panel exists', () => {
		const manager = new PreviewManager();
		const sourcePath = path.join(os.tmpdir(), `tsqx-preview-mode-${process.pid}.tsqx`);
		try {
			manager.preferEditing(sourcePath, false);
			manager.showInstant(sourcePath, {
				supported: true,
				svg: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>',
				checks: [],
				points: {},
				theme: 'none',
				elapsedMs: 0,
			}, undefined, 1);
			const panel = manager['panels'].get(sourcePath);
			assert.ok(panel);
			assert.match(panel.webview.html, /let readOnly = true;/);
			assert.match(panel.webview.html, /let preferEditing = false;/);
		} finally {
			manager.dispose();
		}
	});

	test('keeps a newer editor revision visible when background compilation finishes', async function () {
		if (process.platform === 'win32') { this.skip(); }
		this.timeout(15_000);
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-preview-version-'));
		const uri = vscode.Uri.file(path.join(directory, 'revision.tsqx'));
		const asy = path.join(directory, 'asy.mjs');
		const converter = path.join(directory, 'converter.mjs');
		const compiling = path.join(directory, 'compiling');
		const release = path.join(directory, 'release');
		const converted = path.join(directory, 'converted');
		const config = vscode.workspace.getConfiguration('tsqx', uri);
		const settings = {
			transpilerBackend: 'typescript',
			asyPath: asy,
			pdfConverterPath: converter,
			autoCompileDelay: 0,
		};
		const keys = Object.keys(settings);
		const previous = keys.map(key => config.inspect(key)?.globalValue);
		const target = vscode.ConfigurationTarget.Global;

		async function waitFor(filePath: string): Promise<void> {
			for (let i = 0; i < 200; i += 1) {
				if (fs.existsSync(filePath)) { return; }
				await new Promise(resolve => setTimeout(resolve, 25));
			}
			assert.fail(`Timed out waiting for ${filePath}`);
		}

		try {
			await fs.promises.writeFile(uri.fsPath, '~triangle A B C\nA--B\n');
			await fs.promises.writeFile(asy, `#!/usr/bin/env node
import fs from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const output = process.argv.indexOf('-o');
if (output < 0) process.exit(0);
fs.writeFileSync(${JSON.stringify(compiling)}, '');
while (!fs.existsSync(${JSON.stringify(release)})) await setTimeout(20);
fs.writeFileSync(process.argv[output + 1] + '.pdf', '%PDF-test');
`, { mode: 0o755 });
			await fs.promises.writeFile(converter, `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeFileSync(process.argv[4], '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>');
fs.writeFileSync(${JSON.stringify(converted)}, '');
`, { mode: 0o755 });
			for (const [key, value] of Object.entries(settings)) {
				await config.update(key, value, target);
			}
			await vscode.extensions.getExtension('LYDT.tsqx-compiler')?.activate();
			const document = await vscode.workspace.openTextDocument(uri);
			await vscode.window.showTextDocument(document);
			await vscode.commands.executeCommand('tsqx.preview', uri);
			await waitFor(compiling);

			const edit = new vscode.WorkspaceEdit();
			edit.insert(uri, new vscode.Position(2, 0), 'B--C\n');
			assert.ok(await vscode.workspace.applyEdit(edit));
			assert.ok(document.isDirty);

			const completion = vscode.commands.executeCommand('tsqx.compile', uri);
			await fs.promises.writeFile(release, '');
			await completion;
			assert.equal(fs.existsSync(converted), false, 'Old PDF must not reach the preview converter');

			assert.ok(await document.save());
			await waitFor(converted);
		} finally {
			await fs.promises.writeFile(release, '');
			for (const [index, key] of keys.entries()) {
				await config.update(key, previous[index], target);
			}
			const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
				(tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString()) ||
				tab.label === 'TSQX Preview: revision.tsqx'
			);
			if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('renders editable and read-only label metadata in instant preview without zoom buttons', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-label-preview-'));
		const sourcePath = path.join(directory, 'labels.tsqx');
		const source = '~triangle A B C\nM = midpoint A--B\n';
		const evaluated = evaluateTsqxNative(source, { theme: 'none', extraArgs: ['-p'] });
		assert.strictEqual(evaluated.supported, true);
		assert.ok(evaluated.scene);
		const { svg } = renderNativeSvg(evaluated.scene);
		assert.match(svg, /data-tsqx-editable="true"/);
		assert.match(svg, /data-tsqx-target-id="[^"]+"/);
		assert.match(svg, /data-tsqx-editable="false"/);
		assert.match(svg, /data-tsqx-readonly-reason="template-generated"/);

		const manager = new PreviewManager();
		try {
			manager.showInstant(sourcePath, {
				supported: true,
				svg,
				checks: [],
				points: {},
				theme: 'none',
				elapsedMs: 0,
			}, undefined, 1);
			const panel = manager['panels'].get(sourcePath);
			assert.ok(panel);
			assert.doesNotMatch(panel.webview.html, /<button|zoomIn|zoomOut|getElementById\('(?:actual|fit)'\)/);
			assert.match(panel.webview.html, /id="viewport" tabindex="0"/);
			assert.doesNotMatch(panel.webview.html, /id="(?:toolbar|modeBadge|checksBadge)"/);
			assert.match(panel.webview.html, /#paper \{[^}]*background: var\(--paper\)/);
			assert.doesNotMatch(panel.webview.html, /#viewport \{[^}]*background: var\(--paper\)/);
			assert.match(panel.webview.html, /data-paper="transparent"/);
			assert.match(panel.webview.html, /aria-keyshortcuts="M C"/);
			assert.match(panel.webview.html, /event.data.type === 'canvasBackground'/);
			assert.match(panel.webview.html, /id="dragBadge"/);
			assert.match(panel.webview.html, /setLabelDirection/);
		} finally {
			manager.dispose();
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('applies reversible label edits with version and read-only guards', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-label-sync-'));
		const uri = vscode.Uri.file(path.join(directory, 'drag.tsqx'));
		const original = '# keep comment\n~triangle A B C\nM = midpoint A--B\nM--C\n';
		await fs.promises.writeFile(uri.fsPath, original);
		const evaluated = evaluateTsqxNative(original, { theme: 'none', extraArgs: ['-p'] });
		assert.strictEqual(evaluated.supported, true);
		assert.ok(evaluated.scene);
		const editableLabel = evaluated.scene.labels.find(label => label.editable && label.targetId);
		const templateLabel = evaluated.scene.labels.find(label => label.readOnlyReason === 'template-generated');
		assert.ok(editableLabel?.targetId, 'Expected editable point label');
		assert.ok(templateLabel, 'Expected read-only template label');

		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document);
		try {
			const stale = await applyLabelDirectionEdit(document, {
				targetId: editableLabel.targetId,
				direction: 'NW',
				documentVersion: document.version + 1,
			}, ['-p']);
			assert.strictEqual(stale.applied, false);
			assert.strictEqual(stale.changed, false);
			assert.strictEqual(stale.reason, 'stale-version');
			assert.strictEqual(document.getText(), original);

			const readOnly = await applyLabelDirectionEdit(document, {
				targetId: templateLabel.targetId ?? 'point:A',
				direction: 'NE',
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(readOnly.applied, false);
			assert.strictEqual(readOnly.changed, false);
			assert.strictEqual(readOnly.reason, 'unsupported');
			assert.strictEqual(document.getText(), original);

			const applied = await applyLabelDirectionEdit(document, {
				targetId: editableLabel.targetId,
				direction: 'NW',
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(applied.applied, true);
			assert.strictEqual(applied.changed, true);
			assert.strictEqual(applied.patchCount, 1);
			const updated = document.getText();
			assert.ok(updated.includes('# keep comment'));
			assert.ok(updated.includes('~triangle A B C'));
			assert.ok(updated.includes('M--C'));
			assert.match(updated, /\bNW\b/);
			assert.notStrictEqual(updated, original);

			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), original);
			await vscode.commands.executeCommand('redo');
			assert.strictEqual(document.getText(), updated);
			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), original);
		} finally {
			const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
				tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString()
			);
			if (tabs.length) {
				await vscode.window.tabGroups.close(tabs, true);
			}
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('renders free, constructed, and template dot metadata with SVG transform attrs without zoom buttons', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-point-preview-'));
		const sourcePath = path.join(directory, 'points.tsqx');
		const source = '~triangle A B C\nP = (0.5, 0.5)\nQ = dir 120\nM = midpoint P--Q\n';
		const evaluated = evaluateTsqxNative(source, { theme: 'none', extraArgs: ['-p'] });
		assert.strictEqual(evaluated.supported, true);
		assert.ok(evaluated.scene);
		const { svg } = renderNativeSvg(evaluated.scene);
		assert.match(svg, /<svg[^>]*data-tsqx-scale="[^"]+"/);
		assert.match(svg, /data-tsqx-kind="dot"[^>]*data-tsqx-editable="true"[^>]*data-tsqx-free-kind="coords"/);
		assert.match(svg, /data-tsqx-kind="dot"[^>]*data-tsqx-editable="true"[^>]*data-tsqx-free-kind="dir"/);
		assert.match(svg, /data-tsqx-kind="dot"[^>]*data-tsqx-editable="false"[^>]*data-tsqx-readonly-reason="constructed"/);
		assert.match(svg, /data-tsqx-kind="dot"[^>]*data-tsqx-editable="false"[^>]*data-tsqx-readonly-reason="template-generated"/);

		const manager = new PreviewManager();
		try {
			manager.showInstant(sourcePath, {
				supported: true,
				svg,
				checks: [],
				points: {},
				theme: 'none',
				elapsedMs: 0,
			}, undefined, 1);
			const panel = manager['panels'].get(sourcePath);
			assert.ok(panel);
			assert.doesNotMatch(panel.webview.html, /<button|zoomIn|zoomOut|getElementById\('(?:actual|fit)'\)/);
			assert.match(panel.webview.html, /id="viewport" tabindex="0"/);
			assert.match(panel.webview.html, /dragFreePointStart/);
			assert.match(panel.webview.html, /dragFreePointCommit/);
		} finally {
			manager.dispose();
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('applies reversible free-point edits for coords and dir with version and read-only guards', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-point-sync-'));
		const uri = vscode.Uri.file(path.join(directory, 'free.tsqx'));
		const original = '# keep comment\n~triangle A B C\nP = (0.5, 0.5) # free coords\nQ = dir 120 # free dir\nM = midpoint P--Q # constructed\nP--M\n';
		await fs.promises.writeFile(uri.fsPath, original);

		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document);
		try {
			const stale = await applyFreePointEdit(document, {
				targetId: 'point:P',
				value: { kind: 'coords', x: 1, y: 2, precision: 2 },
				documentVersion: document.version + 1,
			}, ['-p']);
			assert.strictEqual(stale.applied, false);
			assert.strictEqual(stale.reason, 'stale-version');
			assert.strictEqual(document.getText(), original);

			const readOnlyTemplate = await applyFreePointEdit(document, {
				targetId: 'point:A',
				value: { kind: 'coords', x: 1, y: 2, precision: 2 },
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(readOnlyTemplate.applied, false);
			assert.strictEqual(readOnlyTemplate.reason, 'unsupported');

			const readOnlyConstructed = await applyFreePointEdit(document, {
				targetId: 'point:M',
				value: { kind: 'coords', x: 1, y: 2, precision: 2 },
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(readOnlyConstructed.applied, false);
			assert.strictEqual(readOnlyConstructed.reason, 'unsupported');
			assert.strictEqual(document.getText(), original);

			const editedCoords = await applyFreePointEdit(document, {
				targetId: 'point:P',
				value: { kind: 'coords', x: 1.25, y: -0.5, precision: 2 },
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(editedCoords.applied, true);
			assert.strictEqual(editedCoords.changed, true);
			const afterCoords = document.getText();
			assert.ok(afterCoords.includes('# keep comment'));
			assert.ok(afterCoords.includes('P = (1.25, -0.5) # free coords'));
			assert.ok(afterCoords.includes('M = midpoint P--Q # constructed'));

			const editedDir = await applyFreePointEdit(document, {
				targetId: 'point:Q',
				value: { kind: 'dir', angleDeg: 90, precision: 0 },
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(editedDir.applied, true);
			assert.strictEqual(editedDir.changed, true);
			const afterDir = document.getText();
			assert.ok(afterDir.includes('Q = dir 90 # free dir'));

			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), afterCoords);
			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), original);
			await vscode.commands.executeCommand('redo');
			assert.strictEqual(document.getText(), afterCoords);
			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), original);
		} finally {
			const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
				tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString()
			);
			if (tabs.length) {
				await vscode.window.tabGroups.close(tabs, true);
			}
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('renders shape inspector metadata and drawer contract without zoom buttons', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-inspector-preview-'));
		const sourcePath = path.join(directory, 'shapes.tsqx');
		const source = '~triangle A B C\nA--B--C--cycle / fill1 / given\ncircumcircle A B C / circ\nA--B / blue\n!draw((0, 0)--(1, 0), red);\n';
		const evaluated = evaluateTsqxNative(source, { theme: 'okabe-ito', extraArgs: ['-p'] });
		assert.strictEqual(evaluated.supported, true);
		assert.ok(evaluated.scene);
		const { svg } = renderNativeSvg(evaluated.scene);
		assert.match(svg, /data-tsqx-kind="shape"[^>]*data-tsqx-editable="true"[^>]*data-tsqx-shape-kind="polygon"/);
		assert.match(svg, /data-tsqx-kind="shape"[^>]*data-tsqx-editable="true"[^>]*data-tsqx-shape-kind="circle"/);
		assert.match(svg, /data-tsqx-kind="shape"[^>]*data-tsqx-editable="true"[^>]*data-tsqx-shape-kind="segment"/);
		assert.match(svg, /data-tsqx-kind="shape"[^>]*data-tsqx-editable="false"[^>]*data-tsqx-readonly-reason="raw-asymptote"/);

		const manager = new PreviewManager();
		try {
			manager.showInstant(sourcePath, {
				supported: true,
				svg,
				checks: [],
				points: {},
				theme: 'okabe-ito',
				elapsedMs: 0,
			}, undefined, 1);
			const panel = manager['panels'].get(sourcePath);
			assert.ok(panel);
			assert.doesNotMatch(panel.webview.html, /<button|zoomIn|zoomOut|getElementById\('(?:actual|fit)'\)/);
			assert.match(panel.webview.html, /id="viewport" tabindex="0"/);
			assert.match(panel.webview.html, /id="inspector"/);
			assert.match(panel.webview.html, /selectObject/);
			assert.match(panel.webview.html, /setDrawStyle/);
		} finally {
			manager.dispose();
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('applies reversible draw style edits preserving comments, CRLF, and read-only guards', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-style-sync-'));
		const uri = vscode.Uri.file(path.join(directory, 'styles.tsqx'));
		const original = '# keep comment\r\n~triangle A B C\r\nA--B--C--cycle / fill1 / given # tri\r\nA--B / blue # seg\r\n!draw((0, 0)--(1, 0), red);\r\n';
		await fs.promises.writeFile(uri.fsPath, original);

		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document);
		try {
			const stale = await applyDrawStyleEdit(document, {
				targetId: 'draw:L3',
				outlineRole: 'key',
				documentVersion: document.version + 1,
			}, ['-p']);
			assert.strictEqual(stale.applied, false);
			assert.strictEqual(stale.reason, 'stale-version');
			assert.strictEqual(document.getText(), original);

			const readOnlyRaw = await applyDrawStyleEdit(document, {
				targetId: 'raw:L5',
				outlineRole: 'key',
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(readOnlyRaw.applied, false);
			assert.strictEqual(readOnlyRaw.reason, 'unsupported');
			assert.strictEqual(document.getText(), original);

			const editedRole = await applyDrawStyleEdit(document, {
				targetId: 'draw:L3',
				outlineRole: 'key',
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(editedRole.applied, true);
			assert.strictEqual(editedRole.changed, true);
			const afterRole = document.getText();
			assert.ok(afterRole.includes('# keep comment\r\n'));
			assert.ok(afterRole.includes('A--B--C--cycle / fill1 / key # tri\r\n'));
			assert.ok(afterRole.includes('A--B / blue # seg\r\n'));

			const editedExplicit = await applyDrawStyleEdit(document, {
				targetId: 'draw:L4',
				explicitOutline: 'dashed green',
				documentVersion: document.version,
			}, ['-p']);
			assert.strictEqual(editedExplicit.applied, true);
			assert.strictEqual(editedExplicit.changed, true);
			assert.ok(document.getText().includes('A--B / dashed green # seg\r\n'));

			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), afterRole);
			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), original);
			await vscode.commands.executeCommand('redo');
			assert.strictEqual(document.getText(), afterRole);
			await vscode.commands.executeCommand('undo');
			assert.strictEqual(document.getText(), original);
		} finally {
			const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
				tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString()
			);
			if (tabs.length) {
				await vscode.window.tabGroups.close(tabs, true);
			}
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('surfaces numerical check reports and near-degeneracy warnings in PreviewManager without zoom buttons', async () => {
		const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-checks-preview-'));
		const sourcePath = path.join(directory, 'checks.tsqx');
		const source = 'A = (0, 0)\nB = (2, 0)\nC = (1, 0.005)\nO = circumcenter A B C\n!check_perp(A, B, A, C, "not perp");\nO--A--B--C--cycle\n';
		const evaluated = evaluateTsqxNative(source, { theme: 'okabe-ito', extraArgs: ['-p'] });
		assert.strictEqual(evaluated.supported, true);
		assert.ok((evaluated.checks ?? []).length === 1);
		assert.strictEqual(evaluated.checks?.[0].passed, false);
		assert.strictEqual(evaluated.checks?.[0].verificationKind, 'numerical');
		assert.ok((evaluated.degeneracies ?? []).some(d => d.code === 'TSQX_EVAL_NEAR_DEGENERATE'));
		assert.ok(evaluated.scene);
		const { svg } = renderNativeSvg(evaluated.scene);

		const manager = new PreviewManager();
		try {
			manager.showInstant(sourcePath, {
				supported: true,
				svg,
				checks: [{
					name: 'check_perp',
					message: evaluated.checks?.[0].message ?? 'failed',
					passed: false,
					line: 5,
					residual: evaluated.checks?.[0].residual,
					tolerance: evaluated.checks?.[0].tolerance,
					condition: evaluated.checks?.[0].condition,
					verificationKind: 'numerical',
					remediationHint: evaluated.checks?.[0].remediationHint,
				}],
				degeneracies: evaluated.degeneracies,
				points: evaluated.scene.points,
				theme: 'okabe-ito',
				elapsedMs: 0,
			}, undefined, 1);
			const panel = manager['panels'].get(sourcePath);
			assert.ok(panel);
			assert.doesNotMatch(panel.webview.html, /<button|zoomIn|zoomOut|getElementById\('(?:actual|fit)'\)/);
			assert.match(panel.webview.html, /id="viewport" tabindex="0"/);
			assert.match(panel.webview.html, /id="checksBanner" role="region"/);
			assert.match(panel.webview.html, /toggleChecksBanner\(\)/);
			assert.match(panel.webview.html, /numericalCheckDisclaimer/);
		} finally {
			manager.dispose();
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

});
