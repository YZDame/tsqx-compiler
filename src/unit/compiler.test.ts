import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  compileTsqx,
  isOutputStale,
  normalizeExtraArgs,
  runWithConcurrency,
  shouldUseTypescriptTranspiler,
  splitCommandLine,
  transpileTsqxFile,
} from '../compiler';

test('splitCommandLine preserves quoted and escaped arguments', () => {
  assert.deepEqual(
    splitCommandLine('-p -s "200 wide" --label one\\ two'),
    ['-p', '-s', '200 wide', '--label', 'one two']
  );
  assert.deepEqual(
    splitCommandLine('-p C:\\temp\\figure.tsqx \\\\server\\share\\figure.tsqx'),
    ['-p', 'C:\\temp\\figure.tsqx', '\\\\server\\share\\figure.tsqx']
  );
  assert.deepEqual(
    splitCommandLine('-t "C:\\Program Files\\TSQX\\theme.py" --label "a\\"b"'),
    ['-t', 'C:\\Program Files\\TSQX\\theme.py', '--label', 'a"b']
  );
  assert.deepEqual(
    splitCommandLine(`--path "C:\\temp\\\\" --literal 'C:\\temp\\file'`),
    ['--path', 'C:\\temp\\', '--literal', 'C:\\temp\\file']
  );
  assert.deepEqual(normalizeExtraArgs(['-p', '-s', '200']), ['-p', '-s', '200']);
  assert.deepEqual(normalizeExtraArgs('-p -s 200'), ['-p', '-s', '200']);
  assert.throws(() => splitCommandLine('-p "unfinished'), /Unterminated quote/);
});

test('isOutputStale detects missing, empty, and older outputs', async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-stale-'));
  try {
    const source = path.join(dir, 'figure.tsqx');
    const output = path.join(dir, 'figure.pdf');
    await fs.promises.writeFile(source, 'source');
    assert.equal(await isOutputStale(source, output), true);
    await fs.promises.writeFile(output, '');
    assert.equal(await isOutputStale(source, output), true);
    await fs.promises.writeFile(output, 'pdf');
    const now = Date.now() / 1000;
    await fs.promises.utimes(source, now - 10, now - 10);
    await fs.promises.utimes(output, now, now);
    assert.equal(await isOutputStale(source, output), false);
    await fs.promises.utimes(source, now + 10, now + 10);
    assert.equal(await isOutputStale(source, output), true);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('compileTsqx passes literal arguments and replaces validated outputs', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const tsqx = await createExecutable(fixture.dir, 'fake tsqx', `
if (process.argv[2] === '-t') { console.log('pair H = projection(B, C)*A;'); process.exit(0); }
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  if (!process.argv.includes('value with spaces')) {
    console.error('missing literal argument');
    process.exit(7);
  }
  process.stdout.write('// generated from: ' + input);
});`);
    const asy = await createExecutable(fixture.dir, 'fake asy', `
import fs from 'node:fs';
const args = process.argv.slice(2);
const outputIndex = args.indexOf('-o');
if (outputIndex < 0 || args[outputIndex + 1] === undefined) process.exit(8);
fs.writeFileSync(args[outputIndex + 1] + '.pdf', '%PDF-new');`);
    await fs.promises.writeFile(fixture.asyPath, 'old asy');
    await fs.promises.writeFile(fixture.pdfPath, 'old pdf');

    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      tsqxPath: tsqx,
      asyPath: asy,
      extraArgs: ['value with spaces', '$(touch should-not-run)'],
    });

    assert.equal(result.success, true);
    assert.match(await fs.promises.readFile(fixture.asyPath, 'utf8'), /generated from/);
    assert.equal(await fs.promises.readFile(fixture.pdfPath, 'utf8'), '%PDF-new');
    assert.equal((await fs.promises.readdir(fixture.dir)).some(name => name.includes('.tsqx-')), false);
  } finally {
    await fixture.cleanup();
  }
});

test('compileTsqx creates and uses a configured output directory', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const outputDirectory = path.join(fixture.dir, 'generated files');
    const tsqx = await createExecutable(fixture.dir, 'output-tsqx', `
if (process.argv[2] === '-t') { console.log('pair H = projection(B, C)*A;'); process.exit(0); }
process.stdin.resume();
process.stdin.on('end', () => process.stdout.write('// generated'));`);
    const asy = await createExecutable(fixture.dir, 'output-asy', `
import fs from 'node:fs';
const args = process.argv.slice(2);
const outputIndex = args.indexOf('-o');
fs.writeFileSync(args[outputIndex + 1] + '.pdf', '%PDF-output');`);

    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      tsqxPath: tsqx,
      asyPath: asy,
      extraArgs: [],
      outputDirectory,
    });

    assert.equal(result.success, true);
    assert.equal(result.asyPath, path.join(outputDirectory, 'figure with spaces.asy'));
    assert.equal(result.pdfPath, path.join(outputDirectory, 'figure with spaces.pdf'));
    assert.equal(await fs.promises.readFile(result.pdfPath, 'utf8'), '%PDF-output');
  } finally {
    await fixture.cleanup();
  }
});

test('compileTsqx keeps prior outputs when TSQX fails', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const tsqx = await createExecutable(fixture.dir, 'failing-tsqx', `
console.error('figure.tsqx:2.3: invalid point');
process.exit(2);`);
    const asy = await createExecutable(fixture.dir, 'unused-asy', 'process.exit(9);');
    await fs.promises.writeFile(fixture.asyPath, 'old asy');
    await fs.promises.writeFile(fixture.pdfPath, 'old pdf');

    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      tsqxPath: tsqx,
      asyPath: asy,
      extraArgs: [],
    });

    assert.equal(result.success, false);
    assert.equal(result.issues[0]?.stage, 'tsqx');
    assert.equal(result.issues[0]?.line, 2);
    assert.equal(result.issues[0]?.column, 3);
    assert.equal(await fs.promises.readFile(fixture.asyPath, 'utf8'), 'old asy');
    assert.equal(await fs.promises.readFile(fixture.pdfPath, 'utf8'), 'old pdf');
  } finally {
    await fixture.cleanup();
  }
});

test('the built-in transpiler reports the source line and preserves prior output on parse errors', async () => {
  const fixture = await createFixture();
  try {
    await fs.promises.writeFile(fixture.sourcePath, 'A = (0,0)\nB = (foot A B\n');
    await fs.promises.writeFile(fixture.asyPath, 'old asy');
    await fs.promises.writeFile(fixture.pdfPath, 'old pdf');

    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      transpilerBackend: 'typescript',
      tsqxPath: 'unused-tsqx',
      asyPath: 'unused-asy',
      extraArgs: ['-p'],
    });

    assert.equal(result.success, false);
    assert.deepEqual(result.issues, [{
      severity: 'error',
      stage: 'tsqx',
      message: 'TSQX line 2: foot takes 3 arguments',
      targetPath: fixture.sourcePath,
      line: 2,
    }]);
    assert.equal(await fs.promises.readFile(fixture.asyPath, 'utf8'), 'old asy');
    assert.equal(await fs.promises.readFile(fixture.pdfPath, 'utf8'), 'old pdf');
  } finally {
    await fixture.cleanup();
  }
});

test('an explicit compact size takes precedence over the diagram scale', async () => {
  const fixture = await createFixture();
  try {
    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      transpilerBackend: 'typescript',
      tsqxPath: 'unused-tsqx',
      asyPath: 'unused-asy',
      extraArgs: ['-ps5cm'],
      scale: 'wide',
    });

    assert.equal(result.issues[0]?.stage, 'asy');
    assert.match(await fs.promises.readFile(fixture.asyPath, 'utf8'), /^size\(5cm\);$/m);
  } finally {
    await fixture.cleanup();
  }
});

test('transpileTsqxFile exports standalone ASY without invoking Asymptote', async () => {
  const fixture = await createFixture();
  try {
    await fs.promises.writeFile(fixture.sourcePath, '~triangle A B C\nA--B--C--cycle / fill1 / given\n');
    const result = await transpileTsqxFile(fixture.sourcePath, {
      timeout: 10,
      transpilerBackend: 'auto',
      tsqxPath: 'nonexistent-tsqx',
      extraArgs: ['-p'],
      theme: 'classic',
      scale: 'compact',
      standalone: true,
      writeToDisk: false,
    });
    assert.equal(result.success, true);
    assert.equal(result.theme, 'classic');
    assert.match(result.asySource ?? '', /^size\(5\.5cm\);$/m);
    assert.match(result.asySource ?? '', /applytheme\("classic"\);/);
    assert.equal(shouldUseTypescriptTranspiler('auto', ['-p']), true);
    assert.equal(shouldUseTypescriptTranspiler('auto', ['--custom']), false);
    assert.equal(shouldUseTypescriptTranspiler('python', ['-p']), false);
  } finally {
    await fixture.cleanup();
  }
});

test('the built-in transpiler supports standalone themed ASY export', async () => {
  const fixture = await createFixture();
  try {
    await fs.promises.writeFile(fixture.sourcePath, '~triangle A B C\nA--B--C--cycle / fill1 / given\n');
    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      transpilerBackend: 'typescript',
      tsqxPath: 'unused-tsqx',
      asyPath: 'unused-asy',
      extraArgs: ['-p'],
      theme: 'classic',
      scale: 'compact',
      standalone: true,
    });

    assert.equal(result.issues[0]?.stage, 'asy');
    const asy = await fs.promises.readFile(fixture.asyPath, 'utf8');
    assert.match(asy, /^size\(5\.5cm\);$/m);
    assert.match(asy, /Begin inlined ldgeo\.asy \(theme: classic\)/);
    assert.match(asy, /applytheme\("classic"\);/);
  } finally {
    await fixture.cleanup();
  }
});

test('compileTsqx updates ASY but keeps prior PDF when Asymptote fails', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const tsqx = await createExecutable(fixture.dir, 'working-tsqx', `
if (process.argv[2] === '-t') { console.log('pair H = projection(B, C)*A;'); process.exit(0); }
process.stdin.resume();
process.stdin.on('end', () => process.stdout.write('// new asy'));`);
    const asy = await createExecutable(fixture.dir, 'failing-asy', `
const source = process.argv[process.argv.length - 1];
console.error(source + ':4.2: syntax error');
process.exit(3);`);
    await fs.promises.writeFile(fixture.asyPath, 'old asy');
    await fs.promises.writeFile(fixture.pdfPath, 'old pdf');

    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      tsqxPath: tsqx,
      asyPath: asy,
      extraArgs: [],
    });

    assert.equal(result.success, false);
    assert.equal(result.issues[0]?.stage, 'asy');
    assert.equal(result.issues[0]?.targetPath, fixture.asyPath);
    assert.equal(result.issues[0]?.line, 4);
    assert.equal(await fs.promises.readFile(fixture.asyPath, 'utf8'), '// new asy');
    assert.equal(await fs.promises.readFile(fixture.pdfPath, 'utf8'), 'old pdf');
  } finally {
    await fixture.cleanup();
  }
});

test('compileTsqx reports timeouts and removes temporary files', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const tsqx = await createExecutable(fixture.dir, 'slow-tsqx', 'setTimeout(() => {}, 1000);');
    const asy = await createExecutable(fixture.dir, 'unused-asy', 'process.exit(9);');
    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 0.05,
      tsqxPath: tsqx,
      asyPath: asy,
      extraArgs: [],
    });
    assert.equal(result.success, false);
    assert.match(result.errors.join('\n'), /timed out/i);
    assert.equal((await fs.promises.readdir(fixture.dir)).some(name => name.includes('.tsqx-')), false);
  } finally {
    await fixture.cleanup();
  }
});

test('compileTsqx aborts running child processes immediately via AbortSignal', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    await fs.promises.writeFile(fixture.sourcePath, 'A = (0, 0)\nB = (1, 0)\nA--B\n');
    await fs.promises.writeFile(fixture.pdfPath, 'old pdf');
    const asy = await createExecutable(fixture.dir, 'hanging-asy', 'setTimeout(() => {}, 5000);');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);

    const startedAt = Date.now();
    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      transpilerBackend: 'typescript',
      tsqxPath: 'unused-tsqx',
      asyPath: asy,
      extraArgs: ['-p'],
      signal: controller.signal,
    });
    const elapsed = Date.now() - startedAt;

    assert.equal(result.success, false);
    assert.equal(result.cancelled, true);
    assert.ok(elapsed < 2000, `Expected fast abort, got ${elapsed}ms`);
    assert.equal(await fs.promises.readFile(fixture.pdfPath, 'utf8'), 'old pdf');
    assert.equal((await fs.promises.readdir(fixture.dir)).some(name => name.includes('.tsqx-')), false);
  } finally {
    await fixture.cleanup();
  }
});

test('runWithConcurrency bounds parallelism and stops dispatching on cancel', async () => {
  let active = 0;
  let maxActive = 0;
  const processed: number[] = [];
  let cancelled = false;

  await runWithConcurrency(
    [1, 2, 3, 4, 5, 6],
    2,
    async item => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      processed.push(item);
      if (item === 2) {
        cancelled = true;
      }
      active -= 1;
    },
    () => cancelled
  );

  assert.equal(maxActive, 2);
  assert.ok(processed.length >= 2 && processed.length < 6);
});

async function createFixture() {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx compiler test '));
  const sourcePath = path.join(dir, 'figure with spaces.tsqx');
  const asyPath = path.join(dir, 'figure with spaces.asy');
  const pdfPath = path.join(dir, 'figure with spaces.pdf');
  await fs.promises.writeFile(sourcePath, 'A B C');
  return {
    dir,
    sourcePath,
    asyPath,
    pdfPath,
    cleanup: () => fs.promises.rm(dir, { recursive: true, force: true }),
  };
}

async function createExecutable(dir: string, name: string, body: string): Promise<string> {
  const executablePath = path.join(dir, `${name}.mjs`);
  await fs.promises.writeFile(executablePath, `#!/usr/bin/env node
${body}\n`, 'utf8');
  await fs.promises.chmod(executablePath, 0o755);
  return executablePath;
}

test('Python backend invokes upstream tsqx directly without probes or TSQX_TRANSPILE_ONLY and rejects --v1/--v2', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const cli = await createExecutable(fixture.dir, 'upstream-tsqx', `
const args = process.argv.slice(2);
if (process.env.TSQX_TRANSPILE_ONLY) {
  console.error('TSQX_TRANSPILE_ONLY must not be set');
  process.exit(9);
}
if (args[0] === '-t') {
  console.error('probe should not run');
  process.exit(8);
}
console.log(JSON.stringify(args));`);
    const ok = await transpileTsqxFile(fixture.sourcePath, {
      tsqxPath: cli,
      timeout: 10,
      transpilerBackend: 'python',
      writeToDisk: false,
      theme: 'none',
      extraArgs: ['-p', '-s', '7.5cm'],
    });
    assert.equal(ok.success, true);
    assert.deepEqual(JSON.parse(ok.asySource!), ['-p', '-s', '7.5cm']);

    for (const bad of ['--v1', '--v2']) {
      const rejected = await transpileTsqxFile(fixture.sourcePath, {
        tsqxPath: cli,
        timeout: 10,
        transpilerBackend: 'auto',
        writeToDisk: false,
        extraArgs: ['-p', bad],
      });
      assert.equal(rejected.success, false);
      assert.match(rejected.errors.join(' '), /no longer supported/);
    }
  } finally {
    await fixture.cleanup();
  }
});

test('compileTsqx routes themed builds through book theme script and skips -autoimport ldgeo on asy', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const source = '~triangle A B C\nA--B / given\n';
    await fs.promises.writeFile(fixture.sourcePath, source, 'utf8');
    const logPath = path.join(fixture.dir, 'calls.jsonl');
    const themeScript = path.join(fixture.dir, 'tsqx_theme.py');
    await fs.promises.writeFile(
      themeScript,
      `import json, sys\n` +
      `raw = sys.stdin.read()\n` +
      `open(${JSON.stringify(logPath)}, 'a').write(json.dumps({'tool': 'theme', 'argv': sys.argv[1:]}) + '\\n')\n` +
      `sys.stdout.write(raw.replace('pair A =', '// --- Begin inlined ldgeo.asy (theme: okabe-ito) ---\\n// --- End inlined ldgeo.asy ---\\npair A ='))\n`,
      'utf8'
    );
    const asy = await createExecutable(fixture.dir, 'record-asy', `
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ tool: 'asy', argv: args }) + '\\n');
const o = args.indexOf('-o');
fs.writeFileSync(args[o + 1] + '.pdf', '%PDF-themed');`);

    const themed = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      tsqxPath: 'tsqx',
      transpilerBackend: 'typescript',
      asyPath: asy,
      extraArgs: ['-p'],
      theme: 'okabe-ito',
      themeScriptPath: themeScript,
    });
    assert.equal(themed.success, true, themed.errors.join('; '));
    const calls = (await fs.promises.readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const themeCall = calls.find(c => c.tool === 'theme');
    const asyCall = calls.find(c => c.tool === 'asy');
    assert.ok(themeCall, 'expected tsqx_theme.py to be called');
    assert.ok(themeCall.argv.includes('--from-asy'));
    assert.ok(themeCall.argv.includes('okabe-ito'));
    assert.ok(asyCall, 'expected asy to be called');
    assert.ok(!asyCall.argv.includes('-autoimport'), 'asy must not receive -autoimport ldgeo when script themed .asy');

    // theme: 'none' bypasses tsqx_theme.py completely
    await fs.promises.writeFile(logPath, '', 'utf8');
    const plain = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      tsqxPath: 'tsqx',
      transpilerBackend: 'typescript',
      asyPath: asy,
      extraArgs: ['-p'],
      theme: 'none',
      themeScriptPath: themeScript,
    });
    assert.equal(plain.success, true);
    const plainCalls = (await fs.promises.readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(plainCalls.some(c => c.tool === 'theme'), false);
  } finally {
    await fixture.cleanup();
  }
});

test('compileTsqx parses upstream tsqx: line N: stderr diagnostics', { skip: process.platform === 'win32' }, async () => {
  const fixture = await createFixture();
  try {
    const cli = await createExecutable(fixture.dir, 'err-tsqx', `
console.error('tsqx: line 3: unexpected token');
process.exit(1);`);
    const result = await compileTsqx(fixture.sourcePath, {
      timeout: 10,
      tsqxPath: cli,
      transpilerBackend: 'python',
      asyPath: 'asy',
      extraArgs: ['-p'],
    });
    assert.equal(result.success, false);
    assert.equal(result.issues[0]?.line, 3);
    assert.match(result.issues[0]?.message ?? '', /unexpected token/);
  } finally {
    await fixture.cleanup();
  }
});
