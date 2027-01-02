import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const destination = path.resolve(process.argv[2] || path.join(root, 'dist'));
const staging = await mkdtemp(path.join(tmpdir(), 'dsh-tsqx-package-'));

const coreFiles = (await readdir(path.join(root, 'out', 'core'))).filter(name => name.endsWith('.js'));
const coreStemPattern = coreFiles.map(name => name.replace(/\.js$/, '')).join('|');
const coreFromRootRe = new RegExp(`require\\((['"])\\.\\/core\\/(${coreStemPattern})(?:\\.js)?\\1\\)`, 'g');
const coreIntraRe = new RegExp(`require\\((['"])\\.\\/(${coreStemPattern})(?:\\.js)?\\1\\)`, 'g');
const rootModuleRe = /require\((['"])\.\/(themes|v2Expression|transpiler|artifactCache|asyWorkerPool|nativeEngine|texGlyphCache|compiler|languageModel|livePreviewEngine)\1\)/g;

try {
	await cp(path.join(root, 'plugins/dsh-tsqx-compiler'), staging, { recursive: true });
	await mkdir(path.join(staging, 'lib', 'core'), { recursive: true });

	for (const file of ['compiler.js', 'themes.js', 'transpiler.js', 'v2Expression.js', 'languageModel.js', 'livePreviewEngine.js', 'figureTemplates.js', 'artifactCache.js', 'asyWorkerPool.js', 'nativeEngine.js', 'texGlyphCache.js']) {
		let content = await readFile(path.join(root, 'out', file), 'utf8');
		content = content
			.replace(coreFromRootRe, 'require("./core/$2.cjs")')
			.replace(rootModuleRe, 'require("./$2.cjs")');
		await writeFile(path.join(staging, 'lib', file.replace(/\.js$/, '.cjs')), content, 'utf8');
	}

	for (const file of coreFiles) {
		let content = await readFile(path.join(root, 'out', 'core', file), 'utf8');
		content = content.replace(coreIntraRe, 'require("./$2.cjs")');
		await writeFile(path.join(staging, 'lib', 'core', file.replace(/\.js$/, '.cjs')), content, 'utf8');
	}

	// The VS Code build uses CommonJS. Keep its package scope inside the ESM plugin.
	await cp(path.join(root, 'assets'), path.join(staging, 'assets'), { recursive: true });
	await cp(path.join(root, 'snippets'), path.join(staging, 'snippets'), { recursive: true });
	await cp(path.join(root, 'LICENSE'), path.join(staging, 'LICENSE'));
	await cp(path.join(root, 'THIRD_PARTY_NOTICES.md'), path.join(staging, 'THIRD_PARTY_NOTICES.md'));
	// Browser half in the loader's lazy CommonJS factory format; React comes from the Harness shell.
	await build({
		entryPoints: [path.join(root, 'plugins/dsh-tsqx-compiler/client/index.jsx')],
		outfile: path.join(staging, 'lib', 'client.js'),
		bundle: true,
		format: 'cjs',
		platform: 'browser',
		target: 'es2022',
		jsx: 'automatic',
		minify: true,
		external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives/client'],
		loader: { '.css': 'text', '.asy': 'text' },
		banner: { js: 'window.__ModuleLoader__.load({ id: "dsh-tsqx-compiler", factory: (require) => { var module = { exports: {} }; var exports = module.exports;' },
		footer: { js: 'return module.exports; } });' },
	});
	await rm(path.join(staging, 'client'), { recursive: true, force: true });
	await mkdir(destination, { recursive: true });
	execFileSync(process.execPath, [process.env.npm_execpath, 'pack', '--pack-destination', destination], {
		cwd: staging, stdio: 'inherit',
	});
} finally {
	await rm(staging, { recursive: true, force: true });
}
