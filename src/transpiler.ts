// TypeScript port of TSQX v2.0.0 (a921b375df786ce63fed2ca9aa02166b029cdd0e).
// Copyright (c) 2021 Evan Chen and CJ Quines. MIT; see THIRD_PARTY_NOTICES.md.
import { LiteralSpan, parseV2 } from './v2Expression';
const V2_PREAMBLE = `import geometry;
size(%s);
usepackage("amsmath");
usepackage("amssymb");
settings.tex="pdflatex";
settings.outformat="pdf";`;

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
function parseV2Line(line: string, soft: boolean, sourceLine: number, spans: LiteralSpan[]): Operation[] {
  const raw = line.trimStart();
  if (raw.startsWith('!')) {
    return [{ code: raw.slice(1).trim(), comment: '', sourceLine }];
  }
  const code = line.split('#', 1)[0].trimEnd();
  if (!code || code.trimStart().startsWith('~')) {
    return parseSpecialOrEmpty(code, sourceLine);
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
      const parsed = parseV2Line(lines[i], options.softLabel ?? false, i + 1, literalSpans);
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
