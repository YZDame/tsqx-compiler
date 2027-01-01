import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const destination = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const staging = await mkdtemp(path.join(tmpdir(), 'tsqx-core-'));
try {
  const browserDir = path.join(staging, 'build');
  execFileSync(process.execPath, [path.join(root, 'scripts/build-browser-core.mjs'), browserDir], {
    cwd: root,
    stdio: 'inherit',
  });

  const dist = path.join(staging, 'dist');
  await mkdir(dist);
  await mkdir(destination, { recursive: true });
  const sources = [
    'packages/core/package.json',
    'packages/core/README.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
  ];
  for (const source of sources) {
    await cp(path.join(root, source), path.join(staging, path.basename(source)));
  }

  for (const filename of await readdir(browserDir)) {
    const source = path.join(browserDir, filename);
    const output = path.join(dist, filename);
    if (filename.endsWith('.js')) {
      const code = await readFile(source, 'utf8');
      await writeFile(output, code.replace(/^\/\/# sourceMappingURL=.*$/m, ''));
    } else if (filename.endsWith('.d.ts')) {
      await cp(source, output);
    }
  }
  // Use npm's CLI entry point directly when invoked via npm on Windows.
  const npmArgs = ['pack', '--ignore-scripts'];
  const npmCli = process.env.npm_execpath;
  if (npmCli) {
    execFileSync(process.execPath, [npmCli, ...npmArgs], { cwd: staging, stdio: 'inherit' });
  } else {
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', npmArgs, {
      cwd: staging,
      shell: process.platform === 'win32',
      stdio: 'inherit',
    });
  }
  const archive = (await readdir(staging)).find(filename => filename.endsWith('.tgz'));
  if (!archive) {
    throw new Error('npm pack did not produce the SDK archive');
  }
  await cp(path.join(staging, archive), path.join(destination, archive));
} finally {
  await rm(staging, { recursive: true, force: true });
}
