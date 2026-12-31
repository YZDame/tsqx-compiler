import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import * as ts from 'typescript';
import { FIGURE_TEMPLATES } from '../figureTemplates';
import { TSQX_BUILTINS, TSQX_SEMANTIC_TOKENS } from '../languageModel';
import {
  escapeHtml,
  formatPreviewMessage,
  getPreviewHtmlLang,
  getPreviewStrings,
  isSimplifiedChineseLocale,
  PREVIEW_L10N_KEYS,
  serializeJsonForScript,
} from '../previewI18n';

const ROOT = path.resolve(__dirname, '..', '..');

function readJson<T>(relativePath: string): T {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8')) as T;
}

function collectPlaceholders(value: string): string[] {
  const matches = [...value.matchAll(/\{(\d+)\}/g)].map(match => match[0]);
  return [...new Set(matches)].sort();
}

function collectManifestNlsKeys(value: unknown, keys: Set<string>): void {
  if (typeof value === 'string') {
    const match = value.match(/^%([^%]+)%$/);
    if (match) {
      keys.add(match[1]);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectManifestNlsKeys(item, keys);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) {
      collectManifestNlsKeys(nested, keys);
    }
  }
}

function isVscodeL10nCall(node: ts.Node): node is ts.CallExpression {
  return ts.isCallExpression(node)
    && ts.isPropertyAccessExpression(node.expression)
    && node.expression.name.text === 't'
    && ts.isPropertyAccessExpression(node.expression.expression)
    && node.expression.expression.name.text === 'l10n'
    && ts.isIdentifier(node.expression.expression.expression)
    && node.expression.expression.expression.text === 'vscode';
}

function collectSidebarRowLabels(): string[] {
  const sourcePath = path.join(ROOT, 'src', 'sidebarProvider.ts');
  const sourceText = fs.readFileSync(sourcePath, 'utf8');
  const sourceFile = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);
  const labels: string[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === 'commandRows'
      && node.initializer
    ) {
      let expr: ts.Expression = node.initializer;
      while (ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)) {
        expr = expr.expression;
      }
      if (ts.isObjectLiteralExpression(expr)) {
        for (const prop of expr.properties) {
          if (ts.isPropertyAssignment(prop) && ts.isArrayLiteralExpression(prop.initializer)) {
            for (const row of prop.initializer.elements) {
              if (ts.isArrayLiteralExpression(row) && row.elements.length > 0 && ts.isStringLiteralLike(row.elements[0])) {
                labels.push(row.elements[0].text);
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return labels;
}

test('package.json manifest NLS metadata, keys, English view names, and technical tokens', () => {
  const pkg = readJson<{
    l10n?: string;
    files?: string[];
    contributes: { views: { 'tsqx-explorer': Array<{ name: string }> } };
  }>('package.json');
  const nlsEn = readJson<Record<string, string>>('package.nls.json');
  const nlsZh = readJson<Record<string, string>>('package.nls.zh-cn.json');

  assert.equal(pkg.l10n, './l10n');
  for (const requiredFile of ['l10n/', 'package.nls.json', 'package.nls.zh-cn.json']) {
    assert.ok(pkg.files?.includes(requiredFile), `package.json files missing ${requiredFile}`);
  }

  const referencedKeys = new Set<string>();
  collectManifestNlsKeys(pkg, referencedKeys);
  const enKeys = Object.keys(nlsEn).sort();
  const zhKeys = Object.keys(nlsZh).sort();

  assert.deepEqual(enKeys, [...referencedKeys].sort(), 'package.nls.json must match all %key% placeholders');
  assert.deepEqual(zhKeys, enKeys, 'package.nls.zh-cn.json keys must match package.nls.json');

  for (const key of enKeys) {
    assert.ok(nlsEn[key].trim().length > 0, `Empty English NLS value for ${key}`);
    assert.ok(nlsZh[key].trim().length > 0, `Empty zh-CN NLS value for ${key}`);
  }

  const resolvedViewNames = pkg.contributes.views['tsqx-explorer'].map(view => {
    const match = view.name.match(/^%([^%]+)%$/);
    return match ? nlsEn[match[1]] : view.name;
  });
  assert.deepEqual(resolvedViewNames, ['Build', 'Preview & Export', 'Snippets', 'Tools & Settings']);

  const flagTokens = new Set(['-p', '-s', '-b', '-t']);
  const preservedTokens = [
    '-p', '-s', '-b', '-t',
    '${workspaceFolder}', '${fileDirname}',
    'ldgeo.asy', 'tsqx_theme.py', 'pdftocairo',
    '.tsqxrc.json', 'project.yaml',
  ];
  for (const key of enKeys) {
    for (const token of preservedTokens) {
      const pattern = flagTokens.has(token)
        ? new RegExp(`(?<![A-Za-z0-9])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`)
        : undefined;
      const presentInEn = pattern ? pattern.test(nlsEn[key]) : nlsEn[key].includes(token);
      if (presentInEn) {
        const presentInZh = pattern ? pattern.test(nlsZh[key]) : nlsZh[key].includes(token);
        assert.ok(presentInZh, `NLS key ${key} dropped technical token ${token}`);
      }
    }
  }
});

test('l10n bundles match keys, placeholders, AST call sites, and dynamic catalogs with zero orphans', () => {
  const bundleEn = readJson<Record<string, string>>('l10n/bundle.l10n.json');
  const bundleZh = readJson<Record<string, string>>('l10n/bundle.l10n.zh-cn.json');
  const enKeys = Object.keys(bundleEn).sort();
  const zhKeys = Object.keys(bundleZh).sort();

  assert.deepEqual(zhKeys, enKeys, 'bundle.l10n.zh-cn.json keys must match bundle.l10n.json');

  const cjkRegex = /[\u4e00-\u9fff]/;
  for (const key of enKeys) {
    assert.ok(bundleEn[key].trim().length > 0, `Empty English bundle entry for ${key}`);
    assert.ok(bundleZh[key].trim().length > 0, `Empty zh-CN bundle entry for ${key}`);
    assert.equal(bundleEn[key], key, `English bundle should map key to itself for ${key}`);
    assert.deepEqual(
      collectPlaceholders(bundleZh[key]),
      collectPlaceholders(bundleEn[key]),
      `Placeholder mismatch for ${key}`
    );
    assert.ok(cjkRegex.test(bundleZh[key]), `Expected Simplified Chinese translation for ${key}`);
  }

  const referencedKeys = new Set<string>();
  const srcDir = path.join(ROOT, 'src');
  for (const file of fs.readdirSync(srcDir).filter(name => name.endsWith('.ts'))) {
    const fullPath = path.join(srcDir, file);
    const sourceText = fs.readFileSync(fullPath, 'utf8');
    const sourceFile = ts.createSourceFile(fullPath, sourceText, ts.ScriptTarget.Latest, true);

    function visit(node: ts.Node): void {
      if (isVscodeL10nCall(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])) {
        const key = node.arguments[0].text;
        referencedKeys.add(key);
        assert.ok(Object.hasOwn(bundleEn, key), `Missing English l10n key from ${file}: ${key}`);
        assert.ok(Object.hasOwn(bundleZh, key), `Missing zh-CN l10n key from ${file}: ${key}`);

        const placeholders = collectPlaceholders(key);
        if (placeholders.length > 0) {
          const maxIndex = Math.max(...placeholders.map(token => Number(token.slice(1, -1))));
          const passedArgCount = node.arguments.length - 1;
          assert.ok(
            passedArgCount > maxIndex,
            `Insufficient arguments for l10n key "${key}" in ${file} (need > ${maxIndex}, got ${passedArgCount})`
          );
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }

  for (const template of FIGURE_TEMPLATES) {
    referencedKeys.add(template.label);
    referencedKeys.add(template.description);
  }
  for (const builtin of TSQX_BUILTINS) {
    referencedKeys.add(builtin.description);
  }
  for (const token of TSQX_SEMANTIC_TOKENS) {
    referencedKeys.add(token.role);
    referencedKeys.add(token.description);
  }
  const snippets = readJson<Record<string, { category: string; description: string }>>('snippets/tsqx.json');
  for (const [name, entry] of Object.entries(snippets)) {
    referencedKeys.add(name);
    referencedKeys.add(entry.category);
    referencedKeys.add(entry.description);
  }
  for (const value of Object.values(PREVIEW_L10N_KEYS)) {
    referencedKeys.add(value);
  }
  for (const label of collectSidebarRowLabels()) {
    referencedKeys.add(label);
  }

  for (const key of referencedKeys) {
    assert.ok(Object.hasOwn(bundleEn, key), `Catalog string missing from bundle.l10n.json: ${key}`);
    assert.ok(Object.hasOwn(bundleZh, key), `Catalog string missing from bundle.l10n.zh-cn.json: ${key}`);
  }

  const orphanKeys = enKeys.filter(key => !referencedKeys.has(key));
  assert.deepEqual(orphanKeys, [], `Orphan keys in bundle.l10n.json: ${orphanKeys.join(', ')}`);
});

test('previewI18n selects Simplified Chinese or English fallback and escapes safely', () => {
  for (const zhLocale of ['zh-cn', 'zh-CN', 'zh-Hans', 'zh-hans-CN', 'zh_CN']) {
    assert.equal(isSimplifiedChineseLocale(zhLocale), true, zhLocale);
    assert.equal(getPreviewHtmlLang(zhLocale), 'zh-CN', zhLocale);
    const strings = getPreviewStrings(zhLocale);
    assert.match(strings.preview, /[\u4e00-\u9fff]/);
    assert.match(strings.compiledSvg, /[\u4e00-\u9fff]/);
    assert.match(strings.waitingForCompilation, /[\u4e00-\u9fff]/);
  }

  for (const fallbackLocale of ['en', 'en-US', 'ja', 'zh-tw', 'zh-Hant', 'fr']) {
    assert.equal(isSimplifiedChineseLocale(fallbackLocale), false, fallbackLocale);
    assert.equal(getPreviewHtmlLang(fallbackLocale), 'en', fallbackLocale);
    const strings = getPreviewStrings(fallbackLocale);
    assert.equal(strings.preview, PREVIEW_L10N_KEYS.preview);
    assert.equal(strings.compiledSvg, PREVIEW_L10N_KEYS.compiledSvg);
    assert.equal(strings.waitingForCompilation, PREVIEW_L10N_KEYS.waitingForCompilation);
  }

  assert.equal(formatPreviewMessage('Instant SVG ({0} ms · {1})', '1.2', 'okabe-ito'), 'Instant SVG (1.2 ms · okabe-ito)');
  assert.equal(formatPreviewMessage('{0}/{1}', 2), '2/{1}');
  assert.equal(escapeHtml('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');

  const serialized = serializeJsonForScript({ payload: '</script><img src=x onerror="1">&' });
  assert.ok(!serialized.includes('</script>'));
  assert.ok(serialized.includes('\\u003c/script\\u003e'));
  assert.ok(serialized.includes('\\u0026'));
  assert.deepEqual(JSON.parse(serialized), { payload: '</script><img src=x onerror="1">&' });
});
