import {
  buildRemediationHint,
  DEFAULT_GEOMETRY_TOLERANCES,
  describeCheckCondition,
  detectCoincidentNamedPoints,
  type ConstraintCheckReport,
  type DegeneracyFinding,
} from './constraints.js';
import { buildDependencyGraph, getTransitiveDependents } from './dependency.js';
import { classifyEvalError, createAssertionDiagnostic, createSyntaxDiagnostic } from './diagnostics.js';
import {
  DASHED,
  DOTTED,
  grayHex,
  NAMED_COLORS,
  parseSizeToPt,
  semanticPens,
  THEME_SPECS,
  type PenValue,
  type ThemeSpec,
  type TsqxThemePreset,
} from './themes.js';
import {
  parseTranspilerArgs,
  parseTsqxDocument,
  transpileTsqxWithSourceMap,
  TranspileSyntaxError,
  type ParsedDrawStatement,
  type ParsedPointStatement,
  type ParsedRawStatement,
  type ParsedSpecialStatement,
  type ParsedTsqxDocument,
} from './transpiler.js';
import {
  DIAGNOSTIC_CODES,
  type CoreDiagnostic,
  type DegeneracyKind,
  type DependencyGraph,
  type GlyphProvider,
  type LabelEditReadOnlyReason,
  type NativeIntersectionRecord,
  type NativeSceneLayout,
  type PointEditReadOnlyReason,
  type SourceSpan,
} from './types.js';

export { NAMED_COLORS, parseSizeToPt, semanticPens, type PenValue };

export interface Pair2D {
  readonly x: number;
  readonly y: number;
}

export interface Affine2D {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}

export interface PolyPath {
  readonly kind: 'poly';
  readonly points: readonly Pair2D[];
  readonly closed: boolean;
}

export interface CirclePath {
  readonly kind: 'circle';
  readonly center: Pair2D;
  readonly radius: number;
}

export interface ArcPath {
  readonly kind: 'arc';
  readonly center: Pair2D;
  readonly radius: number;
  readonly startDeg: number;
  readonly endDeg: number;
}

export type PrimitivePath = PolyPath | CirclePath | ArcPath;

export interface PathValue {
  readonly kind: 'path';
  readonly primitives: readonly PrimitivePath[];
}

type EvalValue =
  | { readonly kind: 'real'; readonly value: number }
  | { readonly kind: 'pair'; readonly x: number; readonly y: number }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'transform'; readonly m: Affine2D }
  | PathValue
  | PenValue;

export interface NativeShape {
  readonly id: string;
  readonly primitive: PrimitivePath;
  readonly stroke?: { color: string; width: number; dash?: readonly number[]; opacity?: number };
  readonly fill?: { color: string; opacity: number };
  readonly sourceLine: number;
  readonly sourceSpan?: SourceSpan;
  readonly semanticRole?: string;
  readonly targetId?: string;
  readonly editable?: boolean;
  readonly readOnlyReason?: 'raw-asymptote' | 'unsupported-syntax';
  readonly shapeKind?: 'segment' | 'polygon' | 'circle' | 'arc' | 'mark' | 'path';
}

export interface NativeDot {
  readonly id: string;
  readonly point: Pair2D;
  readonly radiusPt: number;
  readonly color: string;
  readonly pointName?: string;
  readonly sourceLine: number;
  readonly sourceSpan?: SourceSpan;
  readonly targetId?: string;
  readonly editable?: boolean;
  readonly freePointKind?: 'coords' | 'dir';
  readonly readOnlyReason?: PointEditReadOnlyReason;
  readonly dependentCount?: number;
}

export interface NativeLabel {
  readonly id: string;
  readonly tex: string;
  readonly point: Pair2D;
  readonly direction: Pair2D;
  readonly fontSizePt: number;
  readonly color: string;
  readonly pointName?: string;
  readonly sourceLine: number;
  readonly sourceSpan?: SourceSpan;
  readonly targetId?: string;
  readonly editable?: boolean;
  readonly readOnlyReason?: LabelEditReadOnlyReason;
  readonly directionText?: string;
}

export interface NativeAssertionFailure {
  readonly line: number;
  readonly check: string;
  readonly message: string;
}

export interface NativeAssertionResult {
  readonly line: number;
  readonly check: string;
  readonly message: string;
  readonly passed: boolean;
}

export interface NativeScene {
  readonly widthPt: number;
  readonly theme: TsqxThemePreset;
  readonly fontSizePt: number;
  readonly textColor: string;
  readonly shapes: readonly NativeShape[];
  readonly dots: readonly NativeDot[];
  readonly labels: readonly NativeLabel[];
  readonly points: Record<string, Pair2D>;
  readonly intersections?: readonly NativeIntersectionRecord[];
}

export interface NativeEvaluateResult {
  readonly supported: boolean;
  readonly reason?: string;
  readonly syntaxError?: { line: number; message: string };
  readonly assertions: readonly NativeAssertionFailure[];
  readonly passedAssertions?: readonly NativeAssertionResult[];
  readonly checks?: readonly ConstraintCheckReport[];
  readonly degeneracies?: readonly DegeneracyFinding[];
  readonly diagnostics: readonly CoreDiagnostic[];
  readonly dependencies?: DependencyGraph;
  readonly scene?: NativeScene;
}

export interface RenderNativeSvgOptions {
  readonly fixedLayout?: NativeSceneLayout;
}

export interface NativeSvgOutput {
  readonly svg: string;
  readonly missingLabels: readonly string[];
  readonly fontSizePt: number;
  readonly layout: NativeSceneLayout;
}

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

const COMPASS_DIRS: Readonly<Record<string, Pair2D>> = {
  N: { x: 0, y: 1 },
  S: { x: 0, y: -1 },
  E: { x: 1, y: 0 },
  W: { x: -1, y: 0 },
  NE: { x: Math.SQRT1_2, y: Math.SQRT1_2 },
  NW: { x: -Math.SQRT1_2, y: Math.SQRT1_2 },
  SE: { x: Math.SQRT1_2, y: -Math.SQRT1_2 },
  SW: { x: -Math.SQRT1_2, y: -Math.SQRT1_2 },
  NNE: { x: Math.sin(22.5 * RAD), y: Math.cos(22.5 * RAD) },
  ENE: { x: Math.cos(22.5 * RAD), y: Math.sin(22.5 * RAD) },
  ESE: { x: Math.cos(22.5 * RAD), y: -Math.sin(22.5 * RAD) },
  SSE: { x: Math.sin(22.5 * RAD), y: -Math.cos(22.5 * RAD) },
  SSW: { x: -Math.sin(22.5 * RAD), y: -Math.cos(22.5 * RAD) },
  WSW: { x: -Math.cos(22.5 * RAD), y: -Math.sin(22.5 * RAD) },
  WNW: { x: -Math.cos(22.5 * RAD), y: Math.sin(22.5 * RAD) },
  NNW: { x: -Math.sin(22.5 * RAD), y: Math.cos(22.5 * RAD) },
};


// ============================================================================
// Pure 2D Euclidean Geometry Primitives (matching geometry.asy & ldgeo.asy)
// ============================================================================
const pt = (x: number, y: number): Pair2D => ({ x, y });
const add = (a: Pair2D, b: Pair2D): Pair2D => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Pair2D, b: Pair2D): Pair2D => ({ x: a.x - b.x, y: a.y - b.y });
const scalePt = (s: number, a: Pair2D): Pair2D => ({ x: s * a.x, y: s * a.y });
const dot2 = (a: Pair2D, b: Pair2D): number => a.x * b.x + a.y * b.y;
const cross2 = (a: Pair2D, b: Pair2D): number => a.x * b.y - a.y * b.x;
const abs2 = (a: Pair2D): number => Math.hypot(a.x, a.y);
const unitPt = (a: Pair2D): Pair2D => {
  const len = abs2(a);
  if (len <= 1e-15) {
    return pt(0, 0);
  }
  return pt(a.x / len, a.y / len);
};
const dirDeg = (deg: number): Pair2D => pt(Math.cos(deg * RAD), Math.sin(deg * RAD));
const rot90 = (a: Pair2D): Pair2D => pt(-a.y, a.x);

type GeometryWarnFn = (kind: DegeneracyKind, message: string, metric: number, threshold: number) => void;

function circumcenter(A: Pair2D, B: Pair2D, C: Pair2D, onWarn?: GeometryWarnFn): Pair2D {
  const u = sub(B, A);
  const v = sub(C, A);
  const area2 = Math.abs(cross2(u, v));
  const det = 2 * cross2(u, v);
  if (Math.abs(det) < DEFAULT_GEOMETRY_TOLERANCES.hardCollinearDet) {
    throw new Error('Collinear points have no finite circumcenter');
  }
  const scale = Math.max(abs2(u), abs2(v), abs2(sub(C, B)), 1e-6);
  const ratio = area2 / (scale * scale);
  if (onWarn && ratio < DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio) {
    onWarn(
      'collinear-points',
      `Points are nearly collinear (area ratio ${ratio.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio}); circumcenter may be numerically unstable.`,
      ratio,
      DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio
    );
  }
  const u2 = dot2(u, u);
  const v2 = dot2(v, v);
  return add(A, pt((v.y * u2 - u.y * v2) / det, (u.x * v2 - v.x * u2) / det));
}

function incenter(A: Pair2D, B: Pair2D, C: Pair2D, onWarn?: GeometryWarnFn): Pair2D {
  const a = abs2(sub(B, C));
  const b = abs2(sub(C, A));
  const c = abs2(sub(A, B));
  const s = a + b + c;
  if (s < DEFAULT_GEOMETRY_TOLERANCES.hardCollinearDet) {
    throw new Error('Degenerate triangle: coincident points have no finite incenter');
  }
  const scale = Math.max(a, b, c, 1e-6);
  const ratio = Math.abs(cross2(sub(B, A), sub(C, A))) / (scale * scale);
  if (onWarn && ratio < DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio) {
    onWarn(
      'collinear-points',
      `Triangle vertices are nearly collinear (area ratio ${ratio.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio}).`,
      ratio,
      DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio
    );
  }
  return pt((a * A.x + b * B.x + c * C.x) / s, (a * A.y + b * B.y + c * C.y) / s);
}

function excenter(A: Pair2D, B: Pair2D, C: Pair2D, onWarn?: GeometryWarnFn): Pair2D {
  const a = abs2(sub(B, C));
  const b = abs2(sub(C, A));
  const c = abs2(sub(A, B));
  const s = -a + b + c;
  if (Math.abs(s) < DEFAULT_GEOMETRY_TOLERANCES.hardCollinearDet) {
    throw new Error('Degenerate triangle: collinear points have no finite excenter');
  }
  const scale = Math.max(a, b, c, 1e-6);
  const ratio = Math.abs(cross2(sub(B, A), sub(C, A))) / (scale * scale);
  if (onWarn && ratio < DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio) {
    onWarn(
      'collinear-points',
      `Triangle vertices are nearly collinear (area ratio ${ratio.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio}); excenter may be numerically unstable.`,
      ratio,
      DEFAULT_GEOMETRY_TOLERANCES.nearCollinearAreaRatio
    );
  }
  return pt((-a * A.x + b * B.x + c * C.x) / s, (-a * A.y + b * B.y + c * C.y) / s);
}

function orthocenter(A: Pair2D, B: Pair2D, C: Pair2D, onWarn?: GeometryWarnFn): Pair2D {
  const O = circumcenter(A, B, C, onWarn);
  return sub(add(add(A, B), C), scalePt(2, O));
}

function centroid(A: Pair2D, B: Pair2D, C: Pair2D): Pair2D {
  return pt((A.x + B.x + C.x) / 3, (A.y + B.y + C.y) / 3);
}

function foot(P: Pair2D, A: Pair2D, B: Pair2D, onWarn?: GeometryWarnFn): Pair2D {
  const ab = sub(B, A);
  const len = abs2(ab);
  if (len < DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength) {
    onWarn?.(
      'zero-length',
      `Reference segment for foot() is zero or nearly zero length (${len.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength}).`,
      len,
      DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength
    );
  }
  const denom = dot2(ab, ab);
  if (denom < 1e-18) {
    return A;
  }
  const t = dot2(sub(P, A), ab) / denom;
  return add(A, scalePt(t, ab));
}

function extension(A: Pair2D, B: Pair2D, C: Pair2D, D: Pair2D, onWarn?: GeometryWarnFn): Pair2D {
  const r = sub(B, A);
  const s = sub(D, C);
  const lenR = abs2(r);
  const lenS = abs2(s);
  if (lenR < DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate || lenS < DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
    throw new Error('Degenerate line in extension(): zero-length defining segment');
  }
  const denom = cross2(r, s);
  const sinAngle = Math.abs(denom) / (lenR * lenS);
  if (Math.abs(denom) < DEFAULT_GEOMETRY_TOLERANCES.hardCollinearDet) {
    throw new Error('Parallel lines have no finite intersection');
  }
  if (onWarn && sinAngle < DEFAULT_GEOMETRY_TOLERANCES.nearParallelSin) {
    onWarn(
      'parallel-lines',
      `Lines in extension() are nearly parallel (|sin(θ)| = ${sinAngle.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearParallelSin}); intersection may be unstable.`,
      sinAngle,
      DEFAULT_GEOMETRY_TOLERANCES.nearParallelSin
    );
  }
  const t = cross2(sub(C, A), s) / denom;
  return add(A, scalePt(t, r));
}

function applyAffine(m: Affine2D, p: Pair2D): Pair2D {
  return pt(m.a * p.x + m.b * p.y + m.tx, m.c * p.x + m.d * p.y + m.ty);
}

function composeAffine(m1: Affine2D, m2: Affine2D): Affine2D {
  return {
    a: m1.a * m2.a + m1.b * m2.c,
    b: m1.a * m2.b + m1.b * m2.d,
    c: m1.c * m2.a + m1.d * m2.c,
    d: m1.c * m2.b + m1.d * m2.d,
    tx: m1.a * m2.tx + m1.b * m2.ty + m1.tx,
    ty: m1.c * m2.tx + m1.d * m2.ty + m1.ty,
  };
}

function rotateTransform(deg: number, center: Pair2D = pt(0, 0)): Affine2D {
  const c = Math.cos(deg * RAD);
  const s = Math.sin(deg * RAD);
  return {
    a: c,
    b: -s,
    c: s,
    d: c,
    tx: center.x - c * center.x + s * center.y,
    ty: center.y - s * center.x - c * center.y,
  };
}

function reflectTransform(A: Pair2D, B: Pair2D, onWarn?: GeometryWarnFn): Affine2D {
  const len = abs2(sub(B, A));
  if (len < DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength) {
    onWarn?.(
      'zero-length',
      `Reflection/projection axis segment is zero or nearly zero length (${len.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength}).`,
      len,
      DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength
    );
  }
  const u = unitPt(sub(B, A));
  const a = 2 * u.x * u.x - 1;
  const b = 2 * u.x * u.y;
  const d = 2 * u.y * u.y - 1;
  return {
    a,
    b,
    c: b,
    d,
    tx: A.x - (a * A.x + b * A.y),
    ty: A.y - (b * A.x + d * A.y),
  };
}

function shiftTransform(v: Pair2D): Affine2D {
  return { a: 1, b: 0, c: 0, d: 1, tx: v.x, ty: v.y };
}

function scaleTransform(s: number): Affine2D {
  return { a: s, b: 0, c: 0, d: s, tx: 0, ty: 0 };
}

function applyTransformToPath(m: Affine2D, pathVal: PathValue): PathValue {
  const detScale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
  return {
    kind: 'path',
    primitives: pathVal.primitives.map(prim => {
      if (prim.kind === 'circle') {
        return { kind: 'circle', center: applyAffine(m, prim.center), radius: prim.radius * detScale };
      }
      if (prim.kind === 'arc') {
        const pts: Pair2D[] = [];
        const steps = 32;
        for (let i = 0; i <= steps; i += 1) {
          const ang = prim.startDeg + ((prim.endDeg - prim.startDeg) * i) / steps;
          pts.push(applyAffine(m, add(prim.center, scalePt(prim.radius, dirDeg(ang)))));
        }
        return { kind: 'poly', points: pts, closed: false };
      }
      return {
        kind: 'poly',
        points: prim.points.map(p => applyAffine(m, p)),
        closed: prim.closed,
      };
    }),
  };
}

function intersectSegmentSegment(A: Pair2D, B: Pair2D, C: Pair2D, D: Pair2D, onWarn?: GeometryWarnFn): Pair2D[] {
  const r = sub(B, A);
  const s = sub(D, C);
  const denom = cross2(r, s);
  const lenProduct = abs2(r) * abs2(s);
  if (Math.abs(denom) < DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
    return [];
  }
  if (onWarn && lenProduct > 1e-18) {
    const sinAngle = Math.abs(denom) / lenProduct;
    if (sinAngle < DEFAULT_GEOMETRY_TOLERANCES.nearParallelSin) {
      onWarn(
        'parallel-lines',
        `Segments are nearly parallel (|sin(θ)| = ${sinAngle.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearParallelSin}).`,
        sinAngle,
        DEFAULT_GEOMETRY_TOLERANCES.nearParallelSin
      );
    }
  }
  const ca = sub(C, A);
  const t = cross2(ca, s) / denom;
  const u = cross2(ca, r) / denom;
  if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
    return [add(A, scalePt(t, r))];
  }
  return [];
}

function intersectSegmentCircle(
  A: Pair2D,
  B: Pair2D,
  center: Pair2D,
  radius: number,
  infiniteLine = false,
  onWarn?: GeometryWarnFn
): Pair2D[] {
  const d = sub(B, A);
  const f = sub(A, center);
  const a = dot2(d, d);
  if (a < 1e-18) {
    return [];
  }
  const b = 2 * dot2(f, d);
  const c = dot2(f, f) - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < -1e-9) {
    return [];
  }
  const root = Math.sqrt(Math.max(0, disc));
  const halfDiscNorm = root / (2 * Math.sqrt(a) * Math.max(radius, 1));
  if (onWarn && halfDiscNorm < DEFAULT_GEOMETRY_TOLERANCES.nearTangentRatio) {
    onWarn(
      'tangency-small-discriminant',
      `Line-circle intersection is tangent or near-tangent (h/max(r,1) = ${halfDiscNorm.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearTangentRatio}).`,
      halfDiscNorm,
      DEFAULT_GEOMETRY_TOLERANCES.nearTangentRatio
    );
  }
  const ts = root < 1e-11 ? [-b / (2 * a)] : [(-b - root) / (2 * a), (-b + root) / (2 * a)];
  const hits: Pair2D[] = [];
  for (const t of ts) {
    if (infiniteLine || (t >= -1e-9 && t <= 1 + 1e-9)) {
      hits.push(add(A, scalePt(t, d)));
    }
  }
  return hits;
}

function intersectCircleCircle(
  c1: Pair2D,
  r1: number,
  c2: Pair2D,
  r2: number,
  onWarn?: GeometryWarnFn
): Pair2D[] {
  const diff = sub(c2, c1);
  const d = abs2(diff);
  if (d < DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) {
    return [];
  }
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(hSq);
  const hNorm = h / Math.max(r1, r2, 1);
  if (onWarn && hNorm < DEFAULT_GEOMETRY_TOLERANCES.nearTangentRatio) {
    onWarn(
      'tangency-small-discriminant',
      `Circle-circle intersection is tangent or near-tangent (h/max(r1,r2,1) = ${hNorm.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearTangentRatio}).`,
      hNorm,
      DEFAULT_GEOMETRY_TOLERANCES.nearTangentRatio
    );
  }
  const u = scalePt(1 / d, diff);
  const mid = add(c1, scalePt(a, u));
  if (h < 1e-10) {
    return [mid];
  }
  const perp = rot90(u);
  return [add(mid, scalePt(h, perp)), sub(mid, scalePt(h, perp))];
}

function dedupePoints(points: Pair2D[]): Pair2D[] {
  const unique: Pair2D[] = [];
  for (const p of points) {
    if (!unique.some(q => abs2(sub(p, q)) < 1e-7)) {
      unique.push(p);
    }
  }
  return unique;
}

function pathSegments(prim: PolyPath): Array<[Pair2D, Pair2D]> {
  const segs: Array<[Pair2D, Pair2D]> = [];
  for (let i = 0; i + 1 < prim.points.length; i += 1) {
    segs.push([prim.points[i], prim.points[i + 1]]);
  }
  if (prim.closed && prim.points.length >= 2) {
    segs.push([prim.points[prim.points.length - 1], prim.points[0]]);
  }
  return segs;
}

function intersectPaths(p: PathValue, q: PathValue, onWarn?: GeometryWarnFn): Pair2D[] {
  const hits: Pair2D[] = [];
  for (const a of p.primitives) {
    for (const b of q.primitives) {
      if (a.kind === 'circle' && b.kind === 'circle') {
        hits.push(...intersectCircleCircle(a.center, a.radius, b.center, b.radius, onWarn));
      } else if (a.kind === 'circle' && b.kind === 'poly') {
        for (const [s1, s2] of pathSegments(b)) {
          hits.push(...intersectSegmentCircle(s1, s2, a.center, a.radius, false, onWarn));
        }
      } else if (a.kind === 'poly' && b.kind === 'circle') {
        for (const [s1, s2] of pathSegments(a)) {
          hits.push(...intersectSegmentCircle(s1, s2, b.center, b.radius, false, onWarn));
        }
      } else if (a.kind === 'poly' && b.kind === 'poly') {
        for (const [a1, a2] of pathSegments(a)) {
          for (const [b1, b2] of pathSegments(b)) {
            hits.push(...intersectSegmentSegment(a1, a2, b1, b2, onWarn));
          }
        }
      }
    }
  }
  return dedupePoints(hits);
}

function combinePens(a: PenValue, b: PenValue): PenValue {
  return {
    kind: 'pen',
    color: b.color ?? a.color,
    width: b.width ?? a.width,
    dash: b.dash ?? a.dash,
    opacity: b.opacity ?? a.opacity,
    fontSizePt: b.fontSizePt ?? a.fontSizePt,
  };
}

// ============================================================================
// Minimal Recursive-Descent Parser for Transpiled Asymptote Subset
// ============================================================================
type LexKind = 'num' | 'str' | 'id' | 'op' | 'punct' | 'eof';
interface LexToken {
  readonly kind: LexKind;
  readonly text: string;
}

function lexAsyExpr(input: string): LexToken[] {
  const tokens: LexToken[] = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && input[i + 1] === '/') {
      break;
    }
    if (ch === '"') {
      // Asymptote double-quoted strings preserve TeX backslashes verbatim.
      const end = input.indexOf('"', i + 1);
      if (end === -1) {
        throw new UnsupportedConstructError('Unterminated string');
      }
      tokens.push({ kind: 'str', text: input.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(input[i + 1] || ''))) {
      let j = i;
      while (j < n && /[\d.]/.test(input[j])) {
        if (input[j] === '.' && input[j + 1] === '.') {
          break;
        }
        j += 1;
      }
      if (j < n && (input[j] === 'e' || input[j] === 'E')) {
        j += 1;
        if (input[j] === '+' || input[j] === '-') {
          j += 1;
        }
        while (j < n && /\d/.test(input[j])) {
          j += 1;
        }
      }
      tokens.push({ kind: 'num', text: input.slice(i, j) });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_.]/.test(input[j])) {
        if (input[j] === '.' && input[j + 1] === '.') {
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'id', text: input.slice(i, j) });
      i = j;
      continue;
    }
    const two = input.slice(i, i + 2);
    if (two === '--' || two === '..' || two === '^^') {
      tokens.push({ kind: 'op', text: two });
      i += 2;
      continue;
    }
    if ('+-*/='.includes(ch)) {
      tokens.push({ kind: 'op', text: ch });
      i += 1;
      continue;
    }
    if ('(),;[]'.includes(ch)) {
      tokens.push({ kind: 'punct', text: ch });
      i += 1;
      continue;
    }
    throw new UnsupportedConstructError(`Unsupported token "${ch}"`);
  }
  tokens.push({ kind: 'eof', text: '' });
  return tokens;
}

class UnsupportedConstructError extends Error {}

class EvalContext {
  readonly vars = new Map<string, EvalValue>();
  readonly points: Record<string, Pair2D> = {};
  readonly shapes: NativeShape[] = [];
  readonly dots: NativeDot[] = [];
  readonly labels: NativeLabel[] = [];
  readonly assertions: NativeAssertionFailure[] = [];
  readonly passedAssertions: NativeAssertionResult[] = [];
  readonly checkReports: ConstraintCheckReport[] = [];
  readonly degeneracies: DegeneracyFinding[] = [];
  private readonly degeneracyKeys = new Set<string>();
  readonly shapeLineCounts = new Map<number, number>();
  readonly dotCounts = new Map<string, number>();
  readonly labelCounts = new Map<string, number>();
  readonly intersections: NativeIntersectionRecord[] = [];
  readonly intersectionCounts = new Map<string, number>();
  readonly pointByLine = new Map<number, ParsedPointStatement>();
  readonly drawByLine = new Map<number, ParsedDrawStatement>();
  readonly specialByLine = new Map<number, ParsedSpecialStatement>();
  readonly rawByLine = new Map<number, ParsedRawStatement>();

  recordWarning(
    kind: DegeneracyKind,
    sourceLine: number,
    message: string,
    metric?: number,
    threshold?: number,
    relatedPoints?: readonly string[]
  ): void {
    const key = `${kind}:L${sourceLine}`;
    if (this.degeneracyKeys.has(key)) {
      return;
    }
    this.degeneracyKeys.add(key);
    const rawStmt = this.rawByLine.get(sourceLine);
    const ptStmt = this.pointByLine.get(sourceLine);
    const drawStmt = this.drawByLine.get(sourceLine);
    this.degeneracies.push({
      kind,
      severity: 'warning',
      code: DIAGNOSTIC_CODES.EVAL_NEAR_DEGENERATE,
      line: sourceLine,
      span: rawStmt?.codeSpan ?? ptStmt?.codeSpan ?? drawStmt?.codeSpan,
      message,
      metric,
      threshold,
      relatedPoints,
      remediationHint: buildRemediationHint(kind, sourceLine),
    });
  }

  warnFn(sourceLine: number): GeometryWarnFn {
    return (kind, message, metric, threshold) => {
      this.recordWarning(kind, sourceLine, message, metric, threshold);
    };
  }

  recordCheck(
    sourceLine: number,
    check: string,
    label: string,
    passed: boolean,
    degenerate: boolean,
    tolerance: number,
    message: string,
    residual?: number
  ): void {
    const rawStmt = this.rawByLine.get(sourceLine);
    this.checkReports.push({
      id: `check:L${sourceLine}:${this.checkReports.length}`,
      line: sourceLine,
      span: rawStmt?.codeSpan,
      check,
      label,
      passed,
      degenerate,
      residual,
      tolerance,
      condition: describeCheckCondition(check),
      message,
      verificationKind: 'numerical',
      remediationHint: passed ? undefined : buildRemediationHint(check, sourceLine),
    });
    if (passed) {
      this.passedAssertions.push({ line: sourceLine, check, message: label, passed: true });
    } else {
      this.assertions.push({ line: sourceLine, check, message });
    }
  }

  recordIntersection(
    sourceLine: number,
    op: NativeIntersectionRecord['op'],
    point: Pair2D,
    candidates: readonly Pair2D[],
    selectedIndex: number
  ): void {
    const prefix = `L${sourceLine}:${op}`;
    const ordinal = this.intersectionCounts.get(prefix) ?? 0;
    this.intersectionCounts.set(prefix, ordinal + 1);
    this.intersections.push({
      key: `${prefix}:${ordinal}`,
      sourceLine,
      op,
      point: { x: point.x, y: point.y },
      candidates: candidates.map(c => ({ x: c.x, y: c.y })),
      selectedIndex,
    });
  }
  themeSpec: ThemeSpec;
  widthPt: number;
  dotFactor: number;

  constructor(readonly theme: TsqxThemePreset, widthPt: number, doc?: ParsedTsqxDocument) {
    if (doc) {
      for (const stmt of doc.statements) {
        if (stmt.kind === 'point') {
          this.pointByLine.set(stmt.line, stmt);
        } else if (stmt.kind === 'draw') {
          this.drawByLine.set(stmt.line, stmt);
        } else if (stmt.kind === 'special') {
          this.specialByLine.set(stmt.line, stmt);
        } else if (stmt.kind === 'raw') {
          this.rawByLine.set(stmt.line, stmt);
        }
      }
    }
    this.themeSpec = THEME_SPECS[theme];
    this.widthPt = widthPt;
    this.dotFactor = this.themeSpec.dotFactor;
    this.vars.set('unitcircle', {
      kind: 'path',
      primitives: [{ kind: 'circle', center: pt(0, 0), radius: 1 }],
    });
    this.vars.set('defaultpen', { kind: 'pen', color: this.themeSpec.defaultColor, width: this.themeSpec.defaultWidth });
    this.vars.set('dashed', { kind: 'pen', dash: DASHED });
    this.vars.set('dotted', { kind: 'pen', dash: DOTTED });
    this.vars.set('solid', { kind: 'pen', dash: [] });
    this.vars.set('nullpen', { kind: 'pen', opacity: 0 });
    this.vars.set('pi', { kind: 'real', value: Math.PI });
    for (const [name, hex] of Object.entries(NAMED_COLORS)) {
      this.vars.set(name, { kind: 'pen', color: hex });
    }
    for (const [name, pen] of Object.entries(semanticPens(theme))) {
      this.vars.set(name, pen);
    }
  }

  resolveIdentifier(name: string): EvalValue {
    if (name.startsWith('plain.')) {
      const suffix = name.slice(6);
      if (Object.hasOwn(COMPASS_DIRS, suffix)) {
        const d = COMPASS_DIRS[suffix];
        return { kind: 'pair', x: d.x, y: d.y };
      }
      if (this.vars.has(suffix)) {
        return this.vars.get(suffix)!;
      }
    }
    if (Object.hasOwn(COMPASS_DIRS, name) && !this.vars.has(name)) {
      const d = COMPASS_DIRS[name];
      return { kind: 'pair', x: d.x, y: d.y };
    }
    const found = this.vars.get(name);
    if (found) {
      return found;
    }
    throw new UnsupportedConstructError(`Unknown identifier "${name}"`);
  }

  asReal(v: EvalValue): number {
    if (v.kind !== 'real') {
      throw new UnsupportedConstructError(`Expected real, got ${v.kind}`);
    }
    return v.value;
  }

  asPair(v: EvalValue): Pair2D {
    if (v.kind !== 'pair') {
      throw new UnsupportedConstructError(`Expected pair, got ${v.kind}`);
    }
    return { x: v.x, y: v.y };
  }

  asPath(v: EvalValue): PathValue {
    if (v.kind === 'path') {
      return v;
    }
    if (v.kind === 'pair') {
      return { kind: 'path', primitives: [{ kind: 'poly', points: [{ x: v.x, y: v.y }], closed: false }] };
    }
    throw new UnsupportedConstructError(`Expected path, got ${v.kind}`);
  }

  asPen(v: EvalValue): PenValue {
    if (v.kind === 'pen') {
      return v;
    }
    throw new UnsupportedConstructError(`Expected pen, got ${v.kind}`);
  }

  asString(v: EvalValue): string {
    if (v.kind !== 'string') {
      throw new UnsupportedConstructError(`Expected string, got ${v.kind}`);
    }
    return v.value;
  }

  callFunction(name: string, args: EvalValue[], sourceLine: number): EvalValue {
    const fn = name.startsWith('plain.') ? name.slice(6) : name;
    switch (fn) {
      case 'dir': {
        if (args.length === 1) {
          if (args[0].kind === 'real') {
            const p = dirDeg(args[0].value);
            return { kind: 'pair', x: p.x, y: p.y };
          }
          if (args[0].kind === 'pair') {
            const u = unitPt(args[0]);
            return { kind: 'pair', x: u.x, y: u.y };
          }
        }
        throw new UnsupportedConstructError('Unsupported dir() overload');
      }
      case 'abs': {
        if (args.length === 1 && args[0].kind === 'real') {
          return { kind: 'real', value: Math.abs(args[0].value) };
        }
        if (args.length === 1 && args[0].kind === 'pair') {
          return { kind: 'real', value: abs2(args[0]) };
        }
        throw new UnsupportedConstructError('Unsupported abs() overload');
      }
      case 'length': {
        if (args.length === 1 && args[0].kind === 'pair') {
          return { kind: 'real', value: abs2(args[0]) };
        }
        throw new UnsupportedConstructError('Unsupported length() overload');
      }
      case 'conj': {
        const p = this.asPair(args[0]);
        return { kind: 'pair', x: p.x, y: -p.y };
      }
      case 'unit': {
        const u = unitPt(this.asPair(args[0]));
        return { kind: 'pair', x: u.x, y: u.y };
      }
      case 'dot': {
        if (args.length === 2 && args[0].kind === 'pair' && args[1].kind === 'pair') {
          return { kind: 'real', value: dot2(args[0], args[1]) };
        }
        throw new UnsupportedConstructError('Unsupported dot() expression');
      }
      case 'degrees': {
        if (args.length === 1 && args[0].kind === 'pair') {
          return { kind: 'real', value: Math.atan2(args[0].y, args[0].x) * DEG };
        }
        if (args.length === 1 && args[0].kind === 'real') {
          return { kind: 'real', value: args[0].value * DEG };
        }
        throw new UnsupportedConstructError('Unsupported degrees()');
      }
      case 'radians': return { kind: 'real', value: this.asReal(args[0]) * RAD };
      case 'sin': return { kind: 'real', value: Math.sin(this.asReal(args[0])) };
      case 'cos': return { kind: 'real', value: Math.cos(this.asReal(args[0])) };
      case 'tan': return { kind: 'real', value: Math.tan(this.asReal(args[0])) };
      case 'sqrt': return { kind: 'real', value: Math.sqrt(this.asReal(args[0])) };
      case 'min': return { kind: 'real', value: Math.min(...args.map(a => this.asReal(a))) };
      case 'max': return { kind: 'real', value: Math.max(...args.map(a => this.asReal(a))) };
      case 'midpoint': {
        const pathVal = this.asPath(args[0]);
        const prim = pathVal.primitives[0];
        if (prim?.kind === 'poly' && prim.points.length >= 2) {
          const a = prim.points[0];
          const b = prim.points[prim.points.length - 1];
          return { kind: 'pair', x: 0.5 * (a.x + b.x), y: 0.5 * (a.y + b.y) };
        }
        throw new UnsupportedConstructError('Unsupported midpoint() path');
      }
      case 'interp': {
        const a = this.asPair(args[0]);
        const b = this.asPair(args[1]);
        const t = this.asReal(args[2]);
        return { kind: 'pair', x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      }
      case 'circumcenter': {
        const p = circumcenter(this.asPair(args[0]), this.asPair(args[1]), this.asPair(args[2]), this.warnFn(sourceLine));
        return { kind: 'pair', x: p.x, y: p.y };
      }
      case 'incenter': {
        const p = incenter(this.asPair(args[0]), this.asPair(args[1]), this.asPair(args[2]), this.warnFn(sourceLine));
        return { kind: 'pair', x: p.x, y: p.y };
      }
      case 'excenter': {
        const p = excenter(this.asPair(args[0]), this.asPair(args[1]), this.asPair(args[2]), this.warnFn(sourceLine));
        return { kind: 'pair', x: p.x, y: p.y };
      }
      case 'orthocenter':
      case 'orthocentercenter': {
        const p = orthocenter(this.asPair(args[0]), this.asPair(args[1]), this.asPair(args[2]), this.warnFn(sourceLine));
        return { kind: 'pair', x: p.x, y: p.y };
      }
      case 'centroid': {
        const p = centroid(this.asPair(args[0]), this.asPair(args[1]), this.asPair(args[2]));
        return { kind: 'pair', x: p.x, y: p.y };
      }
      case 'foot': {
        const p = foot(this.asPair(args[0]), this.asPair(args[1]), this.asPair(args[2]), this.warnFn(sourceLine));
        return { kind: 'pair', x: p.x, y: p.y };
      }
      case 'extension': {
        const p = extension(
          this.asPair(args[0]),
          this.asPair(args[1]),
          this.asPair(args[2]),
          this.asPair(args[3]),
          this.warnFn(sourceLine)
        );
        return { kind: 'pair', x: p.x, y: p.y };
      }
      case 'circumcircle': {
        const A = this.asPair(args[0]);
        const O = circumcenter(A, this.asPair(args[1]), this.asPair(args[2]), this.warnFn(sourceLine));
        return { kind: 'path', primitives: [{ kind: 'circle', center: O, radius: abs2(sub(A, O)) }] };
      }
      case 'incircle': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const warn = this.warnFn(sourceLine);
        const I = incenter(A, B, C, warn);
        const r = abs2(sub(I, foot(I, B, C, warn)));
        return { kind: 'path', primitives: [{ kind: 'circle', center: I, radius: r }] };
      }
      case 'CP': {
        const P = this.asPair(args[0]);
        const A = this.asPair(args[1]);
        return { kind: 'path', primitives: [{ kind: 'circle', center: P, radius: abs2(sub(A, P)) }] };
      }
      case 'CR':
      case 'circle': {
        const P = this.asPair(args[0]);
        const r = this.asReal(args[1]);
        return { kind: 'path', primitives: [{ kind: 'circle', center: P, radius: r }] };
      }
      case 'arc': {
        const P = this.asPair(args[0]);
        const r = this.asReal(args[1]);
        const a1 = this.asReal(args[2]);
        const a2 = this.asReal(args[3]);
        return { kind: 'path', primitives: [{ kind: 'arc', center: P, radius: r, startDeg: a1, endDeg: a2 }] };
      }
      case 'Line': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const a = args[2] ? this.asReal(args[2]) : 0.6;
        const b = args[3] ? this.asReal(args[3]) : a;
        const p1 = add(scalePt(a, sub(A, B)), A);
        const p2 = add(scalePt(b, sub(B, A)), B);
        return { kind: 'path', primitives: [{ kind: 'poly', points: [p1, p2], closed: false }] };
      }
      case 'line': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const p1 = add(scalePt(0.5, sub(A, B)), A);
        const p2 = add(scalePt(0.5, sub(B, A)), B);
        return { kind: 'path', primitives: [{ kind: 'poly', points: [p1, p2], closed: false }] };
      }
      case 'IP':
      case 'OP': {
        const hits = intersectPaths(this.asPath(args[0]), this.asPath(args[1]), this.warnFn(sourceLine));
        const idx = fn === 'IP' ? 0 : 1;
        if (!hits[idx]) {
          throw new Error(`${fn}: insufficient path intersections (found ${hits.length})`);
        }
        this.recordIntersection(sourceLine, fn, hits[idx], hits, idx);
        return { kind: 'pair', x: hits[idx].x, y: hits[idx].y };
      }
      case 'rotate': {
        const deg = this.asReal(args[0]);
        const center = args[1] ? this.asPair(args[1]) : pt(0, 0);
        return { kind: 'transform', m: rotateTransform(deg, center) };
      }
      case 'projection': {
        // Orthogonal projection is the average of identity and reflection.
        const m = reflectTransform(this.asPair(args[0]), this.asPair(args[1]), this.warnFn(sourceLine));
        return { kind: 'transform', m: {
          a: (1 + m.a) / 2, b: m.b / 2, c: m.c / 2, d: (1 + m.d) / 2, tx: m.tx / 2, ty: m.ty / 2,
        } };
      }
      case 'reflect': {
        return { kind: 'transform', m: reflectTransform(this.asPair(args[0]), this.asPair(args[1]), this.warnFn(sourceLine)) };
      }
      case 'shift': {
        const v = args.length === 2
          ? pt(this.asReal(args[0]), this.asReal(args[1]))
          : this.asPair(args[0]);
        return { kind: 'transform', m: shiftTransform(v) };
      }
      case 'scale': {
        return { kind: 'transform', m: scaleTransform(this.asReal(args[0])) };
      }
      // --- ldgeo.asy olympiad helpers ---
      case 'other': {
        const hits = intersectPaths(this.asPath(args[0]), this.asPath(args[1]), this.warnFn(sourceLine));
        const X = this.asPair(args[2]);
        if (hits.length === 0) {
          throw new Error('ldgeo.other: paths do not intersect');
        }
        let bestIdx = 0;
        let best = hits[0];
        let bestDist = abs2(sub(best, X));
        for (let i = 1; i < hits.length; i += 1) {
          const d = abs2(sub(hits[i], X));
          if (d > bestDist) {
            bestDist = d;
            best = hits[i];
            bestIdx = i;
          }
        }
        if (bestDist <= 1e-7) {
          throw new Error('ldgeo.other: only found intersection coinciding with X');
        }
        this.recordIntersection(sourceLine, 'other', best, hits, bestIdx);
        return { kind: 'pair', x: best.x, y: best.y };
      }
      case 'otherPt': {
        const curve = this.asPath(args[0]);
        const A = this.asPair(args[1]);
        const B = this.asPair(args[2]);
        if (abs2(sub(B, A)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('ldgeo.otherPt: degenerate line A == B');
        }
        const first = curve.primitives[0];
        let hits: Pair2D[];
        if (curve.primitives.length === 1 && first?.kind === 'circle') {
          hits = intersectSegmentCircle(A, B, first.center, first.radius, true, this.warnFn(sourceLine));
        } else {
          const u = unitPt(sub(B, A));
          const span = 1e4;
          const ray: PathValue = {
            kind: 'path',
            primitives: [{ kind: 'poly', points: [sub(A, scalePt(span, u)), add(A, scalePt(span, u))], closed: false }],
          };
          hits = intersectPaths(curve, ray, this.warnFn(sourceLine));
        }
        if (hits.length === 0) {
          throw new Error('ldgeo.otherPt: line does not intersect curve');
        }
        let bestIdx = 0;
        let best = hits[0];
        let bestDist = abs2(sub(best, A));
        for (let i = 1; i < hits.length; i += 1) {
          const d = abs2(sub(hits[i], A));
          if (d > bestDist) {
            bestDist = d;
            best = hits[i];
            bestIdx = i;
          }
        }
        if (bestDist <= 1e-7) {
          throw new Error('ldgeo.otherPt: only found intersection coinciding with A');
        }
        this.recordIntersection(sourceLine, 'otherPt', best, hits, bestIdx);
        return { kind: 'pair', x: best.x, y: best.y };
      }
      case 'perpPt': {
        const P = this.asPair(args[0]);
        const A = this.asPair(args[1]);
        const B = this.asPair(args[2]);
        if (abs2(sub(B, A)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('ldgeo.perpPt: degenerate reference line');
        }
        const res = add(P, rot90(unitPt(sub(B, A))));
        return { kind: 'pair', x: res.x, y: res.y };
      }
      case 'paraPt': {
        const P = this.asPair(args[0]);
        const A = this.asPair(args[1]);
        const B = this.asPair(args[2]);
        if (abs2(sub(B, A)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('ldgeo.paraPt: degenerate reference line');
        }
        const res = add(P, unitPt(sub(B, A)));
        return { kind: 'pair', x: res.x, y: res.y };
      }
      case 'bisectorPt': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const s = add(unitPt(sub(A, B)), unitPt(sub(C, B)));
        if (abs2(s) <= 1e-10) {
          throw new Error('ldgeo.bisectorPt: straight angle has ambiguous internal bisector');
        }
        const res = add(B, unitPt(s));
        return { kind: 'pair', x: res.x, y: res.y };
      }
      case 'extBisectorPt': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const d = sub(unitPt(sub(A, B)), unitPt(sub(C, B)));
        if (abs2(d) <= 1e-10) {
          throw new Error('ldgeo.extBisectorPt: zero angle has ambiguous external bisector');
        }
        const res = add(B, unitPt(d));
        return { kind: 'pair', x: res.x, y: res.y };
      }
      case 'tangentPtR': {
        const P = this.asPair(args[0]);
        const O = this.asPair(args[1]);
        const r = this.asReal(args[2]);
        const branch = args[3] ? Math.round(this.asReal(args[3])) : 1;
        if (r <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('ldgeo.tangentPtR: radius must be positive');
        }
        const d = abs2(sub(P, O));
        if (d < r - 1e-9) {
          throw new Error('ldgeo.tangentPtR: point P lies inside circle');
        }
        const tangencyRatio = Math.abs(d - r) / Math.max(r, 1);
        if (tangencyRatio < 1e-2) {
          this.recordWarning(
            'tangency-small-discriminant',
            sourceLine,
            `Point is on or very close to the circle in tangentPtR() (|d - r|/max(r,1) = ${tangencyRatio.toExponential(2)} < 0.01).`,
            tangencyRatio,
            1e-2
          );
        }
        if (d <= r + 1e-9) {
          return { kind: 'pair', x: P.x, y: P.y };
        }
        const ang = Math.acos(Math.min(1, r / d)) * DEG;
        const base = Math.atan2(P.y - O.y, P.x - O.x) * DEG;
        const c1 = add(O, scalePt(r, dirDeg(base + ang)));
        const c2 = add(O, scalePt(r, dirDeg(base - ang)));
        const selectedIdx = branch === 1 ? 0 : 1;
        const res = selectedIdx === 0 ? c1 : c2;
        this.recordIntersection(sourceLine, 'tangentPtR', res, [c1, c2], selectedIdx);
        return { kind: 'pair', x: res.x, y: res.y };
      }
      case 'tangentPt': {
        const P = this.asPair(args[0]);
        const O = this.asPair(args[1]);
        const A = this.asPair(args[2]);
        const branch = args[3] ? this.asReal(args[3]) : 1;
        return this.callFunction('tangentPtR', [
          { kind: 'pair', x: P.x, y: P.y },
          { kind: 'pair', x: O.x, y: O.y },
          { kind: 'real', value: abs2(sub(A, O)) },
          { kind: 'real', value: branch },
        ], sourceLine);
      }
      case 'rightanglemark': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const d1 = abs2(sub(A, B));
        const d2 = abs2(sub(C, B));
        if (d1 <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate || d2 <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('ldgeo.rightanglemark: degenerate angle');
        }
        const s = args[3] ? this.asReal(args[3]) : 0.14;
        const sz = Math.min(s, 0.45 * Math.min(d1, d2));
        const u = scalePt(sz, unitPt(sub(A, B)));
        const v = scalePt(sz, unitPt(sub(C, B)));
        return {
          kind: 'path',
          primitives: [{ kind: 'poly', points: [add(B, u), add(add(B, u), v), add(B, v)], closed: false }],
        };
      }
      case 'anglemark': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const d1 = abs2(sub(A, B));
        const d2 = abs2(sub(C, B));
        if (d1 <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate || d2 <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('ldgeo.anglemark: degenerate angle');
        }
        const r = args[3] ? this.asReal(args[3]) : 0.18;
        const rad = Math.min(r, 0.45 * Math.min(d1, d2));
        const a1 = Math.atan2(A.y - B.y, A.x - B.x) * DEG;
        const a2 = Math.atan2(C.y - B.y, C.x - B.x) * DEG;
        let diff = (a2 - a1) % 360;
        if (diff < 0) {
          diff += 360;
        }
        const arc: ArcPath = diff <= 180
          ? { kind: 'arc', center: B, radius: rad, startDeg: a1, endDeg: a1 + diff }
          : { kind: 'arc', center: B, radius: rad, startDeg: a2, endDeg: a2 + (360 - diff) };
        return { kind: 'path', primitives: [arc] };
      }
      case 'pathtick': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        if (abs2(sub(B, A)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('ldgeo.pathtick: degenerate segment');
        }
        const n = args[2] ? Math.max(1, Math.round(this.asReal(args[2]))) : 1;
        const len = args[3] ? this.asReal(args[3]) : 0.07;
        const gap = args[4] ? this.asReal(args[4]) : 0.035;
        const mid = pt(0.5 * (A.x + B.x), 0.5 * (A.y + B.y));
        const u = unitPt(sub(B, A));
        const perp = rot90(u);
        const primitives: PolyPath[] = [];
        for (let i = 0; i < n; i += 1) {
          const offset = (i - 0.5 * (n - 1)) * gap;
          const c = add(mid, scalePt(offset, u));
          primitives.push({
            kind: 'poly',
            points: [sub(c, scalePt(0.5 * len, perp)), add(c, scalePt(0.5 * len, perp))],
            closed: false,
          });
        }
        return { kind: 'path', primitives };
      }
      case 'radicalAxis': {
        const O1 = this.asPair(args[0]);
        const r1 = this.asReal(args[1]);
        const O2 = this.asPair(args[2]);
        const r2 = this.asReal(args[3]);
        const halfLen = args[4] ? this.asReal(args[4]) : 1.6;
        const d = abs2(sub(O2, O1));
        if (d < DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          throw new Error('Degenerate radical axis: concentric circles have identical centers');
        }
        const ratio = d / Math.max(r1, r2, 1);
        if (ratio < DEFAULT_GEOMETRY_TOLERANCES.nearConcentricRatio) {
          this.recordWarning(
            'concentric-circles',
            sourceLine,
            `Circles in radicalAxis() are nearly concentric (d/max(r1,r2,1) = ${ratio.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearConcentricRatio}).`,
            ratio,
            DEFAULT_GEOMETRY_TOLERANCES.nearConcentricRatio
          );
        }
        const u = scalePt(1 / d, sub(O2, O1));
        const x = (d * d + r1 * r1 - r2 * r2) / (2 * d);
        const footPt = add(O1, scalePt(x, u));
        const v = rot90(u);
        return {
          kind: 'path',
          primitives: [{ kind: 'poly', points: [sub(footPt, scalePt(halfLen, v)), add(footPt, scalePt(halfLen, v))], closed: false }],
        };
      }
      case 'point': {
        const pathVal = this.asPath(args[0]);
        const t = this.asReal(args[1]);
        const prim = pathVal.primitives[0];
        if (args.length === 2 && pathVal.primitives.length === 1 && prim?.kind === 'poly'
          && Number.isInteger(t) && t >= 0 && t < prim.points.length) {
          const p = prim.points[t];
          return { kind: 'pair', x: p.x, y: p.y };
        }
        throw new UnsupportedConstructError('point() only supported on polyline indices');
      }
      // --- Pen constructors ---
      case 'opacity': return { kind: 'pen', opacity: this.asReal(args[0]) };
      case 'linewidth': return { kind: 'pen', width: this.asReal(args[0]) };
      case 'gray': return { kind: 'pen', color: grayHex(this.asReal(args[0])) };
      case 'rgb': {
        if (args.length === 1 && args[0].kind === 'string') {
          const hex = args[0].value.replace(/^#/, '');
          return { kind: 'pen', color: `#${hex}` };
        }
        if (args.length === 3) {
          const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
          return { kind: 'pen', color: `#${toHex(this.asReal(args[0]))}${toHex(this.asReal(args[1]))}${toHex(this.asReal(args[2]))}` };
        }
        throw new UnsupportedConstructError('Unsupported rgb()');
      }
      case 'fontsize': return { kind: 'pen', fontSizePt: this.asReal(args[0]) };
      default:
        throw new UnsupportedConstructError(`Unsupported function "${fn}"`);
    }
  }

  runCheck(name: string, args: EvalValue[], sourceLine: number): void {
    const getMsg = (idx: number) => (args[idx]?.kind === 'string' ? args[idx].value : name);
    const getTol = (idx: number, fallback: number) => (args[idx]?.kind === 'real' ? args[idx].value : fallback);
    switch (name) {
      case 'check_perp': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const D = this.asPair(args[3]);
        const msg = getMsg(4);
        const tol = getTol(5, DEFAULT_GEOMETRY_TOLERANCES.checkDefault);
        if (abs2(sub(B, A)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate || abs2(sub(D, C)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          this.recordCheck(sourceLine, name, msg, false, true, tol, `check_perp degenerate: ${msg}`);
          return;
        }
        const err = Math.abs(dot2(unitPt(sub(B, A)), unitPt(sub(D, C))));
        const passed = err < tol;
        this.recordCheck(
          sourceLine,
          name,
          msg,
          passed,
          false,
          tol,
          passed ? msg : `check_perp failed (${err.toExponential(2)}): ${msg}`,
          err
        );
        return;
      }
      case 'check_parallel': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const D = this.asPair(args[3]);
        const msg = getMsg(4);
        const tol = getTol(5, DEFAULT_GEOMETRY_TOLERANCES.checkDefault);
        if (abs2(sub(B, A)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate || abs2(sub(D, C)) <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          this.recordCheck(sourceLine, name, msg, false, true, tol, `check_parallel degenerate: ${msg}`);
          return;
        }
        const u = unitPt(sub(B, A));
        const v = unitPt(sub(D, C));
        const err = Math.abs(cross2(u, v));
        const passed = err < tol;
        this.recordCheck(
          sourceLine,
          name,
          msg,
          passed,
          false,
          tol,
          passed ? msg : `check_parallel failed (${err.toExponential(2)}): ${msg}`,
          err
        );
        return;
      }
      case 'check_collinear': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const msg = getMsg(3);
        const tol = getTol(4, DEFAULT_GEOMETRY_TOLERANCES.checkDefault);
        const scale = Math.max(abs2(sub(B, A)), abs2(sub(C, A)), abs2(sub(C, B)), 1);
        const err = Math.abs(cross2(sub(B, A), sub(C, A))) / (scale * scale);
        const passed = err < tol;
        this.recordCheck(
          sourceLine,
          name,
          msg,
          passed,
          false,
          tol,
          passed ? msg : `check_collinear failed (${err.toExponential(2)}): ${msg}`,
          err
        );
        return;
      }
      case 'check_on_circle': {
        const P = this.asPair(args[0]);
        const O = this.asPair(args[1]);
        const A = this.asPair(args[2]);
        const msg = getMsg(3);
        const tol = getTol(4, DEFAULT_GEOMETRY_TOLERANCES.checkDefault);
        const r = abs2(sub(A, O));
        if (r <= DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate) {
          this.recordWarning(
            'zero-length',
            sourceLine,
            `Reference circle radius in check_on_circle() is zero (${r.toExponential(2)}).`,
            r,
            DEFAULT_GEOMETRY_TOLERANCES.hardDegenerate
          );
        }
        const err = Math.abs(abs2(sub(P, O)) - r) / Math.max(r, 1);
        const passed = err < tol;
        this.recordCheck(
          sourceLine,
          name,
          msg,
          passed,
          false,
          tol,
          passed ? msg : `check_on_circle failed (${err.toExponential(2)}): ${msg}`,
          err
        );
        return;
      }
      case 'check_cyclic': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const D = this.asPair(args[3]);
        const msg = getMsg(4);
        const tol = getTol(5, DEFAULT_GEOMETRY_TOLERANCES.checkCyclic);
        const u = sub(B, A);
        const v = sub(C, A);
        const det = 2 * cross2(u, v);
        if (Math.abs(det) <= 1e-10) {
          this.recordCheck(sourceLine, name, msg, false, true, tol, `check_cyclic: first three points are collinear: ${msg}`);
          return;
        }
        const O = circumcenter(A, B, C);
        const r = abs2(sub(A, O));
        const err = Math.abs(abs2(sub(D, O)) - r) / Math.max(r, 1);
        const passed = err < tol;
        this.recordCheck(
          sourceLine,
          name,
          msg,
          passed,
          false,
          tol,
          passed ? msg : `check_cyclic failed (${err.toExponential(2)}): ${msg}`,
          err
        );
        return;
      }
      case 'check_equal_dist': {
        const A = this.asPair(args[0]);
        const B = this.asPair(args[1]);
        const C = this.asPair(args[2]);
        const D = this.asPair(args[3]);
        const msg = getMsg(4);
        const tol = getTol(5, DEFAULT_GEOMETRY_TOLERANCES.checkDefault);
        const d1 = abs2(sub(B, A));
        const d2 = abs2(sub(D, C));
        const err = Math.abs(d1 - d2) / Math.max(d1, d2, 1);
        const passed = err < tol;
        this.recordCheck(
          sourceLine,
          name,
          msg,
          passed,
          false,
          tol,
          passed ? msg : `check_equal_dist failed (${err.toExponential(2)}): ${msg}`,
          err
        );
        return;
      }
      default:
        throw new UnsupportedConstructError(`Unsupported assertion "${name}"`);
    }
  }
}

class ExprParser {
  private pos = 0;

  constructor(
    private readonly tokens: readonly LexToken[],
    private readonly ctx: EvalContext,
    private readonly sourceLine: number
  ) {}

  peek(): LexToken {
    return this.tokens[this.pos] ?? { kind: 'eof', text: '' };
  }

  next(): LexToken {
    return this.tokens[this.pos++] ?? { kind: 'eof', text: '' };
  }

  expect(text: string): void {
    const tok = this.next();
    if (tok.text !== text) {
      throw new UnsupportedConstructError(`Expected "${text}", got "${tok.text}"`);
    }
  }

  parseExpr(): EvalValue {
    return this.parseCompoundPath();
  }

  parseArgList(): EvalValue[] {
    const args: EvalValue[] = [];
    this.expect('(');
    if (this.peek().text !== ')') {
      while (true) {
        args.push(this.parseExpr());
        if (this.peek().text === ',') {
          this.next();
        } else {
          break;
        }
      }
    }
    this.expect(')');
    return args;
  }

  private parseCompoundPath(): EvalValue {
    let left = this.parsePathJoin();
    while (this.peek().kind === 'op' && this.peek().text === '^^') {
      this.next();
      const right = this.parsePathJoin();
      left = {
        kind: 'path',
        primitives: [...this.ctx.asPath(left).primitives, ...this.ctx.asPath(right).primitives],
      };
    }
    return left;
  }

  private parsePathJoin(): EvalValue {
    let left = this.parseAddSub();
    if (this.peek().kind !== 'op' || (this.peek().text !== '--' && this.peek().text !== '..')) {
      return left;
    }
    const pts: Pair2D[] = [this.ctx.asPair(left)];
    let closed = false;
    while (this.peek().kind === 'op' && (this.peek().text === '--' || this.peek().text === '..')) {
      const op = this.next().text;
      if (op === '..') {
        throw new UnsupportedConstructError('Smooth paths require Asymptote');
      }
      if (this.peek().kind === 'id' && this.peek().text === 'cycle') {
        this.next();
        closed = true;
        break;
      }
      const nextVal = this.parseAddSub();
      pts.push(this.ctx.asPair(nextVal));
    }
    left = { kind: 'path', primitives: [{ kind: 'poly', points: pts, closed }] };
    return left;
  }

  private parseAddSub(): EvalValue {
    let left = this.parseMulDiv();
    while (this.peek().kind === 'op' && (this.peek().text === '+' || this.peek().text === '-')) {
      const op = this.next().text;
      const right = this.parseMulDiv();
      left = this.evalAddSub(op, left, right);
    }
    return left;
  }

  private parseMulDiv(): EvalValue {
    let left = this.parseUnary();
    while (this.peek().kind === 'op' && (this.peek().text === '*' || this.peek().text === '/')) {
      const op = this.next().text;
      const right = this.parseUnary();
      left = this.evalMulDiv(op, left, right);
    }
    return left;
  }

  private parseUnary(): EvalValue {
    if (this.peek().kind === 'op' && (this.peek().text === '-' || this.peek().text === '+')) {
      const op = this.next().text;
      const val = this.parseUnary();
      if (op === '+') {
        return val;
      }
      if (val.kind === 'real') {
        return { kind: 'real', value: -val.value };
      }
      if (val.kind === 'pair') {
        return { kind: 'pair', x: -val.x, y: -val.y };
      }
      throw new UnsupportedConstructError(`Cannot negate ${val.kind}`);
    }
    return this.parsePrimary();
  }

  private parsePrimary(): EvalValue {
    const tok = this.peek();
    if (tok.kind === 'num') {
      this.next();
      return { kind: 'real', value: Number.parseFloat(tok.text) };
    }
    if (tok.kind === 'str') {
      this.next();
      return { kind: 'string', value: tok.text };
    }
    if (tok.text === '(') {
      this.next();
      const first = this.parseExpr();
      if (this.peek().text === ',') {
        this.next();
        const second = this.parseExpr();
        this.expect(')');
        return { kind: 'pair', x: this.ctx.asReal(first), y: this.ctx.asReal(second) };
      }
      this.expect(')');
      return first;
    }
    if (tok.kind === 'id') {
      this.next();
      if (this.peek().text === '(') {
        const args = this.parseArgList();
        if (tok.text === 'plain.intersectionpoints' || tok.text === 'intersectionpoints') {
          this.expect('[');
          const index = this.next().text;
          this.expect(']');
          if (index !== '0' && index !== '1') {
            throw new UnsupportedConstructError('Expected intersection index 0 or 1');
          }
          return this.ctx.callFunction(index === '0' ? 'IP' : 'OP', args, this.sourceLine);
        }
        return this.ctx.callFunction(tok.text, args, this.sourceLine);
      }
      return this.ctx.resolveIdentifier(tok.text);
    }
    throw new UnsupportedConstructError(`Unexpected token "${tok.text}"`);
  }

  private evalAddSub(op: string, a: EvalValue, b: EvalValue): EvalValue {
    if (a.kind === 'real' && b.kind === 'real') {
      return { kind: 'real', value: op === '+' ? a.value + b.value : a.value - b.value };
    }
    if (a.kind === 'pair' && b.kind === 'pair') {
      return op === '+'
        ? { kind: 'pair', x: a.x + b.x, y: a.y + b.y }
        : { kind: 'pair', x: a.x - b.x, y: a.y - b.y };
    }
    if (op === '+' && a.kind === 'pen' && b.kind === 'pen') {
      return combinePens(a, b);
    }
    throw new UnsupportedConstructError(`Unsupported ${a.kind} ${op} ${b.kind}`);
  }

  private evalMulDiv(op: string, a: EvalValue, b: EvalValue): EvalValue {
    if (a.kind === 'real' && b.kind === 'real') {
      return { kind: 'real', value: op === '*' ? a.value * b.value : a.value / b.value };
    }
    if (op === '*' && a.kind === 'real' && b.kind === 'pair') {
      return { kind: 'pair', x: a.value * b.x, y: a.value * b.y };
    }
    if (op === '*' && a.kind === 'pair' && b.kind === 'real') {
      return { kind: 'pair', x: a.x * b.value, y: a.y * b.value };
    }
    if (op === '/' && a.kind === 'pair' && b.kind === 'real') {
      return { kind: 'pair', x: a.x / b.value, y: a.y / b.value };
    }
    if (op === '*' && a.kind === 'pair' && b.kind === 'pair') {
      return { kind: 'pair', x: a.x * b.x - a.y * b.y, y: a.x * b.y + a.y * b.x };
    }
    if (op === '*' && a.kind === 'transform' && b.kind === 'pair') {
      const p = applyAffine(a.m, b);
      return { kind: 'pair', x: p.x, y: p.y };
    }
    if (op === '*' && a.kind === 'transform' && b.kind === 'transform') {
      return { kind: 'transform', m: composeAffine(a.m, b.m) };
    }
    if (op === '*' && a.kind === 'transform' && b.kind === 'path') {
      return applyTransformToPath(a.m, b);
    }
    if (op === '*' && a.kind === 'real' && b.kind === 'pen') {
      return { ...b, opacity: b.opacity };
    }
    throw new UnsupportedConstructError(`Unsupported ${a.kind} ${op} ${b.kind}`);
  }
}

function executeStatement(line: string, sourceLine: number, ctx: EvalContext): void {
  const trimmed = line.replace(/\/\/.*$/, '').trim();
  if (!trimmed) {
    return;
  }

  // Typed variable declarations: pair / path / real
  const declMatch = /^(pair|path|real)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+?);\s*$/.exec(trimmed);
  if (declMatch) {
    const [, kind, name, exprStr] = declMatch;
    const parser = new ExprParser(lexAsyExpr(exprStr), ctx, sourceLine);
    const val = parser.parseExpr();
    if (parser.peek().kind !== 'eof') {
      throw new UnsupportedConstructError('Trailing Asymptote expression requires fallback');
    }
    if (kind === 'pair') {
      const p = ctx.asPair(val);
      ctx.vars.set(name, { kind: 'pair', x: p.x, y: p.y });
      ctx.points[name] = p;
    } else if (kind === 'path') {
      ctx.vars.set(name, ctx.asPath(val));
    } else {
      ctx.vars.set(name, { kind: 'real', value: ctx.asReal(val) });
    }
    return;
  }

  // size(...)
  const sizeMatch = /^size\(([^)]+)\);\s*$/.exec(trimmed);
  if (sizeMatch) {
    ctx.widthPt = parseSizeToPt(sizeMatch[1]);
    return;
  }

  // dotfactor = ...;
  const dotFactorMatch = /^dotfactor\s*=\s*([\d.]+);\s*$/.exec(trimmed);
  if (dotFactorMatch) {
    ctx.dotFactor = Number.parseFloat(dotFactorMatch[1]);
    return;
  }

  // Function-call statements: draw, filldraw, fill, dot, label, check_*
  const callMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s*(\([\s\S]*\));\s*$/.exec(trimmed);
  if (!callMatch) {
    throw new UnsupportedConstructError(`Unsupported statement: ${trimmed.slice(0, 48)}`);
  }
  const [, fnName, argsStr] = callMatch;
  if (fnName === 'for' || fnName === 'while' || fnName === 'if' || fnName === 'else' || fnName === 'switch') {
    throw new UnsupportedConstructError(`Imperative statement "${fnName}" requires Asymptote`);
  }
  const parser = new ExprParser(lexAsyExpr(argsStr), ctx, sourceLine);
  const args = parser.parseArgList();
  if (parser.peek().kind !== 'eof') {
    throw new UnsupportedConstructError('Trailing Asymptote expression requires fallback');
  }

  if (fnName.startsWith('check_')) {
    ctx.runCheck(fnName, args, sourceLine);
    return;
  }

  if ((fnName === 'draw' || fnName === 'fill') && args.length > 2
    || fnName === 'filldraw' && args.length > 3
    || (fnName === 'dot' || fnName === 'label') && args.length > (args[0]?.kind === 'string' ? (args[2]?.kind === 'pair' ? 4 : 3) : 2)) {
    throw new UnsupportedConstructError('Additional drawing arguments require Asymptote');
  }
  if (fnName === 'draw') {
    const pathVal = ctx.asPath(args[0]);
    const pen = args[1] ? ctx.asPen(args[1]) : undefined;
    const stroke = {
      color: pen?.color ?? ctx.themeSpec.defaultColor,
      width: pen?.width ?? ctx.themeSpec.defaultWidth,
      dash: pen?.dash,
      opacity: pen?.opacity,
    };
    const drawStmt = ctx.drawByLine.get(sourceLine);
    const rawStmt = drawStmt ? undefined : ctx.rawByLine.get(sourceLine);
    const exprHint = drawStmt?.expressionText ?? rawStmt?.rawCode ?? '';
    const isMark = /\b(?:rightanglemark|anglemark|pathtick)\b/.test(exprHint);
    for (const primitive of pathVal.primitives) {
      if (primitive.kind === 'circle' && primitive.radius < DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength) {
        ctx.recordWarning(
          'zero-length',
          sourceLine,
          `Circle radius is zero or nearly zero (${primitive.radius.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength}).`,
          primitive.radius,
          DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength
        );
      } else if (primitive.kind === 'poly' && !isMark) {
        for (const [p0, p1] of pathSegments(primitive)) {
          const segLen = abs2(sub(p1, p0));
          if (segLen < DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength) {
            ctx.recordWarning(
              'zero-length',
              sourceLine,
              `Segment is zero or nearly zero length (${segLen.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength}).`,
              segLen,
              DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength
            );
            break;
          }
        }
      }
      const idx = ctx.shapeLineCounts.get(sourceLine) ?? 0;
      ctx.shapeLineCounts.set(sourceLine, idx + 1);
      const shapeKind: NativeShape['shapeKind'] = isMark
        ? 'mark'
        : primitive.kind === 'circle'
          ? 'circle'
          : primitive.kind === 'arc'
            ? 'arc'
            : primitive.closed
              ? 'polygon'
              : primitive.points.length === 2
                ? 'segment'
                : 'path';
      ctx.shapes.push({
        id: `shape:L${sourceLine}:${idx}`,
        primitive,
        stroke,
        sourceLine,
        sourceSpan: drawStmt?.codeSpan ?? rawStmt?.codeSpan,
        semanticRole: drawStmt?.semanticRole,
        targetId: drawStmt?.id ?? rawStmt?.id,
        editable: Boolean(drawStmt),
        readOnlyReason: drawStmt ? undefined : (rawStmt ? 'raw-asymptote' : 'unsupported-syntax'),
        shapeKind,
      });
    }
    return;
  }

  if (fnName === 'filldraw' || fnName === 'fill') {
    const pathVal = ctx.asPath(args[0]);
    const fillPen = args[1] ? ctx.asPen(args[1]) : undefined;
    const drawPen = args[2] ? ctx.asPen(args[2]) : undefined;
    const fill = {
      color: fillPen?.color ?? ctx.themeSpec.defaultColor,
      opacity: fillPen?.opacity ?? 1,
    };
    const stroke = fnName === 'filldraw'
      ? {
        color: drawPen?.color ?? ctx.themeSpec.defaultColor,
        width: drawPen?.width ?? ctx.themeSpec.defaultWidth,
        dash: drawPen?.dash,
        opacity: drawPen?.opacity,
      }
      : undefined;
    const drawStmt = ctx.drawByLine.get(sourceLine);
    const rawStmt = drawStmt ? undefined : ctx.rawByLine.get(sourceLine);
    const exprHint = drawStmt?.expressionText ?? rawStmt?.rawCode ?? '';
    const isMark = /\b(?:rightanglemark|anglemark|pathtick)\b/.test(exprHint);
    for (const primitive of pathVal.primitives) {
      if (primitive.kind === 'circle' && primitive.radius < DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength) {
        ctx.recordWarning(
          'zero-length',
          sourceLine,
          `Circle radius is zero or nearly zero (${primitive.radius.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength}).`,
          primitive.radius,
          DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength
        );
      } else if (primitive.kind === 'poly' && !isMark) {
        for (const [p0, p1] of pathSegments(primitive)) {
          const segLen = abs2(sub(p1, p0));
          if (segLen < DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength) {
            ctx.recordWarning(
              'zero-length',
              sourceLine,
              `Segment is zero or nearly zero length (${segLen.toExponential(2)} < ${DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength}).`,
              segLen,
              DEFAULT_GEOMETRY_TOLERANCES.nearZeroLength
            );
            break;
          }
        }
      }
      const idx = ctx.shapeLineCounts.get(sourceLine) ?? 0;
      ctx.shapeLineCounts.set(sourceLine, idx + 1);
      const shapeKind: NativeShape['shapeKind'] = isMark
        ? 'mark'
        : primitive.kind === 'circle'
          ? 'circle'
          : primitive.kind === 'arc'
            ? 'arc'
            : primitive.closed
              ? 'polygon'
              : primitive.points.length === 2
                ? 'segment'
                : 'path';
      ctx.shapes.push({
        id: `shape:L${sourceLine}:${idx}`,
        primitive,
        fill,
        stroke,
        sourceLine,
        sourceSpan: drawStmt?.codeSpan ?? rawStmt?.codeSpan,
        semanticRole: drawStmt?.semanticRole,
        targetId: drawStmt?.id ?? rawStmt?.id,
        editable: Boolean(drawStmt),
        readOnlyReason: drawStmt ? undefined : (rawStmt ? 'raw-asymptote' : 'unsupported-syntax'),
        shapeKind,
      });
    }
    return;
  }

  if (fnName === 'dot' || fnName === 'label') {
    let tex: string | undefined;
    let point: Pair2D;
    let direction: Pair2D | undefined;
    let pen: PenValue | undefined;
    let pointName: string | undefined;

    if (args[0]?.kind === 'string') {
      tex = args[0].value;
      point = ctx.asPair(args[1]);
      if (args[2]?.kind === 'pair') {
        direction = args[2];
        pen = args[3] ? ctx.asPen(args[3]) : undefined;
      } else if (args[2]?.kind === 'pen') {
        pen = args[2];
      }
      // Extract point name from `$Name$`
      const rawName = tex.replace(/^\$|\$$/g, '');
      pointName = rawName;
    } else {
      point = ctx.asPair(args[0]);
      pen = args[1] ? ctx.asPen(args[1]) : undefined;
    }

    const color = pen?.color ?? ctx.themeSpec.defaultColor;
    const ptStmt = ctx.pointByLine.get(sourceLine);
    const idKey = pointName ?? `L${sourceLine}`;
    if (fnName === 'dot') {
      const radiusPt = (ctx.dotFactor * (pen?.width ?? ctx.themeSpec.defaultWidth)) / 2;
      const idx = ctx.dotCounts.get(idKey) ?? 0;
      ctx.dotCounts.set(idKey, idx + 1);
      let dotTargetId: string | undefined;
      let dotEditable = false;
      let freePointKind: 'coords' | 'dir' | undefined;
      let dotReadOnlyReason: PointEditReadOnlyReason | undefined = 'unsupported-syntax';

      if (ptStmt) {
        dotTargetId = ptStmt.id;
        if (ptStmt.freePoint) {
          dotEditable = true;
          freePointKind = ptStmt.freePoint.kind;
          dotReadOnlyReason = undefined;
        } else {
          dotEditable = false;
          dotReadOnlyReason = 'constructed';
        }
      } else {
        const specialStmt = ctx.specialByLine.get(sourceLine);
        if (specialStmt) {
          const normalizedPointName = pointName?.replaceAll("'", '_prime').replaceAll('&', '_asterisk');
          const matched = specialStmt.points.find(
            p => p.name === pointName || (normalizedPointName !== undefined && p.asyName === normalizedPointName)
          );
          dotTargetId = matched?.id ?? specialStmt.id;
          dotEditable = false;
          dotReadOnlyReason = 'template-generated';
        } else {
          const rawStmt = ctx.rawByLine.get(sourceLine);
          if (rawStmt) {
            dotTargetId = rawStmt.id;
            dotEditable = false;
            dotReadOnlyReason = 'raw-asymptote';
          }
        }
      }

      ctx.dots.push({
        id: `dot:${idKey}:${idx}`,
        point,
        radiusPt,
        color,
        pointName,
        sourceLine,
        sourceSpan: ptStmt?.nameSpan,
        targetId: dotTargetId,
        editable: dotEditable,
        freePointKind,
        readOnlyReason: dotReadOnlyReason,
      });
    }
    if (tex !== undefined) {
      const idx = ctx.labelCounts.get(idKey) ?? 0;
      ctx.labelCounts.set(idKey, idx + 1);
      let targetId: string | undefined;
      let editable = false;
      let readOnlyReason: LabelEditReadOnlyReason | undefined = 'unsupported-syntax';
      let directionText: string | undefined;

      if (ptStmt) {
        targetId = ptStmt.id;
        editable = ptStmt.label;
        readOnlyReason = ptStmt.label ? undefined : 'no-label';
        directionText = ptStmt.directionText;
      } else {
        const specialStmt = ctx.specialByLine.get(sourceLine);
        if (specialStmt) {
          const normalizedPointName = pointName?.replaceAll("'", '_prime').replaceAll('&', '_asterisk');
          const matched = specialStmt.points.find(
            p => p.name === pointName || (normalizedPointName !== undefined && p.asyName === normalizedPointName)
          );
          targetId = matched?.id ?? specialStmt.id;
          editable = false;
          readOnlyReason = 'template-generated';
        } else {
          const rawStmt = ctx.rawByLine.get(sourceLine);
          if (rawStmt) {
            targetId = rawStmt.id;
            editable = false;
            readOnlyReason = 'raw-asymptote';
          }
        }
      }

      ctx.labels.push({
        id: `label:${idKey}:${idx}`,
        tex,
        point,
        direction: direction ?? unitPt(point),
        fontSizePt: pen?.fontSizePt ?? ctx.themeSpec.fontSizePt,
        color,
        pointName,
        sourceLine,
        sourceSpan: ptStmt?.directionSpan ?? ptStmt?.nameSpan,
        targetId,
        editable,
        readOnlyReason,
        directionText,
      });
    }
    return;
  }

  throw new UnsupportedConstructError(`Unsupported statement call "${fnName}"`);
}

export interface NativeEvaluateOptions {
  readonly theme: TsqxThemePreset;
  readonly extraArgs?: readonly string[];
  readonly sizeArg?: string;
}

/**
 * Evaluate a TSQX document natively in TypeScript (~0.08ms).
 * Returns `{ supported: false, reason }` whenever any arbitrary raw Asymptote
 * escape hatch or unsupported feature appears, allowing lossless Tier 2 fallback.
 */
export function evaluateTsqxNative(
  source: string,
  options: NativeEvaluateOptions
): NativeEvaluateResult {
  let parsedArgs: ReturnType<typeof parseTranspilerArgs>;
  let transpiled: { asy: string; lineMap: Map<number, number> };
  let doc: ParsedTsqxDocument;
  try {
    parsedArgs = parseTranspilerArgs(options.extraArgs ?? []);
    doc = parseTsqxDocument(source, {
      preamble: false,
      terse: true,
      softLabel: parsedArgs.softLabel,
    });
    if (doc.syntaxError) {
      throw new TranspileSyntaxError(doc.syntaxError.line, doc.syntaxError.message);
    }
    transpiled = transpileTsqxWithSourceMap(source, {
      preamble: false,
      terse: true,
      softLabel: parsedArgs.softLabel,
    });
  } catch (error) {
    if (error instanceof TranspileSyntaxError) {
      return {
        supported: true,
        syntaxError: { line: error.line, message: error.message },
        assertions: [],
        diagnostics: [createSyntaxDiagnostic(error.line, error.message)],
      };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return {
      supported: false,
      reason,
      assertions: [],
      diagnostics: [classifyEvalError(reason)],
    };
  }

  const dependencies = buildDependencyGraph(doc);
  const widthPt = parseSizeToPt(options.sizeArg ?? parsedArgs.size);
  const ctx = new EvalContext(options.theme, widthPt, doc);
  const lines = transpiled.asy.split('\n');
  let activeSourceLine = 1;

  const buildAssertionDiags = () => ctx.checkReports
    .filter(c => !c.passed)
    .map(c => createAssertionDiagnostic(
      {
        line: c.line,
        check: c.check,
        message: c.message,
        residual: c.residual,
        tolerance: c.tolerance,
        condition: c.condition,
        remediationHint: c.remediationHint,
      },
      c.span
    ));
  const buildWarningDiags = (warnings: readonly DegeneracyFinding[]): CoreDiagnostic[] => warnings.map(w => ({
    code: w.code,
    severity: w.severity,
    stage: 'eval',
    message: w.message,
    line: w.line,
    span: w.span,
    degeneracyKind: w.kind,
    remediationHint: w.remediationHint,
    verificationKind: 'numerical',
    residual: w.metric,
    tolerance: w.threshold,
  }));

  try {
    for (let i = 0; i < lines.length; i += 1) {
      activeSourceLine = transpiled.lineMap.get(i + 1) ?? i + 1;
      executeStatement(lines[i], activeSourceLine, ctx);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const assertionDiags = buildAssertionDiags();
    const warningDiags = buildWarningDiags(ctx.degeneracies);
    const errorDiag = classifyEvalError(reason, activeSourceLine);
    const degeneracies: DegeneracyFinding[] = [...ctx.degeneracies];
    if (!errorDiag.fallbackRequired && errorDiag.degeneracyKind) {
      degeneracies.push({
        kind: errorDiag.degeneracyKind,
        severity: 'error',
        code: errorDiag.code,
        line: activeSourceLine,
        span: ctx.pointByLine.get(activeSourceLine)?.codeSpan
          ?? ctx.drawByLine.get(activeSourceLine)?.codeSpan
          ?? ctx.rawByLine.get(activeSourceLine)?.codeSpan,
        message: reason,
        remediationHint: errorDiag.remediationHint ?? buildRemediationHint(errorDiag.degeneracyKind, activeSourceLine),
      });
    }
    return {
      supported: false,
      reason,
      assertions: ctx.assertions,
      passedAssertions: ctx.passedAssertions,
      checks: ctx.checkReports,
      degeneracies,
      dependencies,
      diagnostics: [...assertionDiags, ...warningDiags, errorDiag],
    };
  }

  const assertionDiags = buildAssertionDiags();
  const coincidentWarnings = detectCoincidentNamedPoints(doc, ctx.points);
  const allDegeneracies = [...ctx.degeneracies, ...coincidentWarnings];
  const warningDiags = buildWarningDiags(allDegeneracies);
  if (ctx.shapes.length === 0 && ctx.dots.length === 0 && ctx.labels.length === 0) {
    return {
      supported: false,
      reason: 'Empty scene',
      assertions: ctx.assertions,
      passedAssertions: ctx.passedAssertions,
      checks: ctx.checkReports,
      degeneracies: allDegeneracies,
      dependencies,
      diagnostics: [...assertionDiags, ...warningDiags, classifyEvalError('Empty scene')],
    };
  }

  const dotsWithDependents: NativeDot[] = ctx.dots.map(dot => (
    dot.targetId
      ? { ...dot, dependentCount: getTransitiveDependents(dependencies, dot.targetId).length }
      : dot
  ));

  return {
    supported: true,
    assertions: ctx.assertions,
    passedAssertions: ctx.passedAssertions,
    checks: ctx.checkReports,
    degeneracies: allDegeneracies,
    dependencies,
    diagnostics: [...assertionDiags, ...warningDiags],
    scene: {
      widthPt: ctx.widthPt,
      theme: options.theme,
      fontSizePt: ctx.themeSpec.fontSizePt,
      textColor: ctx.themeSpec.defaultColor,
      shapes: ctx.shapes,
      dots: dotsWithDependents,
      labels: ctx.labels,
      points: ctx.points,
      intersections: ctx.intersections,
    },
  };
}

// ============================================================================
// Direct Vector Renderers (Inline SVG + Standard PDF 1.4)
// ============================================================================
interface SceneLayout {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly scale: number;
  readonly margin: number;
  readonly width: number;
  readonly height: number;
}

function computeLayout(scene: NativeScene, glyphCache?: GlyphProvider): SceneLayout {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const include = (p: Pair2D) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return;
    }
    if (p.x < minX) { minX = p.x; }
    if (p.x > maxX) { maxX = p.x; }
    if (p.y < minY) { minY = p.y; }
    if (p.y > maxY) { maxY = p.y; }
  };

  for (const s of scene.shapes) {
    if (s.primitive.kind === 'circle') {
      include(pt(s.primitive.center.x - s.primitive.radius, s.primitive.center.y - s.primitive.radius));
      include(pt(s.primitive.center.x + s.primitive.radius, s.primitive.center.y + s.primitive.radius));
    } else if (s.primitive.kind === 'arc') {
      const steps = 16;
      for (let i = 0; i <= steps; i += 1) {
        const ang = s.primitive.startDeg + ((s.primitive.endDeg - s.primitive.startDeg) * i) / steps;
        include(add(s.primitive.center, scalePt(s.primitive.radius, dirDeg(ang))));
      }
    } else {
      for (const p of s.primitive.points) {
        include(p);
      }
    }
  }
  for (const d of scene.dots) {
    include(d.point);
  }
  for (const l of scene.labels) {
    include(l.point);
  }

  if (!Number.isFinite(minX)) {
    minX = -1; maxX = 1; minY = -1; maxY = 1;
  }
  const spanX = Math.max(maxX - minX, 1e-3);
  const spanY = Math.max(maxY - minY, 1e-3);
  const margin = Math.max(16, scene.fontSizePt * 1.7);
  const scale = Math.max(1, (scene.widthPt - 2 * margin) / Math.max(spanX, spanY));
  const width = spanX * scale + 2 * margin;
  const height = spanY * scale + 2 * margin;

  // Label offsets are physical units. Extend only overflowing edges after scaling.
  let left = 0, right = 0, bottom = 0, top = 0;
  for (const label of scene.labels) {
    const dir = abs2(label.direction) > 1e-9 ? label.direction : pt(0, 1);
    const size = label.fontSizePt;
    const offset = Math.max(7.5, size * 0.85);
    const x = (label.point.x - minX) * scale + margin + dir.x * offset;
    const y = (label.point.y - minY) * scale + margin + dir.y * offset;
    const glyph = glyphCache?.get(label.tex, size);
    const count = Math.max(1, label.tex.replace(/^\$|\$$/g, '').length);
    const halfWidth = glyph ? glyph.widthPt / 2 + 1 : size * (count / 2 + 0.25);
    const halfHeight = glyph ? glyph.heightPt / 2 + 1 : size * 0.8;
    left = Math.max(left, halfWidth - x);
    // PDF fallback text starts at x - 3 rather than being centered.
    right = Math.max(right, x + Math.max(halfWidth, size * count - 3) - width);
    bottom = Math.max(bottom, halfHeight - y);
    top = Math.max(top, y + halfHeight - height);
  }
  return {
    minX: minX - left / scale, minY: minY - bottom / scale,
    maxX: maxX + right / scale, maxY: maxY + top / scale,
    scale, margin, width: width + left + right, height: height + bottom + top,
  };
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatFallbackMathLabel(tex: string): string {
  const inner = tex.replace(/^\$|\$$/g, '');
  // Convert basic TeX subscript/superscript for crisp fallback while TeX glyphs extract.
  return escapeXml(inner)
    .replace(/\^\{\\ast\}/g, '<tspan baseline-shift="super" font-size="72%">∗</tspan>')
    .replace(/_\{([^}]+)\}/g, '<tspan baseline-shift="sub" font-size="72%">$1</tspan>')
    .replace(/_([A-Za-z0-9]+)/g, '<tspan baseline-shift="sub" font-size="72%">$1</tspan>')
    .replace(/\^\{([^}]+)\}/g, '<tspan baseline-shift="super" font-size="72%">$1</tspan>')
    .replace(/'/g, '′');
}

export function renderNativeSvg(
  scene: NativeScene,
  glyphCache?: GlyphProvider,
  options?: RenderNativeSvgOptions
): NativeSvgOutput {
  const layout = options?.fixedLayout ?? computeLayout(scene, glyphCache);
  const tx = (x: number) => (x - layout.minX) * layout.scale + layout.margin;
  const ty = (y: number) => (layout.maxY - y) * layout.scale + layout.margin;

  const defsChunks: string[] = [];
  const bodyChunks: string[] = [];
  const missingLabels: string[] = [];

  for (const s of scene.shapes) {
    const lineAttr = ' ' + [
      `data-tsqx-line="${s.sourceLine}"`,
      `data-tsqx-id="${escapeXml(s.id)}"`,
      'data-tsqx-kind="shape"',
      `data-tsqx-editable="${s.editable ? 'true' : 'false'}"`,
      s.targetId ? `data-tsqx-target-id="${escapeXml(s.targetId)}"` : '',
      s.readOnlyReason ? `data-tsqx-readonly-reason="${escapeXml(s.readOnlyReason)}"` : '',
      s.semanticRole ? `data-tsqx-role="${escapeXml(s.semanticRole)}"` : '',
      s.shapeKind ? `data-tsqx-shape-kind="${s.shapeKind}"` : '',
    ].filter(Boolean).join(' ');
    const fillAttr = s.fill
      ? ` fill="${s.fill.color}"${s.fill.opacity < 1 ? ` fill-opacity="${s.fill.opacity}"` : ''}`
      : ' fill="none"';
    const strokeAttr = s.stroke
      ? ` stroke="${s.stroke.color}" stroke-width="${s.stroke.width}" stroke-linecap="round" stroke-linejoin="round"${
        s.stroke.dash && s.stroke.dash.length > 0 ? ` stroke-dasharray="${s.stroke.dash.join(' ')}"` : ''
      }${s.stroke.opacity !== undefined && s.stroke.opacity < 1 ? ` stroke-opacity="${s.stroke.opacity}"` : ''}`
      : ' stroke="none"';

    if (s.primitive.kind === 'circle') {
      bodyChunks.push(
        `<circle cx="${tx(s.primitive.center.x).toFixed(3)}" cy="${ty(s.primitive.center.y).toFixed(3)}" r="${(s.primitive.radius * layout.scale).toFixed(3)}"${fillAttr}${strokeAttr}${lineAttr}/>`
      );
    } else if (s.primitive.kind === 'arc') {
      const a1 = s.primitive.startDeg;
      const a2 = s.primitive.endDeg;
      const p1 = add(s.primitive.center, scalePt(s.primitive.radius, dirDeg(a1)));
      const p2 = add(s.primitive.center, scalePt(s.primitive.radius, dirDeg(a2)));
      const r = (s.primitive.radius * layout.scale).toFixed(3);
      const delta = a2 - a1;
      const largeArc = Math.abs(delta) > 180 ? 1 : 0;
      const sweep = delta >= 0 ? 0 : 1; // SVG Y is flipped
      bodyChunks.push(
        `<path d="M${tx(p1.x).toFixed(3)} ${ty(p1.y).toFixed(3)} A${r} ${r} 0 ${largeArc} ${sweep} ${tx(p2.x).toFixed(3)} ${ty(p2.y).toFixed(3)}"${fillAttr}${strokeAttr}${lineAttr}/>`
      );
    } else {
      const d = s.primitive.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${tx(p.x).toFixed(3)} ${ty(p.y).toFixed(3)}`)
        .join(' ') + (s.primitive.closed ? ' Z' : '');
      bodyChunks.push(`<path d="${d}"${fillAttr}${strokeAttr}${lineAttr}/>`);
    }
  }

  for (const d of scene.dots) {
    const cx = tx(d.point.x);
    const cy = ty(d.point.y);
    const ptAttr = d.pointName ? ` data-point="${escapeXml(d.pointName)}"` : '';
    const dotAttrs = [
      `data-tsqx-line="${d.sourceLine}"`,
      `data-tsqx-id="${escapeXml(d.id)}"`,
      'data-tsqx-kind="dot"',
      `data-tsqx-editable="${d.editable ? 'true' : 'false'}"`,
      `data-tsqx-world-x="${d.point.x.toFixed(4)}"`,
      `data-tsqx-world-y="${d.point.y.toFixed(4)}"`,
      d.targetId ? `data-tsqx-target-id="${escapeXml(d.targetId)}"` : '',
      d.freePointKind ? `data-tsqx-free-kind="${d.freePointKind}"` : '',
      d.readOnlyReason ? `data-tsqx-readonly-reason="${escapeXml(d.readOnlyReason)}"` : '',
      d.pointName ? `data-tsqx-point-name="${escapeXml(d.pointName)}"` : '',
      d.dependentCount !== undefined ? `data-tsqx-dependents="${d.dependentCount}"` : '',
    ].filter(Boolean).join(' ');
    const hitRect = `<rect x="${(cx - 6).toFixed(2)}" y="${(cy - 6).toFixed(2)}" width="12" height="12" fill="transparent" pointer-events="all"/>`;
    bodyChunks.push(
      `<g ${dotAttrs}>${hitRect}<circle cx="${cx.toFixed(3)}" cy="${cy.toFixed(3)}" r="${d.radiusPt.toFixed(3)}" fill="${d.color}"${ptAttr}/></g>`
    );
  }

  for (const l of scene.labels) {
    const cx = tx(l.point.x);
    const cy = ty(l.point.y);
    const dirLen = abs2(l.direction);
    const dirVec = dirLen > 1e-9 ? l.direction : pt(0, 1);
    const offsetPt = Math.max(7.5, l.fontSizePt * 0.85);
    const lx = cx + dirVec.x * offsetPt;
    const ly = cy - dirVec.y * offsetPt;
    const labelAttrs = [
      `data-tsqx-line="${l.sourceLine}"`,
      `data-tsqx-id="${escapeXml(l.id)}"`,
      'data-tsqx-kind="label"',
      `data-tsqx-editable="${l.editable ? 'true' : 'false'}"`,
      `data-tsqx-anchor-x="${cx.toFixed(3)}"`,
      `data-tsqx-anchor-y="${cy.toFixed(3)}"`,
      `data-tsqx-offset-pt="${offsetPt.toFixed(3)}"`,
      `data-tsqx-label-x="${lx.toFixed(3)}"`,
      `data-tsqx-label-y="${ly.toFixed(3)}"`,
      l.targetId ? `data-tsqx-target-id="${escapeXml(l.targetId)}"` : '',
      l.readOnlyReason ? `data-tsqx-readonly-reason="${escapeXml(l.readOnlyReason)}"` : '',
      l.directionText ? `data-tsqx-dir-token="${escapeXml(l.directionText)}"` : '',
      l.pointName ? `data-tsqx-point-name="${escapeXml(l.pointName)}"` : '',
    ].filter(Boolean).join(' ');
    const glyph = glyphCache?.get(l.tex, l.fontSizePt);
    if (glyph) {
      if (glyph.defs) {
        defsChunks.push(glyph.defs);
      }
      const hitRect = `<rect x="-2" y="-2" width="${(glyph.widthPt + 4).toFixed(2)}" height="${(glyph.heightPt + 4).toFixed(2)}" fill="transparent" pointer-events="all"/>`;
      bodyChunks.push(
        `<g transform="translate(${(lx - glyph.widthPt / 2).toFixed(2)},${(ly - glyph.heightPt / 2).toFixed(2)})" style="color:${l.color}" ${labelAttrs}>${hitRect}${glyph.body}</g>`
      );
    } else {
      missingLabels.push(l.tex);
      bodyChunks.push(
        `<text x="${lx.toFixed(2)}" y="${(ly + l.fontSizePt * 0.34).toFixed(2)}" font-family="'Latin Modern Math','STIX Two Math','Cambria Math','Times New Roman',Georgia,serif" font-style="italic" font-size="${l.fontSizePt}" text-anchor="middle" fill="${l.color}" ${labelAttrs}>${formatFallbackMathLabel(l.tex)}</text>`
      );
    }
  }

  const defsBlock = defsChunks.length > 0 ? `<defs>${defsChunks.join('')}</defs>` : '';
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${layout.width.toFixed(2)}pt" height="${layout.height.toFixed(2)}pt" viewBox="0 0 ${layout.width.toFixed(2)} ${layout.height.toFixed(2)}" data-tsqx-min-x="${layout.minX.toFixed(6)}" data-tsqx-max-y="${layout.maxY.toFixed(6)}" data-tsqx-scale="${layout.scale.toFixed(6)}" data-tsqx-margin="${layout.margin.toFixed(3)}">`,
    defsBlock,
    `<rect width="100%" height="100%" fill="#FFFFFF"/>`,
    ...bodyChunks,
    '</svg>',
  ].filter(Boolean).join('\n');

  return { svg, missingLabels, fontSizePt: scene.fontSizePt, layout };
}

function hexToPdfRgb(hex: string): string {
  const clean = hex.replace(/^#/, '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return `${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)}`;
}

function escapePdfString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Direct minimal PDF 1.4 vector emitter (~0.2ms, zero external subprocesses).
 * Used when `tsqx.pdfEngine` is set to `"fast"` for pure TSQX + ldgeo diagrams.
 */
export function renderNativePdfBytes(scene: NativeScene): Uint8Array {
  const textEncoder = new TextEncoder();
  const byteLength = (text: string) => textEncoder.encode(text).byteLength;
  const layout = computeLayout(scene);
  const tx = (x: number) => (x - layout.minX) * layout.scale + layout.margin;
  const ty = (y: number) => (y - layout.minY) * layout.scale + layout.margin;
  const KAPPA = 0.552284749831;

  const alphaStates = new Map<string, string>();
  const getGs = (alpha: number): string => {
    const key = alpha.toFixed(3);
    let name = alphaStates.get(key);
    if (!name) {
      name = `GS${alphaStates.size + 1}`;
      alphaStates.set(key, name);
    }
    return name;
  };
  const opaqueGs = getGs(1);

  const emitCirclePath = (cx: number, cy: number, r: number): string[] => {
    const k = r * KAPPA;
    return [
      `${(cx + r).toFixed(3)} ${cy.toFixed(3)} m`,
      `${(cx + r).toFixed(3)} ${(cy + k).toFixed(3)} ${(cx + k).toFixed(3)} ${(cy + r).toFixed(3)} ${cx.toFixed(3)} ${(cy + r).toFixed(3)} c`,
      `${(cx - k).toFixed(3)} ${(cy + r).toFixed(3)} ${(cx - r).toFixed(3)} ${(cy + k).toFixed(3)} ${(cx - r).toFixed(3)} ${cy.toFixed(3)} c`,
      `${(cx - r).toFixed(3)} ${(cy - k).toFixed(3)} ${(cx - k).toFixed(3)} ${(cy - r).toFixed(3)} ${cx.toFixed(3)} ${(cy - r).toFixed(3)} c`,
      `${(cx + k).toFixed(3)} ${(cy - r).toFixed(3)} ${(cx + r).toFixed(3)} ${(cy - k).toFixed(3)} ${(cx + r).toFixed(3)} ${cy.toFixed(3)} c h`,
    ];
  };

  const cmds: string[] = ['1 J 1 j'];
  for (const s of scene.shapes) {
    cmds.push('q');
    let pathOps: string[];
    if (s.primitive.kind === 'circle') {
      pathOps = emitCirclePath(tx(s.primitive.center.x), ty(s.primitive.center.y), s.primitive.radius * layout.scale);
    } else if (s.primitive.kind === 'arc') {
      const steps = 24;
      pathOps = [];
      for (let i = 0; i <= steps; i += 1) {
        const ang = s.primitive.startDeg + ((s.primitive.endDeg - s.primitive.startDeg) * i) / steps;
        const p = add(s.primitive.center, scalePt(s.primitive.radius, dirDeg(ang)));
        pathOps.push(`${tx(p.x).toFixed(3)} ${ty(p.y).toFixed(3)} ${i === 0 ? 'm' : 'l'}`);
      }
    } else {
      pathOps = s.primitive.points.map((p, i) => `${tx(p.x).toFixed(3)} ${ty(p.y).toFixed(3)} ${i === 0 ? 'm' : 'l'}`);
      if (s.primitive.closed) {
        pathOps.push('h');
      }
    }

    if (s.fill) {
      cmds.push(`/${getGs(s.fill.opacity)} gs ${hexToPdfRgb(s.fill.color)} rg`);
      cmds.push(...pathOps, 'f', `/${opaqueGs} gs`);
    }
    if (s.stroke) {
      if (s.stroke.opacity !== undefined && s.stroke.opacity < 1) {
        cmds.push(`/${getGs(s.stroke.opacity)} gs`);
      }
      cmds.push(`${s.stroke.width.toFixed(3)} w ${hexToPdfRgb(s.stroke.color)} RG`);
      if (s.stroke.dash && s.stroke.dash.length > 0) {
        cmds.push(`[${s.stroke.dash.join(' ')}] 0 d`);
      }
      cmds.push(...pathOps, 'S');
    }
    cmds.push('Q');
  }

  for (const d of scene.dots) {
    cmds.push(`${hexToPdfRgb(d.color)} rg`, ...emitCirclePath(tx(d.point.x), ty(d.point.y), d.radiusPt), 'f');
  }

  for (const l of scene.labels) {
    const cx = tx(l.point.x);
    const cy = ty(l.point.y);
    const dirVec = abs2(l.direction) > 1e-9 ? l.direction : pt(0, 1);
    const offset = Math.max(7.5, l.fontSizePt * 0.85);
    const plainText = l.tex.replace(/^\$|\$$/g, '').replace(/\^\{\\ast\}/g, '*').replace(/[{}]/g, '');
    cmds.push(
      `BT ${hexToPdfRgb(l.color)} rg /F1 ${l.fontSizePt.toFixed(2)} Tf ${(cx + dirVec.x * offset - 3).toFixed(2)} ${(cy + dirVec.y * offset - 3).toFixed(2)} Td (${escapePdfString(plainText)}) Tj ET`
    );
  }

  const stream = cmds.join('\n') + '\n';
  const extGsEntries = [...alphaStates.entries()]
    .map(([alpha, name]) => `/${name} << /ca ${alpha} /CA ${alpha} >>`)
    .join(' ');
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${layout.width.toFixed(2)} ${layout.height.toFixed(2)}] /Resources << /Font << /F1 5 0 R >> /ExtGState << ${extGsEntries} >> >> /Contents 4 0 R >> endobj\n`,
    `4 0 obj << /Length ${byteLength(stream)} >> stream\n${stream}endstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Times-Italic >> endobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(byteLength(pdf));
    pdf += obj;
  }
  const xrefPos = byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return textEncoder.encode(pdf);
}
