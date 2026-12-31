import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { FIGURE_TEMPLATES } from '../figureTemplates';
import { renderInstantPreview } from '../livePreviewEngine';
import { DEFAULT_LDGEO_PATH, inlineLdgeoIntoAsy, TsqxThemePreset } from '../themes';
import { transpileTsqx } from '../transpiler';

function assertValidSvg(svg: string | undefined): string {
  assert.ok(svg, 'Expected non-empty SVG output');
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'), 'Missing SVG root tag');
  assert.ok(svg.endsWith('</svg>'), 'Missing closing SVG tag');
  assert.match(svg, /viewBox="0 0 [\d.]+ [\d.]+"/);
  return svg;
}

test('all built-in FIGURE_TEMPLATES render instantaneously with valid SVG', () => {
  for (const tpl of FIGURE_TEMPLATES) {
    const res = renderInstantPreview(tpl.content);
    assert.equal(res.supported, true, `${tpl.label} should be supported (got: ${res.reason})`);
    assertValidSvg(res.svg);
    assert.ok(Object.keys(res.points).length >= 3, `${tpl.label} should record pair points`);
  }
});

test('defers smooth paths and their derived geometry to Asymptote', () => {
  const points = '~triangle A B C\n';
  for (const expression of ['A..B..C', 'A--B..C', 'M = midpoint A..B..C']) {
    const result = renderInstantPreview(points + expression);
    assert.equal(result.supported, false);
    assert.match(result.reason ?? '', /Smooth paths require Asymptote/);
    assert.equal(result.svg, undefined);
  }
  assert.equal(renderInstantPreview(points + 'A--B--C').supported, true);
});

test('nine-point, radical axis, tangents, harmonic, and angle/tick marks resolve accurately', () => {
  const ninePointSource = [
    '~triangle A B C',
    'H = orthocenter A B C',
    'M_a = midpoint B--C',
    'M_b = midpoint C--A',
    'M_c = midpoint A--B',
    'D = foot A B C',
    'E = foot B C A',
    'F = foot C A B',
    'K_a = midpoint A--H',
    'N = circumcenter M_a M_b M_c',
    'w_9 := circumcircle M_a M_b M_c',
    'A--B--C--cycle / fill1 / given',
    'w_9 / fill2 / key',
    'rightanglemark A D C / mark',
    'anglemark B A C / mark',
    'pathtick B M_a 1 / mark',
    'pathtick M_a C 1 / mark',
    '!check_cyclic(M_a, M_b, M_c, D, "D on nine-point circle");',
    '!check_cyclic(M_a, M_b, M_c, E, "E on nine-point circle");',
    '!check_cyclic(M_a, M_b, M_c, K_a, "K_a on nine-point circle");',
    '!check_equal_dist(N, M_a, N, D, "NM_a = ND");',
  ].join('\n');

  const res9 = renderInstantPreview(ninePointSource);
  assert.equal(res9.supported, true, res9.reason);
  assert.equal(res9.theme, 'okabe-ito');
  assert.equal(res9.checks.length, 4);
  assert.ok(res9.checks.every((c) => c.passed), `Unexpected failing checks: ${JSON.stringify(res9.checks)}`);
  assertValidSvg(res9.svg);
  assert.match(res9.svg!, /<path d="M [\d.]+ [\d.]+ A /);

  const radicalHarmonicSource = [
    'O_1 = (-0.95, -0.35)',
    'O_2 = (0.95, -0.42)',
    'O_3 = (0.05, 1.15)',
    'w1 := CR O_1 1.05',
    'w2 := CR O_2 1.15',
    'w3 := CR O_3 0.92',
    'r12 := radicalAxis O_1 1.05 O_2 1.15 1.75',
    'r23 := radicalAxis O_2 1.15 O_3 0.92 1.75',
    'R = IP r12 r23',
    'P = (2.35, 0)',
    'O = (0, 0)',
    'A = tangentPtR P O 1 1',
    'B = tangentPtR P O 1 2',
    'C = dir 155',
    'D = otherPt unitcircle C P',
    'Q = extension A B C D',
    'T = extension A (perpPt A O A) B (perpPt B O B)',
    'B_bis = bisectorPt A O B',
    'B_ext = extBisectorPt A O B',
    '!pair rot = rotate(90, O) * P;',
    '!pair sh = shift((1, 2)) * scale(0.5) * P;',
    'w1 / fill1 / circ',
    'r12 / key',
    'Line A B / aux',
    '!check_perp(O_1, O_2, point(r12, 0), point(r12, 1), "r12 perp O1O2");',
    '!check_perp(O, A, A, P, "OA perp AP");',
    '!check_collinear(P, D, C, "P-D-C collinear");',
    '!check_on_circle(D, O, (1, 0), "D on unitcircle");',
    '!check_parallel(O, rot, (0, 0), (0, 1), "rot perp axis");',
  ].join('\n');

  const resRH = renderInstantPreview(radicalHarmonicSource);
  assert.equal(resRH.supported, true, resRH.reason);
  assert.equal(resRH.checks.length, 5);
  assert.ok(resRH.checks.every((c) => c.passed), JSON.stringify(resRH.checks));
  assert.ok(Math.abs(Math.hypot(resRH.points.D.x, resRH.points.D.y) - 1) < 1e-12);
  assert.ok(Math.abs(resRH.points.rot.x) < 1e-12 && Math.abs(resRH.points.rot.y - 2.35) < 1e-12);
  assertValidSvg(resRH.svg);
});

test('all ldgeo themes and auto-theme selection apply expected palettes', () => {
  const themedSource = '~triangle A B C\nH = orthocenter A B C\nA--B--C--cycle / fill1 / given\nA--H / key\n';
  const expectedKeyColors: Record<Exclude<TsqxThemePreset, 'none'>, string> = {
    latte: '#D20F39',
    'tol-muted': '#882255',
    'okabe-ito': '#D55E00',
    'okabe-ito-v1': '#D55E00',
    matlab: '#D95319',
    evan: '#FF0000',
    classic: '#C81E3A',
    print: '#000000',
    flexoki: '#AF3029',
    colormath: '#973F05',
    slides: '#A34315',
  };

  for (const [theme, hex] of Object.entries(expectedKeyColors) as Array<[Exclude<TsqxThemePreset, 'none'>, string]>) {
    const res = renderInstantPreview(themedSource, { theme });
    assert.equal(res.supported, true, res.reason);
    assert.equal(res.theme, theme);
    const svg = assertValidSvg(res.svg);
    assert.ok(svg.includes(`stroke="${hex}"`), `Theme ${theme} should use stroke ${hex}`);
    if (theme === 'slides') {
      assert.ok(svg.includes('stroke-width="1.78"'), 'Slides theme should render bold 1.55 * 1.15 stroke');
    }
  }

  // Auto detection picks 'okabe-ito' for semantic tokens and 'none' for vanilla source
  assert.equal(renderInstantPreview(themedSource).theme, 'okabe-ito');
  assert.equal(renderInstantPreview('~triangle A B C\nA--B--C--cycle / blue\n').theme, 'none');
});

test('SVG XML-escapes unsafe label text cleanly and handles softLabel (-b)', () => {
  const source = [
    'A = (0, 0)',
    'B = (2, 0)',
    'A--B',
    '!dot("$A < B & C\'$", A, N);',
    '!label("$I_a^\\\\ast$", B, E);',
  ].join('\n');
  const res = renderInstantPreview(source, { theme: 'classic', softLabel: true });
  assert.equal(res.supported, true, res.reason);
  const svg = assertValidSvg(res.svg);
  assert.ok(svg.includes('&lt;'), 'Expected XML-escaped <');
  assert.ok(svg.includes('&amp;'), 'Expected XML-escaped &');
  assert.ok(svg.includes('&#39;'), "Expected XML-escaped '");
  assert.ok(!svg.includes('$A < B'), 'Raw unescaped label characters must not appear');
});

test('check_* invariants catch intentional geometric violations', () => {
  const brokenSource = [
    'A = (0, 0)',
    'B = (2, 0)',
    'C = (0, 1)',
    'D = (2, 2)',
    'E = (1, 0.5)',
    '!check_perp(A, B, A, D, "AB perp AD");',
    '!check_parallel(A, B, A, C, "AB || AC");',
    '!check_collinear(A, B, C, "A-B-C collinear");',
    '!check_on_circle(D, A, B, "D on circle(A,B)");',
    '!check_cyclic(A, B, C, D, "ABCD cyclic");',
    '!check_equal_dist(A, B, A, C, "AB = AC");',
    '!assert(0, "explicit assertion failure");',
    'A--B--C--D--E',
  ].join('\n');

  const res = renderInstantPreview(brokenSource);
  assert.equal(res.supported, true, res.reason);
  assert.equal(res.checks.length, 7);
  for (const check of res.checks) {
    assert.equal(check.passed, false, `Expected ${check.name} to fail, got passed=true (${check.detail})`);
  }
});

test('imperative loops and syntax errors fall back cleanly with supported=false', () => {
  const loopSource = [
    '~triangle A B C',
    '!real f(real t) { return t * t; }',
    '!for (int i = 0; i < 3; ++i) { dot((i, 0)); }',
  ].join('\n');
  const loopRes = renderInstantPreview(loopSource);
  assert.equal(loopRes.supported, false);
  assert.match(loopRes.reason ?? '', /imperative/i);

  const badSyntaxRes = renderInstantPreview('~unknownmacro A B C\n');
  assert.equal(badSyntaxRes.supported, false);
  assert.ok(badSyntaxRes.reason && badSyntaxRes.reason.length > 0);
});

test('instant preview latency stays well under 10ms budget after warmup', () => {
  const fig = FIGURE_TEMPLATES[FIGURE_TEMPLATES.length - 1].content;
  renderInstantPreview(fig); // warmup
  const samples: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    const res = renderInstantPreview(fig);
    samples.push(performance.now() - t0);
    assert.equal(res.supported, true);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  assert.ok(median < 10, `Expected median < 10ms, got ${median.toFixed(2)}ms`);
});

test('sibling tsqx-guide Olympiad figures render cleanly (when workspace present)', async () => {
  const figDir = path.resolve(__dirname, '../../../tsqx-guide/book/examples/figures');
  if (!fs.existsSync(figDir)) {
    return;
  }

  const declarative = [
    'fig1.tsqx',
    'fig2.tsqx',
    'fig3.tsqx',
    'fig4_ninepoint.tsqx',
    'fig5_radical_axis.tsqx',
    'fig6_tangents_other.tsqx',
    'fig7_harmonic.tsqx',
    'theme_demo.tsqx',
  ];

  const runDiff = process.env.TSQX_DIFF_ASY === '1';
  const tempDir = runDiff ? await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-diff-')) : '';

  try {
    for (const file of declarative) {
      const fullPath = path.join(figDir, file);
      if (!fs.existsSync(fullPath)) { continue; }
      const src = await fs.promises.readFile(fullPath, 'utf8');
      const res = renderInstantPreview(src);
      assert.equal(res.supported, true, `${file} failed: ${res.reason}`);
      assert.ok(res.checks.every((c) => c.passed), `${file} checks failed: ${JSON.stringify(res.checks)}`);
      assertValidSvg(res.svg);

      if (runDiff) {
        const asySource = inlineLdgeoIntoAsy(transpileTsqx(src, { preamble: true, terse: true }), DEFAULT_LDGEO_PATH, 'classic');
        const ptNames = Object.keys(res.points);
        const dump = ptNames.map((k) => `write("PT:${k}=" + format("%.15f", ${k}.x) + "," + format("%.15f", ${k}.y));`).join('\n');
        const asyName = `${path.basename(file, '.tsqx')}.asy`;
        const tmpAsy = path.join(tempDir, asyName);
        await fs.promises.writeFile(tmpAsy, `${asySource}\n${dump}\n`, 'utf8');
        const stdout = execFileSync('asy', ['-noV', asyName], { cwd: tempDir, encoding: 'utf8' });
        const asyPts: Record<string, { x: number; y: number }> = {};
        for (const line of stdout.split(/\r?\n/)) {
          const m = /^PT:([^=]+)=([^,]+),(.+)$/.exec(line.trim());
          if (m) { asyPts[m[1]] = { x: parseFloat(m[2]), y: parseFloat(m[3]) }; }
        }
        // unitcircle in Asymptote is a 4-segment cubic Bezier spline (~2.7e-4 max radial error),
        // whereas TypeScript uses exact Euclidean intersection (|D| = 1 to 1e-16).
        const tol = file === 'fig7_harmonic.tsqx' ? 5e-4 : 1e-11;
        for (const name of ptNames) {
          const tp = res.points[name];
          const ap = asyPts[name];
          assert.ok(ap, `Missing Asymptote point ${name} in ${file}`);
          const err = Math.hypot(tp.x - ap.x, tp.y - ap.y);
          assert.ok(err < tol, `${file} point ${name} diff ${err} >= ${tol}`);
        }
      }
    }

    const fig8Path = path.join(figDir, 'fig8_solver_assert.tsqx');
    if (fs.existsSync(fig8Path)) {
      const fig8 = renderInstantPreview(await fs.promises.readFile(fig8Path, 'utf8'));
      assert.equal(fig8.supported, false);
    }
  } finally {
    if (tempDir) {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  }
});

test('qualified label directions survive points named N and E and keep their scale', () => {
  const { svg } = renderInstantPreview('N S = (0,-1)\nE W = (-1,0)\nA 2E = (0,0)\nB N = (1,1)\n', { theme: 'latte' });
  assert.ok(svg);
  const dots = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)];
  const labels = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"/g)];
  assert.equal(Math.round(Number(labels[2][1]) - Number(dots[2][1])), 22);
  assert.ok(Number(labels[3][2]) < Number(dots[3][2]));
});
