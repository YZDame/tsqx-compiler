import {
  buildRemediationHint,
  inferDegeneracyKind,
  type ConstraintCheckReport,
  type DegeneracyFinding,
} from './constraints.js';
import { buildDependencyGraph, getTransitiveDependents } from './dependency.js';
import {
  evaluateTsqxNative,
  renderNativeSvg,
  type NativeAssertionFailure,
  type NativeScene,
} from './nativeEngine.js';
import { createEditPatch, encodeFreePointValue } from './patch.js';
import { DEFAULT_SEMANTIC_THEME, usesLdgeoFeatures, type TsqxThemePreset } from './themes.js';
import { parseTranspilerArgs, parseTsqxDocument } from './transpiler.js';
import {
  DIAGNOSTIC_CODES,
  type CoreDiagnostic,
  type FreePointDragEncodeOptions,
  type FreePointEditValue,
  type GlyphProvider,
  type IntersectionBranchSwitch,
  type NativeIntersectionRecord,
  type NativeSceneLayout,
  type PatchResult,
} from './types.js';

export interface FreePointDragSessionOptions {
  readonly theme?: TsqxThemePreset | 'auto';
  readonly extraArgs?: readonly string[];
  readonly sizeArg?: string;
  readonly glyphProvider?: GlyphProvider;
}

export interface FreePointDragValidSnapshot {
  readonly svg: string;
  readonly scene: NativeScene;
  readonly patchedSource: string;
  readonly value?: FreePointEditValue;
  readonly checks: readonly NativeAssertionFailure[];
  readonly allChecks: readonly ConstraintCheckReport[];
  readonly degeneracies: readonly DegeneracyFinding[];
  readonly missingLabels: readonly string[];
}

export type FreePointDragPreviewResult =
  | {
    readonly ok: true;
    readonly status: 'valid' | 'branch-switched';
    readonly value: FreePointEditValue;
    readonly displayText: string;
    readonly svg: string;
    readonly scene: NativeScene;
    readonly patchedSource: string;
    readonly patchResult: PatchResult;
    readonly checks: readonly NativeAssertionFailure[];
    readonly allChecks: readonly ConstraintCheckReport[];
    readonly degeneracies: readonly DegeneracyFinding[];
    readonly branchSwitches: readonly IntersectionBranchSwitch[];
    readonly diagnostics: readonly CoreDiagnostic[];
    readonly missingLabels: readonly string[];
  }
  | {
    readonly ok: false;
    readonly status: 'degenerate';
    readonly value: FreePointEditValue;
    readonly displayText: string;
    readonly diagnostic?: CoreDiagnostic;
    readonly message: string;
    readonly line?: number;
    readonly lastValidSvg: string;
    readonly checks: readonly NativeAssertionFailure[];
    readonly allChecks: readonly ConstraintCheckReport[];
    readonly degeneracies: readonly DegeneracyFinding[];
    readonly branchSwitches: readonly IntersectionBranchSwitch[];
  };

export type FreePointCommitIntentResult =
  | {
    readonly ok: true;
    readonly value: FreePointEditValue;
    readonly displayText: string;
    readonly intent: {
      readonly kind: 'setFreePoint';
      readonly targetIdOrSymbol: string;
      readonly value: FreePointEditValue;
    };
    readonly patchResult: PatchResult;
    readonly branchSwitches: readonly IntersectionBranchSwitch[];
  }
  | {
    readonly ok: false;
    readonly reason: string;
    readonly diagnostic?: CoreDiagnostic;
    readonly line?: number;
  };

export interface FreePointDragSession {
  readonly targetId: string;
  readonly pointName: string;
  readonly freePointKind: 'coords' | 'dir';
  readonly sourceLine: number;
  readonly dependentIds: readonly string[];
  readonly initialLayout: NativeSceneLayout;
  readonly theme: TsqxThemePreset;
  previewAt(worldX: number, worldY: number, encodeOptions?: FreePointDragEncodeOptions): FreePointDragPreviewResult;
  getLastValid(): FreePointDragValidSnapshot;
  buildCommitIntent(worldX: number, worldY: number, encodeOptions?: FreePointDragEncodeOptions): FreePointCommitIntentResult;
}

export type CreateFreePointDragSessionResult =
  | { readonly ok: true; readonly session: FreePointDragSession }
  | { readonly ok: false; readonly reason: string; readonly diagnostic: CoreDiagnostic };

function distPt(a: { readonly x: number; readonly y: number }, b: { readonly x: number; readonly y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Detects discrete branch swaps on 2-candidate intersection operations between
 * consecutive frames so previews can warn users rather than hiding jumps.
 */
export function detectIntersectionBranchSwitches(
  prev: readonly NativeIntersectionRecord[],
  curr: readonly NativeIntersectionRecord[]
): IntersectionBranchSwitch[] {
  const prevByKey = new Map<string, NativeIntersectionRecord>();
  for (const record of prev) {
    prevByKey.set(record.key, record);
  }

  const switches: IntersectionBranchSwitch[] = [];
  for (const current of curr) {
    const previous = prevByKey.get(current.key);
    if (!previous) {
      continue;
    }
    if (
      previous.candidates.length !== 2
      || current.candidates.length !== 2
      || previous.selectedIndex !== current.selectedIndex
      || (current.selectedIndex !== 0 && current.selectedIndex !== 1)
    ) {
      continue;
    }
    const [p0, p1] = previous.candidates;
    const [c0, c1] = current.candidates;
    const stayCost = distPt(c0, p0) + distPt(c1, p1);
    const swapCost = distPt(c0, p1) + distPt(c1, p0);
    if (swapCost + 1e-4 < stayCost && distPt(current.point, previous.point) > 1e-3) {
      const altIndex = current.selectedIndex === 0 ? 1 : 0;
      switches.push({
        key: current.key,
        sourceLine: current.sourceLine,
        op: current.op,
        previousPoint: previous.point,
        currentPoint: current.point,
        alternatePoint: current.candidates[altIndex],
      });
    }
  }
  return switches;
}

function makeUnsupportedResult(message: string, line?: number, objectId?: string): CreateFreePointDragSessionResult {
  return {
    ok: false,
    reason: message,
    diagnostic: {
      code: DIAGNOSTIC_CODES.PATCH_UNSUPPORTED_TARGET,
      severity: 'error',
      stage: 'patch',
      message,
      line,
      objectId,
    },
  };
}

/**
 * Creates a pure, in-memory interactive drag session for a free point.
 * Evaluates dependent geometry using the shared native engine while locking the
 * viewport layout so dragging stays visually stable.
 */
export function createFreePointDragSession(
  source: string,
  targetId: string,
  options: FreePointDragSessionOptions = {}
): CreateFreePointDragSessionResult {
  const extraArgs = options.extraArgs ?? ['-p'];
  let parsedArgs: ReturnType<typeof parseTranspilerArgs> = {};
  try {
    parsedArgs = parseTranspilerArgs(extraArgs);
  } catch (error) {
    return makeUnsupportedResult(error instanceof Error ? error.message : String(error), undefined, targetId);
  }

  const doc = parseTsqxDocument(source, {
    preamble: parsedArgs.preamble,
    size: options.sizeArg ?? parsedArgs.size,
    softLabel: parsedArgs.softLabel,
    terse: parsedArgs.terse,
  });
  if (doc.syntaxError) {
    return makeUnsupportedResult(
      `Cannot drag point with syntax error on line ${doc.syntaxError.line}: ${doc.syntaxError.message}`,
      doc.syntaxError.line,
      targetId
    );
  }

  const pointStmt = doc.statements.find(
    stmt => stmt.kind === 'point' && stmt.id === targetId
  );
  if (!pointStmt || pointStmt.kind !== 'point') {
    const specialStmt = doc.statements.find(
      stmt => stmt.kind === 'special' && stmt.points.some(p => p.id === targetId)
    );
    if (specialStmt) {
      return makeUnsupportedResult(
        `Point "${targetId}" is generated by a template macro and is read-only.`,
        specialStmt.line,
        targetId
      );
    }
    const rawStmt = doc.statements.find(stmt => stmt.kind === 'raw' && stmt.id === targetId);
    if (rawStmt) {
      return makeUnsupportedResult(
        `Target "${targetId}" is defined by raw Asymptote and is read-only.`,
        rawStmt.line,
        targetId
      );
    }
    return makeUnsupportedResult(`Target point "${targetId}" was not found or is read-only.`, undefined, targetId);
  }

  if (!pointStmt.freePoint) {
    return makeUnsupportedResult(
      `Point "${pointStmt.name}" is constructed from an expression and cannot be dragged directly.`,
      pointStmt.line,
      pointStmt.id
    );
  }

  const freePointKind = pointStmt.freePoint.kind;
  const theme: TsqxThemePreset = !options.theme || options.theme === 'auto'
    ? (usesLdgeoFeatures(source) ? DEFAULT_SEMANTIC_THEME : 'none')
    : options.theme;

  const initialEval = evaluateTsqxNative(source, {
    theme,
    extraArgs,
    sizeArg: options.sizeArg,
  });
  if (!initialEval.supported || !initialEval.scene) {
    const msg = initialEval.reason ?? 'Current figure is not supported by the native geometry engine.';
    const diagnostic = initialEval.diagnostics[0] ?? {
      code: DIAGNOSTIC_CODES.UNSUPPORTED_CONSTRUCT,
      severity: 'error' as const,
      stage: 'fallback' as const,
      message: msg,
      line: pointStmt.line,
      objectId: targetId,
      fallbackRequired: true,
    };
    return { ok: false, reason: msg, diagnostic };
  }

  const dependencies = buildDependencyGraph(doc);
  const dependentIds = getTransitiveDependents(dependencies, targetId);
  const initialRendered = renderNativeSvg(initialEval.scene, options.glyphProvider);
  const initialLayout = initialRendered.layout;

  let previousIntersections: readonly NativeIntersectionRecord[] = initialEval.scene.intersections ?? [];
  let lastValid: FreePointDragValidSnapshot = {
    svg: initialRendered.svg,
    scene: initialEval.scene,
    patchedSource: source,
    checks: initialEval.assertions,
    allChecks: initialEval.checks ?? [],
    degeneracies: initialEval.degeneracies ?? [],
    missingLabels: initialRendered.missingLabels,
  };

  const evaluateAt = (
    worldX: number,
    worldY: number,
    encodeOptions?: FreePointDragEncodeOptions
  ): {
    encoded: { value: FreePointEditValue; displayText: string };
    patchResult: PatchResult;
    evalResult?: ReturnType<typeof evaluateTsqxNative>;
  } => {
    const encoded = encodeFreePointValue(freePointKind, worldX, worldY, encodeOptions);
    const patchResult = createEditPatch(
      source,
      {
        kind: 'setFreePoint',
        targetIdOrSymbol: targetId,
        value: encoded.value,
      },
      parsedArgs
    );
    if (!patchResult.ok || patchResult.source === undefined) {
      return { encoded, patchResult };
    }
    const evalResult = evaluateTsqxNative(patchResult.source, {
      theme,
      extraArgs,
      sizeArg: options.sizeArg,
    });
    return { encoded, patchResult, evalResult };
  };

  const session: FreePointDragSession = {
    targetId,
    pointName: pointStmt.name,
    freePointKind,
    sourceLine: pointStmt.line,
    dependentIds,
    initialLayout,
    theme,
    previewAt(worldX, worldY, encodeOptions) {
      const { encoded, patchResult, evalResult } = evaluateAt(worldX, worldY, encodeOptions);
      if (!patchResult.ok || patchResult.source === undefined || !evalResult) {
        const msg = patchResult.diagnostic?.message ?? 'Could not compute patch for dragged point.';
        const line = patchResult.diagnostic?.line ?? pointStmt.line;
        return {
          ok: false,
          status: 'degenerate',
          value: encoded.value,
          displayText: encoded.displayText,
          diagnostic: patchResult.diagnostic,
          message: msg,
          line,
          lastValidSvg: lastValid.svg,
          checks: lastValid.checks,
          allChecks: lastValid.allChecks,
          degeneracies: [
            {
              kind: 'zero-length',
              severity: 'error',
              code: DIAGNOSTIC_CODES.EVAL_DEGENERATE,
              line,
              message: msg,
              remediationHint: buildRemediationHint('eval', line),
            },
          ],
          branchSwitches: [],
        };
      }
      if (!evalResult.supported || !evalResult.scene) {
        const diag = evalResult.diagnostics.find(d => d.severity === 'error') ?? evalResult.diagnostics[0];
        const msg = diag?.message ?? evalResult.reason ?? 'Degenerate construction.';
        const degKind = diag?.degeneracyKind ?? inferDegeneracyKind(msg) ?? 'zero-length';
        const hardFinding: DegeneracyFinding = {
          kind: degKind,
          severity: 'error',
          code: diag?.code ?? DIAGNOSTIC_CODES.EVAL_DEGENERATE,
          line: diag?.line,
          span: diag?.span,
          message: msg,
          remediationHint: diag?.remediationHint ?? buildRemediationHint(degKind, diag?.line),
        };
        const degeneracies: DegeneracyFinding[] = [
          hardFinding,
          ...(evalResult.degeneracies ?? []).filter(d => !(d.severity === 'error' && d.line === hardFinding.line)),
        ];
        return {
          ok: false,
          status: 'degenerate',
          value: encoded.value,
          displayText: encoded.displayText,
          diagnostic: diag,
          message: msg,
          line: diag?.line,
          lastValidSvg: lastValid.svg,
          checks: evalResult.assertions,
          allChecks: evalResult.checks ?? [],
          degeneracies,
          branchSwitches: [],
        };
      }

      const currIntersections = evalResult.scene.intersections ?? [];
      const branchSwitches = detectIntersectionBranchSwitches(previousIntersections, currIntersections);
      const branchFindings: DegeneracyFinding[] = branchSwitches.map(sw => ({
        kind: 'branch-switch',
        severity: 'warning',
        code: DIAGNOSTIC_CODES.EVAL_BRANCH_SWITCH,
        line: sw.sourceLine,
        message: `Intersection branch switched for ${sw.op} at line ${sw.sourceLine}.`,
        remediationHint: buildRemediationHint('branch-switch', sw.sourceLine),
      }));
      const branchDiagnostics: CoreDiagnostic[] = branchFindings.map(finding => ({
        code: DIAGNOSTIC_CODES.EVAL_BRANCH_SWITCH,
        severity: 'warning',
        stage: 'eval',
        message: finding.message,
        line: finding.line,
        degeneracyKind: 'branch-switch',
        remediationHint: finding.remediationHint,
      }));
      const degeneracies = [...(evalResult.degeneracies ?? []), ...branchFindings];
      const allChecks = evalResult.checks ?? [];
      const rendered = renderNativeSvg(evalResult.scene, options.glyphProvider, { fixedLayout: initialLayout });
      previousIntersections = currIntersections;
      lastValid = {
        svg: rendered.svg,
        scene: evalResult.scene,
        patchedSource: patchResult.source,
        value: encoded.value,
        checks: evalResult.assertions,
        allChecks,
        degeneracies,
        missingLabels: rendered.missingLabels,
      };
      return {
        ok: true,
        status: branchSwitches.length > 0 ? 'branch-switched' : 'valid',
        value: encoded.value,
        displayText: encoded.displayText,
        svg: rendered.svg,
        scene: evalResult.scene,
        patchedSource: patchResult.source,
        patchResult,
        checks: evalResult.assertions,
        allChecks,
        degeneracies,
        branchSwitches,
        diagnostics: [...evalResult.diagnostics, ...branchDiagnostics],
        missingLabels: rendered.missingLabels,
      };
    },
    getLastValid() {
      return lastValid;
    },
    buildCommitIntent(worldX, worldY, encodeOptions) {
      const { encoded, patchResult, evalResult } = evaluateAt(worldX, worldY, encodeOptions);
      if (!patchResult.ok || patchResult.source === undefined || !evalResult) {
        return {
          ok: false,
          reason: patchResult.diagnostic?.message ?? 'Could not compute patch for dragged point.',
          diagnostic: patchResult.diagnostic,
          line: patchResult.diagnostic?.line ?? pointStmt.line,
        };
      }
      if (!evalResult.supported || !evalResult.scene) {
        const diag = evalResult.diagnostics.find(d => d.severity === 'error') ?? evalResult.diagnostics[0];
        return {
          ok: false,
          reason: diag?.message ?? evalResult.reason ?? 'Degenerate construction.',
          diagnostic: diag,
          line: diag?.line,
        };
      }
      const branchSwitches = detectIntersectionBranchSwitches(
        previousIntersections,
        evalResult.scene.intersections ?? []
      );
      return {
        ok: true,
        value: encoded.value,
        displayText: encoded.displayText,
        intent: {
          kind: 'setFreePoint',
          targetIdOrSymbol: targetId,
          value: encoded.value,
        },
        patchResult,
        branchSwitches,
      };
    },
  };

  return { ok: true, session };
}
