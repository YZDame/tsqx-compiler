import { canvasBackground, canvasShadow } from './canvas';
import * as vscode from 'vscode';

type CommandView = 'tsqx-commands' | 'tsqx-preview-export' | 'tsqx-tools';

export function canvasChoices() {
	return [
		{ label: vscode.l10n.t('Black'), value: 'black' },
		{ label: vscode.l10n.t('White'), value: 'white' },
		{ label: vscode.l10n.t('Transparent (VS Code theme)'), value: 'transparent' },
	];
}

const commandRows = {
	'tsqx-commands': [
		['New Figure from Template', 'tsqx.newFigure', 'new-file'],
		['Compile Current File', 'tsqx.compile', 'play'],
		['Compile Workspace', 'tsqx.compileWorkspace', 'run-all'],
	],
	'tsqx-preview-export': [
		['Live Preview', 'tsqx.preview', 'open-preview'],
		['Preview Mode', 'tsqx.editFigure', 'edit'],
		['Save a Copy…', 'tsqx.saveVersion', 'save-as'],
		['Open Generated PDF', 'tsqx.openPdf', 'file-pdf'],
		['Export as SVG', 'tsqx.exportSvg', 'file-media'],
		['Export as PNG', 'tsqx.exportPng', 'file-media'],
		['Open Generated ASY', 'tsqx.openGeneratedAsy', 'code'],
		['Export Standalone ASY', 'tsqx.exportStandaloneAsy', 'export'],
	],
	'tsqx-tools': [
		['Select Diagram Theme', 'tsqx.selectTheme', 'symbol-color'],
		['Canvas Background', 'tsqx.canvasBackground', 'color-mode'],
		['Canvas Shadow', 'tsqx.canvasShadow', 'layers'],
		['PNG Resolution', 'tsqx.choosePngDpi', 'screen-full'],
		['All Settings', 'tsqx.allSettings', 'settings-gear'],
		['Toggle Auto-Compile', 'tsqx.toggleAutoCompile', 'eye'],
		['Clean Generated Artifacts', 'tsqx.cleanArtifacts', 'trash'],
		['Show Compiler Output', 'tsqx.showOutput', 'output'],
		['Diagnose Toolchain', 'tsqx.diagnoseToolchain', 'tools'],
		['First-Use Setup', 'tsqx.setup', 'gear'],
		['Set File as TSQX', 'tsqx.setLanguage', 'file-code'],
	],
} as const satisfies Record<CommandView, readonly (readonly [string, string, string])[]>;

export class TsqxSidebarProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
	private readonly changes = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.changes.event;

	constructor(private readonly view: CommandView) {}

	refresh(): void {
		this.changes.fire();
	}

	dispose(): void {
		this.changes.dispose();
	}

	getTreeItem(item: vscode.TreeItem): vscode.TreeItem {
		return item;
	}

	getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
		if (element) {
			return [];
		}

		return commandRows[this.view].map(([label, command, icon]) => {
			const localizedLabel = vscode.l10n.t(label);
			const item = new vscode.TreeItem(localizedLabel);
			item.id = command;
			item.command = { command, title: localizedLabel };
			item.iconPath = new vscode.ThemeIcon(icon);
			if (command === 'tsqx.choosePngDpi') {
				item.description = vscode.workspace.getConfiguration('tsqx').get<number>('pngDpi', 900) + ' DPI';
			} else if (command === 'tsqx.canvasShadow') {
				item.description = shadowChoices().find(item => item.value === canvasShadow())?.label;
			} else if (command === 'tsqx.editFigure') {
				item.description = vscode.l10n.t('Drag points and labels');
				item.tooltip = vscode.l10n.t('Drag free points or labels. Release to update the source. Undo in the editor.');
			} else if (command === 'tsqx.saveVersion') {
				item.tooltip = vscode.l10n.t('Save current source to a new file without replacing the original.');
			} else if (command === 'tsqx.toggleAutoCompile') {
				const uri = vscode.window.activeTextEditor?.document.uri;
				const autoCompile = vscode.workspace.getConfiguration('tsqx', uri).get('autoCompileOnSave', true);
				item.description = autoCompile ? vscode.l10n.t('ON') : vscode.l10n.t('OFF');
				item.iconPath = new vscode.ThemeIcon(autoCompile ? 'eye' : 'eye-closed');
			} else if (command === 'tsqx.canvasBackground') {
				const value = canvasBackground();
				item.description = canvasChoices().find(choice => choice.value === value)?.label;
			} else if (command === 'tsqx.selectTheme') {
				const uri = vscode.window.activeTextEditor?.document.uri;
				const theme = vscode.workspace.getConfiguration('tsqx', uri).get<string>('theme', 'auto');
				item.description = diagramThemes().find(choice => choice.value === theme)?.label ?? theme;
			}
			return item;
		});
	}
}

export function diagramThemes() {
	return [
		{ value: 'auto', label: vscode.l10n.t('Automatic'), description: vscode.l10n.t('Use project colors when available') },
		{ value: 'latte', label: 'Catppuccin Latte', description: vscode.l10n.t('Soft colors for light pages') },
		{ value: 'tol-muted', label: 'Paul Tol Muted', description: vscode.l10n.t('Muted colors for dense diagrams') },
		{ value: 'okabe-ito', label: 'Okabe–Ito', description: vscode.l10n.t('Colorblind-friendly diagrams') },
		{ value: 'okabe-ito-v1', label: vscode.l10n.t('Okabe–Ito Original'), description: vscode.l10n.t('Match earlier diagrams') },
		{ value: 'matlab', label: 'MATLAB', description: vscode.l10n.t('Match scientific plots') },
		{ value: 'colormath', label: 'ColorMath', description: vscode.l10n.t('Match ColorMath handouts') },
		{ value: 'classic', label: vscode.l10n.t('Classic'), description: vscode.l10n.t('Olympiad handouts') },
		{ value: 'print', label: vscode.l10n.t('Monochrome'), description: vscode.l10n.t('Photocopies and exam papers') },
		{ value: 'flexoki', label: 'Flexoki', description: vscode.l10n.t('Warm tones for extended reading') },
		{ value: 'slides', label: vscode.l10n.t('Slides'), description: vscode.l10n.t('Bold lines for large screens') },
		{ value: 'evan', label: 'Evan', description: vscode.l10n.t('Match Evan-style geometry notes') },
		{ value: 'none', label: vscode.l10n.t('No theme'), description: vscode.l10n.t('Use your own drawing styles') },
	] as const;
}

export function shadowChoices() {
	return [
		{ value: 'auto', label: vscode.l10n.t('Automatic') },
		{ value: 'on', label: vscode.l10n.t('Always on') },
		{ value: 'off', label: vscode.l10n.t('Always off') },
	];
}
