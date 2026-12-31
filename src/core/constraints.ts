import type { ParsedTsqxDocument } from './transpiler.js';
import {
  DIAGNOSTIC_CODES,
  type CoreDiagnostic,
  type DegeneracyKind,
  type DiagnosticCode,
  type SourceSpan,
} from './types.js';

export const NUMERICAL_CHECK_DISCLAIMER =
  'Numerical floating-point check only (not a formal mathematical theorem proof).';

export const DEFAULT_GEOMETRY_TOLERANCES = {
  checkDefault: 1e-6,
  checkCyclic: 1e-5,
  hardDegenerate: 1e-12,
  hardCollinearDet: 1e-14,
  nearZeroLength: 1e-3,
  coincidentPoints: 1e-4,
  nearParallelSin: 1e-2,
  nearCollinearAreaRatio: 1e-2,
  nearTangentRatio: 2e-2,
  nearConcentricRatio: 1e-2,
} as const;

export interface ConstraintCheckReport {
  readonly id: string;
  readonly line: number;
  readonly span?: SourceSpan;
  readonly check: string;
  readonly label: string;
  readonly passed: boolean;
  readonly degenerate: boolean;
  readonly residual?: number;
  readonly tolerance: number;
  readonly condition: string;
  readonly message: string;
  readonly verificationKind: 'numerical';
  readonly remediationHint?: string;
}

export interface DegeneracyFinding {
  readonly kind: DegeneracyKind;
  readonly severity: 'error' | 'warning';
  readonly code: DiagnosticCode;
  readonly line?: number;
  readonly span?: SourceSpan;
  readonly message: string;
  readonly metric?: number;
  readonly threshold?: number;
  readonly relatedPoints?: readonly string[];
  readonly remediationHint: string;
}

export interface GeometryConstraintReport {
  readonly verificationKind: 'numerical';
  readonly isFormalProof: false;
  readonly disclaimer: string;
  readonly status: 'valid' | 'warning' | 'failed' | 'degenerate';
  readonly checks: readonly ConstraintCheckReport[];
  readonly passedCount: number;
  readonly failedCount: number;
  readonly degeneracies: readonly DegeneracyFinding[];
  readonly diagnostics: readonly CoreDiagnostic[];
}

export interface NativeConstraintInput {
  readonly supported: boolean;
  readonly reason?: string;
  readonly checks?: readonly ConstraintCheckReport[];
  readonly degeneracies?: readonly DegeneracyFinding[];
  readonly diagnostics: readonly CoreDiagnostic[];
  readonly scene?: {
    readonly points: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  };
}

export function describeCheckCondition(check: string): string {
  switch (check) {
    case 'check_perp':
      return '|dot(unit(B - A), unit(D - C))| < tol';
    case 'check_parallel':
      return '|cross(unit(B - A), unit(D - C))| < tol';
    case 'check_collinear':
      return '|cross(B - A, C - A)| / max(|AB|, |AC|, |BC|, 1)^2 < tol';
    case 'check_on_circle':
      return '||PO| - |AO|| / max(|AO|, 1) < tol';
    case 'check_cyclic':
      return '||DO| - |AO|| / max(|AO|, 1) < tol (O = circumcenter(A, B, C))';
    case 'check_equal_dist':
      return '||AB| - |CD|| / max(|AB|, |CD|, 1) < tol';
    default:
      return 'Numerical geometric invariant assertion';
  }
}

export function buildRemediationHint(kindOrCheck: string, line?: number): string {
  const loc = line !== undefined ? ` on line ${line}` : '';
  switch (kindOrCheck) {
    case 'zero-length':
      return `Ensure the defining endpoints${loc} are distinct so direction and segment length stay well-defined.`;
    case 'coincident-points':
      return 'Separate coincident named points or remove redundant point definitions to avoid unstable constructions.';
    case 'parallel-lines':
      return `Lines${loc} are parallel or nearly parallel; adjust free points or avoid intersecting them at a finite point.`;
    case 'tangency-small-discriminant':
      return `Curve intersection or tangent construction${loc} is near tangency (small discriminant); double-check point placement and branch choice.`;
    case 'collinear-points':
      return `Vertices${loc} are collinear or nearly collinear; circumcenter, orthocenter, and excenter become unbounded in that limit.`;
    case 'concentric-circles':
      return `Circle centers${loc} coincide or nearly coincide; radical axis is undefined for concentric circles.`;
    case 'intersection-missing':
      return `No sufficient intersection was found${loc}; verify circle radii/distances or prefer otherPt/other when excluding a known vertex.`;
    case 'branch-switch':
      return `A two-candidate intersection switched branches${loc}; consider using otherPt/other relative to a known vertex or constraining the drag range.`;
    case 'check_perp':
      return `Verify the construction${loc} yields perpendicular segments (check argument order and non-zero segment lengths); numerical check only.`;
    case 'check_parallel':
      return `Verify the construction${loc} yields parallel segments (check argument order and non-zero segment lengths); numerical check only.`;
    case 'check_collinear':
      return `Verify all three points${loc} lie on a common line under the stated hypotheses; adjust free points only if the figure disagrees with the problem statement.`;
    case 'check_on_circle':
      return `Verify the point, center, and radius point order (P, O, A)${loc}; numerical check only.`;
    case 'check_cyclic':
      return `Verify the first three points are non-collinear and the fourth lies on their circumcircle${loc}; numerical check only.`;
    case 'check_equal_dist':
      return `Verify segment endpoint pairs (A, B, C, D)${loc} represent equal distances in the problem statement; numerical check only.`;
    default:
      return `Inspect the geometric construction${loc} for degenerate inputs or wrong argument order; do not guess missing hypotheses.`;
  }
}

export function inferDegeneracyKind(message: string): DegeneracyKind | undefined {
  if (/insufficient path intersections|paths do not intersect|line does not intersect|coinciding with|did not find intersection|lies inside circle/i.test(message)) {
    return 'intersection-missing';
  }
  if (/radical axis|concentric/i.test(message)) {
    return 'concentric-circles';
  }
  if (/collinear/i.test(message)) {
    return 'collinear-points';
  }
  if (/parallel/i.test(message)) {
    return 'parallel-lines';
  }
  if (/coincident/i.test(message)) {
    return 'coincident-points';
  }
  if (/zero vector|zero length|degenerate (?:line|reference line|angle|segment)|radius must be positive|A == B|Division by zero/i.test(message)) {
    return 'zero-length';
  }
  if (/tangent|discriminant/i.test(message)) {
    return 'tangency-small-discriminant';
  }
  return undefined;
}

export function detectCoincidentNamedPoints(
  doc: ParsedTsqxDocument,
  points: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
  threshold: number = DEFAULT_GEOMETRY_TOLERANCES.coincidentPoints
): DegeneracyFinding[] {
  const entries: Array<{ name: string; asyName: string; line: number; span?: SourceSpan; point: { x: number; y: number } }> = [];
  const seen = new Set<string>();

  for (const stmt of doc.statements) {
    if (stmt.kind === 'point') {
      const p = points[stmt.asyName];
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && !seen.has(stmt.asyName)) {
        seen.add(stmt.asyName);
        entries.push({ name: stmt.name, asyName: stmt.asyName, line: stmt.line, span: stmt.nameSpan, point: p });
      }
    } else if (stmt.kind === 'special') {
      for (const vertex of stmt.points) {
        const p = points[vertex.asyName];
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && !seen.has(vertex.asyName)) {
          seen.add(vertex.asyName);
          entries.push({ name: vertex.name, asyName: vertex.asyName, line: stmt.line, span: vertex.nameSpan, point: p });
        }
      }
    }
  }

  const findings: DegeneracyFinding[] = [];
  for (let i = 0; i < entries.length && findings.length < 5; i += 1) {
    for (let j = i + 1; j < entries.length && findings.length < 5; j += 1) {
      const a = entries[i];
      const b = entries[j];
      const dist = Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y);
      if (dist < threshold) {
        findings.push({
          kind: 'coincident-points',
          severity: 'warning',
          code: DIAGNOSTIC_CODES.EVAL_NEAR_DEGENERATE,
          line: b.line,
          span: b.span,
          message: `Points ${a.name} and ${b.name} are coincident or nearly coincident (distance ${dist.toExponential(2)} < ${threshold.toExponential(0)}).`,
          metric: dist,
          threshold,
          relatedPoints: [a.name, b.name],
          remediationHint: buildRemediationHint('coincident-points', b.line),
        });
      }
    }
  }
  return findings;
}

export function buildConstraintReport(
  evalResult: NativeConstraintInput,
  doc?: ParsedTsqxDocument
): GeometryConstraintReport {
  const checks = evalResult.checks ?? [];
  const passedCount = checks.filter(c => c.passed).length;
  const failedCount = checks.filter(c => !c.passed).length;

  const degeneracies: DegeneracyFinding[] = [...(evalResult.degeneracies ?? [])];
  if (evalResult.degeneracies === undefined && evalResult.supported && evalResult.scene && doc) {
    degeneracies.push(...detectCoincidentNamedPoints(doc, evalResult.scene.points));
  }
  if (!evalResult.supported) {
    const hardDiag = evalResult.diagnostics.find(
      d => (d.code === DIAGNOSTIC_CODES.EVAL_DEGENERATE || d.code === DIAGNOSTIC_CODES.EVAL_INTERSECTION_MISSING)
    );
    if (hardDiag && !degeneracies.some(d => d.severity === 'error' && d.line === hardDiag.line)) {
      const kind = hardDiag.degeneracyKind ?? inferDegeneracyKind(hardDiag.message) ?? 'zero-length';
      degeneracies.push({
        kind,
        severity: 'error',
        code: hardDiag.code,
        line: hardDiag.line,
        span: hardDiag.span,
        message: hardDiag.message,
        remediationHint: hardDiag.remediationHint ?? buildRemediationHint(kind, hardDiag.line),
      });
    }
  }

  const hasHardDegeneracy = degeneracies.some(d => d.severity === 'error');
  const hasWarning = degeneracies.some(d => d.severity === 'warning');
  const status: GeometryConstraintReport['status'] = hasHardDegeneracy
    ? 'degenerate'
    : failedCount > 0
      ? 'failed'
      : hasWarning
        ? 'warning'
        : 'valid';

  return {
    verificationKind: 'numerical',
    isFormalProof: false,
    disclaimer: NUMERICAL_CHECK_DISCLAIMER,
    status,
    checks,
    passedCount,
    failedCount,
    degeneracies,
    diagnostics: evalResult.diagnostics,
  };
}
