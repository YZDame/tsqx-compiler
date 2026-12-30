import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TsqxThemePreset } from './themes';

export const ARTIFACT_CACHE_VERSION = 'v2';
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024; // 100 MiB

export interface ArtifactCacheKeyInput {
  asySource: string;
  theme: TsqxThemePreset;
  ldgeoHash: string;
  standalone: boolean;
  engineTag?: string;
  themeScriptHash?: string;
}

/**
 * Strip Asymptote line comments (`// ...`) and block comments (`/* ... *\/`) outside
 * string literals and collapse empty lines so comment/whitespace-only edits share
 * the exact same semantic cache key.
 */
export function canonicalizeAsyForCache(asySource: string): string {
  const out: string[] = [];
  const len = asySource.length;
  let i = 0;
  let inString: '"' | "'" | undefined;

  while (i < len) {
    const ch = asySource[i];
    const next = i + 1 < len ? asySource[i + 1] : '';

    if (inString) {
      out.push(ch);
      if (ch === '\\' && inString === "'" && i + 1 < len) {
        out.push(next);
        i += 2;
        continue;
      }
      if (ch === inString) {
        inString = undefined;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inString = ch;
      out.push(ch);
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && asySource[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(asySource[i] === '*' && asySource[i + 1] === '/')) {
        i += 1;
      }
      i = Math.min(len, i + 2);
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out
    .join('')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .join('\n');
}

export function computeArtifactCacheKey(input: ArtifactCacheKeyInput): string {
  const canonicalAsy = canonicalizeAsyForCache(input.asySource);
  const hash = crypto
    .createHash('sha256')
    .update(ARTIFACT_CACHE_VERSION)
    .update('\0')
    .update(input.engineTag ?? 'asy')
    .update('\0')
    .update(input.theme)
    .update('\0')
    .update(input.standalone ? '1' : '0')
    .update('\0')
    .update(input.ldgeoHash);
  if (input.themeScriptHash && input.themeScriptHash !== 'none') {
    hash.update('\0').update('theme-script:').update(input.themeScriptHash);
  }
  return hash
    .update('\0')
    .update(canonicalAsy)
    .digest('hex')
    .slice(0, 32);
}

export class ArtifactCache {
  private evictionInFlight = false;

  constructor(
    private readonly cacheDir: string,
    private readonly maxBytes = DEFAULT_MAX_BYTES
  ) {}

  get directory(): string {
    return this.cacheDir;
  }

  getPdfPath(key: string): string {
    return path.join(this.cacheDir, `${key}.pdf`);
  }

  getSvgPath(key: string): string {
    return path.join(this.cacheDir, `${key}.svg`);
  }

  async hasPdf(key: string): Promise<boolean> {
    return isNonEmptyFile(this.getPdfPath(key));
  }

  async hasSvg(key: string): Promise<boolean> {
    return isNonEmptyFile(this.getSvgPath(key));
  }

  async materializePdf(key: string, targetPdfPath: string): Promise<boolean> {
    const cachedPath = this.getPdfPath(key);
    if (!(await isNonEmptyFile(cachedPath))) {
      return false;
    }
    await copyFileAtomic(cachedPath, targetPdfPath);
    this.touchAsync(cachedPath);
    return true;
  }

  async materializeSvg(
    key: string,
    targetSvgPath: string,
    shouldPublish?: () => boolean
  ): Promise<boolean> {
    const cachedPath = this.getSvgPath(key);
    if (!(await isNonEmptyFile(cachedPath))) {
      return false;
    }
    await copyFileAtomic(cachedPath, targetSvgPath, shouldPublish);
    this.touchAsync(cachedPath);
    return true;
  }

  async readSvg(key: string): Promise<string | undefined> {
    const cachedPath = this.getSvgPath(key);
    try {
      const content = await fs.promises.readFile(cachedPath, 'utf8');
      if (!content.trim()) {
        return undefined;
      }
      this.touchAsync(cachedPath);
      return content;
    } catch {
      return undefined;
    }
  }

  async putPdf(key: string, sourcePdfPath: string): Promise<void> {
    if (!(await isNonEmptyFile(sourcePdfPath))) {
      return;
    }
    await fs.promises.mkdir(this.cacheDir, { recursive: true });
    await copyFileAtomic(sourcePdfPath, this.getPdfPath(key));
    this.scheduleEviction();
  }

  async putSvg(key: string, svgContent: string): Promise<void> {
    if (!svgContent.trim()) {
      return;
    }
    await fs.promises.mkdir(this.cacheDir, { recursive: true });
    await writeFileAtomic(this.getSvgPath(key), svgContent);
    this.scheduleEviction();
  }

  async putSvgFromFile(key: string, sourceSvgPath: string): Promise<void> {
    if (!(await isNonEmptyFile(sourceSvgPath))) {
      return;
    }
    await fs.promises.mkdir(this.cacheDir, { recursive: true });
    await copyFileAtomic(sourceSvgPath, this.getSvgPath(key));
    this.scheduleEviction();
  }

  async clear(): Promise<void> {
    await fs.promises.rm(this.cacheDir, { recursive: true, force: true });
  }

  private touchAsync(filePath: string): void {
    const now = new Date();
    void fs.promises.utimes(filePath, now, now).catch(() => undefined);
  }

  private scheduleEviction(): void {
    if (this.evictionInFlight) {
      return;
    }
    this.evictionInFlight = true;
    void this.evictIfNeeded().finally(() => {
      this.evictionInFlight = false;
    });
  }

  async evictIfNeeded(): Promise<void> {
    let entries: string[];
    try {
      entries = await fs.promises.readdir(this.cacheDir);
    } catch {
      return;
    }

    const files: Array<{ filePath: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;
    for (const name of entries) {
      if (name.startsWith('.')) {
        continue;
      }
      const filePath = path.join(this.cacheDir, name);
      try {
        const stat = await fs.promises.stat(filePath);
        if (stat.isFile()) {
          totalBytes += stat.size;
          files.push({ filePath, size: stat.size, mtimeMs: stat.mtimeMs });
        }
      } catch {
        // Ignore entries removed concurrently.
      }
    }

    if (totalBytes <= this.maxBytes) {
      return;
    }

    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const targetBytes = Math.floor(this.maxBytes * 0.8);
    for (const entry of files) {
      if (totalBytes <= targetBytes) {
        break;
      }
      await fs.promises.rm(entry.filePath, { force: true }).catch(() => undefined);
      totalBytes -= entry.size;
    }
  }
}

async function isNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function copyFileAtomic(
  sourcePath: string,
  destinationPath: string,
  shouldPublish?: () => boolean
): Promise<void> {
  const dir = path.dirname(destinationPath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(destinationPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  try {
    await fs.promises.copyFile(sourcePath, tempPath);
    if (!shouldPublish || shouldPublish()) {
      await renameWithWindowsFallback(tempPath, destinationPath);
    }
  } finally {
    await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
  }
}

async function writeFileAtomic(destinationPath: string, content: string): Promise<void> {
  const dir = path.dirname(destinationPath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(destinationPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`);
  try {
    await fs.promises.writeFile(tempPath, content, 'utf8');
    await renameWithWindowsFallback(tempPath, destinationPath);
  } catch (error) {
    await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function renameWithWindowsFallback(sourcePath: string, destinationPath: string): Promise<void> {
  try {
    await fs.promises.rename(sourcePath, destinationPath);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (process.platform !== 'win32' || (code !== 'EEXIST' && code !== 'EPERM')) {
      throw error;
    }
    await fs.promises.rm(destinationPath, { force: true });
    await fs.promises.rename(sourcePath, destinationPath);
  }
}
