import * as fs from 'fs';
import * as path from 'path';

export interface PreviewI18nStrings {
  preview: string;
  compiledSvg: string;
  previousCompiledPreview: string;
  waitingForCompilation: string;
  instantSvgTemplate: string;
  checksPassedTemplate: string;
  checksFailedTemplate: string;
  viewportAriaLabel: string;
  figureAlt: string;
}

export const PREVIEW_L10N_KEYS: Readonly<PreviewI18nStrings> = {
  preview: 'Preview',
  compiledSvg: 'Compiled SVG',
  previousCompiledPreview: 'Previous compiled preview',
  waitingForCompilation: 'Waiting for compilation',
  instantSvgTemplate: 'Instant SVG ({0} ms · {1})',
  checksPassedTemplate: '{0} checks passed',
  checksFailedTemplate: '{0}/{1} checks failed',
  viewportAriaLabel: 'Figure preview. Use plus and minus to zoom, zero to fit width.',
  figureAlt: 'TSQX figure preview',
};

let cachedZhCnBundle: Record<string, string> | undefined;

function loadZhCnBundle(): Record<string, string> {
  if (!cachedZhCnBundle) {
    const bundlePath = path.resolve(__dirname, '..', 'l10n', 'bundle.l10n.zh-cn.json');
    cachedZhCnBundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8')) as Record<string, string>;
  }
  return cachedZhCnBundle;
}

export function isSimplifiedChineseLocale(locale: string): boolean {
  const normalized = locale.trim().toLowerCase().replace(/_/g, '-');
  return normalized === 'zh-cn'
    || normalized === 'zh-hans'
    || normalized.startsWith('zh-cn-')
    || normalized.startsWith('zh-hans-');
}

export function getPreviewHtmlLang(locale: string): string {
  return isSimplifiedChineseLocale(locale) ? 'zh-CN' : 'en';
}

export function getPreviewStrings(
  locale: string,
  translate?: (key: string) => string
): PreviewI18nStrings {
  const resolve = translate ?? (isSimplifiedChineseLocale(locale)
    ? (key: string) => loadZhCnBundle()[key] ?? key
    : (key: string) => key);

  return {
    preview: resolve(PREVIEW_L10N_KEYS.preview),
    compiledSvg: resolve(PREVIEW_L10N_KEYS.compiledSvg),
    previousCompiledPreview: resolve(PREVIEW_L10N_KEYS.previousCompiledPreview),
    waitingForCompilation: resolve(PREVIEW_L10N_KEYS.waitingForCompilation),
    instantSvgTemplate: resolve(PREVIEW_L10N_KEYS.instantSvgTemplate),
    checksPassedTemplate: resolve(PREVIEW_L10N_KEYS.checksPassedTemplate),
    checksFailedTemplate: resolve(PREVIEW_L10N_KEYS.checksFailedTemplate),
    viewportAriaLabel: resolve(PREVIEW_L10N_KEYS.viewportAriaLabel),
    figureAlt: resolve(PREVIEW_L10N_KEYS.figureAlt),
  };
}

export function formatPreviewMessage(template: string, ...args: Array<string | number>): string {
  return template.replace(/\{(\d+)\}/g, (match, indexText: string) => {
    const index = Number(indexText);
    return index < args.length ? String(args[index]) : match;
  });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function serializeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}
