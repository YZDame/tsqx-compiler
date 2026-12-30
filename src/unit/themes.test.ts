import { evaluateTsqxNative, renderNativeSvg, renderNativePdf, semanticPens } from '../nativeEngine';
import { renderInstantPreview } from '../livePreviewEngine';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DEFAULT_LDGEO_PATH,
  discoverProjectTheme,
  inlineLdgeoIntoAsy,
  resolveEffectiveTheme,
  resolvePythonPath,
  resolveThemeScriptPath,
  usesLdgeoFeatures,
} from '../themes';

test('bundled ldgeo.asy exists at DEFAULT_LDGEO_PATH', () => {
  assert.ok(fs.existsSync(DEFAULT_LDGEO_PATH), `Expected ${DEFAULT_LDGEO_PATH}`);
});

test('usesLdgeoFeatures detects semantic tokens and ldgeo helpers', () => {
  assert.equal(usesLdgeoFeatures('~triangle A B C\nA--B--C--cycle / 0.1 lightcyan / blue\n'), false);
  assert.equal(usesLdgeoFeatures('~triangle A B C\nA--B--C--cycle / fill1 / given\n'), true);
  assert.equal(usesLdgeoFeatures('K = otherPt w A T\n'), true);
  assert.equal(usesLdgeoFeatures('!check_perp(A, D, B, C, "AD perp BC");\n'), true);
});

test('discoverProjectTheme respects .tsqxrc.json over parent project.yaml', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-theme-'));
  try {
    await fs.promises.writeFile(path.join(dir, 'project.yaml'), 'title: Demo\ntsqx_theme: colormath\n');
    const sub = path.join(dir, 'figures');
    await fs.promises.mkdir(sub);
    const fig = path.join(sub, 'a.tsqx');
    await fs.promises.writeFile(fig, '~triangle A B C\n');

    assert.equal(discoverProjectTheme(fig, dir), 'colormath');
    assert.equal(resolveEffectiveTheme('auto', '~triangle A B C\n', fig, dir), 'colormath');
    assert.equal(resolveEffectiveTheme('print', '~triangle A B C\n', fig, dir), 'print');

    await fs.promises.writeFile(path.join(sub, '.tsqxrc.json'), JSON.stringify({ theme: 'flexoki' }));
    assert.equal(discoverProjectTheme(fig, dir), 'flexoki');
    assert.equal(resolveEffectiveTheme('auto', '~triangle A B C\n', fig, dir), 'flexoki');
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('inlineLdgeoIntoAsy embeds ldgeo.asy and activates the selected theme', () => {
  const asy = 'size(7.5cm);\npair A = dir(110);\n';
  const merged = inlineLdgeoIntoAsy(asy, DEFAULT_LDGEO_PATH, 'slides');
  assert.ok(merged.includes('Begin inlined ldgeo.asy (theme: slides)'));
  assert.ok(merged.includes('applytheme("slides");'));
  assert.ok(!merged.includes('applytheme(_ldgeo_init_theme());'));
});

test('atlas colors and role semantics agree with the bundled ldgeo source', () => {
  const asy = fs.readFileSync(DEFAULT_LDGEO_PATH, 'utf8');
  for (const name of ['maintri', 'incirc', 'related', 'claim']) {
    assert.ok(usesLdgeoFeatures(`A--B / ${name}`));
  }
  for (const theme of ['latte', 'tol-muted', 'okabe-ito', 'matlab', 'colormath'] as const) {
    const block = asy.split(`if (t == "${theme}") {`)[1].split('} else')[0];
    const pens = semanticPens(theme);
    for (const role of ['given', 'aux', 'aux2', 'key', 'accent', 'circ', 'circ2', 'mark', 'fill1', 'fill2', 'fillkey']) {
      const line = block.split('\n').find(row => row.trim().split(/\s/)[0] === role)!;
      assert.ok(line.includes(`rgb("${pens[role].color!.slice(1)}")`), `${theme} ${role}`);
      if (pens[role].width !== undefined) {
        assert.ok(line.includes(`linewidth(${pens[role].width.toFixed(2)})`), `${theme} ${role}`);
      }
      if (role.startsWith('fill')) {
        assert.ok(line.includes(`opacity(${pens[role].opacity!.toFixed(2)})`));
      }
    }
    assert.equal(pens.claim.color, pens.key.color);
    assert.ok(pens.claim.dash);
    assert.notEqual(pens.claim.color, pens.aux.color);
    if (theme === 'okabe-ito') {
      assert.equal(pens.incirc.width, 0.70);
      assert.equal(pens.circ2.width, 0.52);
      assert.equal(pens.mark.width, 0.55);
      assert.equal(pens.mark.color, '#555555');
    } else {
      assert.equal(pens.incirc, pens.circ2);
    }
    const svg = renderInstantPreview('~triangle A B C\nA--B / claim\nB--C / aux\n', { theme }).svg!;
    assert.ok(svg.includes(`stroke="${pens.key.color}"`));
    assert.ok(svg.includes('stroke-dasharray'));
  }
  const evan = semanticPens('evan');
  assert.equal(evan.maintri.width, 1.3);
  assert.equal(evan.incirc.color, '#FF0000');
  assert.equal(evan.incirc.dash, undefined);
  assert.notDeepEqual(evan.claim.dash, evan.aux.dash);
});

test('Evan related matches Asymptote brown in native and live rendering', () => {
  const source = '~triangle A B C\nA--B / brown\nB--C / related\n';
  const result = evaluateTsqxNative(source, { theme: 'evan' });
  assert.ok(result.supported && result.scene);
  assert.deepEqual(result.scene.shapes.map(shape => shape.stroke?.color), ['#800000', '#800000']);
  const svg = renderInstantPreview(source, { theme: 'evan' }).svg!;
  assert.equal(svg.match(/stroke="#800000"/g)?.length, 2);
});

test('scaled labels stay inside live and native SVG bounds on all four sides', () => {
  for (const source of [
    'A = (0,0)\nB 3E = (100,0)\nA--B\n',
    'A 5W = (0,0)\nLong 4E = (100,0)\nA--Long\n',
    'A 5S = (0,0)\nB 5N = (0,100)\nA--B\n',
  ]) {
    const result = evaluateTsqxNative(source, { theme: 'evan' });
    assert.ok(result.supported && result.scene);
    for (const svg of [renderInstantPreview(source).svg!, renderNativeSvg(result.scene).svg]) {
      const [, width, height] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)!;
      const labels = [...svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)"/g)];
      assert.equal(labels.length, 2);
      for (const [, x, y] of labels) {
        const gap = source.includes('Long') && Number(x) > Number(width) / 2 ? 16 : 5;
        assert.ok(Number(x) >= gap && Number(x) + gap <= Number(width));
        assert.ok(Number(y) >= 10 && Number(y) + 4 <= Number(height));
      }
    }
  }
});

test('auto distinguishes pinned and new files even in a cached directory', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-pins-'));
  try {
    await fs.promises.writeFile(path.join(dir, '.tsqxrc.json'), '{"fileThemes":{"old.tsqx":"classic"}}');
    const src = '~triangle A B C\nA--B / key\n';
    const old = path.join(dir, 'old.tsqx');
    const fresh = path.join(dir, 'new.tsqx');
    assert.equal(resolveEffectiveTheme('auto', src, old, dir, true), 'classic');
    const theme = resolveEffectiveTheme('auto', src, fresh, dir, true);
    assert.equal(theme, 'okabe-ito');
    assert.equal(resolveEffectiveTheme('none', src, fresh, dir), 'none');
    assert.equal(resolveEffectiveTheme('print', src, old, dir), 'print');
    assert.equal(resolveEffectiveTheme('auto', 'A--B / blue # / key', fresh, dir), 'none');
    const native = evaluateTsqxNative(src, { theme });
    assert.equal(native.scene?.shapes[0].stroke?.color, '#D55E00');
    assert.ok(renderInstantPreview(src).svg?.includes('#D55E00'));
    assert.ok(fs.readFileSync(DEFAULT_LDGEO_PATH, 'utf8').includes('if (raw == "") return "okabe-ito";'));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('Okabe–Ito distinguishes known circles, auxiliary circles and all three marks across renderers', () => {
  const source = [
    '~triangle A B C', 'D = foot A B C', 'circumcircle A B C / circ', 'incircle A B C / incirc',
    'circumcircle A B D / circ2', 'rightanglemark A D C / mark', 'anglemark B A C / mark',
    'pathtick A B 1 / mark', 'B--C / red',
  ].join('\n');
  for (const theme of ['okabe-ito', 'okabe-ito-v1'] as const) {
    const original = theme === 'okabe-ito-v1';
    const result = evaluateTsqxNative(source, { theme });
    assert.ok(result.supported && result.scene);
    const marks = original ? 0.50 : 0.55;
    const widths = [0.70, 0.70, original ? 0.70 : 0.52, marks, marks, marks, 0.75];
    const svg = renderNativeSvg(result.scene).svg;
    const live = renderInstantPreview(source, { theme }).svg!;
    const pdf = renderNativePdf(result.scene).toString('latin1');
    const strokes = (xml: string) => [...xml.matchAll(/stroke-width="([\d.]+)"/g)].slice(0, 7).map(m => Number(m[1]));
    assert.deepEqual(strokes(svg), widths);
    assert.deepEqual(strokes(live), widths.map(w => Number((w * 1.15).toFixed(2))));
    assert.deepEqual([...pdf.matchAll(/([\d.]+) w /g)].slice(0, 7).map(m => Number(m[1])), widths);
    for (const xml of [svg, live]) {
      assert.equal(xml.split(original ? 'stroke="#808080"' : 'stroke="#555555"').length - 1, 3);
      assert.match(xml, /stroke="#FF0000"/i);
    }
  }
});

test('resolveThemeScriptPath handles explicit variables, env var, and ancestor auto-discovery', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-script-'));
  const prevEnv = process.env.TSQX_THEME_SCRIPT;
  const prevPy = process.env.TSQX_PYTHON;
  try {
    const scriptPath = path.join(dir, 'book', 'scripts', 'tsqx_theme.py');
    await fs.promises.mkdir(path.dirname(scriptPath), { recursive: true });
    await fs.promises.writeFile(scriptPath, '#!/usr/bin/env python3\n', 'utf8');
    const fig = path.join(dir, 'book', 'examples', 'figures', 'a.tsqx');
    await fs.promises.mkdir(path.dirname(fig), { recursive: true });
    await fs.promises.writeFile(fig, '~triangle A B C\n', 'utf8');

    delete process.env.TSQX_THEME_SCRIPT;
    assert.equal(resolveThemeScriptPath('', fig, dir), scriptPath);
    assert.equal(resolveThemeScriptPath('${workspaceFolder}/book/scripts/tsqx_theme.py', fig, dir), scriptPath);

    const custom = path.join(dir, 'custom.py');
    process.env.TSQX_THEME_SCRIPT = custom;
    assert.equal(resolveThemeScriptPath('', fig, dir), custom);

    delete process.env.TSQX_PYTHON;
    assert.ok(resolvePythonPath('').startsWith('python'));
    process.env.TSQX_PYTHON = '/opt/custom-python';
    assert.equal(resolvePythonPath(''), '/opt/custom-python');
    assert.equal(resolvePythonPath('/usr/bin/python3.12'), '/usr/bin/python3.12');

    // Idempotent inlineLdgeoIntoAsy replacement and strip on none
    const raw = 'import geometry;\nsize(8cm);\nsettings.outformat="pdf";\npair A = (0,0);\n';
    const first = inlineLdgeoIntoAsy(raw, DEFAULT_LDGEO_PATH, 'okabe-ito');
    const second = inlineLdgeoIntoAsy(first, DEFAULT_LDGEO_PATH, 'latte');
    assert.equal(second.split('// --- Begin inlined ldgeo.asy').length - 1, 1);
    assert.ok(second.includes('applytheme("latte");'));
    assert.equal(inlineLdgeoIntoAsy(second, DEFAULT_LDGEO_PATH, 'none'), raw);
  } finally {
    if (prevEnv === undefined) { delete process.env.TSQX_THEME_SCRIPT; } else { process.env.TSQX_THEME_SCRIPT = prevEnv; }
    if (prevPy === undefined) { delete process.env.TSQX_PYTHON; } else { process.env.TSQX_PYTHON = prevPy; }
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
