// Original test fixture from TSQX v1.0.0, MIT; see THIRD_PARTY_NOTICES.md.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import {
  canUseTypescriptBackend,
  hasExplicitTsqxSizeArg,
  parseTranspilerArgs,
  transpileTsqx,
  transpileTsqxWithSourceMap,
  TranspileSyntaxError,
} from '../transpiler';
import { FIGURE_TEMPLATES } from '../figureTemplates';

const upstreamInput = "~triangle A B C\n\nP = (1, 2)\nP = foot A B C\nP = foot(A, B, C)\nP = dir(180)\n\n# comment\nP := dir(1, 2) # comment\n\nP_1 ;= foot A B C\nP_2 := foot A B C\nP_3 dl= foot A B C\nP_4 d= foot A B C\nP_5 l= foot A B C\n\nP_6 S = (1, 2)\nP_7 NE = (1, 2)\nP_8 4E2N = (1, 2)\nP_9 1N1SE1N = (1, 2)\n\nP := midpoint A--B\nP := midpoint (foot A B C)--B\nP := midpoint B--(foot A B C)\nP := midpoint (foot A B C)--(foot B C A)\n\nP := (rotate -30 E)(D)\nP := (rotate -30 E)(foot A B C)\nP := (shift (0, 1))(rotate -30 E)(foot A B C)\nP := (rotate -30 E)(extension A (foot A B C) C E)\n\nA--B--C--cycle\n(foot A B C)--D\nD--(foot A B C)\n(foot A B C)--(foot B C A)\ncircumcircle A B C\ncircumcircle A (extension A B C D) E\n\nA--B / blue\nA--B / dashed\nA--B / dashed blue\nA--B--C--cycle / lightgray / blue\nA--B--C--cycle / 0.2 lightgray / dashed blue\nA--B--C--cycle / 0.2 lightgray /";
const upstreamOutput = "pair A = dir(110); // via ~triangle\npair B = dir(210); // via ~triangle\npair C = dir(330); // via ~triangle\n\npair P = (1 , 2);\npair P = foot(A, B, C);\npair P = foot(A, B, C);\npair P = dir(180);\n\n//  comment\npair P = dir(1, 2); //  comment\n\npair P_1 = foot(A, B, C);\npair P_2 = foot(A, B, C);\npair P_3 = foot(A, B, C);\npair P_4 = foot(A, B, C);\npair P_5 = foot(A, B, C);\n\npair P_6 = (1 , 2);\npair P_7 = (1 , 2);\npair P_8 = (1 , 2);\npair P_9 = (1 , 2);\n\npair P = midpoint(A--B);\npair P = midpoint(foot(A, B, C)--B);\npair P = midpoint(B--foot(A, B, C));\npair P = midpoint(foot(A, B, C)--foot(B, C, A));\n\npair P = rotate(-30, E)*D;\npair P = rotate(-30, E)*foot(A, B, C);\npair P = shift((0 , 1))*rotate(-30, E)*foot(A, B, C);\npair P = rotate(-30, E)*extension(A, foot(A, B, C), C, E);\n\ndraw(A--B--C--cycle);\ndraw(foot(A, B, C)--D);\ndraw(D--foot(A, B, C));\ndraw(foot(A, B, C)*-(-)*foot(B, C, A));\ndraw(circumcircle(A, B, C));\ndraw(circumcircle(A, extension(A, B, C, D), E));\n\ndraw(A--B, blue);\ndraw(A--B, dashed);\ndraw(A--B, dashed+blue);\nfilldraw(A--B--C--cycle, lightgray, blue);\nfilldraw(A--B--C--cycle, opacity(0.2)+lightgray, dashed+blue);\nfilldraw(A--B--C--cycle, opacity(0.2)+lightgray, defaultpen);\n\ndot(\"$A$\", A, dir(A));\ndot(\"$B$\", B, dir(B));\ndot(\"$C$\", C, dir(C));\ndot(\"$P$\", P, dir(P));\ndot(\"$P$\", P, dir(P));\ndot(\"$P$\", P, dir(P));\ndot(\"$P$\", P, dir(P));\nlabel(\"$P_1$\", P_1, dir(P_1));\ndot(\"$P_3$\", P_3, dir(P_3));\ndot(P_4);\nlabel(\"$P_5$\", P_5, dir(P_5));\ndot(\"$P_6$\", P_6, plain.S);\ndot(\"$P_7$\", P_7, plain.NE);\ndot(\"$P_8$\", P_8, 4*plain.E+2*plain.N);\ndot(\"$P_9$\", P_9, 1*plain.N+1*plain.SE+1*plain.N);\n\n/* --------------------------------+\n| TSQX: by Evan Chen and CJ Quines |\n| https://github.com/vEnhance/tsqx |\n+----------------------------------+\n~triangle A B C\n\nP = (1, 2)\nP = foot A B C\nP = foot(A, B, C)\nP = dir(180)\n\n# comment\nP := dir(1, 2) # comment\n\nP_1 ;= foot A B C\nP_2 := foot A B C\nP_3 dl= foot A B C\nP_4 d= foot A B C\nP_5 l= foot A B C\n\nP_6 S = (1, 2)\nP_7 NE = (1, 2)\nP_8 4E2N = (1, 2)\nP_9 1N1SE1N = (1, 2)\n\nP := midpoint A--B\nP := midpoint (foot A B C)--B\nP := midpoint B--(foot A B C)\nP := midpoint (foot A B C)--(foot B C A)\n\nP := (rotate -30 E)(D)\nP := (rotate -30 E)(foot A B C)\nP := (shift (0, 1))(rotate -30 E)(foot A B C)\nP := (rotate -30 E)(extension A (foot A B C) C E)\n\nA--B--C--cycle\n(foot A B C)--D\nD--(foot A B C)\n(foot A B C)--(foot B C A)\ncircumcircle A B C\ncircumcircle A (extension A B C D) E\n\nA--B / blue\nA--B / dashed\nA--B / dashed blue\nA--B--C--cycle / lightgray / blue\nA--B--C--cycle / 0.2 lightgray / dashed blue\nA--B--C--cycle / 0.2 lightgray /\n*/";

test('matches the original upstream fixture byte-for-byte', () => {
  assert.equal(transpileTsqx(upstreamInput, { v2: false }), upstreamOutput + '\n');
});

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
  assert.deepEqual(parseTranspilerArgs(['-pbts=5cm']), { v2: true, preamble: true, softLabel: true, terse: true, size: '5cm' });
  assert.deepEqual(parseTranspilerArgs(['-s6cm', '--si', '5cm', '--']), { v2: true, size: '5cm' });
  assert.deepEqual(parseTranspilerArgs(['--size', '']), { v2: true, size: '' });
  assert.equal(hasExplicitTsqxSizeArg(['-ps5cm']), true);
  assert.equal(hasExplicitTsqxSizeArg(['--si=5cm']), true);
  assert.equal(hasExplicitTsqxSizeArg(['-p', '--', '-s', '5cm']), false);
  assert.equal(hasExplicitTsqxSizeArg(['-p', '--']), false);
  assert.throws(() => parseTranspilerArgs(['-ps', '-t']), /Missing TSQX size argument/);
  assert.throws(() => parseTranspilerArgs(['--s', '5cm']), /Unsupported/);
  assert.throws(() => parseTranspilerArgs(['--', 'figure.tsqx']), /Unsupported/);
});

test('handles ~regular generation and line-numbered syntax errors', () => {
  const regular = transpileTsqx('~regular A B C D E\n', { terse: true, v2: false });
  assert.match(regular, /^pair A = dir\(90\.0\); \/\/ via ~regular$/m);
  assert.match(regular, /^pair E = dir\(18\.0\); \/\/ via ~regular$/m);
  assert.throws(() => transpileTsqx('\n~unknown A B', { v2: false }),
    (error: unknown) => error instanceof TranspileSyntaxError && error.line === 2 && /not recognized/.test(error.message));
  assert.throws(() => transpileTsqx('A = (0,0)\nB =\n', { v2: false }),
    (error: unknown) => error instanceof TranspileSyntaxError && error.line === 2 && /Missing expression/.test(error.message));
  assert.throws(() => transpileTsqx('A = (0,0)\nB bad = (1,1)\n', { v2: false }),
    (error: unknown) => error instanceof TranspileSyntaxError && error.line === 2 && /point name/.test(error.message));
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

test('differential tests against pinned Python reference', {skip: !process.env.TSQX_REFERENCE_PYTHON}, () => {
  const samples = [upstreamInput, '', '# comment\n', '~regular A B C D E\n', "~triangle A B C # vertices\nA' 2R30 = (1, 2)\nP& .= midpoint A--B\n!draw(A--B);\n", ...FIGURE_TEMPLATES.map(t => t.content)];
  for (const sample of samples) {
    for (const args of [[], ['-p'], ['-p', '-s', '5cm', '-b', '-t'], ['-pbts=5cm'], ['--pr', '--so', '--t', '--si=5cm', '--']]) {
      const reference = spawnSync(process.env.TSQX_REFERENCE_PYTHON!, ['-m', 'tsqx', ...args], {input: sample, encoding: 'utf8', timeout: 10000});
      assert.equal(reference.status, 0, reference.stderr || String(reference.error));
      assert.equal(transpileTsqx(sample, parseTranspilerArgs(['--v1', ...args])), reference.stdout.replace(/\r\n/g, '\n'), JSON.stringify({sample, args}));
    }
  }
});
