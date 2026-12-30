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

const PREAMBLE_LINE_RE = /^[ \t]*(?:import\s+[^;]+;|access\s+[^;]+;|size\([^;]*\);|usepackage\([^;]*\);|settings\.[A-Za-z_][A-Za-z0-9_]*\s*=[^;]+;)[ \t]*(?:\/\/.*)?$/;
const BEGIN_LDGEO_MARKER_RE = /^\/\/ --- Begin inlined ldgeo\.asy \(theme: [^)\r\n]+\) ---[ \t]*$/;
const END_LDGEO_MARKER_RE = /^\/\/ --- End inlined ldgeo\.asy ---[ \t]*$/;

function scanBlockCommentState(line: string, inBlockComment: boolean): boolean {
  let i = 0;
  while (i < line.length) {
    if (inBlockComment) {
      const endPos = line.indexOf('*/', i);
      if (endPos < 0) {
        return true;
      }
      inBlockComment = false;
      i = endPos + 2;
      continue;
    }
    const ch = line[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < line.length) {
        if (line[i] === '\\') {
          i += 2;
        } else if (line[i] === quote) {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === '/' && i + 1 < line.length) {
      if (line[i + 1] === '/') {
        return false;
      }
      if (line[i + 1] === '*') {
        inBlockComment = true;
        i += 2;
        continue;
      }
    }
    i += 1;
  }
  return inBlockComment;
}

function stripInlinedLdgeoBlocks(asySource: string): { cleaned: string; hadMarkers: boolean } {
  const lines = asySource.replace(/\r\n?/g, '\n').split(/(?<=\n)/);
  let hadMarkers = false;
  while (true) {
    let inBlockComment = false;
    let startIdx: number | undefined;
    let endIdx: number | undefined;
    for (let idx = 0; idx < lines.length; idx += 1) {
      const stripped = lines[idx].replace(/\n$/, '');
      if (!inBlockComment) {
        if (startIdx === undefined && BEGIN_LDGEO_MARKER_RE.test(stripped)) {
          startIdx = idx;
          continue;
        }
        if (startIdx !== undefined && END_LDGEO_MARKER_RE.test(stripped)) {
          endIdx = idx + 1;
          break;
        }
      }
      inBlockComment = scanBlockCommentState(stripped, inBlockComment);
    }
    if (startIdx === undefined) {
      break;
    }
    if (endIdx === undefined) {
      throw new Error("Unclosed '// --- Begin inlined ldgeo.asy ...' marker block");
    }
    lines.splice(startIdx, endIdx - startIdx);
    hadMarkers = true;
  }
  return { cleaned: lines.join(''), hadMarkers };
}

function findPreambleEndIndex(lines: readonly string[]): number {
  let lastPreambleIdx = -1;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx].replace(/\r?\n$/, '');
    if (!line.trim()) {
      continue;
    }
    if (PREAMBLE_LINE_RE.test(line)) {
      lastPreambleIdx = idx;
      continue;
    }
    break;
  }
  return lastPreambleIdx + 1;
}

export function inlineLdgeoIntoAsy(asySource: string, ldgeoPath: string, theme: TsqxThemePreset): string {
  const { cleaned, hadMarkers } = stripInlinedLdgeoBlocks(asySource);
  if (theme === 'none') {
    return hadMarkers ? cleaned : asySource;
  }

  const ldgeoCode = readLdgeoCached(ldgeoPath).content
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/applytheme\(_ldgeo_init_theme\(\)\);/, `applytheme("${theme}");`);

  const block = [
    `// --- Begin inlined ldgeo.asy (theme: ${theme}) ---`,
    ldgeoCode,
    '// --- End inlined ldgeo.asy ---',
    '',
  ].join('\n');

  const lines = cleaned.split(/(?<=\n)/);
  const insertIdx = findPreambleEndIndex(lines);
  let prefix = lines.slice(0, insertIdx).join('');
  const suffix = lines.slice(insertIdx).join('');
  if (prefix && !prefix.endsWith('\n')) {
    prefix += '\n';
  }
  return `${prefix}${block}${suffix}`;
}
