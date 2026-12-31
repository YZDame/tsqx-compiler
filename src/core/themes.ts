// Pure theme definitions, semantic pens, and platform-independent ldgeo helpers.
// Zero Node.js / VS Code dependencies so browser and Node builds match exactly.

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

export const DEFAULT_SEMANTIC_THEME: TsqxThemePreset = 'okabe-ito';

const LDGEO_FEATURE_RE = new RegExp(
  [
    String.raw`(?:\/\s*[^#\n]*\b(?:given|aux|aux2|key|accent|circ|circ2|mark|fill1|fill2|fillkey|maintri|incirc|related|claim)\b)`,
    String.raw`\b(?:otherPt|other|perpPt|paraPt|bisectorPt|extBisectorPt|tangentPt|tangentPtR|rightanglemark|anglemark|pathtick|radicalAxis|check_perp|check_parallel|check_collinear|check_cyclic|check_on_circle|check_equal_dist)\b`,
  ].join('|')
);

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

export function usesLdgeoFeatures(source: string): boolean {
  return LDGEO_FEATURE_RE.test(source.replace(/"(?:\\.|[^"\\\n])*"|#.*|\/\/.*/g, ''));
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

export function stripInlinedLdgeoBlocks(asySource: string): { cleaned: string; hadMarkers: boolean } {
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

export function inlineLdgeoContentIntoAsy(
  asySource: string,
  ldgeoCode: string,
  theme: TsqxThemePreset
): string {
  const { cleaned, hadMarkers } = stripInlinedLdgeoBlocks(asySource);
  if (theme === 'none') {
    return hadMarkers ? cleaned : asySource;
  }

  const normalizedLdgeo = ldgeoCode
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/applytheme\(_ldgeo_init_theme\(\)\);/, `applytheme("${theme}");`);

  const block = [
    `// --- Begin inlined ldgeo.asy (theme: ${theme}) ---`,
    normalizedLdgeo,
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

export interface PenValue {
  readonly kind: 'pen';
  readonly color?: string;
  readonly width?: number;
  readonly dash?: readonly number[];
  readonly opacity?: number;
  readonly fontSizePt?: number;
}

export interface ThemeSpec {
  readonly defaultColor: string;
  readonly defaultWidth: number;
  readonly fontSizePt: number;
  readonly dotFactor: number;
  readonly pens: Readonly<Record<string, PenValue>>;
}

const CM_TO_PT = 72 / 2.54;
const MM_TO_PT = 72 / 25.4;
const IN_TO_PT = 72;

export const NAMED_COLORS: Readonly<Record<string, string>> = {
  black: '#000000',
  white: '#FFFFFF',
  gray: '#808080',
  grey: '#808080',
  palegray: '#F2F2F2',
  palegrey: '#F2F2F2',
  lightgray: '#E6E6E6',
  lightgrey: '#E6E6E6',
  mediumgray: '#BFBFBF',
  mediumgrey: '#BFBFBF',
  heavygray: '#404040',
  heavygrey: '#404040',
  deepgray: '#1A1A1A',
  deepgrey: '#1A1A1A',
  darkgray: '#0D0D0D',
  darkgrey: '#0D0D0D',
  red: '#FF0000',
  green: '#00FF00',
  blue: '#0000FF',
  cyan: '#00FFFF',
  magenta: '#FF00FF',
  yellow: '#FFFF00',
  orange: '#FF8000',
  purple: '#800080',
  brown: '#800000', // Asymptote plain_pens.asy: brown = deepred = rgb(0.5,0,0)
  pink: '#FF8080',
  olive: '#808000',
  lightred: '#FF8080',
  lightgreen: '#80FF80',
  lightblue: '#8080FF',
  lightcyan: '#80FFFF',
  lightmagenta: '#FF80FF',
  lightyellow: '#FFFF80',
  palered: '#FFCCCC',
  palegreen: '#CCFFCC',
  paleblue: '#CCCCFF',
  palecyan: '#CCFFFF',
  paleyellow: '#FFFFCC',
  darkred: '#800000',
  darkgreen: '#008000',
  darkblue: '#000080',
  darkcyan: '#008080',
  darkmagenta: '#800080',
  deepred: '#990000',
  deepgreen: '#009900',
  deepblue: '#000099',
  deepcyan: '#009999',
  heavyred: '#B30000',
  heavygreen: '#00B300',
  heavyblue: '#0000B3',
  heavycyan: '#00B3B3',
  royalblue: '#4169E1',
  forestgreen: '#228B22',
};

export function makePen(color?: string, width?: number, dash?: readonly number[], opacity?: number): PenValue {
  return { kind: 'pen', color, width, dash, opacity };
}

export function grayHex(level: number): string {
  const c = Math.max(0, Math.min(255, Math.round(level * 255)));
  const h = c.toString(16).padStart(2, '0');
  return `#${h}${h}${h}`;
}

export const DASHED = [4, 4] as const;
export const DOTTED = [0.8, 2.4] as const;

function atlasTheme(given: string, aux: string, key: string, accent: string, circ: string, circ2: string): ThemeSpec {
  return {
    defaultColor: given, defaultWidth: 0.75, fontSizePt: 9.5, dotFactor: 4.2,
    pens: {
      given: makePen(given, 0.75),
      aux: makePen(aux, 0.55, DASHED),
      aux2: makePen(aux, 0.55, DOTTED),
      key: makePen(key, 1.05),
      accent: makePen(accent, 0.95),
      circ: makePen(circ, 0.70),
      circ2: makePen(circ2, 0.70),
      mark: makePen(aux, 0.50),
      fill1: makePen(circ, undefined, undefined, 0.10),
      fill2: makePen(circ2, undefined, undefined, 0.10),
      fillkey: makePen(key, undefined, undefined, 0.10),
    },
  };
}

const originalOkabeIto = atlasTheme('#222222', '#808080', '#D55E00', '#A66B00', '#0072B2', '#009E73');

export const THEME_SPECS: Readonly<Record<TsqxThemePreset, ThemeSpec>> = {
  none: {
    defaultColor: '#000000',
    defaultWidth: 0.5,
    fontSizePt: 10,
    dotFactor: 6,
    pens: {},
  },
  latte: atlasTheme('#4C4F69', '#8C8FA1', '#D20F39', '#8839EF', '#1E66F5', '#31801E'),
  'tol-muted': atlasTheme('#25262B', '#808080', '#882255', '#AA4499', '#332288', '#117733'),
  'okabe-ito-v1': originalOkabeIto,
  'okabe-ito': {
    ...originalOkabeIto,
    pens: {
      ...originalOkabeIto.pens,
      incirc: originalOkabeIto.pens.circ2,
      circ2: makePen('#009E73', 0.52),
      mark: makePen('#555555', 0.55),
    },
  },
  matlab: atlasTheme('#222222', '#808080', '#D95319', '#7E2F8E', '#0072BD', '#567E1E'),
  evan: {
    defaultColor: '#000000', defaultWidth: 0.75, fontSizePt: 9.5, dotFactor: 4.2,
    pens: {
      given: makePen('#000000', 0.75),
      aux: makePen('#808080', 0.55, DOTTED),
      aux2: makePen('#999999', 0.55, DASHED),
      key: makePen('#FF0000', 1.05),
      accent: makePen('#FF8000', 0.95),
      circ: makePen('#0000FF', 0.70),
      circ2: makePen('#0000FF', 0.70),
      mark: makePen('#000000', 0.50),
      fill1: makePen('#80FFFF', undefined, undefined, 0.20),
      fill2: makePen('#BFBFFF', undefined, undefined, 0.20),
      fillkey: makePen('#80FF80', undefined, undefined, 0.20),
      maintri: makePen('#FF0000', 1.30),
      incirc: makePen('#FF0000', 0.70),
      related: makePen(NAMED_COLORS.brown, 0.75),
    },
  },
  classic: {
    defaultColor: '#1E242B',
    defaultWidth: 0.75,
    fontSizePt: 9.5,
    dotFactor: 4.2,
    pens: {
      given: makePen('#1E242B', 0.75),
      aux: makePen('#7A828C', 0.55, DASHED),
      aux2: makePen('#8B949E', 0.55, DOTTED),
      key: makePen('#C81E3A', 1.05),
      accent: makePen('#C86D14', 0.95),
      circ: makePen('#1B4F9C', 0.70),
      circ2: makePen('#1B7A4E', 0.70),
      mark: makePen('#4A5568', 0.50),
      fill1: makePen('#6BA8E5', undefined, undefined, 0.08),
      fill2: makePen('#5AC28D', undefined, undefined, 0.11),
      fillkey: makePen('#E85D75', undefined, undefined, 0.12),
    },
  },
  print: {
    defaultColor: '#000000',
    defaultWidth: 0.75,
    fontSizePt: 9.5,
    dotFactor: 4.2,
    pens: {
      given: makePen('#000000', 0.75),
      aux: makePen(grayHex(0.35), 0.52, [4, 2.8]),
      aux2: makePen(grayHex(0.40), 0.55, [1.2, 2.2]),
      key: makePen('#000000', 1.45),
      accent: makePen(grayHex(0.18), 1.05, [6, 2, 1.5, 2]),
      circ: makePen('#000000', 0.65),
      circ2: makePen(grayHex(0.30), 0.65, [5, 2.5]),
      mark: makePen(grayHex(0.25), 0.50),
      fill1: makePen(grayHex(0.94), undefined, undefined, 1),
      fill2: makePen(grayHex(0.86), undefined, undefined, 1),
      fillkey: makePen(grayHex(0.78), undefined, undefined, 1),
    },
  },
  flexoki: {
    defaultColor: '#100F0F',
    defaultWidth: 0.75,
    fontSizePt: 9.5,
    dotFactor: 4.2,
    pens: {
      given: makePen('#100F0F', 0.75),
      aux: makePen('#878580', 0.55, DASHED),
      aux2: makePen('#9F9D96', 0.55, DOTTED),
      key: makePen('#AF3029', 1.05),
      accent: makePen('#BC5215', 0.95),
      circ: makePen('#205EA6', 0.70),
      circ2: makePen('#66800B', 0.70),
      mark: makePen('#575653', 0.50),
      fill1: makePen('#D0A215', undefined, undefined, 0.10),
      fill2: makePen('#24837B', undefined, undefined, 0.11),
      fillkey: makePen('#D14D41', undefined, undefined, 0.12),
    },
  },
  colormath: {
    defaultColor: '#1B2028',
    defaultWidth: 0.75,
    fontSizePt: 9.5,
    dotFactor: 4.2,
    pens: {
      given: makePen('#1B2028', 0.75),
      aux: makePen('#7A808A', 0.55, DASHED),
      aux2: makePen('#8D939C', 0.55, DOTTED),
      key: makePen('#973F05', 1.05),
      accent: makePen('#802487', 0.95),
      circ: makePen('#08468B', 0.70),
      circ2: makePen('#0B582B', 0.70),
      mark: makePen('#4D5560', 0.50),
      fill1: makePen('#08468B', undefined, undefined, 0.08),
      fill2: makePen('#0B582B', undefined, undefined, 0.09),
      fillkey: makePen('#802487', undefined, undefined, 0.10),
    },
  },
  slides: {
    defaultColor: '#14181F',
    defaultWidth: 1.05,
    fontSizePt: 11,
    dotFactor: 5.0,
    pens: {
      given: makePen('#14181F', 1.05),
      aux: makePen('#6B7280', 0.80, DASHED),
      aux2: makePen('#7D8590', 0.80, DOTTED),
      key: makePen('#A34315', 1.55),
      accent: makePen('#B91C1C', 1.35),
      circ: makePen('#245DA8', 1.05),
      circ2: makePen('#15803D', 1.00),
      mark: makePen('#374151', 0.75),
      fill1: makePen('#245DA8', undefined, undefined, 0.10),
      fill2: makePen('#15803D', undefined, undefined, 0.11),
      fillkey: makePen('#A34315', undefined, undefined, 0.13),
    },
  },
};

// Object role and proof status are independent of the selected palette.
export function semanticPens(theme: TsqxThemePreset): Readonly<Record<string, PenValue>> {
  const pens = THEME_SPECS[theme].pens;
  if (theme === 'none') {
    return pens;
  }
  return {
    maintri: pens.given,
    incirc: pens.circ2,
    related: pens.accent,
    claim: { ...pens.key, dash: DASHED },
    ...pens,
  };
}

export function parseSizeToPt(sizeArg?: string): number {
  if (!sizeArg) {
    return 8 * CM_TO_PT;
  }
  const s = sizeArg.trim();
  const match = /^([\d.]+)\s*(cm|mm|in|pt|bp)?$/i.exec(s);
  if (!match) {
    return 8 * CM_TO_PT;
  }
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) {
    return 8 * CM_TO_PT;
  }
  switch ((match[2] || 'pt').toLowerCase()) {
    case 'cm': return value * CM_TO_PT;
    case 'mm': return value * MM_TO_PT;
    case 'in': return value * IN_TO_PT;
    default: return value;
  }
}
