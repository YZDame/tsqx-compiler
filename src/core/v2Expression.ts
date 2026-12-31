// Based on vEnhance/tsqx v2.0.0 (MIT, see THIRD_PARTY_NOTICES.md).
import type { LiteralSpan } from './types.js';

export type { LiteralSpan };

export interface TokenSpan {
  readonly start: number; // zero-based UTF-16 inside the input slice, inclusive
  readonly end: number; // exclusive
}

export interface ParsedV2Result {
  readonly expression: string;
  readonly fill: string;
  readonly outline: string;
  readonly expressionRange: TokenSpan;
  readonly fillRange?: TokenSpan;
  readonly outlineRange?: TokenSpan;
  readonly slashOffsets: readonly number[];
  readonly referencedIdentifiers: readonly string[];
  readonly numericLiterals: readonly LiteralSpan[];
  readonly penTokens: readonly string[];
}

type Expr = { text: string; prec: number; head?: boolean; group?: boolean };
const atom = (text: string): Expr => ({ text, prec: 6 });
const wrap = (x: Expr, min = 6) => x.prec < min ? '(' + x.text + ')' : x.text;

const NON_SYMBOL_IDENTIFIERS = new Set([
  'unitcircle', 'cycle', 'pi', 'PI', 'true', 'false', 'defaultpen', 'nullpen', 'dashed', 'dotted', 'solid',
]);

function call(name: string, args: Expr[]): Expr {
  const [p, a, b] = args;
  const arity = new Map([['foot', 3], ['refl', 3], ['second', 3], ['reflpoint', 2],
    ['IP', 2], ['OP', 2], ['CP', 2], ['CR', 2]]).get(name);
  if (arity && args.length !== arity) {
    throw new SyntaxError(name + ' takes ' + arity + ' arguments');
  }
  switch (name) {
    case 'foot':
    case 'refl':
      return { text: (name === 'foot' ? 'projection' : 'reflect') + '(' + a.text + ', ' + b.text + ')*' + wrap(p), prec: 3 };
    case 'second': return { text: '-' + wrap(a) + '+2*(projection(' + a.text + ', ' + b.text + ')*' + wrap(p) + ')', prec: 2 };
    case 'reflpoint': return { text: '-' + wrap(p) + '+2*' + wrap(a), prec: 2 };
    case 'IP':
    case 'OP': return atom('plain.intersectionpoints(' + p.text + ', ' + a.text + ')[' + (name === 'IP' ? 0 : 1) + ']');
    case 'CP': return atom('circle(' + p.text + ', abs(' + a.text + '-' + wrap(p) + '))');
    case 'CR': return atom('circle(' + p.text + ', ' + a.text + ')');
  }
  const values = args.map(x => x.text);
  const op = new Map([['plus', '+'], ['minus', '-'], ['mult', '*'], ['divide', '/']]).get(name);
  if (op && !args.length) {
    throw new SyntaxError(name + ' needs an argument');
  }
  return atom(op ? '(' + values.join(op) + ')' : name + '(' + values.join(', ') + ')');
}

function spanForTokens(tokens: ReadonlyArray<{ start: number; end: number }>, startIdx: number, endIdx: number): TokenSpan {
  if (endIdx <= startIdx || startIdx < 0 || startIdx >= tokens.length) {
    return { start: 0, end: 0 };
  }
  return { start: tokens[startIdx].start, end: tokens[endIdx - 1].end };
}

export function parseV2Detailed(
  text: string,
  draw: boolean,
  line: number,
  offset: number,
  spans: LiteralSpan[]
): ParsedV2Result {
  const numericLiterals: LiteralSpan[] = [];
  const tokens = Array.from(
    text.matchAll(/"[^"]*"|--|\.\.|\^\^|\d+(?:\.\d*)?|\.\d+|[A-Za-z_][\w'&]*(?:\.[A-Za-z_][\w'&]*)*|\S/g),
    m => {
      const start = m.index!;
      const end = start + m[0].length;
      if (/^(?:\d|\.\d)/.test(m[0])) {
        const lit: LiteralSpan = { line, start: offset + start, end: offset + end, text: m[0] };
        spans.push(lit);
        numericLiterals.push(lit);
      }
      return {
        value: m[0],
        start,
        end,
        before: /\s/.test(text[start - 1] ?? ''),
        after: end === text.length || /\s/.test(text[end]),
      };
    }
  );
  let i = 0;
  const identCandidates: Array<{ raw: string; tokenIdx: number }> = [];
  const callHeadTokenIndices = new Set<number>();
  const slashOffsets: number[] = [];
  const penTokens: string[] = [];
  let inPenSection = false;

  const peek = (): string => tokens[i]?.value ?? '';
  function expect(value: string) {
    if (peek() !== value) {
      throw new SyntaxError('Expected ' + value);
    }
    i++;
  }
  function pen(depth: number) {
    if (!draw || depth || peek() !== '/') {
      return false;
    }
    if (tokens[i].before !== tokens[i].after) {
      throw new SyntaxError('Use spaces on both sides of a pen slash');
    }
    return tokens[i].before;
  }
  function list(depth: number): Expr[] {
    expect('(');
    const items: Expr[] = [];
    if (peek() !== ')') {
      items.push(expr(depth + 1));
      while (peek() === ',') {
        i++;
        items.push(expr(depth + 1));
      }
    }
    expect(')');
    return items;
  }
  function primary(depth: number): Expr {
    const raw = peek();
    if (raw === '-') {
      i++;
      return { text: '-' + wrap(primary(depth), 5), prec: 5 };
    }
    let node: Expr;
    if (raw === '(') {
      const items = list(depth);
      if (!items.length) {
        throw new SyntaxError('Empty brackets');
      }
      node = items.length === 1 ? { text: items[0].text, prec: items[0].prec, group: true }
        : atom('(' + items.map(x => x.text).join(', ') + ')');
    } else if (/^[A-Za-z_]/.test(raw)) {
      const tokenIdx = i;
      i++;
      const name = raw.replaceAll("'", '_prime').replaceAll('&', '_asterisk');
      const hasParenCall = peek() === '(' && !tokens[i].before;
      if (hasParenCall) {
        callHeadTokenIndices.add(tokenIdx);
        node = call(name, list(depth));
      } else {
        if (!inPenSection) {
          identCandidates.push({ raw, tokenIdx });
        }
        node = { ...atom(name), head: true };
      }
    } else if (/^(?:\d|\.\d|")/.test(raw)) {
      i++;
      node = atom(raw);
    } else {
      throw new SyntaxError('Expected operand, got ' + raw);
    }
    while (peek() === '[') {
      i++;
      node = atom(wrap(node) + '[' + expr(depth + 1).text + ']');
      expect(']');
    }
    return node;
  }
  const levels = new Map([['--', 1], ['..', 1], ['^^', 1], ['+', 2], ['-', 2], ['*', 4], ['/', 4]]);
  function operand(depth: number, min = 1): Expr {
    let node = primary(depth);
    while ((levels.get(peek()) ?? 0) >= min && !pen(depth)) {
      const { value: op, before, after } = tokens[i];
      if (op === '-' && before && !after) {
        break;
      }
      i++;
      const prec = levels.get(op)!;
      const right = operand(depth, prec + 1);
      const leftMin = prec === 4 ? 3 : prec;
      const rightMin = prec + Number(op === '-' || op === '/');
      node = { text: wrap(node, node.group && node.prec !== 3 ? 6 : leftMin) + op +
        wrap(right, right.group && right.prec !== 3 ? 6 : rightMin), prec };
    }
    return node;
  }
  function more(depth: number) {
    return !!peek() && ![')', ',', ']'].includes(peek()) && !pen(depth);
  }
  function expr(depth: number): Expr {
    const startIdx = i;
    const first = operand(depth);
    const args: Expr[] = [];
    while (more(depth)) {
      args.push(operand(depth));
    }
    if (!args.length) {
      return first;
    }
    if (first.head) {
      callHeadTokenIndices.add(startIdx);
      return call(first.text, args);
    }
    if (first.group) {
      return { text: [first, ...args].map(x => wrap(x, 3)).join('*'), prec: 3 };
    }
    throw new SyntaxError('Expected function or transform');
  }

  const exprStartIdx = i;
  const expression = expr(0).text;
  const expressionRange = spanForTokens(tokens, exprStartIdx, i);

  const referencedIdentifiers: string[] = [];
  const referencedSet = new Set<string>();
  for (const { raw, tokenIdx } of identCandidates) {
    if (callHeadTokenIndices.has(tokenIdx) || NON_SYMBOL_IDENTIFIERS.has(raw) || raw.startsWith('plain.')) {
      continue;
    }
    const normalized = raw.replaceAll("'", '_prime').replaceAll('&', '_asterisk');
    if (!referencedSet.has(normalized)) {
      referencedSet.add(normalized);
      referencedIdentifiers.push(normalized);
    }
  }

  const pens: string[][] = [];
  const penRanges: Array<TokenSpan | undefined> = [];
  while (pen(0)) {
    inPenSection = true;
    slashOffsets.push(tokens[i].start);
    i++;
    const groupStartIdx = i;
    const values: string[] = [];
    while (more(0)) {
      const val = operand(0).text;
      values.push(val);
      penTokens.push(val);
    }
    const groupEndIdx = i;
    pens.push(values);
    penRanges.push(groupEndIdx > groupStartIdx ? spanForTokens(tokens, groupStartIdx, groupEndIdx) : undefined);
  }
  if (peek() || pens.length > 2) {
    throw new SyntaxError('Unexpected token or extra pen group');
  }
  const outlineRaw = pens.pop();
  const outlineRange = penRanges.pop();
  const fillRaw = pens.pop();
  const fillRange = penRanges.pop();
  const outline = outlineRaw?.join('+') ?? '';
  const fill = fillRaw?.map(p => /^(?:\d+\.?\d*|\.\d+)$/.test(p) ? 'opacity(' + p + ')' : p).join('+') ?? '';
  return {
    expression,
    fill,
    outline,
    expressionRange,
    fillRange,
    outlineRange,
    slashOffsets,
    referencedIdentifiers,
    numericLiterals,
    penTokens,
  };
}

export function parseV2(text: string, draw: boolean, line: number, offset: number, spans: LiteralSpan[]) {
  const { expression, fill, outline } = parseV2Detailed(text, draw, line, offset, spans);
  return { expression, fill, outline };
}
