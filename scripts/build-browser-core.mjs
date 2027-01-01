import { execFileSync } from 'node:child_process';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = path.resolve(process.argv[2] ?? path.join(root, 'out-browser'));
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');

if (process.argv[2]) {
  await mkdir(outDir);
} else {
  await rm(outDir, { recursive: true, force: true });
}
execFileSync(process.execPath, [tscBin, '-p', path.join(root, 'tsconfig.browser.json'), '--outDir', outDir], {
  cwd: root,
  stdio: 'inherit',
});

await writeFile(
  path.join(outDir, 'package.json'),
  JSON.stringify({ type: 'module' }, null, 2) + '\n',
  'utf8'
);

const forbiddenPatterns = [
  { name: 'node: import', re: /\bfrom\s+['"]node:/ },
  { name: 'vscode import', re: /\bfrom\s+['"]vscode['"]/ },
  { name: 'Node built-in import', re: /\bfrom\s+['"](?:fs|path|os|crypto|child_process|util|worker_threads)['"]/ },
  { name: 'CommonJS require()', re: /\brequire\s*\(/ },
  { name: 'Node Buffer', re: /\bBuffer\b/ },
  { name: 'Node process', re: /\bprocess\b/ },
  { name: '__dirname', re: /\b__dirname\b/ },
  { name: '__filename', re: /\b__filename\b/ },
];

const entries = (await readdir(outDir)).filter(name => name.endsWith('.js')).sort();
if (entries.length === 0) {
  throw new Error('Browser core build produced no .js files in out-browser/');
}

const violations = [];
for (const entry of entries) {
  const fullPath = path.join(outDir, entry);
  const content = await readFile(fullPath, 'utf8');
  for (const { name, re } of forbiddenPatterns) {
    if (re.test(content)) {
      violations.push(`${entry}: forbidden ${name}`);
    }
  }
}

if (violations.length > 0) {
  throw new Error(`Browser core build failed purity check:\n- ${violations.join('\n- ')}`);
}

console.log(`Built browser core (${entries.length} ESM modules) with zero Node/VS Code dependencies.`);
