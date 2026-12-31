import { NUMERICAL_CHECK_DISCLAIMER } from './constraints.js';
import { buildDependencyGraph } from './dependency.js';
import { detectIntersectionBranchSwitches } from './interactiveSession.js';
import { evaluateTsqxNative, type Pair2D } from './nativeEngine.js';
import { createEditPatch } from './patch.js';
import { DEFAULT_SEMANTIC_THEME, usesLdgeoFeatures, type TsqxThemePreset } from './themes.js';
import { parseTranspilerArgs, parseTsqxDocument } from './transpiler.js';
import type {
  FreePointEditValue,
  NativeIntersectionRecord,
  NativeSceneLayout,
} from './types.js';

export type ParameterSweepSpec =
  | {
    readonly kind: 'dir-angle';
    readonly targetId: string;
    readonly startDeg: number;
    readonly endDeg: number;
    readonly steps: number;
    readonly closed?: boolean;
  }
  | {
    readonly kind: 'coords-segment';
    readonly targetId: string;
    readonly from: Pair2D;
    readonly to: Pair2D;
    readonly steps: number;
  };

export interface LocusPolyline {
  readonly symbol: string;
  readonly points: readonly Pair2D[];
  readonly closed: boolean;
}

export interface LocusCheckSummary {
  readonly check: string;
  readonly line: number;
  readonly passedFrames: number;
  readonly failedFrames: number;
  readonly maxResidual: number;
}

export interface ParameterLocusResult {
  readonly targetId: string;
  readonly sweepKind: ParameterSweepSpec['kind'];
  readonly totalFrames: number;
  readonly validFrames: number;
  readonly degenerateFrames: number;
  readonly branchSwitchFrames: number;
  readonly lociBySymbol: Readonly<Record<string, readonly LocusPolyline[]>>;
  readonly checkSummary: readonly LocusCheckSummary[];
  readonly verificationKind: 'numerical';
  readonly isFormalProof: false;
  readonly disclaimer: string;
}

export interface SampleParameterLocusOptions {
  readonly theme?: TsqxThemePreset | 'auto';
  readonly extraArgs?: readonly string[];
  readonly sizeArg?: string;
  readonly maxJumpDistance?: number;
}

export interface LocusSvgOverlayOptions {
  readonly strokeColor?: string;
  readonly strokeWidth?: number;
  readonly dashArray?: string;
  readonly opacity?: number;
}

export type SymbolicStepKind =
  | 'free-coords'
  | 'free-dir-unit-circle'
  | 'area-method-linear'
  | 'algebraic-quadratic'
  | 'unsupported';

export interface SymbolicConstructionStep {
  readonly id: string;
  readonly symbol?: string;
  readonly line: number;
  readonly expression: string;
  readonly stepKind: SymbolicStepKind;
  readonly constraints: readonly string[];
  readonly dependsOn: readonly string[];
  readonly areaMethodEligible: boolean;
  readonly wuGroebnerEligible: boolean;
  readonly notes?: string;
}

export interface SymbolicProofGoal {
  readonly line: number;
  readonly predicate: string;
  readonly algebraicForm: string;
  readonly areaMethodEligible: boolean;
  readonly wuGroebnerEligible: boolean;
  readonly nonDegeneracyConditions: readonly string[];
  readonly status: 'unproved-blueprint';
}

export interface SymbolicProofBlueprint {
  readonly isFormalProof: false;
  readonly verificationKind: 'blueprint-only';
  readonly disclaimer: string;
  readonly steps: readonly SymbolicConstructionStep[];
  readonly goals: readonly SymbolicProofGoal[];
  readonly overallAreaMethodEligible: boolean;
  readonly overallWuGroebnerEligible: boolean;
  readonly unsupportedCount: number;
}

export interface OlympiadLocusPrototype {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly source: string;
  readonly sweep: ParameterSweepSpec;
  readonly trackSymbols: readonly string[];
}

export const OLYMPIAD_LOCUS_PROTOTYPES: readonly OlympiadLocusPrototype[] = [
  {
    id: 'moving-point-midpoint-locus',
    title: 'Moving Point Midpoint Locus',
    description: 'Point P moves on the unit circle with fixed A = (1, 0); midpoint M traces the circle centered at (0.5, 0) with radius 0.5.',
    source: [
      'A = dir 0',
      'P = dir 60',
      'M = midpoint A--P',
      'unitcircle / circ',
      'A--P / aux',
      'P--M / key',
    ].join('\n'),
    sweep: {
      kind: 'dir-angle',
      targetId: 'point:P',
      startDeg: 0,
      endDeg: 360,
      steps: 36,
      closed: true,
    },
    trackSymbols: ['M'],
  },
  {
    id: 'orthocenter-circumcircle-locus',
    title: 'Orthocenter Locus on Circumcircle',
    description: 'B and C stay fixed on the unit circle while A moves along it; orthocenter H = A + B + C traces the congruent circle centered at B + C.',
    source: [
      'B = dir 210',
      'C = dir 330',
      'A = dir 105',
      'H = orthocenter A B C',
      'unitcircle / circ',
      'A--B--C--cycle / given',
      'A--H / aux',
      '!check_perp(A, H, B, C, "AH perp BC");',
    ].join('\n'),
    sweep: {
      kind: 'dir-angle',
      targetId: 'point:A',
      startDeg: 0,
      endDeg: 180,
      steps: 24,
    },
    trackSymbols: ['H'],
  },
  {
    id: 'simson-pedal-foot-locus',
    title: 'Simson Line & Pedal Foot Locus',
    description: 'Triangle ABC is inscribed in the unit circle while P moves along an arc; pedal feet D, E, F remain collinear (Simson line).',
    source: [
      'A = dir 110',
      'B = dir 210',
      'C = dir 330',
      'P = dir 35',
      'D = foot P B C',
      'E = foot P C A',
      'F = foot P A B',
      'unitcircle / circ',
      'A--B--C--cycle / given',
      'D--E--F / key',
      '!check_collinear(D, E, F, "Simson line");',
    ].join('\n'),
    sweep: {
      kind: 'dir-angle',
      targetId: 'point:P',
      startDeg: -20,
      endDeg: 90,
      steps: 22,
    },
    trackSymbols: ['D', 'E', 'F'],
  },
];

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Pure parametric sweep sampler reusing standard TSQX v2 syntax, minimal patches,
 * and the native geometry evaluator. Splits polylines on degeneracy, missing points,
 * 2-branch intersection switches, or jump discontinuities.
 */
export function sampleParameterLocus(
  source: string,
  sweep: ParameterSweepSpec,
  trackSymbols: readonly string[],
  options: SampleParameterLocusOptions = {}
): ParameterLocusResult {
  const steps = Math.max(1, Math.floor(sweep.steps));
  const maxJumpDistance = options.maxJumpDistance ?? 2.0;
  const extraArgs = options.extraArgs ?? ['-p'];
  let parsedArgs: ReturnType<typeof parseTranspilerArgs> = {};
  try {
    parsedArgs = parseTranspilerArgs(extraArgs);
  } catch {
    parsedArgs = {};
  }
  const theme: TsqxThemePreset = !options.theme || options.theme === 'auto'
    ? (usesLdgeoFeatures(source) ? DEFAULT_SEMANTIC_THEME : 'none')
    : options.theme;

  const activeSegments = new Map<string, Pair2D[]>();
  const completedSegments = new Map<string, LocusPolyline[]>();
  for (const sym of trackSymbols) {
    activeSegments.set(sym, []);
    completedSegments.set(sym, []);
  }

  const flushAll = () => {
    for (const sym of trackSymbols) {
      const seg = activeSegments.get(sym)!;
      if (seg.length > 0) {
        completedSegments.get(sym)!.push({ symbol: sym, points: seg, closed: false });
        activeSegments.set(sym, []);
      }
    }
  };

  let previousIntersections: readonly NativeIntersectionRecord[] = [];
  let validFrames = 0;
  let degenerateFrames = 0;
  let branchSwitchFrames = 0;
  const checkStats = new Map<string, { check: string; line: number; passedFrames: number; failedFrames: number; maxResidual: number }>();

  const totalFrames = steps + 1;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    let value: FreePointEditValue;
    if (sweep.kind === 'dir-angle') {
      const rawDeg = sweep.startDeg + t * (sweep.endDeg - sweep.startDeg);
      const normalized = ((rawDeg % 360) + 360) % 360;
      value = { kind: 'dir', angleDeg: normalized, precision: 6 };
    } else {
      value = {
        kind: 'coords',
        x: sweep.from.x + t * (sweep.to.x - sweep.from.x),
        y: sweep.from.y + t * (sweep.to.y - sweep.from.y),
        precision: 6,
      };
    }

    const patch = createEditPatch(
      source,
      { kind: 'setFreePoint', targetIdOrSymbol: sweep.targetId, value },
      parsedArgs
    );
    if (!patch.ok || patch.source === undefined) {
      degenerateFrames += 1;
      flushAll();
      continue;
    }

    const evalRes = evaluateTsqxNative(patch.source, {
      theme,
      extraArgs,
      sizeArg: options.sizeArg,
    });
    if (!evalRes.supported || !evalRes.scene) {
      degenerateFrames += 1;
      flushAll();
      continue;
    }

    validFrames += 1;
    const currIntersections = evalRes.scene.intersections ?? [];
    const switches = detectIntersectionBranchSwitches(previousIntersections, currIntersections);
    if (switches.length > 0) {
      branchSwitchFrames += 1;
      flushAll();
    }
    previousIntersections = currIntersections;

    for (const check of evalRes.checks ?? []) {
      const key = `${check.check}:L${check.line}`;
      const existing = checkStats.get(key) ?? {
        check: check.check,
        line: check.line,
        passedFrames: 0,
        failedFrames: 0,
        maxResidual: 0,
      };
      if (check.passed) {
        existing.passedFrames += 1;
      } else {
        existing.failedFrames += 1;
      }
      if (typeof check.residual === 'number' && Number.isFinite(check.residual)) {
        existing.maxResidual = Math.max(existing.maxResidual, check.residual);
      }
      checkStats.set(key, existing);
    }

    for (const sym of trackSymbols) {
      const pt = evalRes.scene.points[sym];
      const seg = activeSegments.get(sym)!;
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
        if (seg.length > 0) {
          completedSegments.get(sym)!.push({ symbol: sym, points: seg, closed: false });
          activeSegments.set(sym, []);
        }
        continue;
      }
      if (seg.length > 0) {
        const prev = seg[seg.length - 1];
        if (Math.hypot(pt.x - prev.x, pt.y - prev.y) > maxJumpDistance) {
          completedSegments.get(sym)!.push({ symbol: sym, points: seg, closed: false });
          activeSegments.set(sym, [{ x: pt.x, y: pt.y }]);
          continue;
        }
      }
      seg.push({ x: pt.x, y: pt.y });
    }
  }

  flushAll();

  const isClosedSweep = sweep.kind === 'dir-angle' && Boolean(sweep.closed);
  const lociBySymbol: Record<string, LocusPolyline[]> = {};
  for (const sym of trackSymbols) {
    const rawSegs = completedSegments.get(sym) ?? [];
    lociBySymbol[sym] = rawSegs.map(seg => {
      if (isClosedSweep && rawSegs.length === 1 && seg.points.length >= 3) {
        const first = seg.points[0];
        const last = seg.points[seg.points.length - 1];
        if (Math.hypot(last.x - first.x, last.y - first.y) <= 1e-4) {
          return { ...seg, closed: true };
        }
      }
      return seg;
    });
  }

  return {
    targetId: sweep.targetId,
    sweepKind: sweep.kind,
    totalFrames,
    validFrames,
    degenerateFrames,
    branchSwitchFrames,
    lociBySymbol,
    checkSummary: [...checkStats.values()],
    verificationKind: 'numerical',
    isFormalProof: false,
    disclaimer: NUMERICAL_CHECK_DISCLAIMER,
  };
}

/**
 * Renders sampled locus polylines into an SVG overlay group compatible with
 * the locked viewport layout from `renderNativeSvg`.
 */
export function renderLocusSvgOverlay(
  loci: readonly LocusPolyline[],
  layout: NativeSceneLayout,
  options: LocusSvgOverlayOptions = {}
): string {
  const stroke = options.strokeColor ?? '#CC79A7';
  const strokeWidth = options.strokeWidth ?? 0.9;
  const dashArray = options.dashArray ?? '3 2';
  const opacity = options.opacity ?? 0.85;
  const tx = (x: number) => (x - layout.minX) * layout.scale + layout.margin;
  const ty = (y: number) => (layout.maxY - y) * layout.scale + layout.margin;

  const paths: string[] = [];
  for (const locus of loci) {
    if (locus.points.length < 2) {
      continue;
    }
    const d = locus.points
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${tx(p.x).toFixed(3)} ${ty(p.y).toFixed(3)}`)
      .join(' ') + (locus.closed ? ' Z' : '');
    paths.push(
      `<path d="${d}" fill="none" stroke="${escapeXmlAttr(stroke)}" stroke-width="${strokeWidth}" stroke-dasharray="${escapeXmlAttr(dashArray)}" stroke-opacity="${opacity}" data-tsqx-locus-symbol="${escapeXmlAttr(locus.symbol)}"/>`
    );
  }
  return `<g data-tsqx-kind="locus-overlay" pointer-events="none">${paths.join('')}</g>`;
}

function classifyConstructionExpr(expr: string): {
  stepKind: SymbolicStepKind;
  areaMethodEligible: boolean;
  wuGroebnerEligible: boolean;
  constraints: readonly string[];
  notes?: string;
} {
  if (/\b(?:midpoint|interp|centroid|orthocenter|orthocentercenter|circumcenter|foot|extension|projection|reflect|refl|perpPt|paraPt|rotate|shift|scale)\b/.test(expr)) {
    return {
      stepKind: 'area-method-linear',
      areaMethodEligible: true,
      wuGroebnerEligible: true,
      constraints: ['rational-coordinate-construction'],
    };
  }
  if (/\b(?:incenter|excenter|bisectorPt|extBisectorPt|IP|OP|other|otherPt|tangentPt|tangentPtR|intersectionpoints)\b/.test(expr)) {
    return {
      stepKind: 'algebraic-quadratic',
      areaMethodEligible: false,
      wuGroebnerEligible: true,
      constraints: ['quadratic-branch-or-radical-selection'],
      notes: 'Requires algebraic elimination (Wu/Groebner) or auxiliary circle/orientation sign hypotheses.',
    };
  }
  return {
    stepKind: 'unsupported',
    areaMethodEligible: false,
    wuGroebnerEligible: false,
    constraints: [],
    notes: 'Not mapped to a symbolic prover primitive in this prototype.',
  };
}

function describeGoalAlgebraicForm(predicate: string): {
  algebraicForm: string;
  areaMethodEligible: boolean;
  wuGroebnerEligible: boolean;
  nonDegeneracyConditions: readonly string[];
} {
  switch (predicate) {
    case 'check_perp':
      return {
        algebraicForm: '(xB - xA)(xD - xC) + (yB - yA)(yD - yC) = 0',
        areaMethodEligible: true,
        wuGroebnerEligible: true,
        nonDegeneracyConditions: ['A != B', 'C != D'],
      };
    case 'check_parallel':
      return {
        algebraicForm: '(xB - xA)(yD - yC) - (yB - yA)(xD - xC) = 0',
        areaMethodEligible: true,
        wuGroebnerEligible: true,
        nonDegeneracyConditions: ['A != B', 'C != D'],
      };
    case 'check_collinear':
      return {
        algebraicForm: '(xB - xA)(yC - yA) - (yB - yA)(xC - xA) = 0',
        areaMethodEligible: true,
        wuGroebnerEligible: true,
        nonDegeneracyConditions: [],
      };
    case 'check_on_circle':
      return {
        algebraicForm: '(xP - xO)^2 + (yP - yO)^2 - ((xA - xO)^2 + (yA - yO)^2) = 0',
        areaMethodEligible: true,
        wuGroebnerEligible: true,
        nonDegeneracyConditions: ['A != O'],
      };
    case 'check_cyclic':
      return {
        algebraicForm: 'det([[x, y, x^2+y^2, 1] for P in {A,B,C,D}]) = 0',
        areaMethodEligible: true,
        wuGroebnerEligible: true,
        nonDegeneracyConditions: ['non_collinear(A, B, C)'],
      };
    case 'check_equal_dist':
      return {
        algebraicForm: '(xB - xA)^2 + (yB - yA)^2 - ((xD - xC)^2 + (yD - yC)^2) = 0',
        areaMethodEligible: true,
        wuGroebnerEligible: true,
        nonDegeneracyConditions: [],
      };
    default:
      return {
        algebraicForm: 'unmapped',
        areaMethodEligible: false,
        wuGroebnerEligible: false,
        nonDegeneracyConditions: [],
      };
  }
}

/**
 * Pure feasibility-study prototype mapping TSQX AST/dependency graphs and `check_*`
 * statements into structured Area-Method / Wu / Groebner proof blueprints.
 * Does NOT run a formal prover or claim mathematical validity.
 */
export function extractSymbolicProofBlueprint(
  source: string,
  options: { readonly extraArgs?: readonly string[] } = {}
): SymbolicProofBlueprint {
  let parsedArgs: ReturnType<typeof parseTranspilerArgs> = {};
  try {
    parsedArgs = parseTranspilerArgs(options.extraArgs ?? ['-p']);
  } catch {
    parsedArgs = {};
  }
  const doc = parseTsqxDocument(source, {
    preamble: parsedArgs.preamble,
    size: parsedArgs.size,
    softLabel: parsedArgs.softLabel,
    terse: parsedArgs.terse,
  });
  const graph = buildDependencyGraph(doc);

  const steps: SymbolicConstructionStep[] = [];
  const goals: SymbolicProofGoal[] = [];

  for (const stmt of doc.statements) {
    if (stmt.kind === 'point') {
      const node = graph.byId[stmt.id];
      if (stmt.freePoint?.kind === 'coords') {
        steps.push({
          id: stmt.id,
          symbol: stmt.name,
          line: stmt.line,
          expression: stmt.expressionText,
          stepKind: 'free-coords',
          constraints: [],
          dependsOn: node?.dependsOn ?? [],
          areaMethodEligible: true,
          wuGroebnerEligible: true,
        });
      } else if (stmt.freePoint?.kind === 'dir') {
        steps.push({
          id: stmt.id,
          symbol: stmt.name,
          line: stmt.line,
          expression: stmt.expressionText,
          stepKind: 'free-dir-unit-circle',
          constraints: [`x_${stmt.asyName}^2 + y_${stmt.asyName}^2 - 1 = 0`],
          dependsOn: node?.dependsOn ?? [],
          areaMethodEligible: false,
          wuGroebnerEligible: true,
          notes: 'Parametric angle point lies on unit circle; polynomial algebraic constraint x^2 + y^2 = 1 is suitable for Wu/Groebner.',
        });
      } else {
        const cls = classifyConstructionExpr(stmt.expressionText);
        steps.push({
          id: stmt.id,
          symbol: stmt.name,
          line: stmt.line,
          expression: stmt.expressionText,
          stepKind: cls.stepKind,
          constraints: cls.constraints,
          dependsOn: node?.dependsOn ?? [],
          areaMethodEligible: cls.areaMethodEligible,
          wuGroebnerEligible: cls.wuGroebnerEligible,
          notes: cls.notes,
        });
      }
    } else if (stmt.kind === 'raw') {
      const checkMatch = /^\s*(check_(?:perp|parallel|collinear|on_circle|cyclic|equal_dist))\s*\(/.exec(stmt.rawCode);
      if (checkMatch) {
        const predicate = checkMatch[1];
        const info = describeGoalAlgebraicForm(predicate);
        goals.push({
          line: stmt.line,
          predicate,
          algebraicForm: info.algebraicForm,
          areaMethodEligible: info.areaMethodEligible,
          wuGroebnerEligible: info.wuGroebnerEligible,
          nonDegeneracyConditions: info.nonDegeneracyConditions,
          status: 'unproved-blueprint',
        });
      }
    }
  }

  const unsupportedCount = steps.filter(s => s.stepKind === 'unsupported').length;
  return {
    isFormalProof: false,
    verificationKind: 'blueprint-only',
    disclaimer: 'Symbolic proof blueprint only — no formal theorem prover was executed. Rendering, numerical checks, and formal proofs are strictly separate layers.',
    steps,
    goals,
    overallAreaMethodEligible: unsupportedCount === 0 && steps.every(s => s.areaMethodEligible) && goals.every(g => g.areaMethodEligible),
    overallWuGroebnerEligible: unsupportedCount === 0 && steps.every(s => s.wuGroebnerEligible) && goals.every(g => g.wuGroebnerEligible),
    unsupportedCount,
  };
}
