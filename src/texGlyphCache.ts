import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runProcess } from './compiler';
import type { CachedTexGlyph, GlyphProvider } from './core/types';

export type { CachedTexGlyph, GlyphProvider };

export interface TexGlyphExtractOptions {
  pdflatexPath?: string;
  pdfConverterPath?: string;
  timeoutMs?: number;
}

const CACHE_FILE_NAME = 'tex-glyphs-v1.json';
const MAX_CACHED_GLYPHS = 2000;

export function glyphCacheKey(texLabel: string, fontSizePt: number): string {
  return `${fontSizePt.toFixed(1)}:${texLabel}`;
}

/**
 * Persistent content-addressed cache of Computer Modern TeX math label vector
 * outlines extracted once via `pdflatex` + `pdftocairo -svg`.
 *
 * Lookups (`get`) are synchronous O(1) memory reads (~0.002ms). Missing labels
 * are extracted asynchronously in a single batched `pdflatex` run and cached
 * across sessions.
 */
export class TexGlyphCache implements GlyphProvider {
  private readonly entries = new Map<string, CachedTexGlyph>();
  private readonly inFlight = new Set<string>();
  private loaded = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private extractQueue: Promise<void> = Promise.resolve();
  private disabled = false;

  constructor(private readonly cacheDir: string) {}

  loadSync(): void {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    try {
      const raw = fs.readFileSync(path.join(this.cacheDir, CACHE_FILE_NAME), 'utf8');
      const parsed = JSON.parse(raw) as Record<string, CachedTexGlyph>;
      for (const [key, value] of Object.entries(parsed)) {
        if (value && typeof value.body === 'string' && typeof value.widthPt === 'number') {
          this.entries.set(key, value);
        }
      }
    } catch {
      // Cache does not exist yet or is unreadable; start empty.
    }
  }

  get(texLabel: string, fontSizePt: number): CachedTexGlyph | undefined {
    this.loadSync();
    return this.entries.get(glyphCacheKey(texLabel, fontSizePt));
  }

  set(texLabel: string, fontSizePt: number, glyph: CachedTexGlyph): void {
    this.loadSync();
    const key = glyphCacheKey(texLabel, fontSizePt);
    this.entries.set(key, glyph);
    this.enforceLimit();
    this.schedulePersist();
  }

  size(): number {
    this.loadSync();
    return this.entries.size;
  }

  /**
   * Queue a single batched background extraction for any unseen TeX labels.
   * Calls `onUpdated` once new glyphs have been extracted and stored.
   */
  prefetch(
    labels: readonly string[],
    fontSizePt: number,
    options: TexGlyphExtractOptions = {},
    onUpdated?: () => void
  ): void {
    if (this.disabled || labels.length === 0) {
      return;
    }
    this.loadSync();
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const label of labels) {
      if (!label || seen.has(label)) {
        continue;
      }
      seen.add(label);
      const key = glyphCacheKey(label, fontSizePt);
      if (!this.entries.has(key) && !this.inFlight.has(key)) {
        missing.push(label);
        this.inFlight.add(key);
      }
    }
    if (missing.length === 0) {
      return;
    }

    this.extractQueue = this.extractQueue
      .then(async () => {
        try {
          const extracted = await extractGlyphBatch(missing, fontSizePt, options);
          let added = 0;
          for (const [label, glyph] of extracted) {
            this.entries.set(glyphCacheKey(label, fontSizePt), glyph);
            added += 1;
          }
          if (added > 0) {
            this.enforceLimit();
            this.schedulePersist();
            onUpdated?.();
          }
        } catch {
          // If pdflatex or pdftocairo is missing on this machine, stay silent and keep serif fallback.
          this.disabled = true;
        } finally {
          for (const label of missing) {
            this.inFlight.delete(glyphCacheKey(label, fontSizePt));
          }
        }
      })
      .catch(() => undefined);
  }

  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    await this.extractQueue;
    await this.persistNow();
  }

  dispose(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
  }

  private enforceLimit(): void {
    while (this.entries.size > MAX_CACHED_GLYPHS) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) {
        break;
      }
      this.entries.delete(oldestKey);
    }
  }

  private schedulePersist(): void {
    if (this.saveTimer) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.persistNow();
    }, 500);
    this.saveTimer.unref?.();
  }

  private async persistNow(): Promise<void> {
    if (this.entries.size === 0) {
      return;
    }
    try {
      await fs.promises.mkdir(this.cacheDir, { recursive: true });
      const target = path.join(this.cacheDir, CACHE_FILE_NAME);
      const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
      const payload = JSON.stringify(Object.fromEntries(this.entries));
      await fs.promises.writeFile(temp, payload, 'utf8');
      await fs.promises.rename(temp, target).catch(async () => {
        await fs.promises.rm(target, { force: true });
        await fs.promises.rename(temp, target);
      });
    } catch {
      // Ignore cache persistence errors.
    }
  }
}

export async function extractGlyphBatch(
  labels: readonly string[],
  fontSizePt: number,
  options: TexGlyphExtractOptions = {}
): Promise<Map<string, CachedTexGlyph>> {
  const result = new Map<string, CachedTexGlyph>();
  if (labels.length === 0) {
    return result;
  }

  const pdflatex = options.pdflatexPath || 'pdflatex';
  const pdftocairo = options.pdfConverterPath || 'pdftocairo';
  const timeoutMs = options.timeoutMs ?? 15_000;
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tsqx-glyphs-'));
  try {
    const leadingPt = (fontSizePt * 1.2).toFixed(2);
    const sizeCmd = `\\fontsize{${fontSizePt.toFixed(2)}}{${leadingPt}}\\selectfont`;
    // Build a single multi-page PDF where each page is tightly cropped around one TeX label.
    const pages = labels.map(label => {
      const body = label.startsWith('$') && label.endsWith('$') ? label : `$${label}$`;
      return [
        `\\setbox0=\\hbox{${sizeCmd}${body}}`,
        '\\pdfpagewidth=\\dimexpr\\wd0+2pt\\relax',
        '\\pdfpageheight=\\dimexpr\\ht0+\\dp0+2pt\\relax',
        '\\shipout\\vbox{\\kern-1in\\kern1pt\\hbox{\\kern-1in\\kern1pt\\box0}}',
      ].join('\n');
    });

    const texSource = [
      '\\documentclass{article}',
      '\\usepackage{amsmath}',
      '\\usepackage{amssymb}',
      '\\pagestyle{empty}',
      '\\begin{document}',
      ...pages,
      '\\end{document}',
      '',
    ].join('\n');

    const texPath = path.join(tempDir, 'glyphs.tex');
    await fs.promises.writeFile(texPath, texSource, 'utf8');
    await runProcess(pdflatex, ['-interaction=nonstopmode', '-halt-on-error', 'glyphs.tex'], {
      cwd: tempDir,
      timeoutMs,
    });

    const pdfPath = path.join(tempDir, 'glyphs.pdf');
    for (let i = 0; i < labels.length; i += 1) {
      const label = labels[i];
      const svgPath = path.join(tempDir, `g_${i + 1}.svg`);
      await runProcess(pdftocairo, ['-svg', '-f', String(i + 1), '-l', String(i + 1), pdfPath, svgPath], {
        cwd: tempDir,
        timeoutMs,
      });
      const svg = await fs.promises.readFile(svgPath, 'utf8');
      const parsed = parseCairoGlyphSvg(svg, glyphCacheKey(label, fontSizePt));
      if (parsed) {
        result.set(label, parsed);
      }
    }
    return result;
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function parseCairoGlyphSvg(svg: string, uniqueSeed: string): CachedTexGlyph | undefined {
  const openEnd = svg.indexOf('>', svg.indexOf('<svg'));
  const closeStart = svg.lastIndexOf('</svg>');
  if (openEnd < 0 || closeStart < 0 || closeStart <= openEnd) {
    return undefined;
  }

  const header = svg.slice(0, openEnd + 1);
  const innerAll = svg.slice(openEnd + 1, closeStart);
  const vbMatch = header.match(/viewBox="([^"]+)"/);
  const widthMatch = header.match(/width="([\d.]+)(?:pt)?"/);
  const heightMatch = header.match(/height="([\d.]+)(?:pt)?"/);
  const defsMatch = innerAll.match(/<defs>([\s\S]*?)<\/defs>/);
  const bodyRaw = (defsMatch ? innerAll.replace(defsMatch[0], '') : innerAll).trim();
  if (!bodyRaw) {
    return undefined;
  }

  const prefix = `tg_${crypto.createHash('sha1').update(uniqueSeed).digest('hex').slice(0, 10)}_`;
  const rewriteIds = (fragment: string) => fragment
    .replace(/\bid="([^"]+)"/g, `id="${prefix}$1"`)
    .replace(/xlink:href="#([^"]+)"/g, `xlink:href="#${prefix}$1"`)
    .replace(/\bhref="#([^"]+)"/g, `href="#${prefix}$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${prefix}$1)`)
    .replace(/fill="rgb\(0%,\s*0%,\s*0%\)"/g, 'fill="currentColor"');

  const vbParts = vbMatch ? vbMatch[1].trim().split(/\s+/).map(Number) : [0, 0, 10, 10];
  const widthPt = widthMatch ? Number(widthMatch[1]) : (vbParts[2] || 10);
  const heightPt = heightMatch ? Number(heightMatch[1]) : (vbParts[3] || 10);

  return {
    widthPt,
    heightPt,
    viewBox: vbMatch ? vbMatch[1] : `0 0 ${widthPt} ${heightPt}`,
    defs: defsMatch ? rewriteIds(defsMatch[1]) : '',
    body: rewriteIds(bodyRaw),
  };
}
