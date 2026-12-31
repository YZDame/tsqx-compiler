import { buildRemediationHint, describeCheckCondition, inferDegeneracyKind } from './constraints.js';
import { lintTsqxSource } from './languageModel.js';
import {
  DIAGNOSTIC_CODES,
  type CoreDiagnostic,
  type DiagnosticCode,
  type SourceSpan,
} from './types.js';

export { DIAGNOSTIC_CODES };

export function createSyntaxDiagnostic(
  line: number,
  message: string,
  span?: SourceSpan
): CoreDiagnostic {
  return {
    code: DIAGNOSTIC_CODES.SYNTAX_ERROR,
    severity: 'error',
    stage: 'parse',
    message,
    line,
    span,
  };
}

export function createLintDiagnostics(source: string): CoreDiagnostic[] {
  const warnings = lintTsqxSource(source);
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const part of source.split(/\r?\n/)) {
    lineOffsets.push(offset);
    offset += part.length;
    if (source[offset] === '\r' && source[offset + 1] === '\n') {
      offset += 2;
    } else if (source[offset] === '\r' || source[offset] === '\n') {
      offset += 1;
    }
  }
  return warnings.map(warning => {
    const lineStart = lineOffsets[warning.line] ?? 0;
    return {
      code: warning.code,
      severity: 'warning',
      stage: 'lint',
      message: warning.message,
      line: warning.line + 1,
      span: {
        line: warning.line + 1,
        start: warning.start,
        end: warning.end,
        startOffset: lineStart + warning.start,
        endOffset: lineStart + warning.end,
      },
    };
  });
}

export function classifyEvalError(
  errorMessage: string,
  line?: number,
  span?: SourceSpan,
  objectId?: string
): CoreDiagnostic {
  const msg = errorMessage;
  let code: DiagnosticCode;
  let fallbackRequired = false;
  let stage: CoreDiagnostic['stage'] = 'eval';

  if (/Smooth paths require Asymptote/i.test(msg)) {
    code = DIAGNOSTIC_CODES.UNSUPPORTED_SMOOTH_PATH;
    fallbackRequired = true;
    stage = 'fallback';
  } else if (
    /\b(?:for|while|if)\b|imperative|function|Unsupported statement|include\b|\bassert\b|Unsupported assertion/i.test(msg)
  ) {
    code = DIAGNOSTIC_CODES.UNSUPPORTED_RAW_ASYMPTOTE;
    fallbackRequired = true;
    stage = 'fallback';
  } else if (/Empty scene/i.test(msg)) {
    code = DIAGNOSTIC_CODES.UNSUPPORTED_EMPTY_SCENE;
    fallbackRequired = true;
    stage = 'fallback';
  } else if (
    /insufficient path intersections|paths do not intersect|line does not intersect|coinciding with|did not find intersection|lies inside circle/i.test(msg)
  ) {
    code = DIAGNOSTIC_CODES.EVAL_INTERSECTION_MISSING;
  } else if (
    /Collinear points|Parallel lines|degenerate|zero vector|Division by zero|radius must be positive|ambiguous (?:internal|external) bisector/i.test(msg)
  ) {
    code = DIAGNOSTIC_CODES.EVAL_DEGENERATE;
  } else {
    code = DIAGNOSTIC_CODES.UNSUPPORTED_CONSTRUCT;
    fallbackRequired = true;
    stage = 'fallback';
  }

  const degeneracyKind = fallbackRequired ? undefined : inferDegeneracyKind(msg);
  const remediationHint = fallbackRequired ? undefined : buildRemediationHint(degeneracyKind ?? 'eval', line);

  return {
    code,
    severity: fallbackRequired ? 'info' : 'error',
    stage,
    message: msg,
    line,
    span,
    objectId,
    fallbackRequired,
    degeneracyKind,
    remediationHint,
  };
}

export function createAssertionDiagnostic(
  failure: {
    readonly line: number;
    readonly check: string;
    readonly message: string;
    readonly residual?: number;
    readonly tolerance?: number;
    readonly condition?: string;
    readonly remediationHint?: string;
  },
  span?: SourceSpan
): CoreDiagnostic {
  return {
    code: DIAGNOSTIC_CODES.EVAL_ASSERTION_FAILED,
    severity: 'error',
    stage: 'assert',
    message: failure.message,
    line: failure.line,
    span,
    check: failure.check,
    objectId: `raw:L${failure.line}`,
    verificationKind: 'numerical',
    residual: failure.residual,
    tolerance: failure.tolerance,
    condition: failure.condition ?? describeCheckCondition(failure.check),
    remediationHint: failure.remediationHint ?? buildRemediationHint(failure.check, failure.line),
  };
}
