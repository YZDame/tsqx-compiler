import * as vscode from 'vscode';
import { createEditPatch, parseTranspilerArgs, type FreePointEditValue } from './core';

export interface FreePointEditRequest {
  readonly targetId: string;
  readonly value: FreePointEditValue;
  readonly documentVersion?: number;
  readonly sourceLine?: number;
}

export interface FreePointEditOutcome {
  readonly applied: boolean;
  readonly changed: boolean;
  readonly reason?: 'stale-version' | 'unsupported' | 'precondition-failed' | 'apply-failed';
  readonly message?: string;
  readonly patchCount?: number;
}

export async function applyFreePointEdit(
  document: vscode.TextDocument,
  request: FreePointEditRequest,
  extraArgs: readonly string[]
): Promise<FreePointEditOutcome> {
  if (request.documentVersion !== undefined && document.version !== request.documentVersion) {
    return {
      applied: false,
      changed: false,
      reason: 'stale-version',
      message: vscode.l10n.t('Point edit skipped because the source changed. Preview refreshed.'),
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
      kind: 'setFreePoint',
      targetIdOrSymbol: request.targetId,
      value: request.value,
    },
    parsedArgs
  );

  if (!patchResult.ok) {
    return {
      applied: false,
      changed: false,
      reason: 'unsupported',
      message: vscode.l10n.t('This point is read-only and cannot be dragged from the preview.'),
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
      message: vscode.l10n.t('Point edit skipped because the source changed. Preview refreshed.'),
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
        message: vscode.l10n.t('Point edit skipped because the source changed. Preview refreshed.'),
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
      message: vscode.l10n.t('Could not apply the point edit to the editor.'),
    };
  }

  return {
    applied: true,
    changed: true,
    patchCount: patchResult.patches.length,
  };
}
