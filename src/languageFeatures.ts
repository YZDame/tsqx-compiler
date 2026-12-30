import * as vscode from 'vscode';
import { normalizeExtraArgs } from './compiler';
import { usesV2 } from './transpiler';
import {
  findBuiltin,
  findDefinition,
  findSemanticToken,
  parseDefinitions,
  TSQX_BUILTINS,
  TSQX_COLORS,
  TSQX_SEMANTIC_TOKENS,
  TsqxDefinition,
} from './languageModel';

const WORD_PATTERN = /[A-Za-z][A-Za-z0-9_']*/;
const HANDBOOK_URL = 'https://github.com/YZDame/tsqx-book/blob/main/docs/syntax-reference.md';
const THEME_GUIDE_URL = 'https://github.com/YZDame/tsqx-book/blob/main/docs/theme-guide.md';

const definitionCache = new Map<string, { version: number; definitions: TsqxDefinition[] }>();

function getCachedDefinitions(document: vscode.TextDocument): readonly TsqxDefinition[] {
  const key = document.uri.toString();
  const cached = definitionCache.get(key);
  if (cached && cached.version === document.version) {
    return cached.definitions;
  }
  const definitions = parseDefinitions(document.getText());
  definitionCache.set(key, { version: document.version, definitions });
  return definitions;
}

export function registerLanguageFeatures(context: vscode.ExtensionContext): void {
  const selector: vscode.DocumentSelector = { language: 'tsqx', scheme: '*' };
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(selector, new TsqxCompletionProvider()),
    vscode.languages.registerHoverProvider(selector, new TsqxHoverProvider()),
    vscode.languages.registerDefinitionProvider(selector, new TsqxDefinitionProvider()),
    vscode.languages.registerDocumentSymbolProvider(selector, new TsqxDocumentSymbolProvider()),
    vscode.workspace.onDidCloseTextDocument(doc => {
      definitionCache.delete(doc.uri.toString());
    })
  );
}

function documentUsesV2(document: vscode.TextDocument): boolean {
  const config = vscode.workspace.getConfiguration('tsqx', document.uri);
  return usesV2(normalizeExtraArgs(config.get('extraTsqxArgs', ['-p'])));
}

function available(name: string, v2: boolean): boolean {
  return v2 || !['refl', 'reflpoint', 'second'].includes(name);
}

class TsqxCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(document: vscode.TextDocument): vscode.CompletionItem[] {
    const v2 = documentUsesV2(document);
    const items = TSQX_BUILTINS.filter(item => available(item.name, v2)).map(item => {
      const completion = new vscode.CompletionItem(item.name, vscode.CompletionItemKind.Function);
      completion.detail = item.signature;
      completion.documentation = new vscode.MarkdownString(
        `${item.description}\n\n[TSQX syntax reference](${HANDBOOK_URL})`
      );
      completion.insertText = new vscode.SnippetString(item.snippet);
      return completion;
    });
    const seenDefinitions = new Set<string>();
    for (const definition of getCachedDefinitions(document)) {
      if (seenDefinitions.has(definition.name)) {
        continue;
      }
      seenDefinitions.add(definition.name);
      const completion = new vscode.CompletionItem(definition.name, vscode.CompletionItemKind.Variable);
      completion.detail = definition.expression;
      items.push(completion);
    }
    for (const token of TSQX_SEMANTIC_TOKENS) {
      const completion = new vscode.CompletionItem(token.name, vscode.CompletionItemKind.Color);
      completion.detail = `[ldgeo theme] ${token.role}`;
      completion.documentation = new vscode.MarkdownString(
        `${token.description}\n\n[TSQX theme guide](${THEME_GUIDE_URL})`
      );
      items.push(completion);
    }
    for (const color of TSQX_COLORS) {
      const completion = new vscode.CompletionItem(color, vscode.CompletionItemKind.Color);
      completion.detail = 'TSQX / Asymptote pen';
      items.push(completion);
    }
    return items;
  }
}

class TsqxHoverProvider implements vscode.HoverProvider {
  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    const range = document.getWordRangeAtPosition(position, WORD_PATTERN);
    if (!range) {
      return undefined;
    }
    const word = document.getText(range);
    const builtin = findBuiltin(word);
    if (builtin && available(word, documentUsesV2(document))) {
      const markdown = new vscode.MarkdownString();
      markdown.appendCodeblock(builtin.signature, 'tsqx');
      markdown.appendMarkdown(`\n${builtin.description}\n\n[TSQX syntax reference](${HANDBOOK_URL})`);
      return new vscode.Hover(markdown, range);
    }
    const semanticToken = findSemanticToken(word);
    if (semanticToken) {
      const markdown = new vscode.MarkdownString();
      markdown.appendCodeblock(semanticToken.name, 'tsqx');
      markdown.appendMarkdown(`\n**${semanticToken.role}** — ${semanticToken.description}\n\n[TSQX theme guide](${THEME_GUIDE_URL})`);
      return new vscode.Hover(markdown, range);
    }
    const definition = findDefinition(getCachedDefinitions(document), word, position.line);
    if (!definition) {
      return undefined;
    }
    const markdown = new vscode.MarkdownString();
    markdown.appendCodeblock(`${definition.name} = ${definition.expression}`, 'tsqx');
    markdown.appendMarkdown(`\nDefined on line ${definition.line + 1}.`);
    return new vscode.Hover(markdown, range);
  }
}

class TsqxDefinitionProvider implements vscode.DefinitionProvider {
  provideDefinition(document: vscode.TextDocument, position: vscode.Position): vscode.Location | undefined {
    const range = document.getWordRangeAtPosition(position, WORD_PATTERN);
    if (!range) {
      return undefined;
    }
    const word = document.getText(range);
    const definition = findDefinition(getCachedDefinitions(document), word, position.line);
    if (!definition) {
      return undefined;
    }
    return new vscode.Location(
      document.uri,
      new vscode.Range(definition.line, definition.start, definition.line, definition.end)
    );
  }
}

class TsqxDocumentSymbolProvider implements vscode.DocumentSymbolProvider {
  provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
    return getCachedDefinitions(document).map(definition => {
      const range = new vscode.Range(
        definition.line,
        0,
        definition.line,
        document.lineAt(definition.line).text.length
      );
      const selectionRange = new vscode.Range(
        definition.line,
        definition.start,
        definition.line,
        definition.end
      );
      return new vscode.DocumentSymbol(
        definition.name,
        definition.expression,
        vscode.SymbolKind.Variable,
        range,
        selectionRange
      );
    });
  }
}
