import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ArtifactCache,
  canonicalizeAsyForCache,
  computeArtifactCacheKey,
} from '../artifactCache';

test('canonicalizeAsyForCache ignores comments and blank lines while preserving string literals', () => {
  const a = [
    'size(8cm);',
    '// trailing comment',
    'pair A = dir(110); // via ~triangle',
    'dot("$A$", A, dir(A));',
    'label("http://example.com /* keep */", (0,0));',
    '/* block banner\n   source echo\n*/',
  ].join('\n');
  const b = [
    '',
    '  size(8cm);  ',
    'pair A = dir(110); // edited comment',
    '',
    'dot("$A$", A, dir(A));',
    'label("http://example.com /* keep */", (0,0));',
  ].join('\n');

  assert.equal(canonicalizeAsyForCache(a), canonicalizeAsyForCache(b));
  assert.match(canonicalizeAsyForCache(a), /http:\/\/example\.com \/\* keep \*\//);

  const keyA = computeArtifactCacheKey({ asySource: a, theme: 'classic', ldgeoHash: 'abc', standalone: false });
  const keyB = computeArtifactCacheKey({ asySource: b, theme: 'classic', ldgeoHash: 'abc', standalone: false });
  const keyC = computeArtifactCacheKey({ asySource: b, theme: 'print', ldgeoHash: 'abc', standalone: false });
  assert.equal(keyA, keyB);
  assert.notEqual(keyA, keyC);
});

test('canonicalizeAsyForCache preserves escaped quotes before comment markers', () => {
  const first = 'label("a\\"//x", (0, 0));';
  const second = 'label("a\\"//y", (0, 0));';

  assert.equal(canonicalizeAsyForCache(first), first);
  assert.equal(canonicalizeAsyForCache(`${first}\n// edited comment`), first);
  assert.notEqual(
    computeArtifactCacheKey({ asySource: first, theme: 'none', ldgeoHash: 'none', standalone: false }),
    computeArtifactCacheKey({ asySource: second, theme: 'none', ldgeoHash: 'none', standalone: false })
  );
});

test('ArtifactCache stores, materializes, reads SVGs, and evicts oldest entries under size cap', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-cache-test-'));
  try {
    const cacheDir = path.join(dir, 'cache');
    const cache = new ArtifactCache(cacheDir, 250);

    const srcPdf = path.join(dir, 'src.pdf');
    const outPdf = path.join(dir, 'out.pdf');
    await fs.promises.writeFile(srcPdf, '%PDF-1.4\n' + 'x'.repeat(120));

    await cache.putPdf('key1', srcPdf);
    assert.equal(await cache.hasPdf('key1'), true);
    assert.equal(await cache.materializePdf('key1', outPdf), true);
    assert.equal(await fs.promises.readFile(outPdf, 'utf8'), await fs.promises.readFile(srcPdf, 'utf8'));

    await cache.putSvg('key1', '<svg><circle r="1"/></svg>');
    assert.equal(await cache.readSvg('key1'), '<svg><circle r="1"/></svg>');

    // Force an older mtime on key1, then add key2/key3 to trigger LRU eviction
    const oldTime = new Date(Date.now() - 60_000);
    await fs.promises.utimes(cache.getPdfPath('key1'), oldTime, oldTime);
    await fs.promises.utimes(cache.getSvgPath('key1'), oldTime, oldTime);

    await cache.putPdf('key2', srcPdf);
    await cache.putPdf('key3', srcPdf);
    await cache.evictIfNeeded();

    assert.equal(await cache.hasPdf('key1'), false);
    assert.equal(await cache.hasPdf('key3'), true);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
