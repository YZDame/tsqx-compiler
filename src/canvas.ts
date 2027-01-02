import * as vscode from 'vscode';

let storage: vscode.Memento | undefined;
const key = 'preview.paper';
export function initCanvas(state: vscode.Memento) {
  storage = state;
}

export function canvasBackground(): string {
  const value = storage?.get<string>(key) ?? vscode.workspace.getConfiguration('tsqx').get<string>('canvasBackground');
  return value === 'black' || value === 'white' ? value : 'transparent';
}

export async function clearCanvasFallback() {
  if (storage?.get(key) !== undefined) { await storage.update(key, undefined); }
}

export async function saveCanvas(value: string, config = vscode.workspace.getConfiguration('tsqx')) {
  const setting = config.inspect('canvasBackground');
  if (setting) {
    try {
      const target = setting.workspaceValue === undefined ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace;
      await config.update('canvasBackground', value, target);
      await clearCanvasFallback();
      return;
    } catch (error) {
      console.warn('TSQX: using extension storage for preview background', error);
    }
  }
  await storage?.update(key, value);
}

export function canvasShadow() {
  return vscode.workspace.getConfiguration('tsqx').get<string>('canvasShadow', 'auto');
}
