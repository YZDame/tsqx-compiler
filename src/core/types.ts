// Shared pure TypeScript types for the TSQX geometry and compilation core.
// Must remain free of Node.js, VS Code, Electron, and platform-specific APIs.

export const CORE_API_VERSION = '1.0.0';

/**
 * Exact UTF-16 span in the original TSQX source text.
 * `line` is 1-based; `start`/`end` are 0-based UTF-16 columns inside the line;
 * `startOffset`/`endOffset` are 0-based UTF-16 offsets in the full source string.
 */
export interface SourceSpan {
  readonly line: number;
  readonly start: number;
  readonly end: number;
  readonly startOffset: number;
  readonly endOffset: number;
}

export interface SourceLineInfo {
  readonly line: number; // 1-based
  readonly text: string; // line content without line ending
  readonly startOffset: number; // 0-based UTF-16 inclusive
  readonly endOffset: number; // 0-based UTF-16 exclusive (excludes line ending)
  readonly lineEnding: '\r\n' | '\n' | '\r' | '';
}

/**
 * Preserved verbatim for backward compatibility with existing v2 tests.
 */
export interface LiteralSpan {
  line: number; // one-based
  start: number; // zero-based UTF-16, inclusive
  end: number; // exclusive
  text: string;
}

export const DIAGNOSTIC_CODES = {
  SYNTAX_ERROR: 'TSQX_SYNTAX_ERROR',
  LINT_MISSING_PEN_SLASH: 'TSQX_LINT_MISSING_PEN_SLASH',
  EVAL_DEGENERATE: 'TSQX_EVAL_DEGENERATE',
  EVAL_NEAR_DEGENERATE: 'TSQX_EVAL_NEAR_DEGENERATE',
  EVAL_INTERSECTION_MISSING: 'TSQX_EVAL_INTERSECTION_MISSING',
  EVAL_BRANCH_SWITCH: 'TSQX_EVAL_BRANCH_SWITCH',
  EVAL_ASSERTION_FAILED: 'TSQX_EVAL_ASSERTION_FAILED',
  UNSUPPORTED_SMOOTH_PATH: 'TSQX_UNSUPPORTED_SMOOTH_PATH',
  UNSUPPORTED_RAW_ASYMPTOTE: 'TSQX_UNSUPPORTED_RAW_ASYMPTOTE',
  UNSUPPORTED_CONSTRUCT: 'TSQX_UNSUPPORTED_CONSTRUCT',
  UNSUPPORTED_EMPTY_SCENE: 'TSQX_UNSUPPORTED_EMPTY_SCENE',
  PATCH_PRECONDITION_FAILED: 'TSQX_PATCH_PRECONDITION_FAILED',
  PATCH_UNSUPPORTED_TARGET: 'TSQX_PATCH_UNSUPPORTED_TARGET',
} as const;

export type DiagnosticCode = typeof DIAGNOSTIC_CODES[keyof typeof DIAGNOSTIC_CODES];

export type DegeneracyKind =
  | 'zero-length'
  | 'coincident-points'
  | 'parallel-lines'
  | 'tangency-small-discriminant'
  | 'collinear-points'
  | 'concentric-circles'
  | 'intersection-missing'
  | 'branch-switch';

export interface CoreDiagnostic {
  readonly code: DiagnosticCode;
  readonly severity: 'error' | 'warning' | 'info';
  readonly stage: 'parse' | 'lint' | 'eval' | 'assert' | 'fallback' | 'patch';
  readonly message: string;
  readonly line?: number;
  readonly span?: SourceSpan;
  readonly objectId?: string;
  readonly check?: string;
  readonly fallbackRequired?: boolean;
  readonly verificationKind?: 'numerical';
  readonly residual?: number;
  readonly tolerance?: number;
  readonly condition?: string;
  readonly degeneracyKind?: DegeneracyKind;
  readonly remediationHint?: string;
}

export interface CachedTexGlyph {
  widthPt: number;
  heightPt: number;
  viewBox: string;
  defs: string;
  body: string;
}

export interface GlyphProvider {
  get(texLabel: string, fontSizePt: number): CachedTexGlyph | undefined;
}

export type EditableSpanKind =
  | 'point-coords'
  | 'point-dir-angle'
  | 'label-direction'
  | 'label-direction-insert'
  | 'label-option'
  | 'draw-fill'
  | 'draw-outline'
  | 'draw-style-insert';

export type LabelEditReadOnlyReason =
  | 'template-generated'
  | 'raw-asymptote'
  | 'no-label'
  | 'unsupported-syntax';

export type PointEditReadOnlyReason =
  | 'constructed'
  | 'template-generated'
  | 'raw-asymptote'
  | 'unsupported-syntax';

export interface FreePointDragEncodeOptions {
  readonly gridStep?: number;
  readonly angleStepDeg?: number;
  readonly precision?: number;
  readonly fineStep?: boolean;
}

export type FreePointEditValue =
  | { readonly kind: 'coords'; readonly x: number; readonly y: number; readonly precision?: number }
  | { readonly kind: 'dir'; readonly angleDeg: number; readonly precision?: number };

export interface NativeSceneLayout {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly scale: number;
  readonly margin: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeIntersectionRecord {
  readonly key: string;
  readonly sourceLine: number;
  readonly op: 'IP' | 'OP' | 'other' | 'otherPt' | 'tangentPtR';
  readonly point: { readonly x: number; readonly y: number };
  readonly candidates: readonly { readonly x: number; readonly y: number }[];
  readonly selectedIndex: number;
}

export interface IntersectionBranchSwitch {
  readonly key: string;
  readonly sourceLine: number;
  readonly op: NativeIntersectionRecord['op'];
  readonly previousPoint: { readonly x: number; readonly y: number };
  readonly currentPoint: { readonly x: number; readonly y: number };
  readonly alternatePoint: { readonly x: number; readonly y: number };
}

export interface LabelDragEncodeOptions {
  readonly offsetPt?: number;
  readonly angleStepDeg?: number;
  readonly preferCompass?: boolean;
  readonly radialThreshold?: number;
  readonly maxRadiusFactor?: number;
}

export interface EncodedLabelDirection {
  readonly token: string;
  readonly angleDeg: number;
  readonly radiusFactor: number;
  readonly direction: { readonly x: number; readonly y: number };
}

export interface EditableSpan {
  readonly id: string;
  readonly objectId: string;
  readonly kind: EditableSpanKind;
  readonly span: SourceSpan;
  readonly currentText: string;
}

export type DependencyNodeKind = 'point' | 'path' | 'real' | 'draw' | 'raw';

export type EditabilityReason =
  | 'free-coords'
  | 'free-dir'
  | 'draw-style'
  | 'constructed'
  | 'template-generated'
  | 'raw-asymptote';

export interface DependencyNode {
  readonly id: string;
  readonly kind: DependencyNodeKind;
  readonly symbol?: string;
  readonly line: number;
  readonly span: SourceSpan;
  readonly dependsOn: readonly string[];
  readonly dependents: readonly string[];
  readonly editable: boolean;
  readonly editabilityReason: EditabilityReason;
  readonly editableSpans: readonly EditableSpan[];
}

export interface DependencyGraph {
  readonly nodes: readonly DependencyNode[];
  readonly byId: Readonly<Record<string, DependencyNode>>;
  readonly bySymbol: Readonly<Record<string, string>>;
}

export interface TextPatch {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly expectedText: string;
  readonly newText: string;
  readonly span?: SourceSpan;
}

export type EditIntent =
  | {
    readonly kind: 'setLabelDirection';
    readonly targetIdOrSymbol: string;
    readonly direction: string | null;
  }
  | {
    readonly kind: 'setFreePoint';
    readonly targetIdOrSymbol: string;
    readonly value:
      | { readonly kind: 'coords'; readonly x: number; readonly y: number; readonly precision?: number }
      | { readonly kind: 'dir'; readonly angleDeg: number; readonly precision?: number };
  }
  | {
    readonly kind: 'setDrawStyle';
    readonly targetId: string;
    readonly fill?: string | null;
    readonly outline?: string | null;
  };

export interface PatchResult {
  readonly ok: boolean;
  readonly source?: string;
  readonly patches: readonly TextPatch[];
  readonly inversePatches: readonly TextPatch[];
  readonly diagnostic?: CoreDiagnostic;
}

export interface SupportMatrixEntry {
  readonly feature: string;
  readonly category: string;
  readonly nativeCore: 'supported' | 'approximate' | 'fallback';
  readonly asymptoteBackend: 'supported' | 'n/a';
  readonly notes: string;
}
