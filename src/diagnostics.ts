import * as vscode from 'vscode';
import { CompilationResult } from './compiler';
import { lintTsqxSource } from './languageModel';

export function createSourceLintDiagnostics(sourceText: string): vscode.Diagnostic[] {
  return lintTsqxSource(sourceText).map(warning => {
    const range = new vscode.Range(warning.line, warning.start, warning.line, warning.end);
    const diagnostic = new vscode.Diagnostic(range, warning.message, vscode.DiagnosticSeverity.Warning);
    diagnostic.source = 'TSQX Compiler (lint)';
    if (warning.code) {
      diagnostic.code = warning.code;
    }
    return diagnostic;
  });
}

export function createDiagnosticEntries(
  tsqxFilePath: string,
  result: CompilationResult,
  sourceText?: string
): Map<string, vscode.Diagnostic[]> {
  const entries = new Map<string, vscode.Diagnostic[]>();
  entries.set(tsqxFilePath, sourceText ? createSourceLintDiagnostics(sourceText) : []);
  entries.set(result.asyPath, []);

  for (const issue of result.issues) {
    const targetPath = issue.targetPath || tsqxFilePath;
    const line = Math.max(0, (issue.line ?? 1) - 1);
    const column = Math.max(0, (issue.column ?? 1) - 1);
    const range = new vscode.Range(line, column, line, column + 1);
    const severity = issue.severity === 'error'
      ? vscode.DiagnosticSeverity.Error
      : vscode.DiagnosticSeverity.Warning;
    const diagnostic = new vscode.Diagnostic(range, issue.message, severity);
    diagnostic.source = `TSQX Compiler (${issue.stage})`;
    const diagnostics = entries.get(targetPath) ?? [];
    diagnostics.push(diagnostic);
    entries.set(targetPath, diagnostics);
  }

  // When the built-in transpiler provides an exact ASY -> TSQX line map, place
  // the diagnostic on the exact TSQX line; otherwise fall back to line 0 without
  // claiming a false line mapping, keeping a navigable link to the generated ASY.
  const asyErrors = result.success
    ? []
    : result.issues.filter(issue => issue.stage === 'asy' && issue.severity === 'error');
  const mappedAsyErrors = asyErrors.filter(issue => issue.sourceLine !== undefined);
  const surfacedErrors = mappedAsyErrors.length > 0 ? mappedAsyErrors : asyErrors.slice(0, 1);

  for (const asyError of surfacedErrors) {
    const mappedLine = asyError.sourceLine !== undefined ? Math.max(0, asyError.sourceLine - 1) : 0;
    const sourceMessage = asyError.line
      ? `Asymptote compilation failed (generated ASY line ${asyError.line}): ${asyError.message}`
      : `Asymptote compilation failed: ${asyError.message}`;
    const diagnostic = new vscode.Diagnostic(
      new vscode.Range(mappedLine, 0, mappedLine, 1),
      asyError.sourceLine !== undefined
        ? sourceMessage
        : `${sourceMessage}. Open the generated .asy file to inspect the error.`,
      vscode.DiagnosticSeverity.Error
    );
    diagnostic.source = 'TSQX Compiler (generated ASY)';
    if (asyError.line) {
      const generatedLocation = new vscode.Location(
        vscode.Uri.file(result.asyPath),
        new vscode.Position(
          Math.max(0, asyError.line - 1),
          Math.max(0, (asyError.column ?? 1) - 1)
        )
      );
      diagnostic.relatedInformation = [
        new vscode.DiagnosticRelatedInformation(
          generatedLocation,
          asyError.sourceLine !== undefined
            ? `Mapped from generated Asymptote line ${asyError.line}.`
            : 'Generated Asymptote error location (not a TSQX source line).'
        ),
      ];
    }
    entries.get(tsqxFilePath)?.push(diagnostic);
  }

  return entries;
}
