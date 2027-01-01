// TypeScript port of TSQX v2.0.0 (a921b375df786ce63fed2ca9aa02166b029cdd0e).
// Copyright (c) 2021 Evan Chen and CJ Quines. MIT; see THIRD_PARTY_NOTICES.md.
import { createSyntaxDiagnostic } from './diagnostics.js';
import { TSQX_SEMANTIC_TOKENS } from './languageModel.js';
import { parseV2Detailed } from './v2Expression.js';
import type { CoreDiagnostic, LiteralSpan, SourceLineInfo, SourceSpan } from './types.js';

const V2_PREAMBLE = `import geometry;
size(%s);
usepackage("amsmath");
usepackage("amssymb");
settings.tex="pdflatex";
settings.outformat="pdf";`;

const SEMANTIC_TOKEN_SET = new Set(TSQX_SEMANTIC_TOKENS.map(t => t.name));

type Operation = { code: string; post?: string; comment: string; sourceLine: number };

export interface TranspileOptions {
  preamble?: boolean;
  size?: string;
  softLabel?: boolean;
  terse?: boolean;
}

export interface TranspileResult {
  literalSpans: LiteralSpan[];
  asy: string;
  /** Maps 1-indexed generated ASY line number -> 1-indexed TSQX source line number. */
  lineMap: Map<number, number>;
}

export class TranspileSyntaxError extends SyntaxError {
  constructor(readonly line: number, message: string) {
    super(message);
  }
}

export type FreePointValue =
  | { readonly kind: 'coords'; readonly x: number; readonly y: number; readonly valueSpan: SourceSpan }
  | { readonly kind: 'dir'; readonly angleDeg: number; readonly angleSpan: SourceSpan };

interface BaseParsedStatement {
  readonly id: string;
  readonly line: number; // 1-based
  readonly lineSpan: SourceSpan;
  readonly codeSpan: SourceSpan;
  readonly commentSpan?: SourceSpan;
}

export interface ParsedPointStatement extends BaseParsedStatement {
  readonly kind: 'point';
  readonly name: string;
  readonly asyName: string;
  readonly nameSpan: SourceSpan;
  readonly directionText?: string;
  readonly directionSpan?: SourceSpan;
  readonly optionText?: string;
  readonly optionSpan?: SourceSpan;
  readonly equalsOffset: number; // 0-based UTF-16 offset in full source
  readonly expressionText: string;
  readonly expressionSpan: SourceSpan;
  readonly dot: boolean;
  readonly label: boolean;
  readonly directionAsy: string;
  readonly referencedIdentifiers: readonly string[];
  readonly freePoint?: FreePointValue;
}

export interface ParsedSpecialPoint {
  readonly id: string;
  readonly name: string;
  readonly asyName: string;
  readonly nameSpan: SourceSpan;
  readonly angleDeg: number;
}

export interface ParsedSpecialStatement extends BaseParsedStatement {
  readonly kind: 'special';
  readonly macro: 'triangle' | 'regular';
  readonly points: readonly ParsedSpecialPoint[];
}

export interface ParsedDrawStatement extends BaseParsedStatement {
  readonly kind: 'draw';
  readonly expressionText: string;
  readonly expressionSpan: SourceSpan;
  readonly fillText?: string;
  readonly fillSpan?: SourceSpan;
  readonly outlineText?: string;
  readonly outlineSpan?: SourceSpan;
  readonly slashOffsets: readonly number[]; // 0-based UTF-16 offsets in full source
  readonly fillTokens: readonly string[];
  readonly outlineTokens: readonly string[];
  readonly semanticRole?: string;
  readonly referencedIdentifiers: readonly string[];
}

export interface ParsedRawStatement extends BaseParsedStatement {
  readonly kind: 'raw';
  readonly rawCode: string;
  readonly declaredKind?: 'pair' | 'path' | 'real';
  readonly declaredName?: string;
  readonly referencedIdentifiers: readonly string[];
}

export interface ParsedEmptyStatement extends BaseParsedStatement {
  readonly kind: 'empty';
}

export type ParsedStatement =
  | ParsedPointStatement
  | ParsedSpecialStatement
  | ParsedDrawStatement
  | ParsedRawStatement
  | ParsedEmptyStatement;

export interface ParsedTsqxDocument {
  readonly source: string;
  readonly lines: readonly SourceLineInfo[];
  readonly statements: readonly ParsedStatement[];
  readonly literalSpans: readonly LiteralSpan[];
  readonly asy?: string;
  readonly lineMap?: Map<number, number>;
  readonly syntaxError?: { readonly line: number; readonly message: string };
  readonly diagnostics: readonly CoreDiagnostic[];
}

/**
 * Scan original source text into line records WITHOUT normalizing line endings,
 * so `source.slice(span.startOffset, span.endOffset)` always matches verbatim.
 */
export function scanSourceLines(source: string): SourceLineInfo[] {
  const lines: SourceLineInfo[] = [];
  let offset = 0;
  let lineNo = 1;
  while (offset < source.length) {
    let end = offset;
    while (end < source.length && source[end] !== '\n' && source[end] !== '\r') {
      end += 1;
    }
    let lineEnding: '\r\n' | '\n' | '\r' | '' = '';
    let next = end;
    if (source[end] === '\r' && source[end + 1] === '\n') {
      lineEnding = '\r\n';
      next = end + 2;
    } else if (source[end] === '\n') {
      lineEnding = '\n';
      next = end + 1;
    } else if (source[end] === '\r') {
      lineEnding = '\r';
      next = end + 1;
    }
    lines.push({
      line: lineNo,
      text: source.slice(offset, end),
      startOffset: offset,
      endOffset: end,
      lineEnding,
    });
    offset = next;
    lineNo += 1;
  }
  return lines;
}

function makeSpan(lineInfo: SourceLineInfo, start: number, end: number): SourceSpan {
  const clampedStart = Math.max(0, start);
  const clampedEnd = Math.max(clampedStart, end);
  return {
    line: lineInfo.line,
    start: clampedStart,
    end: clampedEnd,
    startOffset: lineInfo.startOffset + clampedStart,
    endOffset: lineInfo.startOffset + clampedEnd,
  };
}

const replacements: [string, string][] = [
  ['~', ' ~ '], ['=', ' = '], ['(', '( '], [')', ' ) '], [',', ' , '],
  ['--', ' --  '], ['..', ' .. '], ['^^', ' ^^ '],
  [' +', '+'], ['+ ', '+'], ['- ', '-'], [' *', '*'], ['* ', '*'],
  [' / ', '  /  '], [' /', '/'], ['/ ', '/'], ["'", '_prime'], ['&', '_asterisk'],
];

function tokenize(line: string): string[] {
  let value = line.trim() + ' ';
  for (const [old, replacement] of replacements) {
    value = value.replaceAll(old, replacement);
  }
  return value.trim().split(/\s+/u).filter(Boolean);
}

function point(name: string, expression: string, comment: string, sourceLine: number, dot = true, label = true, direction = 'dir(' + name + ')'): Operation {
  const args = label
    ? ['"$' + name.replaceAll('_prime', "'").replaceAll('_asterisk', '^{\\ast}') + '$"', name, direction]
    : [name];
  return {
    code: 'pair ' + name + ' = ' + expression + ';',
    post: dot ? 'dot(' + args.join(', ') + ');' : label ? 'label(' + args.join(', ') + ');' : '',
    comment,
    sourceLine,
  };
}

function parseName(tokens: string[], softLabel: boolean): { name: string; dot: boolean; label: boolean; direction: string } {
  const [name, ...rest] = tokens;
  if (!name) {
    throw new SyntaxError("Can't parse point name");
  }
  const aliases: Record<string, string> = { '': softLabel ? 'l' : 'dl', ':': '', '.': 'd', ';': softLabel ? 'dl' : 'l' };
  let opts = '';
  if (rest.length && (Object.hasOwn(aliases, rest[rest.length - 1]) || ['dl', 'd', 'l', ''].includes(rest[rest.length - 1]))) {
    opts = rest.pop()!;
  }
  opts = Object.hasOwn(aliases, opts) ? aliases[opts] : opts;
  let direction = 'dir(' + name + ')';
  if (rest.length) {
    const dirs = rest.shift()!;
    const radial = /^([\d.]+)R([\d.]+)$/.exec(dirs);
    if (radial) {
      direction = radial[1] + '*dir(' + radial[2] + ')';
    } else if (/^(?:\d+[NSEW]+)+$/.test(dirs)) {
      direction = Array.from(dirs.matchAll(/(\d+)([NSEW]+)/g))
        .map(m => m[1] + '*plain.' + m[2])
        .join('+');
    } else if (/^\d+$/.test(dirs)) {
      direction = 'dir(' + dirs + ')';
    } else if (/^N?S?E?W?$/.test(dirs)) {
      direction = 'plain.' + dirs;
    } else {
      throw new SyntaxError("Can't parse point name");
    }
  }
  if (rest.length) {
    throw new SyntaxError("Can't parse point name");
  }
  return { name, dot: opts.includes('d'), label: opts.includes('l'), direction };
}

function regularAngle(i: number, n: number): string {
  const angle = (90 + i * 360 / n) % 360;
  return Number.isInteger(angle) ? angle.toFixed(1) : String(angle);
}

function parseSpecialOrEmpty(line: string, sourceLine: number): Operation[] {
  const tokens = tokenize(line);
  if (!tokens.length) {
    return [{ code: '', comment: '', sourceLine }];
  }
  const [, kind, ...names] = tokens;
  if (kind !== 'triangle' && kind !== 'regular') {
    throw new SyntaxError(kind ? 'Special command ' + kind + ' not recognized' : "Can't parse special command");
  }
  const result: Operation[] = [];
  const positions = kind === 'triangle' ? ['110', '210', '330'] : names.map((_, i) => regularAngle(i, names.length));
  for (let i = 0; i < Math.min(names.length, positions.length); i++) {
    result.push(point(names[i], 'dir(' + positions[i] + ')', '', sourceLine));
  }
  return result;
}

function locateHeaderSpans(
  lineInfo: SourceLineInfo,
  eqIndex: number,
  name: string,
  hasDir: boolean,
  hasOpt: boolean
): { nameSpan: SourceSpan; directionSpan?: SourceSpan; directionText?: string; optionSpan?: SourceSpan; optionText?: string } {
  const lhs = lineInfo.text.slice(0, eqIndex);
  const rawNameRe = /^\s*([A-Za-z_][\w'&]*)/;
  const nameMatch = rawNameRe.exec(lhs);
  const nameStart = nameMatch ? nameMatch[0].length - nameMatch[1].length : 0;
  const nameEnd = nameMatch ? nameStart + nameMatch[1].length : name.length;
  const nameSpan = makeSpan(lineInfo, nameStart, nameEnd);

  const restStart = nameEnd;
  const restText = lhs.slice(restStart);
  const pieces = Array.from(restText.matchAll(/\S+/g)).map(m => ({
    text: m[0],
    start: restStart + m.index!,
    end: restStart + m.index! + m[0].length,
  }));

  let directionSpan: SourceSpan | undefined;
  let directionText: string | undefined;
  let optionSpan: SourceSpan | undefined;
  let optionText: string | undefined;

  if (hasDir && hasOpt && pieces.length >= 2) {
    directionText = pieces[0].text;
    directionSpan = makeSpan(lineInfo, pieces[0].start, pieces[0].end);
    optionText = pieces[1].text;
    optionSpan = makeSpan(lineInfo, pieces[1].start, pieces[1].end);
  } else if (hasDir && pieces.length >= 1) {
    directionText = pieces[0].text;
    directionSpan = makeSpan(lineInfo, pieces[0].start, pieces[0].end);
  } else if (hasOpt && pieces.length >= 1) {
    optionText = pieces[0].text;
    optionSpan = makeSpan(lineInfo, pieces[0].start, pieces[0].end);
  }

  return { nameSpan, directionSpan, directionText, optionSpan, optionText };
}

function detectFreePoint(expressionText: string, expressionSpan: SourceSpan, lineInfo: SourceLineInfo): FreePointValue | undefined {
  const coordsMatch = /^\(\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*,\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*\)$/.exec(expressionText);
  if (coordsMatch) {
    const x = Number.parseFloat(coordsMatch[1]);
    const y = Number.parseFloat(coordsMatch[2]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return { kind: 'coords', x, y, valueSpan: expressionSpan };
    }
  }
  const dirMatch = /^(dir(?:\s+|\(\s*))([+-]?(?:\d+(?:\.\d*)?|\.\d+))(\s*\))?$/.exec(expressionText);
  if (dirMatch) {
    const angleDeg = Number.parseFloat(dirMatch[2]);
    const isParen = dirMatch[1].includes('(');
    const hasClose = Boolean(dirMatch[3]);
    if (isParen === hasClose && Number.isFinite(angleDeg)) {
      const start = expressionSpan.start + dirMatch[1].length;
      const end = start + dirMatch[2].length;
      return { kind: 'dir', angleDeg, angleSpan: makeSpan(lineInfo, start, end) };
    }
  }
  return undefined;
}

const RAW_KEYWORDS = new Set([
  'pair', 'path', 'real', 'int', 'bool', 'void', 'string', 'pen', 'guide', 'transform',
  'for', 'while', 'if', 'else', 'return', 'break', 'continue', 'import', 'include',
  'access', 'settings', 'size', 'usepackage', 'defaultpen', 'nullpen', 'draw', 'fill',
  'filldraw', 'dot', 'label', 'assert', 'unitcircle', 'plain', 'true', 'false', 'pi',
  'check_perp', 'check_parallel', 'check_collinear', 'check_on_circle', 'check_cyclic', 'check_equal_dist',
]);

function extractRawIdentifiers(rawCode: string, skipName?: string): string[] {
  const cleaned = rawCode.replace(/"(?:\\.|[^"\\\n])*"/g, '').replace(/\/\/.*$/, '');
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const m of cleaned.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b(\s*\()?/g)) {
    const ident = m[1];
    const isCall = Boolean(m[2]);
    if (isCall || RAW_KEYWORDS.has(ident) || ident === skipName) {
      continue;
    }
    if (!seen.has(ident)) {
      seen.add(ident);
      refs.push(ident);
    }
  }
  return refs;
}

function nextPointId(name: string, counts: Map<string, number>): string {
  const count = (counts.get(name) ?? 0) + 1;
  counts.set(name, count);
  return count === 1 ? `point:${name}` : `point:${name}#${count}`;
}

export function parseTsqxDocument(source: string, options: TranspileOptions = {}): ParsedTsqxDocument {
  const lines = scanSourceLines(source);
  const statements: ParsedStatement[] = [];
  const operations: Operation[] = [];
  const literalSpans: LiteralSpan[] = [];
  const diagnostics: CoreDiagnostic[] = [];
  const pointCounts = new Map<string, number>();
  let syntaxError: { line: number; message: string } | undefined;

  for (const lineInfo of lines) {
    const lineText = lineInfo.text;
    const lineSpan = makeSpan(lineInfo, 0, lineText.length);
    const raw = lineText.trimStart();

    if (raw.startsWith('!')) {
      const leadWs = lineText.length - raw.length;
      const afterBang = raw.slice(1);
      const rawTrimmed = afterBang.trim();
      const rawStart = leadWs + 1 + (afterBang.length - afterBang.trimStart().length);
      const codeSpan = makeSpan(lineInfo, rawStart, rawStart + rawTrimmed.length);
      const declMatch = /^(pair|path|real)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+?);\s*$/.exec(rawTrimmed);
      const declaredKind = declMatch ? (declMatch[1] as 'pair' | 'path' | 'real') : undefined;
      const declaredName = declMatch?.[2];
      const rhsForRefs = declMatch ? declMatch[3] : rawTrimmed;
      const rawStmt: ParsedRawStatement = {
        kind: 'raw',
        id: `raw:L${lineInfo.line}`,
        line: lineInfo.line,
        lineSpan,
        codeSpan,
        rawCode: rawTrimmed,
        declaredKind,
        declaredName,
        referencedIdentifiers: extractRawIdentifiers(rhsForRefs, declaredName),
      };
      statements.push(rawStmt);
      operations.push({ code: rawTrimmed, comment: '', sourceLine: lineInfo.line });
      continue;
    }

    const hashIdx = lineText.indexOf('#');
    const codeRaw = hashIdx >= 0 ? lineText.slice(0, hashIdx) : lineText;
    const code = codeRaw.trimEnd();
    const commentSpan = hashIdx >= 0 ? makeSpan(lineInfo, hashIdx, lineText.length) : undefined;
    const codeLeadWs = code.length - code.trimStart().length;
    const codeSpan = makeSpan(lineInfo, codeLeadWs, code.length);

    if (!code || code.trimStart().startsWith('~')) {
      try {
        const parsedOps = parseSpecialOrEmpty(code, lineInfo.line);
        operations.push(...parsedOps);
        if (!code.trim()) {
          statements.push({
            kind: 'empty',
            id: `empty:L${lineInfo.line}`,
            line: lineInfo.line,
            lineSpan,
            codeSpan,
            commentSpan,
          });
        } else {
          const tokens = tokenize(code);
          const kind = tokens[1] as 'triangle' | 'regular';
          const names = tokens.slice(2);
          const positions = kind === 'triangle'
            ? [110, 210, 330]
            : names.map((_, i) => Number.parseFloat(regularAngle(i, names.length)));
          const specialPoints: ParsedSpecialPoint[] = [];
          let searchFrom = code.indexOf(kind) + kind.length;
          for (let i = 0; i < Math.min(names.length, positions.length); i += 1) {
            const rawName = names[i];
            const displayRaw = rawName.replaceAll('_prime', "'").replaceAll('_asterisk', '&');
            const foundIdx = code.indexOf(displayRaw, searchFrom);
            const nameStart = foundIdx >= 0 ? foundIdx : searchFrom;
            searchFrom = nameStart + displayRaw.length;
            specialPoints.push({
              id: nextPointId(rawName, pointCounts),
              name: displayRaw,
              asyName: rawName,
              nameSpan: makeSpan(lineInfo, nameStart, nameStart + displayRaw.length),
              angleDeg: positions[i],
            });
          }
          statements.push({
            kind: 'special',
            id: `special:L${lineInfo.line}`,
            line: lineInfo.line,
            lineSpan,
            codeSpan,
            commentSpan,
            macro: kind,
            points: specialPoints,
          });
        }
      } catch (error) {
        if (error instanceof SyntaxError) {
          const diag = createSyntaxDiagnostic(lineInfo.line, error.message, codeSpan);
          diagnostics.push(diag);
          if (!syntaxError) {
            syntaxError = { line: lineInfo.line, message: error.message };
          }
        } else {
          throw error;
        }
      }
      continue;
    }

    try {
      const eq = code.indexOf('=');
      const rhs = code.slice(eq + 1);
      const detail = parseV2Detailed(rhs, eq < 0, lineInfo.line, eq + 1, literalSpans);
      const exprStartCol = eq + 1 + detail.expressionRange.start;
      const exprEndCol = eq + 1 + detail.expressionRange.end;
      const expressionSpan = makeSpan(lineInfo, exprStartCol, exprEndCol);
      const expressionText = lineText.slice(exprStartCol, exprEndCol);

      if (eq >= 0) {
        const lhsText = code.slice(0, eq);
        const rawName = /^\s*(\S+)/.exec(lhsText)?.[1] ?? '';
        if (!/^[A-Za-z_][\w'&]*$/.test(rawName)) {
          throw new SyntaxError('Invalid point name');
        }
        const lhsTokens = tokenize(lhsText);
        const parsedName = parseName(lhsTokens, options.softLabel ?? false);
        const rest = lhsTokens.slice(1);
        const aliases: Record<string, string> = { '': '', ':': '', '.': 'd', ';': 'l' };
        let hasOpt = false;
        if (rest.length && (Object.hasOwn(aliases, rest[rest.length - 1]) || ['dl', 'd', 'l', ''].includes(rest[rest.length - 1]))) {
          hasOpt = true;
          rest.pop();
        }
        const hasDir = rest.length > 0;
        const header = locateHeaderSpans(lineInfo, eq, parsedName.name, hasDir, hasOpt);
        const displayName = parsedName.name.replaceAll('_prime', "'").replaceAll('_asterisk', '&');
        const pointId = nextPointId(parsedName.name, pointCounts);

        operations.push(point(parsedName.name, detail.expression, '', lineInfo.line, parsedName.dot, parsedName.label, parsedName.direction));
        statements.push({
          kind: 'point',
          id: pointId,
          line: lineInfo.line,
          lineSpan,
          codeSpan,
          commentSpan,
          name: displayName,
          asyName: parsedName.name,
          nameSpan: header.nameSpan,
          directionText: header.directionText,
          directionSpan: header.directionSpan,
          optionText: header.optionText,
          optionSpan: header.optionSpan,
          equalsOffset: lineInfo.startOffset + eq,
          expressionText,
          expressionSpan,
          dot: parsedName.dot,
          label: parsedName.label,
          directionAsy: parsedName.direction,
          referencedIdentifiers: detail.referencedIdentifiers,
          freePoint: detectFreePoint(expressionText, expressionSpan, lineInfo),
        });
      } else {
        const fillSpan = detail.fillRange
          ? makeSpan(lineInfo, eq + 1 + detail.fillRange.start, eq + 1 + detail.fillRange.end)
          : undefined;
        const outlineSpan = detail.outlineRange
          ? makeSpan(lineInfo, eq + 1 + detail.outlineRange.start, eq + 1 + detail.outlineRange.end)
          : undefined;
        const fillText = fillSpan ? lineText.slice(fillSpan.start, fillSpan.end) : undefined;
        const outlineText = outlineSpan ? lineText.slice(outlineSpan.start, outlineSpan.end) : undefined;
        const outlineTokens = outlineText ? outlineText.split(/\s+/).filter(Boolean) : [];
        const fillTokens = fillText ? fillText.split(/\s+/).filter(Boolean) : [];
        const semanticRole = outlineTokens.find(tok => SEMANTIC_TOKEN_SET.has(tok))
          ?? fillTokens.find(tok => SEMANTIC_TOKEN_SET.has(tok));
        const command = detail.fill
          ? 'filldraw(' + detail.expression + ', ' + detail.fill + ', ' + (detail.outline || 'defaultpen') + ');'
          : 'draw(' + detail.expression + (detail.outline ? ', ' + detail.outline : '') + ');';
        operations.push({ code: command, comment: '', sourceLine: lineInfo.line });
        statements.push({
          kind: 'draw',
          id: `draw:L${lineInfo.line}`,
          line: lineInfo.line,
          lineSpan,
          codeSpan,
          commentSpan,
          expressionText,
          expressionSpan,
          fillText,
          fillSpan,
          outlineText,
          outlineSpan,
          slashOffsets: detail.slashOffsets.map(s => lineInfo.startOffset + eq + 1 + s),
          fillTokens,
          outlineTokens,
          semanticRole,
          referencedIdentifiers: detail.referencedIdentifiers,
        });
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        const diag = createSyntaxDiagnostic(lineInfo.line, error.message, codeSpan);
        diagnostics.push(diag);
        if (!syntaxError) {
          syntaxError = { line: lineInfo.line, message: error.message };
        }
      } else {
        throw error;
      }
    }
  }

  if (syntaxError) {
    return { source, lines, statements, literalSpans, syntaxError, diagnostics };
  }

  const original = source.replace(/\r\n?/g, '\n');
  const result: string[] = [];
  const lineMap = new Map<number, number>();
  let currentAsyLine = 1;
  if (options.preamble) {
    const preambleText = V2_PREAMBLE.replace('%s', () => options.size ?? '8cm');
    result.push(preambleText);
    currentAsyLine += preambleText.split('\n').length;
  }
  for (const op of operations) {
    const emitted = (op.code + (op.comment.trimEnd() ? ' // ' + op.comment.trimEnd() : '')).trim();
    result.push(emitted);
    lineMap.set(currentAsyLine, op.sourceLine);
    currentAsyLine += 1;
  }
  result.push('');
  currentAsyLine += 1;
  for (const op of operations) {
    if (op.post) {
      result.push(op.post);
      lineMap.set(currentAsyLine, op.sourceLine);
      currentAsyLine += 1;
    }
  }
  if (!options.terse) {
    result.push('', '/* --------------------------------+', '| TSQX: by Evan Chen and CJ Quines |',
      '| https://github.com/vEnhance/tsqx |', '+----------------------------------+', original.trim(), '*/');
  }
  return {
    source,
    lines,
    statements,
    literalSpans,
    asy: result.join('\n') + '\n',
    lineMap,
    diagnostics,
  };
}

export function transpileTsqxWithSourceMap(source: string, options: TranspileOptions = {}): TranspileResult {
  const doc = parseTsqxDocument(source, options);
  if (doc.syntaxError) {
    throw new TranspileSyntaxError(doc.syntaxError.line, doc.syntaxError.message);
  }
  return {
    asy: doc.asy!,
    lineMap: doc.lineMap!,
    literalSpans: [...doc.literalSpans],
  };
}

export function transpileTsqx(source: string, options: TranspileOptions = {}): string {
  return transpileTsqxWithSourceMap(source, options).asy;
}

const BEGIN_LDGEO_MARKER_RE = /^\/\/ --- Begin inlined ldgeo\.asy \(theme: [^)\r\n]+\) ---[ \t]*$/;
const END_LDGEO_MARKER_RE = /^\/\/ --- End inlined ldgeo\.asy ---[ \t]*$/;

export function shiftLineMapForInlinedLdgeo(
  rawAsy: string,
  themedAsy: string,
  lineMap?: ReadonlyMap<number, number>
): Map<number, number> | undefined {
  if (!lineMap) {
    return undefined;
  }
  const themedLines = themedAsy.replace(/\r\n?/g, '\n').split('\n');
  const beginIdx = themedLines.findIndex(line => BEGIN_LDGEO_MARKER_RE.test(line));
  if (beginIdx < 0) {
    return new Map(lineMap);
  }
  const endIdx = themedLines.findIndex((line, idx) => idx > beginIdx && END_LDGEO_MARKER_RE.test(line));
  if (endIdx < 0) {
    return new Map(lineMap);
  }
  const insertStartLine = beginIdx + 1;
  const rawLines = rawAsy.replace(/\r\n?/g, '\n').split('\n');
  const delta = themedLines.length - rawLines.length;
  if (delta <= 0) {
    return new Map(lineMap);
  }
  const shifted = new Map<number, number>();
  for (const [asyLine, sourceLine] of lineMap) {
    shifted.set(asyLine >= insertStartLine ? asyLine + delta : asyLine, sourceLine);
  }
  return shifted;
}

const shortOptions = /^-([pbt]*)(s(.*))?$/s;
const longOptions = ['--pre', '--soft-label', '--terse', '--size'];

export function hasExplicitTsqxSizeArg(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === '--') {
      break;
    }
    const separator = arg.indexOf('=');
    const longName = separator < 0 ? arg : arg.slice(0, separator);
    if (shortOptions.exec(arg)?.[2] || resolveLongOption(longName) === '--size') {
      return true;
    }
  }
  return false;
}

export function canUseTypescriptBackend(args: readonly string[]): boolean {
  try {
    parseTranspilerArgs(args);
    return true;
  } catch {
    return false;
  }
}

function resolveLongOption(arg: string): string | undefined {
  if (!arg.startsWith('--') || arg === '--') {
    return undefined;
  }
  const matches = longOptions.filter(option => option.startsWith(arg));
  return matches.length === 1 ? matches[0] : undefined;
}

function readSizeArg(size: string | undefined): string {
  if (size === undefined || (size.startsWith('-') && size !== '-' && !/^-(?:\d+|\d*\.\d+)$/.test(size))) {
    throw new SyntaxError('Missing TSQX size argument');
  }
  return size;
}

function rejectLegacyVersionFlags(args: readonly string[]): void {
  for (const arg of args) {
    if (arg === '--') {
      break;
    }
    if (arg === '--v1' || arg === '--v2') {
      throw new SyntaxError(
        `${arg} is no longer supported. Use upstream TSQX v2.0.0 CLI flags (-p, -s, -b, -t).`
      );
    }
  }
}

export function parseTranspilerArgs(args: readonly string[]): TranspileOptions {
  rejectLegacyVersionFlags(args);
  const options: TranspileOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--' && i === args.length - 1) {
      break;
    }
    const short = shortOptions.exec(arg);
    if (short && arg !== '-') {
      const [, flags, sizeOption, attachedSize] = short;
      if (flags.includes('p')) {
        options.preamble = true;
      }
      if (flags.includes('b')) {
        options.softLabel = true;
      }
      if (flags.includes('t')) {
        options.terse = true;
      }
      if (sizeOption) {
        options.size = attachedSize ? attachedSize.replace(/^=/, '') : readSizeArg(args[++i]);
      }
      continue;
    }
    const separator = arg.indexOf('=');
    const option = resolveLongOption(separator < 0 ? arg : arg.slice(0, separator));
    if (option === '--size') {
      options.size = separator < 0 ? readSizeArg(args[++i]) : arg.slice(separator + 1);
    } else if (option === '--pre' && separator < 0) {
      options.preamble = true;
    } else if (option === '--soft-label' && separator < 0) {
      options.softLabel = true;
    } else if (option === '--terse' && separator < 0) {
      options.terse = true;
    } else {
      throw new SyntaxError('Unsupported TypeScript backend argument: ' + arg + '. Select the Python backend for custom CLI arguments.');
    }
  }
  return options;
}
