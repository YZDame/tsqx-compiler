import { buildDependencyGraph } from './dependency.js';
import { evaluateTsqxNative } from './nativeEngine.js';
import { createEditPatch } from './patch.js';
import {
  DEFAULT_SEMANTIC_THEME,
  NAMED_COLORS,
  semanticPens,
  usesLdgeoFeatures,
  type TsqxThemePreset,
} from './themes.js';
import { parseTranspilerArgs, parseTsqxDocument, type TranspileOptions } from './transpiler.js';
import { DIAGNOSTIC_CODES, type PatchResult, type SourceSpan } from './types.js';

export const PRIMARY_OUTLINE_ROLES = [
  'given',
  'aux',
  'aux2',
  'key',
  'accent',
  'circ',
  'circ2',
  'mark',
  'claim',
] as const;

export const LEGACY_OUTLINE_ROLES = ['maintri', 'incirc', 'related'] as const;

export const FILL_ROLES = ['fill1', 'fill2', 'fillkey'] as const;

const OUTLINE_ROLE_SET = new Set<string>([...PRIMARY_OUTLINE_ROLES, ...LEGACY_OUTLINE_ROLES]);
const FILL_ROLE_SET = new Set<string>(FILL_ROLES);
const ALL_SEMANTIC_ROLE_SET = new Set<string>([...OUTLINE_ROLE_SET, ...FILL_ROLE_SET]);
const EXPLICIT_COLOR_NAMES = new Set<string>([
  ...Object.keys(NAMED_COLORS),
  'grey',
  'deepblue',
  'deepgreen',
  'deepred',
  'heavyblue',
  'heavygreen',
  'heavyred',
]);

export interface SemanticStyleOption {
  readonly name: string;
  readonly category: 'outline' | 'fill';
  readonly legacy: boolean;
  readonly color: string;
  readonly width?: number;
  readonly dash?: readonly number[];
  readonly opacity?: number;
}

export interface InspectedPointInfo {
  readonly name: string;
  readonly coords?: { readonly x: number; readonly y: number };
  readonly freePointKind?: 'coords' | 'dir';
  readonly hasDot: boolean;
  readonly hasLabel: boolean;
  readonly directionText?: string;
  readonly optionText?: string;
  readonly labelEditable: boolean;
}

export interface InspectedStyleInfo {
  readonly fillText?: string;
  readonly outlineText?: string;
  readonly semanticOutlineRole?: string;
  readonly semanticFillRole?: string;
  readonly hasExplicitColor: boolean;
  readonly hasExplicitStyle: boolean;
  readonly previewStrokeColor?: string;
  readonly previewStrokeWidth?: number;
  readonly previewDash?: readonly number[];
  readonly previewFillColor?: string;
  readonly previewFillOpacity?: number;
}

export type InspectedObjectKind =
  | 'point'
  | 'segment'
  | 'polygon'
  | 'circle'
  | 'arc'
  | 'mark'
  | 'path'
  | 'raw';

export interface InspectedObject {
  readonly targetId: string;
  readonly objectKind: InspectedObjectKind;
  readonly title: string;
  readonly expression: string;
  readonly line: number;
  readonly span: SourceSpan;
  readonly editable: boolean;
  readonly readOnlyReason?: 'constructed' | 'template-generated' | 'raw-asymptote' | 'unsupported-syntax';
  readonly dependsOn: readonly string[];
  readonly dependents: readonly string[];
  readonly theme: TsqxThemePreset;
  readonly point?: InspectedPointInfo;
  readonly style?: InspectedStyleInfo;
}

export interface InspectObjectOptions {
  readonly theme?: TsqxThemePreset | 'auto';
  readonly extraArgs?: readonly string[];
  readonly sizeArg?: string;
}

export interface DrawStyleUpdate {
  readonly outlineRole?: string | null;
  readonly fillRole?: string | null;
  readonly explicitOutline?: string | null;
}

/**
 * Returns theme-resolved swatches for semantic outline and fill roles.
 * When `theme === 'none'`, Okabe-Ito defaults are shown as the standard palette.
 */
export function getSemanticStyleCatalog(theme: TsqxThemePreset): readonly SemanticStyleOption[] {
  const effectiveTheme: TsqxThemePreset = theme === 'none' ? DEFAULT_SEMANTIC_THEME : theme;
  const pens = semanticPens(effectiveTheme);
  const options: SemanticStyleOption[] = [];

  for (const name of PRIMARY_OUTLINE_ROLES) {
    const pen = pens[name];
    options.push({
      name,
      category: 'outline',
      legacy: false,
      color: pen?.color ?? '#222222',
      width: pen?.width,
      dash: pen?.dash,
      opacity: pen?.opacity,
    });
  }
  for (const name of LEGACY_OUTLINE_ROLES) {
    const pen = pens[name];
    options.push({
      name,
      category: 'outline',
      legacy: true,
      color: pen?.color ?? '#222222',
      width: pen?.width,
      dash: pen?.dash,
      opacity: pen?.opacity,
    });
  }
  for (const name of FILL_ROLES) {
    const pen = pens[name];
    options.push({
      name,
      category: 'fill',
      legacy: false,
      color: pen?.color ?? '#0072B2',
      opacity: pen?.opacity,
    });
  }
  return options;
}

function tokenHasExplicitColor(token: string): boolean {
  const lower = token.toLowerCase();
  if (EXPLICIT_COLOR_NAMES.has(lower)) {
    return true;
  }
  return /^(?:rgb|cmyk|gray|opacity)\s*\(/i.test(token);
}

function splitStyleTokens(text?: string): string[] {
  if (!text) {
    return [];
  }
  const tokens: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '(') {
      depth += 1;
      current += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) {
    tokens.push(current);
  }
  return tokens;
}

function failStylePatch(message: string, line?: number, objectId?: string): PatchResult {
  return {
    ok: false,
    patches: [],
    inversePatches: [],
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
 * Computes a minimal reversible patch updating semantic outline/fill roles or
 * an explicit outline pen expression on a draw statement without touching
 * unrelated tokens, comments, or line endings.
 */
export function computeDrawStyleEdit(
  source: string,
  targetId: string,
  update: DrawStyleUpdate,
  options?: TranspileOptions
): PatchResult {
  if (
    update.explicitOutline !== undefined
    && update.explicitOutline !== null
    && /[\r\n#\/]/.test(update.explicitOutline)
  ) {
    return failStylePatch('Style cannot contain TSQX statement delimiters.', undefined, targetId);
  }
  if (
    update.outlineRole !== undefined
    && update.outlineRole !== null
    && !OUTLINE_ROLE_SET.has(update.outlineRole)
  ) {
    return failStylePatch(`Unknown semantic outline role "${update.outlineRole}".`, undefined, targetId);
  }
  if (
    update.fillRole !== undefined
    && update.fillRole !== null
    && !FILL_ROLE_SET.has(update.fillRole)
  ) {
    return failStylePatch(`Unknown semantic fill role "${update.fillRole}".`, undefined, targetId);
  }

  const doc = parseTsqxDocument(source, options);
  if (doc.syntaxError) {
    return failStylePatch(
      `Cannot edit style with syntax error on line ${doc.syntaxError.line}: ${doc.syntaxError.message}`,
      doc.syntaxError.line,
      targetId
    );
  }
  const draw = doc.statements.find(s => s.kind === 'draw' && s.id === targetId);
  if (!draw || draw.kind !== 'draw') {
    return failStylePatch(`Target "${targetId}" is read-only and cannot be styled.`, undefined, targetId);
  }

  let nextFill: string | null | undefined;
  let nextOutline: string | null | undefined;

  if (update.fillRole !== undefined) {
    if (update.fillRole === null) {
      nextFill = null;
    } else {
      const existing = splitStyleTokens(draw.fillText).filter(tok => !FILL_ROLE_SET.has(tok));
      nextFill = [update.fillRole, ...existing].join(' ');
    }
  }

  if (update.explicitOutline !== undefined) {
    const trimmed = update.explicitOutline?.trim() ?? '';
    nextOutline = trimmed.length > 0 ? trimmed : null;
  } else if (update.outlineRole !== undefined) {
    if (update.outlineRole === null) {
      nextOutline = null;
    } else {
      const existing = splitStyleTokens(draw.outlineText);
      const roleIdx = existing.findIndex(tok => OUTLINE_ROLE_SET.has(tok));
      if (roleIdx >= 0) {
        const replaced = [...existing];
        replaced[roleIdx] = update.outlineRole;
        nextOutline = replaced.join(' ');
      } else {
        const nonColorTokens = existing.filter(tok => !tokenHasExplicitColor(tok) && !/[+*]/.test(tok));
        nextOutline = [update.outlineRole, ...nonColorTokens].join(' ');
      }
    }
  }

  return createEditPatch(
    source,
    {
      kind: 'setDrawStyle',
      targetId,
      fill: nextFill,
      outline: nextOutline,
    },
    options
  );
}

/**
 * Inspects a point, draw, special-macro vertex, or raw Asymptote object by its
 * stable object ID, combining AST metadata, dependency links, and evaluated scene styles.
 */
export function inspectTsqxObject(
  source: string,
  targetId: string,
  options: InspectObjectOptions = {}
): InspectedObject | undefined {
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

  const doc = parseTsqxDocument(source, {
    preamble: parsedArgs.preamble,
    size: options.sizeArg ?? parsedArgs.size,
    softLabel: parsedArgs.softLabel,
    terse: parsedArgs.terse,
  });
  const graph = buildDependencyGraph(doc);
  const node = graph.byId[targetId];
  const evaluated = evaluateTsqxNative(source, {
    theme,
    extraArgs,
    sizeArg: options.sizeArg,
  });
  const scene = evaluated.supported ? evaluated.scene : undefined;

  // Check special macro vertex (e.g. ~triangle A B C)
  for (const stmt of doc.statements) {
    if (stmt.kind !== 'special') {
      continue;
    }
    const vertex = stmt.points.find(p => p.id === targetId);
    if (vertex) {
      return {
        targetId: vertex.id,
        objectKind: 'point',
        title: vertex.name,
        expression: `~${stmt.macro}`,
        line: stmt.line,
        span: vertex.nameSpan,
        editable: false,
        readOnlyReason: 'template-generated',
        dependsOn: node?.dependsOn ?? [],
        dependents: node?.dependents ?? [],
        theme,
        point: {
          name: vertex.name,
          coords: scene?.points[vertex.asyName],
          hasDot: true,
          hasLabel: true,
          labelEditable: false,
        },
      };
    }
  }

  const stmt = doc.statements.find(s => s.kind !== 'empty' && s.id === targetId);
  if (!stmt || stmt.kind === 'empty' || stmt.kind === 'special') {
    return undefined;
  }

  if (stmt.kind === 'point') {
    return {
      targetId: stmt.id,
      objectKind: 'point',
      title: stmt.name,
      expression: stmt.expressionText,
      line: stmt.line,
      span: stmt.codeSpan,
      editable: Boolean(stmt.freePoint),
      readOnlyReason: stmt.freePoint ? undefined : 'constructed',
      dependsOn: node?.dependsOn ?? [],
      dependents: node?.dependents ?? [],
      theme,
      point: {
        name: stmt.name,
        coords: scene?.points[stmt.asyName],
        freePointKind: stmt.freePoint?.kind,
        hasDot: stmt.dot,
        hasLabel: stmt.label,
        directionText: stmt.directionText,
        optionText: stmt.optionText,
        labelEditable: stmt.label || Boolean(stmt.directionSpan),
      },
    };
  }

  if (stmt.kind === 'draw') {
    const matchedShape = scene?.shapes.find(s => s.targetId === stmt.id);
    const outlineTokens = splitStyleTokens(stmt.outlineText);
    const fillTokens = splitStyleTokens(stmt.fillText);
    const semanticOutlineRole = outlineTokens.find(tok => OUTLINE_ROLE_SET.has(tok));
    const semanticFillRole = fillTokens.find(tok => FILL_ROLE_SET.has(tok));
    const allTokens = [...outlineTokens, ...fillTokens];
    const hasExplicitColor = allTokens.some(tokenHasExplicitColor);
    const hasExplicitStyle = allTokens.some(tok => !ALL_SEMANTIC_ROLE_SET.has(tok));
    const objectKind: InspectedObjectKind = matchedShape?.shapeKind ?? 'path';
    return {
      targetId: stmt.id,
      objectKind,
      title: stmt.expressionText,
      expression: stmt.expressionText,
      line: stmt.line,
      span: stmt.codeSpan,
      editable: true,
      dependsOn: node?.dependsOn ?? [],
      dependents: node?.dependents ?? [],
      theme,
      style: {
        fillText: stmt.fillText,
        outlineText: stmt.outlineText,
        semanticOutlineRole,
        semanticFillRole,
        hasExplicitColor,
        hasExplicitStyle,
        previewStrokeColor: matchedShape?.stroke?.color,
        previewStrokeWidth: matchedShape?.stroke?.width,
        previewDash: matchedShape?.stroke?.dash,
        previewFillColor: matchedShape?.fill?.color,
        previewFillOpacity: matchedShape?.fill?.opacity,
      },
    };
  }

  // raw statement
  const matchedRawShape = scene?.shapes.find(s => s.targetId === stmt.id);
  return {
    targetId: stmt.id,
    objectKind: 'raw',
    title: stmt.declaredName ?? stmt.rawCode,
    expression: stmt.rawCode,
    line: stmt.line,
    span: stmt.codeSpan,
    editable: false,
    readOnlyReason: 'raw-asymptote',
    dependsOn: node?.dependsOn ?? [],
    dependents: node?.dependents ?? [],
    theme,
    style: matchedRawShape
      ? {
        hasExplicitColor: Boolean(matchedRawShape.stroke || matchedRawShape.fill),
        hasExplicitStyle: true,
        previewStrokeColor: matchedRawShape.stroke?.color,
        previewStrokeWidth: matchedRawShape.stroke?.width,
        previewDash: matchedRawShape.stroke?.dash,
        previewFillColor: matchedRawShape.fill?.color,
        previewFillOpacity: matchedRawShape.fill?.opacity,
      }
      : undefined,
  };
}
