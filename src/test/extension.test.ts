import * as assert from 'assert';
import * as vscode from 'vscode';
import { createDiagnosticEntries } from '../diagnostics';
import { PreviewManager } from '../previewManager';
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

	test('exposes default configuration values', () => {
		const config = vscode.workspace.getConfiguration('tsqx');

		assert.strictEqual(config.get('autoCompileOnSave'), true);
		assert.strictEqual(config.get('autoCompileDelay'), 0);
		assert.strictEqual(config.get('compilationTimeout'), 30);
		assert.strictEqual(config.get('transpilerBackend'), 'auto');
		assert.strictEqual(config.get('livePreviewOnType'), true);
		assert.strictEqual(config.get('pdfEngine'), 'asymptote');
		assert.deepStrictEqual(config.get('extraTsqxArgs'), ['-p']);
		assert.strictEqual(config.get('outputDirectory'), '');
		assert.strictEqual(config.get('pdfConverterPath'), 'pdftocairo');
		assert.strictEqual(config.get('pngDpi'), 144);
	});

	test('exposes separate sidebar views and keeps commands in their panels', () => {
		const extension = vscode.extensions.getExtension('LYDT.tsqx-compiler');
		const views = extension?.packageJSON.contributes.views['tsqx-explorer'];
		assert.deepStrictEqual(views.map((view: { name: string }) => view.name),
			['Build', 'Preview & Export', 'Snippets', 'Tools & Settings']);

		for (const [view, expected] of [
			['tsqx-commands', 'tsqx.compile'],
			['tsqx-preview-export', 'tsqx.preview'],
			['tsqx-tools', 'tsqx.showOutput'],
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
			assert.match(diagnostic.message, /Unexpected end of line/);
		} finally {
			await config.update('transpilerBackend', previousBackend, target);
			await fs.promises.rm(directory, { recursive: true, force: true });
		}
	});

	test('provides completion, hover, symbols, and definition navigation', async () => {
		const document = await vscode.workspace.openTextDocument({
			language: 'tsqx',
			content: 'A = dir 110\nP = foot A B C\nA--P / blue\n',
		});
		const completions = await vscode.commands.executeCommand<vscode.CompletionList>(
			'vscode.executeCompletionItemProvider',
			document.uri,
			new vscode.Position(1, 4)
		);
		assert.ok(completions.items.some(item => item.label === 'foot'));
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
		assert.ok(builtinHover.value.includes('docs/syntax-reference.md'));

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
		const svgPath = path.join(directory, 'figure.svg');
		const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>';
		const manager = new PreviewManager();
		try {
			await fs.promises.writeFile(svgPath, svg);
			manager.showInlineSvg(sourcePath, svg);
			const panel = manager['panels'].get(sourcePath);
			assert.ok(panel);
			assert.strictEqual(panel.webview.options.localResourceRoots?.length, 0);
			manager.refresh(sourcePath, svgPath);
			assert.strictEqual(manager['panels'].get(sourcePath), panel);
			assert.deepStrictEqual(
				panel.webview.options.localResourceRoots?.map(uri => uri.fsPath),
				[directory]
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
});
