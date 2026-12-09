import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  evaluateTsqxNative,
  renderNativePdf,
  renderNativeSvg,
} from '../nativeEngine';
import { TexGlyphCache } from '../texGlyphCache';
import { compileTsqx } from '../compiler';
import { ArtifactCache } from '../artifactCache';
import { FIGURE_TEMPLATES } from '../figureTemplates';
import { DEFAULT_LDGEO_PATH, resolveEffectiveTheme, TSQX_THEME_PRESETS, usesLdgeoFeatures } from '../themes';
import { transpileTsqx } from '../transpiler';

const hasAsy = spawnSync('asy', ['--version'], { stdio: 'ignore' }).status === 0;
const hasPdfinfo = spawnSync('pdfinfo', ['-v'], { stdio: 'ignore' }).status === 0;
const hasPdftocairo = spawnSync('pdftocairo', ['-v'], { stdio: 'ignore' }).status === 0;
const hasPdflatex = spawnSync('pdflatex', ['--version'], { stdio: 'ignore' }).status === 0;

test('native engine evaluates all 6 built-in templates across all valid theme presets and emits valid SVG + PDF', () => {
  for (const tpl of FIGURE_TEMPLATES) {
    const needsLdgeo = usesLdgeoFeatures(tpl.content);
    for (const theme of TSQX_THEME_PRESETS) {
      if (theme === 'none' && needsLdgeo) {
        continue;
      }
      const evaluated = evaluateTsqxNative(tpl.content, { theme, extraArgs: ['-p'] });
      assert.equal(evaluated.supported, true, `${tpl.filename} (${theme}): ${evaluated.reason}`);
      assert.equal(evaluated.assertions.length, 0, `${tpl.filename} (${theme}) unexpected assertion failure`);
      assert.ok(evaluated.scene);
      const { svg } = renderNativeSvg(evaluated.scene);
      assert.match(svg, /^<svg\b/);
      assert.match(svg, /<\/svg>$/);
      assert.ok(svg.includes('data-tsqx-line='));
      const pdf = renderNativePdf(evaluated.scene);
      assert.ok(pdf.toString('utf8').startsWith('%PDF-1.4\n'));
      assert.ok(pdf.toString('utf8').trimEnd().endsWith('%%EOF'));
    }
  }
});

test('preserves literal TeX commands in point and explicit labels', () => {
  const result = evaluateTsqxNative(
    ['A_asterisk = (1,0)', String.raw`!label("$\alpha$", (0,0));`].join('\n'),
    { theme: 'none' }
  );
  assert.ok(result.supported && result.scene);
  assert.deepEqual(new Set(result.scene.labels.map(label => label.tex)), new Set([String.raw`$A^{\ast}$`, String.raw`$\alpha$`]));
});

test('falls back for smooth paths before evaluating dependent geometry', () => {
  const points = '~triangle A B C\n';
  for (const expression of ['A..B..C', 'A--B..C', 'M = midpoint A..B..C']) {
    const result = evaluateTsqxNative(points + expression, { theme: 'none' });
    assert.equal(result.supported, false);
    assert.match(result.reason ?? '', /Smooth paths require Asymptote/);
  }
  assert.equal(evaluateTsqxNative(points + 'A--B--C', { theme: 'none' }).supported, true);
});

test('compiles local Asymptote includes without reusing cached PDFs', {
  skip: !hasAsy || spawnSync('pdftotext', ['-v'], { stdio: 'ignore' }).status !== 0,
}, async () => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-local-include-'));
  const artifactCache = new ArtifactCache(path.join(root, 'cache'));
  try {
    for (const [folder, marker] of [['one', 'First'], ['two', 'Second'], ['one', 'Changed']]) {
      const dir = path.join(root, folder);
      await fs.promises.mkdir(dir, { recursive: true });
      const input = path.join(dir, 'figure.tsqx');
      await fs.promises.writeFile(input, '!include "shape.asy";\n');
      await fs.promises.writeFile(path.join(dir, 'shape.asy'), `label("${marker}");\n`);
      const result = await compileTsqx(input, {
        timeout: 30,
        tsqxPath: 'tsqx',
        transpilerBackend: 'typescript',
        asyPath: 'asy',
        extraArgs: ['-p'],
        theme: 'none',
        artifactCache,
      });
      assert.ok(result.success, result.errors.join('\n'));
      assert.equal(result.cacheKey, undefined);
      const pdfText = spawnSync('pdftotext', [result.pdfPath, '-'], { encoding: 'utf8' });
      assert.equal(pdfText.status, 0, pdfText.stderr);
      assert.equal(pdfText.stdout.trim(), marker);
    }
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});

test('differential coordinate parity vs real Asymptote 2.87 (< 1e-9 max error across all 6 templates)', { skip: !hasAsy }, async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-native-parity-'));
  try {
    for (let idx = 0; idx < FIGURE_TEMPLATES.length; idx += 1) {
      const tpl = FIGURE_TEMPLATES[idx];
      const theme = resolveEffectiveTheme('auto', tpl.content, path.join(dir, tpl.filename));
      const evaluated = evaluateTsqxNative(tpl.content, { theme, extraArgs: ['-p'] });
      assert.equal(evaluated.supported, true, `${tpl.filename}: ${evaluated.reason}`);
      assert.ok(evaluated.scene);

      const pointNames = Object.keys(evaluated.scene.points);
      assert.ok(pointNames.length > 0);

      const asyBody = transpileTsqx(tpl.content, { preamble: true, terse: true });
      const dumpLines = pointNames.map(
        name => `write("PT ${name} " + format("%.15g", ${name}.x) + " " + format("%.15g", ${name}.y));`
      );
      const probePath = path.join(dir, `probe_${idx}.asy`);
      await fs.promises.writeFile(probePath, `${asyBody}\n${dumpLines.join('\n')}\n`, 'utf8');

      const args = theme !== 'none' ? ['-autoimport', 'ldgeo', '-u', theme, '-noV', probePath] : ['-noV', probePath];
      const env = { ...process.env, ASYMPTOTE_DIR: path.dirname(DEFAULT_LDGEO_PATH) };
      const res = spawnSync('asy', args, { cwd: dir, env, encoding: 'utf8', timeout: 30_000 });
      assert.equal(res.status, 0, `${tpl.filename} asy probe failed: ${res.stderr}`);

      let maxErr = 0;
      for (const line of res.stdout.split(/\r?\n/)) {
        const m = /^PT\s+(\S+)\s+(\S+)\s+(\S+)$/.exec(line.trim());
        if (!m) {
          continue;
        }
        const [, name, sx, sy] = m;
        const nativePt = evaluated.scene.points[name];
        assert.ok(nativePt, `Missing native point ${name}`);
        maxErr = Math.max(maxErr, Math.abs(nativePt.x - Number(sx)), Math.abs(nativePt.y - Number(sy)));
      }
      assert.ok(maxErr < 1e-9, `${tpl.filename}: max coordinate delta ${maxErr} exceeded 1e-9`);
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('detects failing geometric invariant assertions live with exact source lines', () => {
  const badSource = [
    'A = (0, 0)',
    'B = (2, 0)',
    'C = (1, 1)',
    'D = (3, 2)',
    '!check_perp(A, B, A, C, "AB not perp AC");',
    '!check_collinear(A, B, C, "ABC not collinear");',
    '!check_equal_dist(A, B, A, C, "AB != AC");',
    'A--B--C--cycle / given',
  ].join('\n');

  const result = evaluateTsqxNative(badSource, { theme: 'classic', extraArgs: ['-p'] });
  assert.equal(result.supported, true);
  assert.equal(result.assertions.length, 3);
  assert.deepEqual(result.assertions.map(a => a.line), [5, 6, 7]);
  assert.match(result.assertions[0].message, /check_perp failed/);
  assert.match(result.assertions[1].message, /check_collinear failed/);
  assert.match(result.assertions[2].message, /check_equal_dist failed/);
});

test('soundness guard rejects arbitrary raw Asymptote escape hatches for lossless Tier 2 fallback', () => {
  const customAsy = [
    '~triangle A B C',
    '!for (int i = 0; i < 3; ++i) draw((i, 0)--(i, 1));',
    'A--B--C--cycle / blue',
  ].join('\n');
  const result = evaluateTsqxNative(customAsy, { theme: 'none', extraArgs: ['-p'] });
  assert.equal(result.supported, false);
  assert.ok(result.reason);
});

test('compileTsqx with pdfEngine: fast emits valid PDF 1.4 in-process without invoking Asymptote', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-fast-pdf-'));
  try {
    const srcPath = path.join(dir, 'symmedian.tsqx');
    await fs.promises.writeFile(srcPath, FIGURE_TEMPLATES[5].content, 'utf8');
    const result = await compileTsqx(srcPath, {
      timeout: 10,
      tsqxPath: 'nonexistent-tsqx',
      transpilerBackend: 'auto',
      asyPath: 'nonexistent-asy',
      extraArgs: ['-p'],
      pdfEngine: 'fast',
    });
    assert.equal(result.success, true);
    assert.equal(result.engine, 'native');
    const stat = await fs.promises.stat(result.pdfPath);
    assert.ok(stat.size > 500);
    if (hasPdfinfo) {
      const info = spawnSync('pdfinfo', [result.pdfPath], { encoding: 'utf8' });
      assert.equal(info.status, 0, info.stderr);
    }
    if (hasPdftocairo) {
      const pngCheck = spawnSync('pdftocairo', ['-png', '-singlefile', result.pdfPath, path.join(dir, 'check')], { encoding: 'utf8' });
      assert.equal(pngCheck.status, 0, pngCheck.stderr);
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('TexGlyphCache extracts, namespaces, and persists Computer Modern TeX outlines', { skip: !hasPdflatex || !hasPdftocairo }, async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-glyph-cache-'));
  try {
    const cache1 = new TexGlyphCache(dir);
    let updated = false;
    cache1.prefetch(['$A$', '$B$', '$P_1$'], 9.5, {}, () => { updated = true; });
    await cache1.flush();
    assert.equal(updated, true);
    const glyphA = cache1.get('$A$', 9.5);
    const glyphB = cache1.get('$B$', 9.5);
    assert.ok(glyphA && glyphA.body.length > 10);
    assert.ok(glyphB && glyphB.body.length > 10);
    // Namespace prefixes must be distinct so multiple glyphs in one SVG never collide.
    assert.notEqual(glyphA.defs, glyphB.defs);

    // Reload from disk in a fresh cache instance.
    const cache2 = new TexGlyphCache(dir);
    assert.ok(cache2.get('$P_1$', 9.5));

    const evaluated = evaluateTsqxNative(FIGURE_TEMPLATES[0].content, { theme: 'classic', extraArgs: ['-p'] });
    assert.ok(evaluated.scene);
    const { svg, missingLabels } = renderNativeSvg(evaluated.scene, cache2);
    assert.ok(svg.includes('<defs>'));
    assert.ok(!missingLabels.includes('$A$'));
    assert.ok(!missingLabels.includes('$B$'));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
