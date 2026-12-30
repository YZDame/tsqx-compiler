#!/usr/bin/env node

import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { compileTsqx } = require('../out/compiler.js');
const { FIGURE_TEMPLATES } = require('../out/figureTemplates.js');
const snippets = Object.values(require('../snippets/tsqx.json'));
const compatibilitySnippets = ['tsqx-line', 'tsqx-path-intersections'].map(prefix => {
	const snippet = snippets.find(candidate => candidate.prefix === prefix);
	if (!snippet) {
		throw new Error(`Missing snippet: ${prefix}`);
	}
	const body = [snippet.body].flat().join('\n');
	const source = body.replace(/\$\{\d+:([^}]+)\}/g, '$1');
	return { label: prefix, content: `~triangle A B C\n${source}\n` };
});
const figures = [...FIGURE_TEMPLATES, ...compatibilitySnippets];

const tempDirectory = await mkdtemp(path.join(tmpdir(), 'tsqx-templates-'));
const tsqxPath = process.env.TSQX_PATH || 'tsqx';
const asyPath = process.env.ASY_PATH || 'asy';

try {
	for (let index = 0; index < figures.length; index += 1) {
		const template = figures[index];
		const sourcePath = path.join(tempDirectory, `template-${index + 1}.tsqx`);
		await writeFile(sourcePath, template.content, 'utf8');
		const result = await compileTsqx(sourcePath, {
			timeout: 30,
			tsqxPath,
			transpilerBackend: process.env.TSQX_TRANSPILER_BACKEND === 'typescript' ? 'typescript' : 'python',
			asyPath,
			extraArgs: ['-p'],
			theme: process.env.TSQX_THEME || 'auto',
			themeScriptPath: process.env.TSQX_THEME_SCRIPT || undefined,
			pythonPath: process.env.TSQX_PYTHON || undefined,
		});
		if (!result.success) {
			throw new Error(`${template.label}: ${result.errors.join('; ')}`);
		}
		console.log(`✓ ${template.label}`);
	}
	console.log(`${figures.length} figure smoke compile(s) passed.`);
} finally {
	await rm(tempDirectory, { recursive: true, force: true });
}
