import { buildConstraintReport, type GeometryConstraintReport } from './constraints.js';
import { buildDependencyGraph } from './dependency.js';
import { createLintDiagnostics } from './diagnostics.js';
import { evaluateTsqxNative, renderNativeSvg, type NativeEvaluateResult, type NativeScene } from './nativeEngine.js';
import { DEFAULT_SEMANTIC_THEME, usesLdgeoFeatures, type TsqxThemePreset } from './themes.js';
import {
  parseTranspilerArgs,
  parseTsqxDocument,
  type ParsedTsqxDocument,
  type TranspileResult,
} from './transpiler.js';
import {
  CORE_API_VERSION,
  type CoreDiagnostic,
  type DependencyGraph,
  type GlyphProvider,
} from './types.js';

const nowMs = () => globalThis.performance?.now() ?? Date.now();

export interface CoreAnalyzeOptions {
  readonly theme?: TsqxThemePreset | 'auto';
  readonly extraArgs?: readonly string[];
  readonly sizeArg?: string;
  readonly renderSvg?: boolean;
  readonly glyphProvider?: GlyphProvider;
}

export interface CoreAnalyzeResult {
  readonly apiVersion: string;
  readonly supported: boolean;
  readonly theme: TsqxThemePreset;
  readonly document: ParsedTsqxDocument;
  readonly transpiled?: TranspileResult;
  readonly dependencies: DependencyGraph;
  readonly scene?: NativeScene;
  readonly svg?: string;
  readonly missingLabels: readonly string[];
  readonly diagnostics: readonly CoreDiagnostic[];
  readonly constraintReport: GeometryConstraintReport;
  readonly fallbackReason?: string;
  readonly elapsedMs: number;
  readonly nativeResult: NativeEvaluateResult;
}

export function analyzeTsqx(
  source: string,
  options: CoreAnalyzeOptions = {}
): CoreAnalyzeResult {
  const startedAt = nowMs();
  const extraArgs = options.extraArgs ?? ['-p'];
  let parsedArgs: ReturnType<typeof parseTranspilerArgs> = {};
  try {
    parsedArgs = parseTranspilerArgs(extraArgs);
  } catch {
    // Let evaluateTsqxNative classify the invalid argument error uniformly.
  }

  const theme: TsqxThemePreset = !options.theme || options.theme === 'auto'
    ? (usesLdgeoFeatures(source) ? DEFAULT_SEMANTIC_THEME : 'none')
    : options.theme;

  const document = parseTsqxDocument(source, {
    preamble: parsedArgs.preamble,
    size: options.sizeArg ?? parsedArgs.size,
    softLabel: parsedArgs.softLabel,
    terse: parsedArgs.terse,
  });

  const lintDiagnostics = createLintDiagnostics(source);
  const dependencies = buildDependencyGraph(document);

  const nativeResult = evaluateTsqxNative(source, {
    theme,
    extraArgs,
    sizeArg: options.sizeArg,
  });

  const shouldRenderSvg = options.renderSvg !== false;
  const rendered = shouldRenderSvg && nativeResult.supported && nativeResult.scene
    ? renderNativeSvg(nativeResult.scene, options.glyphProvider)
    : undefined;

  const diagnostics: CoreDiagnostic[] = [
    ...lintDiagnostics,
    ...nativeResult.diagnostics,
  ];

  const constraintReport = buildConstraintReport(nativeResult, document);

  const transpiled: TranspileResult | undefined = document.asy !== undefined && document.lineMap !== undefined
    ? {
      asy: document.asy,
      lineMap: document.lineMap,
      literalSpans: [...document.literalSpans],
    }
    : undefined;

  return {
    apiVersion: CORE_API_VERSION,
    supported: nativeResult.supported && !nativeResult.syntaxError,
    theme,
    document,
    transpiled,
    dependencies,
    scene: nativeResult.scene,
    svg: rendered?.svg,
    missingLabels: rendered?.missingLabels ?? [],
    diagnostics,
    constraintReport,
    fallbackReason: nativeResult.reason,
    elapsedMs: nowMs() - startedAt,
    nativeResult,
  };
}

export function evaluateGeometryConstraints(
  source: string,
  options: CoreAnalyzeOptions = {}
): GeometryConstraintReport {
  return analyzeTsqx(source, { ...options, renderSvg: false }).constraintReport;
}

export * from './types.js';
export * from './themes.js';
export * from './v2Expression.js';
export * from './transpiler.js';
export * from './languageModel.js';
export * from './constraints.js';
export * from './diagnostics.js';
export * from './dependency.js';
export * from './patch.js';
export * from './interactiveSession.js';
export * from './inspector.js';
export * from './locus.js';
export * from './nativeEngine.js';
export * from './livePreviewEngine.js';
export * from './supportMatrix.js';
