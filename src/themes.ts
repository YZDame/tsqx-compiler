import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export type TsqxThemePreset = typeof TSQX_THEME_PRESETS[number];
export type TsqxThemeSetting = 'auto' | TsqxThemePreset;
export type TsqxScaleSetting = 'default' | 'compact' | 'standard' | 'wide';

export const TSQX_THEME_PRESETS = [
  'none', 'latte', 'tol-muted', 'okabe-ito', 'okabe-ito-v1', 'matlab', 'colormath',
  'classic', 'print', 'flexoki', 'slides', 'evan',
] as const;

export const TSQX_SCALE_SIZES: Readonly<Record<Exclude<TsqxScaleSetting, 'default'>, string>> = {
  compact: '5.5cm',
  standard: '7.5cm',
  wide: '11.5cm',
};

export const DEFAULT_LDGEO_PATH = path.resolve(__dirname, '..', 'assets', 'ldgeo.asy');

const PROJECT_YAML_THEME_RE = /^\s*tsqx_theme\s*:\s*["']?([A-Za-z0-9_-]+)["']?\s*(?:#.*)?$/;

const LDGEO_FEATURE_RE = new RegExp(
  [
    String.raw`(?:\/\s*[^#\n]*\b(?:given|aux|aux2|key|accent|circ|circ2|mark|fill1|fill2|fillkey|maintri|incirc|related|claim)\b)`,
    String.raw`\b(?:otherPt|other|perpPt|paraPt|bisectorPt|extBisectorPt|tangentPt|tangentPtR|rightanglemark|anglemark|pathtick|radicalAxis|check_perp|check_parallel|check_collinear|check_cyclic|check_on_circle|check_equal_dist)\b`,
  ].join('|')
);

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

export function isThemePreset(value: unknown): value is TsqxThemePreset {
  return typeof value === 'string' && (TSQX_THEME_PRESETS as readonly string[]).includes(value);
}

export function normalizeThemeSetting(value: unknown): TsqxThemeSetting {
  if (value === 'auto') {
    return 'auto';
  }
  return isThemePreset(value) ? value : 'auto';
}

export function normalizeScaleSetting(value: unknown): TsqxScaleSetting {
  if (value === 'compact' || value === 'standard' || value === 'wide') {
    return value;
  }
  return 'default';
}

export const DEFAULT_SEMANTIC_THEME = 'okabe-ito';

export function usesLdgeoFeatures(source: string): boolean {
  return LDGEO_FEATURE_RE.test(source.replace(/"(?:\\.|[^"\\\n])*"|#.*|\/\/.*/g, ''));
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

export function inlineLdgeoIntoAsy(asySource: string, ldgeoPath: string, theme: Exclude<TsqxThemePreset, 'none'>): string {
  const ldgeoCode = readLdgeoCached(ldgeoPath).content
    .trim()
    .replace(/applytheme\(_ldgeo_init_theme\(\)\);/, `applytheme("${theme}");`);

  const block = [
    '',
    `// --- Begin inlined ldgeo.asy (theme: ${theme}) ---`,
    ldgeoCode,
    '// --- End inlined ldgeo.asy ---',
    '',
  ].join('\n');

  const sizeMatch = /^size\([^)]*\);\s*$/m.exec(asySource);
  if (sizeMatch && sizeMatch.index !== undefined) {
    const insertAt = sizeMatch.index + sizeMatch[0].length;
    return `${asySource.slice(0, insertAt)}${block}${asySource.slice(insertAt)}`;
  }
  return `${block}\n${asySource}`;
}
