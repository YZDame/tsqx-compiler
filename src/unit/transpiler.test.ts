// Adapted for upstream TSQX v2.0.0; see THIRD_PARTY_NOTICES.md.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canUseTypescriptBackend,
  hasExplicitTsqxSizeArg,
  parseTranspilerArgs,
  transpileTsqx,
  transpileTsqxWithSourceMap,
  TranspileSyntaxError,
} from '../transpiler';

test('supports CLI flags, comments, raw commands, and universal newlines', () => {
  const options = parseTranspilerArgs(['--pre', '--size=5cm', '-b', '--terse']);
  const actual = transpileTsqx('!import geometry;\r\nA = (1,2) # note\r\nB ;= (2,3)\r\n', options);
  assert.match(actual, /size\(5cm\);/);
  assert.match(actual, /import geometry;/);
  assert.match(actual, /label\("\$A\$", A, dir\(A\)\);/);
  assert.match(actual, /dot\("\$B\$", B, dir\(B\)\);/);
  assert.doesNotMatch(actual, /TSQX: by/);
  assert.throws(() => parseTranspilerArgs(['--custom']), /Unsupported/);
  assert.throws(() => transpileTsqx('A = (1,2)\nB = (foot A B'),
    (error: unknown) => error instanceof TranspileSyntaxError && error.line === 2);
});

test('accepts compact and abbreviated CLI options without consuming another flag as a size', () => {
  assert.deepEqual(parseTranspilerArgs(['-pbts=5cm']), { preamble: true, softLabel: true, terse: true, size: '5cm' });
  assert.deepEqual(parseTranspilerArgs(['-s6cm', '--si', '5cm', '--']), { size: '5cm' });
  assert.deepEqual(parseTranspilerArgs(['--size', '']), { size: '' });
  assert.equal(hasExplicitTsqxSizeArg(['-ps5cm']), true);
  assert.equal(hasExplicitTsqxSizeArg(['--si=5cm']), true);
  assert.equal(hasExplicitTsqxSizeArg(['-p', '--', '-s', '5cm']), false);
  assert.equal(hasExplicitTsqxSizeArg(['-p', '--']), false);
  assert.throws(() => parseTranspilerArgs(['-ps', '-t']), /Missing TSQX size argument/);
  assert.throws(() => parseTranspilerArgs(['--s', '5cm']), /Unsupported/);
  assert.throws(() => parseTranspilerArgs(['--', 'figure.tsqx']), /Unsupported/);
});

test('handles ~regular generation and line-numbered syntax errors', () => {
  const regular = transpileTsqx('~regular A B C D E\n', { terse: true });
  assert.match(regular, /^pair A = dir\(90\.0\);$/m);
  assert.match(regular, /^pair E = dir\(18\.0\);$/m);
  assert.throws(() => transpileTsqx('\n~unknown A B'),
    (error: unknown) => error instanceof TranspileSyntaxError && error.line === 2 && /not recognized/.test(error.message));
  assert.throws(() => transpileTsqx('A = (0,0)\nB =\n'),
    (error: unknown) => error instanceof TranspileSyntaxError && error.line === 2 && /Expected operand/i.test(error.message));
  assert.throws(() => transpileTsqx('A = (0,0)\nB bad = (1,1)\n'),
    (error: unknown) => error instanceof TranspileSyntaxError && error.line === 2 && /point name/.test(error.message));
});

test('matches upstream point-name and direction grammar', () => {
  for (const source of [
    'A 1N2R = B',
    'A N2E = B',
    '&A = (B+C)*D',
    "'A = CP(P, A)",
  ]) {
    assert.throws(
      () => transpileTsqx(source, { terse: true }),
      (error: unknown) => error instanceof TranspileSyntaxError && /point name|direction/.test(error.message),
      source
    );
  }

  const valid = transpileTsqx("A' 1N2E = (0,0)\nA& = (1,1)", { terse: true });
  assert.match(valid, /^pair A_prime = \(0, 0\);$/m);
  assert.match(valid, /^dot\("\$A'\$", A_prime, 1\*plain\.N\+2\*plain\.E\);$/m);
  assert.match(valid, /^pair A_asterisk = \(1, 1\);$/m);
});

test('transpileTsqxWithSourceMap maps generated ASY lines back to exact TSQX lines', () => {
  const source = '~triangle A B C\n# comment\nH = orthocenter A B C\nA--H / blue\n';
  const { asy, lineMap } = transpileTsqxWithSourceMap(source, { preamble: true });
  const asyLines = asy.split('\n');
  const hDefLine = asyLines.findIndex(line => line.includes('pair H = orthocenter')) + 1;
  const drawLine = asyLines.findIndex(line => line.includes('draw(A--H, blue)')) + 1;
  const hDotLine = asyLines.findIndex(line => line.includes('dot("$H$"')) + 1;
  assert.equal(lineMap.get(hDefLine), 3);
  assert.equal(lineMap.get(drawLine), 4);
  assert.equal(lineMap.get(hDotLine), 3);
  assert.equal(canUseTypescriptBackend(['-p', '-s', '7.5cm']), true);
  assert.equal(canUseTypescriptBackend(['--unknown-flag']), false);
});
