import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  compileBatchWithAsyPool,
  extractWarmJobSpec,
  WarmAsyWorker,
} from '../asyWorkerPool';
import { transpileTsqx } from '../transpiler';
import { FIGURE_TEMPLATES } from '../figureTemplates';
import { DEFAULT_LDGEO_PATH } from '../themes';

const hasAsy = spawnSync('asy', ['--version'], { stdio: 'ignore' }).status === 0;

test('extractWarmJobSpec accepts standard TSQX preamble and rejects custom top-level directives', () => {
  const standard = transpileTsqx('~triangle A B C\nA--B--C--cycle / blue\n', { preamble: true, v2: false });
  const spec = extractWarmJobSpec(standard);
  assert.ok(spec);
  assert.equal(spec.sizeExpr, 'size(8cm);');
  assert.match(spec.body, /pair A = dir\(110\);/);
  assert.ok(spec.bodyStartLine > 10);

  const v2 = transpileTsqx('H = foot A B C', { preamble: true, v2: true });
  const v2Spec = extractWarmJobSpec(v2);
  assert.equal(v2Spec?.bodyStartLine, 7);
  assert.ok(v2Spec?.body.startsWith('pair H = projection(B, C)*A;'));
  assert.equal(extractWarmJobSpec(v2.replace('amsmath', 'custom')), undefined);

  const customImport = transpileTsqx('!import graph;\n~triangle A B C\n', { preamble: true });
  assert.equal(extractWarmJobSpec(customImport), undefined);

  const noPreamble = transpileTsqx('~triangle A B C\n', { preamble: false });
  assert.equal(extractWarmJobSpec(noPreamble), undefined);
});

test('WarmAsyWorker compiles consecutive themed and unthemed figures and recovers cleanly after errors', { skip: !hasAsy }, async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-warm-test-'));
  const worker = new WarmAsyWorker({
    asyPath: 'asy',
    ldgeoPath: DEFAULT_LDGEO_PATH,
    idleTimeoutMs: 5000,
  });
  try {
    for (let i = 0; i < 3; i += 1) {
      const tpl = FIGURE_TEMPLATES[i === 2 ? 4 : i];
      const asySource = transpileTsqx(tpl.content, { preamble: true, v2: i === 1 });
      const asyPath = path.join(dir, `fig_${i}.asy`);
      const pdfPath = path.join(dir, `fig_${i}.pdf`);
      await fs.promises.writeFile(asyPath, asySource, 'utf8');
      const res = await worker.compile({
        asySource,
        asyFilePath: asyPath,
        targetPdfPath: pdfPath,
        theme: i === 2 ? 'classic' : 'none',
        timeoutMs: 30_000,
      });
      assert.equal(res.usedWarmWorker, true);
      const stat = await fs.promises.stat(pdfPath);
      assert.ok(stat.size > 500);
    }

    // Trigger a deliberate error and confirm worker recycles and succeeds on next job.
    const badSource = transpileTsqx('~triangle A B C\n!undefined_symbol_xyz();\n', { preamble: true });
    const badAsy = path.join(dir, 'bad.asy');
    await fs.promises.writeFile(badAsy, badSource, 'utf8');
    await assert.rejects(worker.compile({
      asySource: badSource,
      asyFilePath: badAsy,
      targetPdfPath: path.join(dir, 'bad.pdf'),
      theme: 'none',
      timeoutMs: 15_000,
    }));

    const goodSource = transpileTsqx(FIGURE_TEMPLATES[0].content, { preamble: true });
    const goodAsy = path.join(dir, 'good.asy');
    const goodPdf = path.join(dir, 'good.pdf');
    await fs.promises.writeFile(goodAsy, goodSource, 'utf8');
    const recovered = await worker.compile({
      asySource: goodSource,
      asyFilePath: goodAsy,
      targetPdfPath: goodPdf,
      theme: 'none',
      timeoutMs: 30_000,
    });
    assert.equal(recovered.usedWarmWorker, true);
    assert.ok((await fs.promises.stat(goodPdf)).size > 500);
  } finally {
    worker.dispose();
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('compileBatchWithAsyPool compiles all 6 templates in parallel batches', { skip: !hasAsy }, async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-batch-test-'));
  try {
    const jobs = FIGURE_TEMPLATES.map((tpl, idx) => ({
      id: `tpl_${idx}`,
      asySource: transpileTsqx(tpl.content, { preamble: true }),
      targetPdfPath: path.join(dir, `tpl_${idx}.pdf`),
      theme: (idx >= 4 ? 'classic' : 'none') as 'classic' | 'none',
    }));
    const result = await compileBatchWithAsyPool(jobs, {
      asyPath: 'asy',
      ldgeoPath: DEFAULT_LDGEO_PATH,
      timeoutMs: 30_000,
      maxWorkers: 2,
    });
    assert.equal(result.failedIds.length, 0);
    assert.equal(result.succeededIds.size, FIGURE_TEMPLATES.length);
    for (const job of jobs) {
      assert.ok((await fs.promises.stat(job.targetPdfPath)).size > 500);
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
