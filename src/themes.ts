import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_SEMANTIC_THEME,
  inlineLdgeoContentIntoAsy,
  isThemePreset,
  normalizeScaleSetting,
  normalizeThemeSetting,
  stripInlinedLdgeoBlocks,
  TSQX_SCALE_SIZES,
  TSQX_THEME_PRESETS,
  usesLdgeoFeatures,
  type TsqxScaleSetting,
  type TsqxThemePreset,
  type TsqxThemeSetting,
} from './core/themes';

export {
  DEFAULT_SEMANTIC_THEME,
  inlineLdgeoContentIntoAsy,
  isThemePreset,
  normalizeScaleSetting,
  normalizeThemeSetting,
  stripInlinedLdgeoBlocks,
  TSQX_SCALE_SIZES,
  TSQX_THEME_PRESETS,
  usesLdgeoFeatures,
  type TsqxScaleSetting,
  type TsqxThemePreset,
  type TsqxThemeSetting,
};

export const DEFAULT_LDGEO_PATH = path.resolve(__dirname, '..', 'assets', 'ldgeo.asy');

const PROJECT_YAML_THEME_RE = /^\s*tsqx_theme\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*(?:#.*)?$/;

interface CachedLdgeo {
  mtimeMs: number;
  size: number;
  content: string;
  sha256: string;
}

const ldgeoCache = new Map<string, CachedLdgeo>();
const projectThemeCache = new Map<string, { value: TsqxThemePreset | undefined; checkedAt: number }>();
const PROJECT_THEME_CACHE_TTL_MS = 2000;

export function invalidateThemeCache(): void {
  projectThemeCache.clear();
  ldgeoCache.clear();
}

export function readLdgeoCached(ldgeoPath: string): { content: string; sha256: string } {
  const resolved = path.resolve(ldgeoPath);
  const stat = fs.statSync(resolved);
  const cached = ldgeoCache.get(resolved);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return { content: cached.content, sha256: cached.sha256 };
  }
  const content = fs.readFileSync(resolved, 'utf8');
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  ldgeoCache.set(resolved, { mtimeMs: stat.mtimeMs, size: stat.size, content, sha256 });
  return { content, sha256 };
}

export function discoverProjectTheme(tsqxFilePath: string, stopAt?: string, useCache = false): TsqxThemePreset | undefined {
  const startDir = path.resolve(path.dirname(tsqxFilePath));
  const stopDir = stopAt ? path.resolve(stopAt) : undefined;
  const cacheKey = `${path.resolve(tsqxFilePath)}\0${stopDir ?? ''}`;
  if (useCache) {
    const cached = projectThemeCache.get(cacheKey);
    if (cached && Date.now() - cached.checkedAt < PROJECT_THEME_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  let current = startDir;
  let discovered: TsqxThemePreset | undefined;

  while (true) {
    const rcPath = path.join(current, '.tsqxrc.json');
    if (fs.existsSync(rcPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(rcPath, 'utf8')) as { theme?: unknown; fileThemes?: Record<string, unknown> };
        const relative = path.relative(current, tsqxFilePath).split(path.sep).join('/');
        const pin = parsed.fileThemes?.[relative];
        if (isThemePreset(pin)) {
          discovered = pin;
          break;
        }
        if (isThemePreset(parsed.theme)) {
          discovered = parsed.theme;
          break;
        }
      } catch {
        // Ignore malformed .tsqxrc.json and keep walking upward.
      }
    }

    const cardPath = path.join(current, 'project.yaml');
    if (fs.existsSync(cardPath)) {
      try {
        const lines = fs.readFileSync(cardPath, 'utf8').split(/\r?\n/);
        for (const line of lines) {
          const match = line.match(PROJECT_YAML_THEME_RE);
          if (match && isThemePreset(match[1])) {
            discovered = match[1];
            break;
          }
        }
        if (discovered) {
          break;
        }
      } catch {
        // Ignore unreadable project.yaml and keep walking upward.
      }
    }

    if (stopDir && current === stopDir) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  if (useCache) {
    projectThemeCache.set(cacheKey, { value: discovered, checkedAt: Date.now() });
  }
  return discovered;
}

export function resolveEffectiveTheme(
  configured: TsqxThemeSetting | undefined,
  source: string,
  tsqxFilePath: string,
  workspaceRoot?: string,
  useCache = false
): TsqxThemePreset {
  const setting = normalizeThemeSetting(configured);
  if (setting !== 'auto') {
    return setting;
  }
  const projectTheme = discoverProjectTheme(tsqxFilePath, workspaceRoot, useCache);
  if (projectTheme) {
    return projectTheme;
  }
  return usesLdgeoFeatures(source) ? DEFAULT_SEMANTIC_THEME : 'none';
}

export function resolvePythonPath(configured?: string): string {
  const trimmed = configured?.trim();
  if (trimmed) {
    return trimmed;
  }
  const fromEnv = process.env.TSQX_PYTHON?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function expandPathVariables(value: string, tsqxFilePath?: string, workspaceRoot?: string): string {
  let expanded = value;
  if (workspaceRoot) {
    expanded = expanded.replaceAll('${workspaceFolder}', workspaceRoot);
  }
  if (tsqxFilePath) {
    expanded = expanded.replaceAll('${fileDirname}', path.dirname(tsqxFilePath));
  }
  return expanded;
}

export function resolveThemeScriptPath(
  configured?: string,
  tsqxFilePath?: string,
  workspaceRoot?: string
): string | undefined {
  const explicit = configured?.trim();
  if (explicit) {
    const expanded = expandPathVariables(explicit, tsqxFilePath, workspaceRoot);
    if (path.isAbsolute(expanded)) {
      return path.resolve(expanded);
    }
    const base = workspaceRoot || (tsqxFilePath ? path.dirname(tsqxFilePath) : process.cwd());
    return path.resolve(base, expanded);
  }

  const fromEnv = process.env.TSQX_THEME_SCRIPT?.trim();
  if (fromEnv) {
    return path.resolve(fromEnv);
  }

  if (!tsqxFilePath) {
    return undefined;
  }

  const startDir = path.resolve(path.dirname(tsqxFilePath));
  const stopDir = workspaceRoot ? path.resolve(workspaceRoot) : undefined;
  let current = startDir;
  for (let depth = 0; depth < 32; depth += 1) {
    const candidate = path.join(current, 'book', 'scripts', 'tsqx_theme.py');
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
    if (stopDir && current === stopDir) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return undefined;
}

export function inlineLdgeoIntoAsy(asySource: string, ldgeoPath: string, theme: TsqxThemePreset): string {
  if (theme === 'none') {
    return inlineLdgeoContentIntoAsy(asySource, '', theme);
  }
  return inlineLdgeoContentIntoAsy(asySource, readLdgeoCached(ldgeoPath).content, theme);
}
