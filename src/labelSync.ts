import * as vscode from 'vscode';
import { createEditPatch, parseTranspilerArgs } from './core';

export interface LabelDirectionEditRequest {
  readonly targetId: string;
  readonly direction: string | null;
  readonly documentVersion?: number;
  readonly sourceLine?: number;
}

export interface LabelDirectionEditOutcome {
  readonly applied: boolean;
  readonly changed: boolean;
  readonly reason?: 'stale-version' | 'unsupported' | 'precondition-failed' | 'apply-failed';
  readonly message?: string;
  readonly patchCount?: number;
}

export async function applyLabelDirectionEdit(
  document: vscode.TextDocument,
  request: LabelDirectionEditRequest,
  extraArgs: readonly string[]
): Promise<LabelDirectionEditOutcome> {
  if (request.documentVersion !== undefined && document.version !== request.documentVersion) {
    return {
      applied: false,
      changed: false,
      reason: 'stale-version',
      message: vscode.l10n.t('Label edit skipped because the source changed. Preview refreshed.'),
    };
  }

  let parsedArgs: ReturnType<typeof parseTranspilerArgs> = {};
  try {
    parsedArgs = parseTranspilerArgs(extraArgs);
  } catch {
    parsedArgs = {};
  }

  const patchResult = createEditPatch(
    document.getText(),
    {
      kind: 'setLabelDirection',
      targetIdOrSymbol: request.targetId,
      direction: request.direction,
    },
    parsedArgs
  );

  if (!patchResult.ok) {
    return {
      applied: false,
      changed: false,
      reason: 'unsupported',
      message: vscode.l10n.t('This label is read-only and cannot be edited from the preview.'),
    };
  }

  if (patchResult.patches.length === 0) {
    return { applied: true, changed: false, patchCount: 0 };
  }

  if (request.documentVersion !== undefined && document.version !== request.documentVersion) {
    return {
      applied: false,
      changed: false,
      reason: 'stale-version',
      message: vscode.l10n.t('Label edit skipped because the source changed. Preview refreshed.'),
    };
  }

  const edit = new vscode.WorkspaceEdit();
  for (const patch of patchResult.patches) {
    const range = new vscode.Range(
      document.positionAt(patch.startOffset),
      document.positionAt(patch.endOffset)
    );
    if (document.getText(range) !== patch.expectedText) {
      return {
        applied: false,
        changed: false,
        reason: 'precondition-failed',
        message: vscode.l10n.t('Label edit skipped because the source changed. Preview refreshed.'),
      };
    }
    edit.replace(document.uri, range, patch.newText);
  }

  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    return {
      applied: false,
      changed: false,
      reason: 'apply-failed',
      message: vscode.l10n.t('Could not apply the label edit to the editor.'),
    };
  }

  return {
    applied: true,
    changed: true,
    patchCount: patchResult.patches.length,
  };
}
