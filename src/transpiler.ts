// TypeScript port of TSQX v1.0.0 (b34be5cadecf9a63b2bda35efdaf2ca6c16ffcca).
// Copyright (c) 2021 Evan Chen and CJ Quines. MIT; see THIRD_PARTY_NOTICES.md.
// Keep upstream lexical quirks until a separately reviewed language change.
import { LiteralSpan, parseV2 } from './v2Expression';
const V2_PREAMBLE = `import geometry;
size(%s);
usepackage("amsmath");
usepackage("amssymb");
settings.tex="pdflatex";
settings.outformat="pdf";`;
const PREAMBLE = "usepackage(\"amsmath\");\nusepackage(\"amssymb\");\nsettings.tex=\"pdflatex\";\nsettings.outformat=\"pdf\";\n// Replacement for olympiad+cse5 which is not standard\nimport geometry;\n// recalibrate fill and filldraw for conics\nvoid filldraw(picture pic = currentpicture, conic g, pen fillpen=defaultpen, pen drawpen=defaultpen)\n    { filldraw(pic, (path) g, fillpen, drawpen); }\nvoid fill(picture pic = currentpicture, conic g, pen p=defaultpen)\n    { filldraw(pic, (path) g, p); }\n// some geometry\npair foot(pair P, pair A, pair B) { return foot(triangle(A,B,P).VC); }\npair orthocenter(pair A, pair B, pair C) { return orthocentercenter(A,B,C); }\npair centroid(pair A, pair B, pair C) { return (A+B+C)/3; }\n// cse5 abbreviations\npath CP(pair P, pair A) { return circle(P, abs(A-P)); }\npath CR(pair P, real r) { return circle(P, r); }\npair IP(path p, path q) { return intersectionpoints(p,q)[0]; }\npair OP(path p, path q) { return intersectionpoints(p,q)[1]; }\npath Line(pair A, pair B, real a=0.6, real b=a) { return (a*(A-B)+A)--(b*(B-A)+B); }\nsize(%s);";

type Token = string | Token[];
type Operation = { code: string; post?: string; comment: string; sourceLine: number };
export interface TranspileOptions {
  v2?: boolean;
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
const joiners = ['--', '..', '^^'];
const arithmetic: Record<string, string> = { plus: '+', minus: '-', mult: '*', divide: '/' };
function pythonString(value: Token): string {
  if (typeof value === 'string') {
    return value;
  }
  // Python list repr is used by upstream for a nested expression head.
  return '[' + value.map(v => typeof v === 'string' ? "'" + v.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'" : pythonString(v)).join(', ') + ']';
}
function emitToken(value: Token): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value.includes(',')) {
    return '(' + value.map(emitToken).join(' ') + ')';
  }
  if (value.length === 0) {
    throw new SyntaxError('Empty expression');
  }
  const [head, ...tail] = value;
  if (!tail.length) {
    return emitToken(head);
  }
  if (typeof tail[0] === 'string' && joiners.includes(tail[0])) {
    return value.map(emitToken).join(', ');
  }
  const operator = typeof head === 'string' && Object.hasOwn(arithmetic, head) ? arithmetic[head] : undefined;
  if (operator) {
    return '(' + tail.map(emitToken).join(operator) + ')';
  }
  return pythonString(head) + '(' + tail.map(emitToken).join(', ') + ')';
}
function parseExpression(input: string[]): string {
  if (!input.length) {
    throw new SyntaxError('Missing expression');
  }
  const tokens = input[0].endsWith('(') && input[input.length - 1] === ')' ? input : ['(', ...input, ')'];
  let i = 0;
  function subexpression(functionMode = false): Token {
    const token = tokens[i++];
    if (token === undefined) {
      throw new SyntaxError('Unexpected end of line');
    }
    if (token.endsWith('(')) {
      const isFunction = token.length > 1;
      const result: Token[] = isFunction ? [token.slice(0, -1)] : [];
      while (tokens[i] !== ')') {
        result.push(subexpression(isFunction));
      }
      i++;
      return result;
    }
    return token === ',' && functionMode ? '' : token;
  }
  const expressions: Token[] = [];
  while (i < tokens.length) {
    const expression = subexpression();
    // The Python parser filters an iterable here, even when it is a bare string.
    // Preserve its output for consecutive parenthesized transformations.
    expressions.push((typeof expression === 'string' ? Array.from(expression) : expression)
      .filter(v => v.length > 0));
  }
  let result = expressions.map(emitToken).join('*');
  for (const joiner of joiners) {
    result = result.replaceAll(', ' + joiner + ', ', joiner);
  }
  return result;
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
function parseName(tokens: string[], softLabel: boolean): {name: string; dot: boolean; label: boolean; direction: string} {
  const [name, ...rest] = tokens;
  if (!name) {
    throw new SyntaxError("Can't parse point name");
  }
  const aliases: Record<string, string> = {'': softLabel ? 'l' : 'dl', ':': '', '.': 'd', ';': softLabel ? 'dl' : 'l'};
  let opts = '';
  if (rest.length && (Object.hasOwn(aliases, rest[rest.length - 1]) || ['dl', 'd', 'l', ''].includes(rest[rest.length - 1]))) {
    opts = rest.pop()!;
  }
  opts = Object.hasOwn(aliases, opts) ? aliases[opts] : opts;
  let direction = 'dir(' + name + ')';
  if (rest.length) {
    const dirs = rest.shift()!;
    const radial = /^([\d.]+)R([\d.]+)$/.exec(dirs);
    const pairs = Array.from(dirs.matchAll(/(\d+)([A-Z]+)/g));
    if (radial) {
      direction = radial[1] + '*dir(' + radial[2] + ')';
    } else if (pairs.length) {
      direction = pairs.map(m => m[1] + '*plain.' + m[2]).join('+');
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
function parseV2Line(line: string, soft: boolean, sourceLine: number, spans: LiteralSpan[]): Operation[] {
  const raw = line.trimStart();
  if (raw.startsWith('!')) {
    return [{ code: raw.slice(1).trim(), comment: '', sourceLine }];
  }
  const code = line.split('#', 1)[0].trimEnd();
  if (!code || code.trimStart().startsWith('~')) {
    return parseLine(code, soft, sourceLine).map(op => ({ ...op, comment: '' }));
  }
  const eq = code.indexOf('=');
  const { expression, fill, outline } = parseV2(code.slice(eq + 1), eq < 0, sourceLine, eq + 1, spans);
  if (eq >= 0) {
    const tokens = tokenize(code.slice(0, eq));
    if (!/^[A-Za-z_]\w*$/.test(tokens[0] ?? '')) {
      throw new SyntaxError('Invalid point name');
    }
    const n = parseName(tokens, soft);
    return [point(n.name, expression, '', sourceLine, n.dot, n.label, n.direction)];
  }
  const command = fill ? 'filldraw(' + expression + ', ' + fill + ', ' + (outline || 'defaultpen') + ');'
    : 'draw(' + expression + (outline ? ', ' + outline : '') + ');';
  return [{ code: command, comment: '', sourceLine }];
}

function parseLine(line: string, softLabel: boolean, sourceLine: number): Operation[] {
  if (line.startsWith('!')) {
    return [{code: line.slice(1).trim(), comment: '', sourceLine}];
  }
  const hash = line.indexOf('#');
  const comment = hash < 0 ? '' : line.slice(hash + 1);
  const tokens = tokenize(hash < 0 ? line : line.slice(0, hash));
  if (!tokens.length) {
    return [{code: '', comment, sourceLine}];
  }
  if (tokens[0] === '~') {
    const [, kind, ...names] = tokens;
    if (kind !== 'triangle' && kind !== 'regular') {
      throw new SyntaxError(kind ? 'Special command ' + kind + ' not recognized' : "Can't parse special command");
    }
    const result: Operation[] = comment ? [{code: '', comment, sourceLine}] : [];
    const positions = kind === 'triangle' ? ['110', '210', '330'] : names.map((_, i) => regularAngle(i, names.length));
    for (let i = 0; i < Math.min(names.length, positions.length); i++) {
      result.push(point(names[i], 'dir(' + positions[i] + ')', 'via ~' + kind, sourceLine));
    }
    return result;
  }
  const equals = tokens.indexOf('=');
  if (equals >= 0) {
    const name = parseName(tokens.slice(0, equals), softLabel);
    return [point(name.name, parseExpression(tokens.slice(equals + 1)), comment, sourceLine, name.dot, name.label, name.direction)];
  }
  const slash = tokens.indexOf('/');
  const exp = parseExpression(slash < 0 ? tokens : tokens.slice(0, slash));
  const pens = slash < 0 ? [] : tokens.slice(slash + 1);
  const divider = pens.indexOf('/');
  const fill = divider < 0 ? '' : pens.slice(0, divider).map(p => /^\d*\.?\d*$/.test(p) ? 'opacity(' + p + ')' : p).join('+');
  const outline = (divider < 0 ? pens : pens.slice(divider + 1)).join('+');
  return [{code: fill ? 'filldraw(' + exp + ', ' + fill + ', ' + (outline || 'defaultpen') + ');'
    : 'draw(' + exp + (outline ? ', ' + outline : '') + ');', comment, sourceLine}];
}

export function transpileTsqxWithSourceMap(source: string, options: TranspileOptions = {}): TranspileResult {
  // Match Python CLI universal newline handling. A terminal newline is not an extra blank operation.
  const original = source.replace(/\r\n?/g, '\n');
  const lines = original ? original.split('\n') : [];
  if (original.endsWith('\n')) {
    lines.pop();
  }
  const operations: Operation[] = [];
  const literalSpans: LiteralSpan[] = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      const parsed = options.v2 !== false ? parseV2Line(lines[i], options.softLabel ?? false, i + 1, literalSpans)
        : parseLine(lines[i], options.softLabel ?? false, i + 1);
      for (const operation of parsed) {
        operations.push(operation);
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new TranspileSyntaxError(i + 1, error.message);
      }
      throw error;
    }
  }
  const result: string[] = [];
  const lineMap = new Map<number, number>();
  let currentAsyLine = 1;
  if (options.preamble) {
    const preambleText = (options.v2 !== false ? V2_PREAMBLE : PREAMBLE).replace('%s', () => options.size ?? '8cm');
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
  return { asy: result.join('\n') + '\n', lineMap, literalSpans };
}

export function transpileTsqx(source: string, options: TranspileOptions = {}): string {
  return transpileTsqxWithSourceMap(source, options).asy;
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

export function usesV2(args: readonly string[]): boolean {
  return !args.includes('--v1');
}

export function validateVersion(args: readonly string[]): void {
  const end = args.indexOf('--');
  if (end >= 0 && args.slice(end + 1).some(arg => arg === '--v1' || arg === '--v2')) {
    throw new SyntaxError('Place the TSQX version before --');
  }
  if (args.includes('--v1') && args.includes('--v2')) {
    throw new SyntaxError('Choose only one TSQX version: --v1 or --v2');
  }
}

export function parseTranspilerArgs(args: readonly string[]): TranspileOptions {
  validateVersion(args);
  const options: TranspileOptions = { v2: usesV2(args) };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--v2' || arg === '--v1') {
      continue;
    }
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
