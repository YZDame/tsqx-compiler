import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { lintTsqxSource } from '../languageModel';
import { evaluateTsqxNative, renderNativeSvg } from '../nativeEngine';
import { renderInstantPreview } from '../livePreviewEngine';
import { transpileTsqxWithSourceMap, parseTranspilerArgs, TranspileSyntaxError } from '../transpiler';

const source = 'A = (2,3)\nB = (0,0)\nC = (4,0)\nH = foot A B C\nA--H / dashed\n';
const options = parseTranspilerArgs(['-pt']);

test('v2 maps literals, definitions and labels to original lines', () => {
  const { asy, lineMap, literalSpans } = transpileTsqxWithSourceMap(source, options);
  assert.deepEqual(literalSpans[0], { line: 1, start: 5, end: 6, text: '2' });
  assert.match(asy, /pair H = projection\(B, C\)\*A;/);
  assert.doesNotMatch(asy, /pair foot/);
  const lines = asy.split('\n');
  for (const prefix of ['pair H', 'dot("$H$"']) {
    assert.equal(lineMap.get(lines.findIndex(l => l.startsWith(prefix)) + 1), 4);
  }
  const code = 'P = f A -B\nQ = f A - B\n  !draw(A--B);\nT = second O A B';
  const result = transpileTsqxWithSourceMap(code, options);
  assert.ok(result.asy.includes('pair P = f(A, -B);\npair Q = f(A-B);\ndraw(A--B);\npair T = -A+2*(projection(A, B)*O);'));
  assert.throws(() => transpileTsqxWithSourceMap('\nH = foot A B', options),
    (e: unknown) => e instanceof TranspileSyntaxError && e.line === 2);
});

test('both SVG engines recompute feet and indexed intersections', () => {
  for (const x of [2, 3]) {
    const input = source.replace('(2,3)', '(' + x + ',3)') +
      'X = IP (CR B 3) (CR C 3)\nY = OP (CR B 3) (CR C 3)';
    const live = renderInstantPreview(input);
    assert.ok(live.supported, live.reason);
    assert.match(live.svg!, /<svg/);
    const native = evaluateTsqxNative(input, { theme: 'none', extraArgs: [] });
    assert.ok(native.scene, native.reason);
    assert.match(renderNativeSvg(native.scene).svg, /data-tsqx-line="5"/);
    for (const points of [live.points, native.scene.points]) {
      assert.deepEqual(points.H, { x, y: 0 });
      assert.ok(Math.abs(points.X.y - Math.sqrt(5)) < 1e-9);
      assert.ok(Math.abs(points.Y.y + Math.sqrt(5)) < 1e-9);
    }
  }
});

test('v2 groups transform chains and accepts a trailing empty outline', () => {
  const code = 'P = (rotate -30 E)(foot A B C)\nQ = 2*(foot A B C)\nA--B--C--cycle / 0.2 red /';
  const { asy } = transpileTsqxWithSourceMap(code, options);
  assert.ok(asy.includes('pair P = rotate(-30, E)*projection(B, C)*A;'));
  assert.ok(asy.includes('pair Q = 2*(projection(B, C)*A);'));
  assert.ok(asy.includes('filldraw(A--B--C--cycle, opacity(0.2)+red, defaultpen);'));
});

test('v2 diagnostics retain missing pen separators without legacy grammar warnings', () => {
  assert.equal(lintTsqxSource('P = A - B\n(A)--(B) / linewidth(2)\nA--B blue').length, 1);
});

test('v2 output matches Python geometry and whitespace rules', { skip: !process.env.TSQX_V2_REFERENCE_PYTHON }, () => {
  const input = source + 'D = refl A B C\nX = IP A--D B--C\nY = OP (CP B A) (CR C 3)\n' +
    'Z = reflpoint A H\nT = second B A C\nP = f A -B\nQ = f A - B\n';
  const formulas = 'M = (A+B)/2\nN = A - B\nK = f(A, B)[0]\nA--B / linewidth(2)\n' +
    'R = mult(reflpoint(A,B),2)\nS = minus B (reflpoint A B)\n';
  const reference = spawnSync(process.env.TSQX_V2_REFERENCE_PYTHON!, ['-m', 'tsqx', '-pt'],
    { input: input + formulas, encoding: 'utf8', timeout: 10000 });
  assert.equal(reference.status, 0, reference.stderr);
  assert.equal(transpileTsqxWithSourceMap(input + formulas, options).asy, reference.stdout.replace(/\r\n/g, '\n'));
});

test('prefix arithmetic matches upstream v2.0.0 without extra wrapping', () => {
  const input = 'A = (1,0)\nB = (3,0)\nP = mult(reflpoint(A,B),2)\nQ = minus B (reflpoint A B)\n';
  const { asy } = transpileTsqxWithSourceMap(input, options);
  assert.ok(asy.includes('pair P = (-A+2*B*2);'));
  assert.ok(asy.includes('pair Q = (B--A+2*B);'));
  const scaled = 'A = (1,0)\nB = (3,0)\nP = 2*(reflpoint A B)\nQ = B-(reflpoint A B)\n';
  const native = evaluateTsqxNative(scaled, { theme: 'none' });
  assert.ok(native.scene, native.reason);
  for (const points of [renderInstantPreview(scaled).points, native.scene.points]) {
    assert.deepEqual(points.P, { x: 10, y: 0 });
    assert.deepEqual(points.Q, { x: -2, y: 0 });
  }
});

test('v2 is always active and legacy --v1/--v2 flags are rejected', () => {
  const raw = 'H = foot A B C\nP = A - B\nA--B / linewidth(2)';
  const current = transpileTsqxWithSourceMap(raw);
  assert.match(current.asy, /pair H = projection\(B, C\)\*A;/);
  assert.match(current.asy, /pair P = A-B;/);
  assert.match(current.asy, /linewidth\(2\)/);
  assert.equal(lintTsqxSource(raw).length, 0);
  assert.throws(() => parseTranspilerArgs(['--v1']), /no longer supported/);
  assert.throws(() => parseTranspilerArgs(['--v2']), /no longer supported/);
  assert.throws(() => parseTranspilerArgs(['-p', '--v1']), /no longer supported/);
  assert.throws(() => parseTranspilerArgs(['--', '--v1']), /Unsupported/);
});
