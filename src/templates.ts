import * as vscode from 'vscode';
import * as path from 'path';
import { FIGURE_TEMPLATES } from './figureTemplates';

export async function openFigureTemplate(): Promise<void> {
  const template = await vscode.window.showQuickPick(
    FIGURE_TEMPLATES.map(item => ({
      ...item,
      label: vscode.l10n.t(item.label),
      description: vscode.l10n.t(item.description),
    })),
    {
      title: vscode.l10n.t('Create a TSQX figure from a template'),
    }
  );
  if (!template) {
    return;
  }
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const destination = await vscode.window.showSaveDialog({
    defaultUri: workspaceRoot
      ? vscode.Uri.file(path.join(workspaceRoot, template.filename))
      : undefined,
    filters: { [vscode.l10n.t('TSQX figure')]: ['tsqx'] },
    title: vscode.l10n.t('Save the new TSQX figure'),
  });
  if (!destination) {
    return;
  }
  const destinationPath = destination.fsPath.toLowerCase().endsWith('.tsqx')
    ? destination.fsPath
    : `${destination.fsPath}.tsqx`;
  const destinationUri = vscode.Uri.file(destinationPath);
  await vscode.workspace.fs.writeFile(destinationUri, Buffer.from(template.content, 'utf8'));
  const document = await vscode.workspace.openTextDocument(destinationUri);
  await vscode.window.showTextDocument(document);
}
