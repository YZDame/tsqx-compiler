import * as vscode from 'vscode';
import { computeDrawStyleEdit, parseTranspilerArgs, type DrawStyleUpdate } from './core';

export interface DrawStyleEditRequest extends DrawStyleUpdate {
  readonly targetId: string;
  readonly documentVersion?: number;
  readonly sourceLine?: number;
}

export interface DrawStyleEditOutcome {
  readonly applied: boolean;
  readonly changed: boolean;
  readonly reason?: 'stale-version' | 'unsupported' | 'precondition-failed' | 'apply-failed';
  readonly message?: string;
  readonly patchCount?: number;
}

export async function applyDrawStyleEdit(
  document: vscode.TextDocument,
  request: DrawStyleEditRequest,
  extraArgs: readonly string[]
): Promise<DrawStyleEditOutcome> {
  if (request.documentVersion !== undefined && document.version !== request.documentVersion) {
    return {
      applied: false,
      changed: false,
      reason: 'stale-version',
      message: vscode.l10n.t('Style edit skipped because the source changed. Preview refreshed.'),
    };
  }

  let parsedArgs: ReturnType<typeof parseTranspilerArgs> = {};
  try {
    parsedArgs = parseTranspilerArgs(extraArgs);
  } catch {
    parsedArgs = {};
  }

  const patchResult = computeDrawStyleEdit(
    document.getText(),
    request.targetId,
    {
      outlineRole: request.outlineRole,
      fillRole: request.fillRole,
      explicitOutline: request.explicitOutline,
    },
    parsedArgs
  );

  if (!patchResult.ok) {
    return {
      applied: false,
      changed: false,
      reason: 'unsupported',
      message: vscode.l10n.t('This object is read-only and cannot be styled from the preview.'),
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
      message: vscode.l10n.t('Style edit skipped because the source changed. Preview refreshed.'),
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
        message: vscode.l10n.t('Style edit skipped because the source changed. Preview refreshed.'),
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
      message: vscode.l10n.t('Could not apply the style edit to the editor.'),
    };
  }

  return {
    applied: true,
    changed: true,
    patchCount: patchResult.patches.length,
  };
}
