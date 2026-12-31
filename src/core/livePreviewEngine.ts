import type { DegeneracyFinding } from './constraints.js';
import { DEFAULT_SEMANTIC_THEME, NAMED_COLORS, semanticPens, usesLdgeoFeatures, type TsqxThemePreset } from './themes.js';
import { transpileTsqx } from './transpiler.js';

const nowMs = () => globalThis.performance?.now() ?? Date.now();

export interface Pair {
  x: number;
  y: number;
}

export interface LiveCheckResult {
  name: string;
  message: string;
  passed: boolean;
  detail?: string;
  line?: number;
  residual?: number;
  tolerance?: number;
  condition?: string;
  verificationKind?: 'numerical';
  remediationHint?: string;
}

export interface InstantPreviewResult {
  supported: boolean;
  reason?: string;
  svg?: string;
  checks: LiveCheckResult[];
  degeneracies?: readonly DegeneracyFinding[];
  points: Record<string, Pair>;
  theme: TsqxThemePreset;
  elapsedMs: number;
}

type PolyPath = { kind: 'poly'; points: Pair[]; closed: boolean };
type CirclePath = { kind: 'circle'; center: Pair; radius: number };
type ArcPath = { kind: 'arc'; center: Pair; radius: number; degStart: number; degEnd: number };
export type GeoPath = PolyPath | CirclePath | ArcPath;

type PenStyle = {
  stroke?: string;
  fill?: string;
  strokeWidth: number;
  dash?: string;
  fillOpacity: number;
  strokeOpacity: number;
  dotFactor?: number;
  fontPt?: number;
  nullPen?: boolean;
};

type Value =
  | number
  | string
  | Pair
  | GeoPath
  | GeoPath[]
  | PenStyle
  | { kind: 'transform'; fn: (p: Pair) => Pair }
  | null;

type DrawOp =
  | { kind: 'draw'; path: GeoPath; pen: PenStyle }
  | { kind: 'fill'; path: GeoPath; fillPen: PenStyle; strokePen?: PenStyle }
  | { kind: 'dot'; point: Pair; pen: PenStyle }
  | { kind: 'label'; text: string; point: Pair; direction: Pair; dot: boolean; pen: PenStyle };

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function pair(x: number, y: number): Pair {
  return { x, y };
}
function isPair(v: unknown): v is Pair {
  return typeof v === 'object' && v !== null && 'x' in v && 'y' in v && typeof (v as Pair).x === 'number';
}
function isGeoPath(v: unknown): v is GeoPath {
  return typeof v === 'object' && v !== null && 'kind' in v &&
    ((v as GeoPath).kind === 'poly' || (v as GeoPath).kind === 'circle' || (v as GeoPath).kind === 'arc');
}
function isPen(v: unknown): v is PenStyle {
  return typeof v === 'object' && v !== null && 'strokeWidth' in v;
}

function addP(a: Pair, b: Pair): Pair {
  return { x: a.x + b.x, y: a.y + b.y };
}
function subP(a: Pair, b: Pair): Pair {
  return { x: a.x - b.x, y: a.y - b.y };
}
function scaleP(s: number, a: Pair): Pair {
  return { x: s * a.x, y: s * a.y };
}
function mulP(a: Pair, b: Pair): Pair {
  return { x: a.x * b.x - a.y * b.y, y: a.x * b.y + a.y * b.x };
}
function divP(a: Pair, b: Pair): Pair {
  const denom = b.x * b.x + b.y * b.y;
  if (denom < 1e-24) {
    throw new Error('Division by zero pair');
  }
  return { x: (a.x * b.x + a.y * b.y) / denom, y: (a.y * b.x - a.x * b.y) / denom };
}
function absP(a: Pair): number {
  return Math.hypot(a.x, a.y);
}
function dotP(a: Pair, b: Pair): number {
  return a.x * b.x + a.y * b.y;
}
function unitP(a: Pair): Pair {
  const d = absP(a);
  if (d < 1e-14) {
    throw new Error('unit() of zero vector');
  }
  return { x: a.x / d, y: a.y / d };
}
function dirDeg(deg: number): Pair {
  const r = deg * DEG_TO_RAD;
  return { x: Math.cos(r), y: Math.sin(r) };
}
function degP(a: Pair): number {
  return Math.atan2(a.y, a.x) * RAD_TO_DEG;
}
function rotDeg(deg: number, origin?: Pair): (p: Pair) => Pair {
  const r = deg * DEG_TO_RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return (p: Pair) => {
    const q = origin ? subP(p, origin) : p;
    const rotated = { x: c * q.x - s * q.y, y: s * q.x + c * q.y };
    return origin ? addP(origin, rotated) : rotated;
  };
}

function footPt(P: Pair, A: Pair, B: Pair): Pair {
  const u = subP(B, A);
  const denom = dotP(u, u);
  if (denom < 1e-24) {
    throw new Error('foot: degenerate line');
  }
  const t = dotP(subP(P, A), u) / denom;
  return addP(A, scaleP(t, u));
}

function circumcenterPt(A: Pair, B: Pair, C: Pair): Pair {
  const u = subP(B, A);
  const v = subP(C, A);
  const det = 2 * (u.x * v.y - u.y * v.x);
  if (Math.abs(det) < 1e-12) {
    throw new Error('circumcenter: collinear points');
  }
  const u2 = dotP(u, u);
  const v2 = dotP(v, v);
  return addP(A, {
    x: (v.y * u2 - u.y * v2) / det,
    y: (u.x * v2 - v.x * u2) / det,
  });
}

function extensionPt(A: Pair, B: Pair, C: Pair, D: Pair): Pair {
  const u = subP(B, A);
  const v = subP(D, C);
  const det = u.x * v.y - u.y * v.x;
  if (Math.abs(det) < 1e-12) {
    throw new Error('extension: parallel or degenerate lines');
  }
  const ac = subP(C, A);
  const t = (ac.x * v.y - ac.y * v.x) / det;
  return addP(A, scaleP(t, u));
}

function orthocenterPt(A: Pair, B: Pair, C: Pair): Pair {
  return extensionPt(A, footPt(A, B, C), B, footPt(B, C, A));
}

function centroidPt(A: Pair, B: Pair, C: Pair): Pair {
  return { x: (A.x + B.x + C.x) / 3, y: (A.y + B.y + C.y) / 3 };
}

function incenterPt(A: Pair, B: Pair, C: Pair): Pair {
  const a = absP(subP(B, C));
  const b = absP(subP(C, A));
  const c = absP(subP(A, B));
  const sum = a + b + c;
  if (sum < 1e-12) {
    throw new Error('incenter: degenerate triangle');
  }
  return {
    x: (a * A.x + b * B.x + c * C.x) / sum,
    y: (a * A.y + b * B.y + c * C.y) / sum,
  };
}

function lineCircleIntersections(A: Pair, B: Pair, O: Pair, r: number, segmentOnly: boolean): Pair[] {
  const d = subP(B, A);
  const f = subP(A, O);
  const a = dotP(d, d);
  if (a < 1e-24) {
    return [];
  }
  const b = 2 * dotP(f, d);
  const c = dotP(f, f) - r * r;
  let disc = b * b - 4 * a * c;
  if (disc < -1e-9 * a * r * r) {
    return [];
  }
  if (disc < 0) {
    disc = 0;
  }
  const sqrtDisc = Math.sqrt(disc);
  const ts = sqrtDisc < 1e-12 ? [-b / (2 * a)] : [(-b - sqrtDisc) / (2 * a), (-b + sqrtDisc) / (2 * a)];
  const hits: Pair[] = [];
  for (const t of ts) {
    if (!segmentOnly || (t >= -1e-9 && t <= 1 + 1e-9)) {
      hits.push(addP(A, scaleP(t, d)));
    }
  }
  return hits;
}

function circleCircleIntersections(O1: Pair, r1: number, O2: Pair, r2: number): Pair[] {
  const dVec = subP(O2, O1);
  const d = absP(dVec);
  if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) {
    return [];
  }
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(h2);
  const u = scaleP(1 / d, dVec);
  const p = addP(O1, scaleP(a, u));
  const perp = { x: -u.y, y: u.x };
  if (h < 1e-12) {
    return [p];
  }
  return [addP(p, scaleP(h, perp)), subP(p, scaleP(h, perp))];
}

function lineSegSegIntersections(A: Pair, B: Pair, C: Pair, D: Pair): Pair[] {
  const u = subP(B, A);
  const v = subP(D, C);
  const det = u.x * v.y - u.y * v.x;
  if (Math.abs(det) < 1e-12) {
    return [];
  }
  const ac = subP(C, A);
  const t = (ac.x * v.y - ac.y * v.x) / det;
  const s = (ac.x * u.y - ac.y * u.x) / det;
  if (t >= -1e-9 && t <= 1 + 1e-9 && s >= -1e-9 && s <= 1 + 1e-9) {
    return [addP(A, scaleP(t, u))];
  }
  return [];
}

function pathSegments(p: PolyPath): [Pair, Pair][] {
  const segs: [Pair, Pair][] = [];
  for (let i = 0; i + 1 < p.points.length; i++) {
    segs.push([p.points[i], p.points[i + 1]]);
  }
  if (p.closed && p.points.length >= 2) {
    segs.push([p.points[p.points.length - 1], p.points[0]]);
  }
  return segs;
}

function intersectPaths(p: GeoPath, q: GeoPath): Pair[] {
  if (p.kind === 'circle' && q.kind === 'circle') {
    return circleCircleIntersections(p.center, p.radius, q.center, q.radius);
  }
  if (p.kind === 'circle' && q.kind === 'poly') {
    const out: Pair[] = [];
    for (const [a, b] of pathSegments(q)) {
      out.push(...lineCircleIntersections(a, b, p.center, p.radius, true));
    }
    return out;
  }
  if (p.kind === 'poly' && q.kind === 'circle') {
    const out: Pair[] = [];
    for (const [a, b] of pathSegments(p)) {
      out.push(...lineCircleIntersections(a, b, q.center, q.radius, true));
    }
    return out;
  }
  if (p.kind === 'poly' && q.kind === 'poly') {
    const out: Pair[] = [];
    for (const [a, b] of pathSegments(p)) {
      for (const [c, d] of pathSegments(q)) {
        out.push(...lineSegSegIntersections(a, b, c, d));
      }
    }
    return out;
  }
  return [];
}

function buildThemePens(theme: TsqxThemePreset): Record<string, PenStyle> {
  const baseDefault = (color: string, w = 0.75, dotFactor = 4.2, fontPt = 9.5): PenStyle => ({
    stroke: color,
    strokeWidth: w,
    fillOpacity: 1,
    strokeOpacity: 1,
    dotFactor,
    fontPt,
  });

  const sharedPens: Record<string, PenStyle> = {
    nullpen: { strokeWidth: 0, fillOpacity: 0, strokeOpacity: 0, nullPen: true },
    black: baseDefault('#000000'),
    white: baseDefault('#ffffff'),
    red: baseDefault('#ff0000'),
    blue: baseDefault('#0000ff'),
    green: baseDefault('#008000'),
    yellow: baseDefault('#ffff00'),
    orange: baseDefault('#ff8000'),
    purple: baseDefault('#800080'),
    brown: baseDefault(NAMED_COLORS.brown),
    cyan: baseDefault('#00ffff'),
    magenta: baseDefault('#ff00ff'),
    gray: baseDefault('#808080'),
    grey: baseDefault('#808080'),
    heavyred: baseDefault('#800000'),
    heavyblue: baseDefault('#000080'),
    heavygreen: baseDefault('#008000'),
    heavycyan: baseDefault('#008080'),
    heavymagenta: baseDefault('#800080'),
    darkred: baseDefault('#800000'),
    darkblue: baseDefault('#000080'),
    darkgreen: baseDefault('#008000'),
    darkcyan: baseDefault('#008080'),
    darkmagenta: baseDefault('#800080'),
    darkgray: baseDefault('#404040'),
    darkgrey: baseDefault('#404040'),
    deepred: baseDefault('#800000'),
    deepblue: baseDefault('#000080'),
    deepgreen: baseDefault('#008000'),
    deepcyan: baseDefault('#008080'),
    deepmagenta: baseDefault('#800080'),
    mediumred: baseDefault('#c00000'),
    mediumblue: baseDefault('#0000c0'),
    mediumgreen: baseDefault('#00c000'),
    mediumcyan: baseDefault('#00c0c0'),
    mediummagenta: baseDefault('#c000c0'),
    mediumgray: baseDefault('#a0a0a0'),
    mediumgrey: baseDefault('#a0a0a0'),
    olive: baseDefault('#808000'),
    darkolive: baseDefault('#404000'),
    pink: baseDefault('#ffc0cb'),
    royalblue: baseDefault('#4169e1'),
    lightred: baseDefault('#ff8080'),
    lightblue: baseDefault('#8080ff'),
    lightgreen: baseDefault('#80ff80'),
    lightcyan: baseDefault('#80ffff'),
    lightyellow: baseDefault('#ffff80'),
    lightgray: baseDefault('#d3d3d3'),
    lightgrey: baseDefault('#d3d3d3'),
    palered: baseDefault('#ffcccc'),
    paleblue: baseDefault('#ccccff'),
    palegreen: baseDefault('#ccffcc'),
    paleyellow: baseDefault('#ffffcc'),
    palegray: baseDefault('#eeeeee'),
    dashed: { strokeWidth: 0.75, dash: '4,4', fillOpacity: 1, strokeOpacity: 1 },
    dotted: { strokeWidth: 0.75, dash: '1.2,2.4', fillOpacity: 1, strokeOpacity: 1 },
    solid: { strokeWidth: 0.75, dash: 'none', fillOpacity: 1, strokeOpacity: 1 },
  };

  if (theme === 'none') {
    return { ...sharedPens, defaultpen: baseDefault('#000000') };
  }
  if (theme === 'print') {
    return {
      ...sharedPens,
      defaultpen: baseDefault('#000000', 0.75, 4.2, 9.5),
      given: baseDefault('#000000', 0.75),
      aux: { stroke: '#595959', strokeWidth: 0.52, dash: '4,2.8', fillOpacity: 1, strokeOpacity: 1 },
      aux2: { stroke: '#666666', strokeWidth: 0.55, dash: '1.2,2.2', fillOpacity: 1, strokeOpacity: 1 },
      key: baseDefault('#000000', 1.45),
      accent: { stroke: '#2e2e2e', strokeWidth: 1.05, dash: '6,2,1.5,2', fillOpacity: 1, strokeOpacity: 1 },
      circ: baseDefault('#000000', 0.65),
      circ2: { stroke: '#4d4d4d', strokeWidth: 0.65, dash: '5,2.5', fillOpacity: 1, strokeOpacity: 1 },
      mark: baseDefault('#404040', 0.5),
      fill1: { fill: '#f0f0f0', strokeWidth: 0, fillOpacity: 1, strokeOpacity: 1 },
      fill2: { fill: '#dbdbdb', strokeWidth: 0, fillOpacity: 1, strokeOpacity: 1 },
      fillkey: { fill: '#c7c7c7', strokeWidth: 0, fillOpacity: 1, strokeOpacity: 1 },
    };
  }
  if (theme === 'flexoki') {
    return {
      ...sharedPens,
      defaultpen: baseDefault('#100F0F', 0.75, 4.2, 9.5),
      given: baseDefault('#100F0F', 0.75),
      aux: { stroke: '#878580', strokeWidth: 0.55, dash: '4,3', fillOpacity: 1, strokeOpacity: 1 },
      aux2: { stroke: '#9F9D96', strokeWidth: 0.55, dash: '1.2,2.4', fillOpacity: 1, strokeOpacity: 1 },
      key: baseDefault('#AF3029', 1.05),
      accent: baseDefault('#BC5215', 0.95),
      circ: baseDefault('#205EA6', 0.7),
      circ2: baseDefault('#66800B', 0.7),
      mark: baseDefault('#575653', 0.5),
      fill1: { fill: '#D0A215', strokeWidth: 0, fillOpacity: 0.1, strokeOpacity: 1 },
      fill2: { fill: '#24837B', strokeWidth: 0, fillOpacity: 0.11, strokeOpacity: 1 },
      fillkey: { fill: '#D14D41', strokeWidth: 0, fillOpacity: 0.12, strokeOpacity: 1 },
    };
  }
  if (theme === 'colormath') {
    return {
      ...sharedPens,
      defaultpen: baseDefault('#1B2028', 0.75, 4.2, 9.5),
      given: baseDefault('#1B2028', 0.75),
      aux: { stroke: '#7A808A', strokeWidth: 0.55, dash: '4,3', fillOpacity: 1, strokeOpacity: 1 },
      aux2: { stroke: '#8D939C', strokeWidth: 0.55, dash: '1.2,2.4', fillOpacity: 1, strokeOpacity: 1 },
      key: baseDefault('#973F05', 1.05),
      accent: baseDefault('#802487', 0.95),
      circ: baseDefault('#08468B', 0.7),
      circ2: baseDefault('#0B582B', 0.7),
      mark: baseDefault('#4D5560', 0.5),
      fill1: { fill: '#08468B', strokeWidth: 0, fillOpacity: 0.08, strokeOpacity: 1 },
      fill2: { fill: '#0B582B', strokeWidth: 0, fillOpacity: 0.09, strokeOpacity: 1 },
      fillkey: { fill: '#802487', strokeWidth: 0, fillOpacity: 0.1, strokeOpacity: 1 },
    };
  }
  if (theme === 'slides') {
    return {
      ...sharedPens,
      defaultpen: baseDefault('#14181F', 1.05, 5.0, 11),
      given: baseDefault('#14181F', 1.05),
      aux: { stroke: '#6B7280', strokeWidth: 0.8, dash: '4,3', fillOpacity: 1, strokeOpacity: 1 },
      aux2: { stroke: '#7D8590', strokeWidth: 0.8, dash: '1.2,2.4', fillOpacity: 1, strokeOpacity: 1 },
      key: baseDefault('#A34315', 1.55),
      accent: baseDefault('#B91C1C', 1.35),
      circ: baseDefault('#245DA8', 1.05),
      circ2: baseDefault('#15803D', 1.0),
      mark: baseDefault('#374151', 0.75),
      fill1: { fill: '#245DA8', strokeWidth: 0, fillOpacity: 0.1, strokeOpacity: 1 },
      fill2: { fill: '#15803D', strokeWidth: 0, fillOpacity: 0.11, strokeOpacity: 1 },
      fillkey: { fill: '#A34315', strokeWidth: 0, fillOpacity: 0.13, strokeOpacity: 1 },
    };
  }
  if (theme !== 'classic') {
    const pens: Record<string, PenStyle> = { ...sharedPens };
    for (const [name, pen] of Object.entries(semanticPens(theme))) {
      pens[name] = pen.width === undefined
        ? { fill: pen.color, strokeWidth: 0, fillOpacity: pen.opacity ?? 1, strokeOpacity: 1 }
        : { ...baseDefault(pen.color!, pen.width), dash: pen.dash?.join(',') };
    }
    pens.defaultpen = pens.given;
    return pens;
  }
  // classic
  return {
    ...sharedPens,
    defaultpen: baseDefault('#1E242B', 0.75, 4.2, 9.5),
    given: baseDefault('#1E242B', 0.75),
    aux: { stroke: '#7A828C', strokeWidth: 0.55, dash: '4,3', fillOpacity: 1, strokeOpacity: 1 },
    aux2: { stroke: '#8B949E', strokeWidth: 0.55, dash: '1.2,2.4', fillOpacity: 1, strokeOpacity: 1 },
    key: baseDefault('#C81E3A', 1.05),
    accent: baseDefault('#C86D14', 0.95),
    circ: baseDefault('#1B4F9C', 0.7),
    circ2: baseDefault('#1B7A4E', 0.7),
    mark: baseDefault('#4A5568', 0.5),
    fill1: { fill: '#6BA8E5', strokeWidth: 0, fillOpacity: 0.08, strokeOpacity: 1 },
    fill2: { fill: '#5AC28D', strokeWidth: 0, fillOpacity: 0.11, strokeOpacity: 1 },
    fillkey: { fill: '#E85D75', strokeWidth: 0, fillOpacity: 0.12, strokeOpacity: 1 },
  };
}

function combinePens(base: PenStyle, mod: PenStyle): PenStyle {
  if (mod.nullPen) {
    return { ...mod };
  }
  if (base.nullPen) {
    return { ...mod };
  }
  return {
    stroke: mod.stroke ?? base.stroke,
    fill: mod.fill ?? mod.stroke ?? base.fill ?? base.stroke,
    strokeWidth: mod.strokeWidth ?? base.strokeWidth,
    dash: mod.dash ?? base.dash,
    fillOpacity: mod.fillOpacity !== 1 ? mod.fillOpacity : base.fillOpacity,
    strokeOpacity: mod.strokeOpacity !== 1 ? mod.strokeOpacity : base.strokeOpacity,
    dotFactor: mod.dotFactor ?? base.dotFactor,
    fontPt: mod.fontPt ?? base.fontPt,
  };
}

type ExprToken = { kind: 'num'; v: number } | { kind: 'str'; v: string } | { kind: 'id'; v: string } | { kind: 'op'; v: string };

function tokenizeExpr(src: string): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let val = '';
      while (j < src.length && src[j] !== '"') {
        if (src[j] === '\\' && j + 1 < src.length) {
          val += src[j + 1];
          j += 2;
        } else {
          val += src[j++];
        }
      }
      tokens.push({ kind: 'str', v: val });
      i = j + 1;
      continue;
    }
    if (/[0-9.]/.test(ch) && !(ch === '.' && src[i + 1] === '.')) {
      const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (m) {
        tokens.push({ kind: 'num', v: Number(m[0]) });
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      if (m) {
        tokens.push({ kind: 'id', v: m[0] });
        i += m[0].length;
        continue;
      }
    }
    const two = src.slice(i, i + 2);
    if (['--', '..', '^^', '==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      tokens.push({ kind: 'op', v: two });
      i += 2;
      continue;
    }
    tokens.push({ kind: 'op', v: ch });
    i++;
  }
  return tokens;
}

class UnsupportedConstructError extends Error {}

function splitStatements(code: string): string[] {
  const stmts: string[] = [];
  let cur = '';
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\\' && inStr && i + 1 < code.length) {
      cur += ch + code[++i];
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      cur += ch;
      continue;
    }
    if (!inStr) {
      if (ch === '/' && code[i + 1] === '/') {
        while (i < code.length && code[i] !== '\n') {
          i++;
        }
        cur += '\n';
        continue;
      }
      if (ch === '(' || ch === '[') {
        depth++;
      } else if (ch === ')' || ch === ']') {
        depth = Math.max(0, depth - 1);
      } else if (ch === ';' && depth === 0) {
        const s = cur.trim();
        if (s) {
          stmts.push(s);
        }
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) {
    stmts.push(cur.trim());
  }
  return stmts;
}

export function renderInstantPreview(
  source: string,
  options: { theme?: TsqxThemePreset; softLabel?: boolean } = {}
): InstantPreviewResult {
  const started = nowMs();
  const theme: TsqxThemePreset = options.theme ?? (usesLdgeoFeatures(source) ? DEFAULT_SEMANTIC_THEME : 'none');

  let asyBody: string;
  try {
    asyBody = transpileTsqx(source, {
      preamble: false,
      softLabel: options.softLabel ?? false,
      terse: true,
    });
  } catch (err) {
    return {
      supported: false,
      reason: err instanceof Error ? err.message : String(err),
      checks: [],
      points: {},
      theme,
      elapsedMs: nowMs() - started,
    };
  }

  // Strip block comments if any and reject imperative functions/loops cleanly
  if (/^\s*(?:real|pair|int|bool|void|path)\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/m.test(asyBody) ||
      /^\s*(?:for|while|if)\s*\(/m.test(asyBody)) {
    return {
      supported: false,
      reason: 'Uses imperative Asymptote functions or loops; using Asymptote backend.',
      checks: [],
      points: {},
      theme,
      elapsedMs: nowMs() - started,
    };
  }

  const pens = buildThemePens(theme);
  if (theme !== 'none' && !pens.claim) {
    pens.maintri = pens.given;
    pens.incirc = pens.circ2;
    pens.related = pens.accent;
    pens.claim = { ...pens.key, dash: '4,4' };
  }
  // Qualified plain.N and plain.E must survive points named N and E.
  const compass: Record<string, Pair> = {
    N: pair(0, 1),
    S: pair(0, -1),
    E: pair(1, 0),
    W: pair(-1, 0),
    NE: unitP(pair(1, 1)),
    NW: unitP(pair(-1, 1)),
    SE: unitP(pair(1, -1)),
    SW: unitP(pair(-1, -1)),
  };
  const env: Record<string, Value> = {
    ...pens,
    pi: Math.PI,
    PI: Math.PI,
    true: 1,
    false: 0,
    cycle: '__CYCLE__',
    unitcircle: { kind: 'circle', center: pair(0, 0), radius: 1 },
    ...compass,
  };

  const draws: DrawOp[] = [];
  const checks: LiveCheckResult[] = [];
  const points: Record<string, Pair> = {};
  let defaultPen: PenStyle = pens.defaultpen;

  const evalExpr = (raw: string): Value => {
    const tokens = tokenizeExpr(raw);
    let pos = 0;
    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    const parsePrimary = (): Value => {
      const tok = peek();
      if (!tok) {
        throw new UnsupportedConstructError('Unexpected end of expression');
      }
      if (tok.kind === 'num') {
        consume();
        return tok.v;
      }
      if (tok.kind === 'str') {
        consume();
        return tok.v;
      }
      if (tok.kind === 'op' && tok.v === '(') {
        consume();
        const first = parseComparison();
        if (peek()?.kind === 'op' && peek()?.v === ',') {
          consume();
          const second = parseComparison();
          if (peek()?.kind !== 'op' || peek()?.v !== ')') {
            throw new UnsupportedConstructError('Expected )');
          }
          consume();
          if (typeof first === 'number' && typeof second === 'number') {
            return pair(first, second);
          }
          throw new UnsupportedConstructError('Pair coordinates must be numbers');
        }
        if (peek()?.kind !== 'op' || peek()?.v !== ')') {
          throw new UnsupportedConstructError('Expected )');
        }
        consume();
        // Handle Asymptote C-style type cast `(path) expr` if encountered
        if (first === '__TYPE_PATH__') {
          return parseUnary();
        }
        return first;
      }
      if (tok.kind === 'id') {
        consume();
        let name = tok.v;
        // Handle `plain.N` namespace prefix emitted by tsqx
        if (name === 'plain' && peek()?.kind === 'op' && peek()?.v === '.') {
          consume();
          const member = consume();
          if (member?.kind !== 'id') {
            throw new UnsupportedConstructError('Invalid plain.<dir>');
          }
          if (member.v !== 'intersectionpoints') {
            return compass[member.v] ?? pair(0, 1);
          }
          name = 'plain.intersectionpoints';
        }
        if (name === 'path' && peek()?.kind !== 'op') {
          return '__TYPE_PATH__';
        }
        if (peek()?.kind === 'op' && peek()?.v === '(') {
          consume();
          const args: Value[] = [];
          if (!(peek()?.kind === 'op' && peek()?.v === ')')) {
            while (true) {
              args.push(parseComparison());
              if (peek()?.kind === 'op' && peek()?.v === ',') {
                consume();
                continue;
              }
              break;
            }
          }
          if (peek()?.kind !== 'op' || peek()?.v !== ')') {
            throw new UnsupportedConstructError(`Unclosed call ${name}()`);
          }
          consume();
          if (name === 'plain.intersectionpoints') {
            const left = consume();
            const idx = consume();
            const right = consume();
            if (left?.v !== '[' || right?.v !== ']' || (idx?.v !== 0 && idx?.v !== 1)) {
              throw new UnsupportedConstructError('Expected intersection index 0 or 1');
            }
            name = idx.v === 0 ? 'IP' : 'OP';
          }
          return callBuiltin(name, args);
        }
        // Member access `.x` or `.y`
        let val: Value;
        if (Object.hasOwn(env, name)) {
          val = env[name];
        } else {
          throw new UnsupportedConstructError(`Unknown identifier: ${name}`);
        }
        while (peek()?.kind === 'op' && peek()?.v === '.') {
          consume();
          const prop = consume();
          if (prop?.kind === 'id' && isPair(val)) {
            val = prop.v === 'x' ? val.x : prop.v === 'y' ? val.y : (() => { throw new UnsupportedConstructError(`Unknown field .${prop.v}`); })();
          } else {
            throw new UnsupportedConstructError('Unsupported member access');
          }
        }
        return val;
      }
      throw new UnsupportedConstructError(`Unexpected token ${JSON.stringify(tok)}`);
    };

    const parseUnary = (): Value => {
      const tok = peek();
      if (tok?.kind === 'op' && (tok.v === '+' || tok.v === '-' || tok.v === '!')) {
        consume();
        const v = parseUnary();
        if (tok.v === '+') {
          return v;
        }
        if (tok.v === '-') {
          if (typeof v === 'number') {
            return -v;
          }
          if (isPair(v)) {
            return { x: -v.x, y: -v.y };
          }
        }
        if (tok.v === '!' && typeof v === 'number') {
          return v === 0 ? 1 : 0;
        }
        throw new UnsupportedConstructError(`Invalid unary ${tok.v}`);
      }
      return parsePrimary();
    };

    const parseMul = (): Value => {
      let left = parseUnary();
      while (peek()?.kind === 'op' && (peek()!.v === '*' || peek()!.v === '/')) {
        const op = consume().v;
        const right = parseUnary();
        if (op === '*') {
          if (typeof left === 'number' && typeof right === 'number') {
            left = left * right;
          } else if (typeof left === 'number' && isPair(right)) {
            left = scaleP(left, right);
          } else if (isPair(left) && typeof right === 'number') {
            left = scaleP(right, left);
          } else if (isPair(left) && isPair(right)) {
            left = mulP(left, right);
          } else if (typeof left === 'object' && left !== null && 'kind' in left && left.kind === 'transform' && isPair(right)) {
            left = left.fn(right);
          } else if (
            typeof left === 'object' && left !== null && 'kind' in left && left.kind === 'transform' &&
            typeof right === 'object' && right !== null && 'kind' in right && right.kind === 'transform'
          ) {
            const outer = left.fn;
            const inner = right.fn;
            left = { kind: 'transform', fn: (p: Pair) => outer(inner(p)) };
          } else {
            throw new UnsupportedConstructError('Unsupported multiplication operands');
          }
        } else {
          if (typeof left === 'number' && typeof right === 'number') {
            left = left / right;
          } else if (isPair(left) && typeof right === 'number') {
            left = scaleP(1 / right, left);
          } else if (isPair(left) && isPair(right)) {
            left = divP(left, right);
          } else {
            throw new UnsupportedConstructError('Unsupported division operands');
          }
        }
      }
      return left;
    };

    const parseAdd = (): Value => {
      let left = parseMul();
      while (peek()?.kind === 'op' && (peek()!.v === '+' || peek()!.v === '-')) {
        const op = consume().v;
        const right = parseMul();
        if (op === '+') {
          if (typeof left === 'number' && typeof right === 'number') {
            left = left + right;
          } else if (isPair(left) && isPair(right)) {
            left = addP(left, right);
          } else if (typeof left === 'string' || typeof right === 'string') {
            left = String(left) + String(right);
          } else if (isPen(left) && isPen(right)) {
            left = combinePens(left, right);
          } else {
            throw new UnsupportedConstructError('Unsupported + operands');
          }
        } else {
          if (typeof left === 'number' && typeof right === 'number') {
            left = left - right;
          } else if (isPair(left) && isPair(right)) {
            left = subP(left, right);
          } else {
            throw new UnsupportedConstructError('Unsupported - operands');
          }
        }
      }
      return left;
    };

    const parsePathJoin = (): Value => {
      const left = parseAdd();
      if (!(peek()?.kind === 'op' && (peek()!.v === '--' || peek()!.v === '..'))) {
        return left;
      }
      const pts: Pair[] = [];
      let closed = false;
      if (isPair(left)) {
        pts.push(left);
      } else if (isGeoPath(left) && left.kind === 'poly') {
        pts.push(...left.points);
      } else {
        throw new UnsupportedConstructError('Path join requires points');
      }
      while (peek()?.kind === 'op' && (peek()!.v === '--' || peek()!.v === '..')) {
        if (consume().v === '..') {
          throw new UnsupportedConstructError('Smooth paths require Asymptote');
        }
        const rhs = parseAdd();
        if (rhs === '__CYCLE__') {
          closed = true;
        } else if (isPair(rhs)) {
          pts.push(rhs);
        } else if (isGeoPath(rhs) && rhs.kind === 'poly') {
          pts.push(...rhs.points);
        } else {
          throw new UnsupportedConstructError('Invalid path join operand');
        }
      }
      return { kind: 'poly', points: pts, closed };
    };

    const parseComparison = (): Value => {
      let left = parsePathJoin();
      while (peek()?.kind === 'op' && ['<', '<=', '>', '>=', '==', '!='].includes(String(peek()!.v))) {
        const op = consume().v;
        const right = parsePathJoin();
        if (typeof left === 'number' && typeof right === 'number') {
          left = (
            op === '<' ? left < right
              : op === '<=' ? left <= right
                : op === '>' ? left > right
                  : op === '>=' ? left >= right
                    : op === '==' ? left === right
                      : left !== right
          ) ? 1 : 0;
        } else {
          throw new UnsupportedConstructError(`Unsupported comparison ${op}`);
        }
      }
      return left;
    };

    const callBuiltin = (fn: string, args: Value[]): Value => {
      const asNum = (i: number) => {
        const v = args[i];
        if (typeof v !== 'number') {
          throw new UnsupportedConstructError(`${fn} arg ${i} expected number`);
        }
        return v;
      };
      const asPair = (i: number) => {
        const v = args[i];
        if (!isPair(v)) {
          throw new UnsupportedConstructError(`${fn} arg ${i} expected pair`);
        }
        return v;
      };
      const asPath = (i: number) => {
        const v = args[i];
        if (!isGeoPath(v)) {
          throw new UnsupportedConstructError(`${fn} arg ${i} expected path`);
        }
        return v;
      };

      switch (fn) {
        case 'dir': return dirDeg(isPair(args[0]) ? degP(args[0]) : asNum(0));
        case 'unit': return unitP(asPair(0));
        case 'abs': return isPair(args[0]) ? absP(args[0]) : Math.abs(asNum(0));
        case 'degrees': return isPair(args[0]) ? degP(args[0]) : asNum(0) * RAD_TO_DEG;
        case 'radians': return asNum(0) * DEG_TO_RAD;
        case 'sin': return Math.sin(asNum(0));
        case 'cos': return Math.cos(asNum(0));
        case 'tan': return Math.tan(asNum(0));
        case 'asin': return Math.asin(asNum(0));
        case 'acos': return Math.acos(asNum(0));
        case 'atan2': return Math.atan2(asNum(0), asNum(1));
        case 'sqrt': return Math.sqrt(asNum(0));
        case 'min': return Math.min(...args.map((_, idx) => asNum(idx)));
        case 'max': return Math.max(...args.map((_, idx) => asNum(idx)));
        case 'rotate': return { kind: 'transform', fn: rotDeg(asNum(0), isPair(args[1]) ? args[1] : undefined) };
        case 'scale': {
          const s = asNum(0);
          return { kind: 'transform', fn: (p: Pair) => scaleP(s, p) };
        }
        case 'shift': {
          const d = asPair(0);
          return { kind: 'transform', fn: (p: Pair) => addP(p, d) };
        }
        case 'midpoint': {
          if (args.length === 1 && isGeoPath(args[0]) && args[0].kind === 'poly' && args[0].points.length >= 2) {
            return scaleP(0.5, addP(args[0].points[0], args[0].points[args[0].points.length - 1]));
          }
          return scaleP(0.5, addP(asPair(0), asPair(1)));
        }
        case 'projection':
        case 'reflect': {
          const a = asPair(0);
          const b = asPair(1);
          return { kind: 'transform', fn: p => {
            const h = footPt(p, a, b);
            return fn === 'projection' ? h : subP(scaleP(2, h), p);
          } };
        }
        case 'foot': return footPt(asPair(0), asPair(1), asPair(2));
        case 'extension': return extensionPt(asPair(0), asPair(1), asPair(2), asPair(3));
        case 'orthocenter':
        case 'orthocentercenter': return orthocenterPt(asPair(0), asPair(1), asPair(2));
        case 'circumcenter': return circumcenterPt(asPair(0), asPair(1), asPair(2));
        case 'centroid': return centroidPt(asPair(0), asPair(1), asPair(2));
        case 'incenter': return incenterPt(asPair(0), asPair(1), asPair(2));
        case 'circumcircle': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2);
          const O = circumcenterPt(A, B, C);
          return { kind: 'circle', center: O, radius: absP(subP(A, O)) };
        }
        case 'incircle': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2);
          const I = incenterPt(A, B, C);
          const r = absP(subP(I, footPt(I, B, C)));
          return { kind: 'circle', center: I, radius: r };
        }
        case 'CP': {
          const P = asPair(0); const A = asPair(1);
          return { kind: 'circle', center: P, radius: absP(subP(A, P)) };
        }
        case 'CR':
        case 'circle': return { kind: 'circle', center: asPair(0), radius: asNum(1) };
        case 'arc': {
          const O = asPair(0);
          if (typeof args[1] === 'number' && args.length >= 4) {
            return { kind: 'arc', center: O, radius: asNum(1), degStart: asNum(2), degEnd: asNum(3) };
          }
          const A = asPair(1); const B = asPair(2);
          return { kind: 'arc', center: O, radius: absP(subP(A, O)), degStart: degP(subP(A, O)), degEnd: degP(subP(B, O)) };
        }
        case 'IP':
        case 'OP': {
          const hits = intersectPaths(asPath(0), asPath(1));
          const idx = fn === 'IP' ? 0 : 1;
          if (!hits[idx]) {
            throw new UnsupportedConstructError(`${fn} did not find intersection ${idx}`);
          }
          return hits[idx];
        }
        case 'other': {
          const c = asPath(0); const l = asPath(1); const X = asPair(2);
          const hits = intersectPaths(c, l);
          if (!hits.length) {
            throw new UnsupportedConstructError('other: paths do not intersect');
          }
          let best = hits[0];
          let bestDist = absP(subP(hits[0], X));
          for (let k = 1; k < hits.length; k++) {
            const d = absP(subP(hits[k], X));
            if (d > bestDist) {
              bestDist = d;
              best = hits[k];
            }
          }
          return best;
        }
        case 'otherPt': {
          const c = asPath(0); const A = asPair(1); const B = asPair(2);
          if (c.kind === 'circle') {
            const hits = lineCircleIntersections(A, B, c.center, c.radius, false);
            if (!hits.length) {
              throw new UnsupportedConstructError('otherPt: line does not intersect circle');
            }
            return absP(subP(hits[0], A)) >= absP(subP(hits[hits.length - 1], A)) ? hits[0] : hits[hits.length - 1];
          }
          const u = unitP(subP(B, A));
          const ray: PolyPath = { kind: 'poly', points: [subP(A, scaleP(100, u)), addP(A, scaleP(100, u))], closed: false };
          return callBuiltin('other', [c, ray, A]);
        }
        case 'perpPt': {
          const P = asPair(0); const A = asPair(1); const B = asPair(2);
          const u = unitP(subP(B, A));
          return addP(P, { x: -u.y, y: u.x });
        }
        case 'paraPt': {
          const P = asPair(0); const A = asPair(1); const B = asPair(2);
          return addP(P, unitP(subP(B, A)));
        }
        case 'bisectorPt': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2);
          return addP(B, unitP(addP(unitP(subP(A, B)), unitP(subP(C, B)))));
        }
        case 'extBisectorPt': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2);
          return addP(B, unitP(subP(unitP(subP(A, B)), unitP(subP(C, B)))));
        }
        case 'tangentPtR': {
          const P = asPair(0); const O = asPair(1); const r = asNum(2); const n = args.length >= 4 ? asNum(3) : 1;
          const d = absP(subP(P, O));
          if (d <= r + 1e-9) {
            return P;
          }
          const ang = Math.acos(Math.min(1, r / d)) * RAD_TO_DEG;
          const base = degP(subP(P, O));
          return addP(O, scaleP(r, dirDeg(n === 1 ? base + ang : base - ang)));
        }
        case 'tangentPt': return callBuiltin('tangentPtR', [args[0], args[1], absP(subP(asPair(2), asPair(1))), args[3] ?? 1]);
        case 'Line': {
          const A = asPair(0); const B = asPair(1);
          const a = args.length >= 3 ? asNum(2) : 0.6;
          const b = args.length >= 4 ? asNum(3) : a;
          return { kind: 'poly', points: [addP(scaleP(a, subP(A, B)), A), addP(scaleP(b, subP(B, A)), B)], closed: false };
        }
        case 'rightanglemark': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2);
          const s = args.length >= 4 ? asNum(3) : 0.14;
          const sz = Math.min(s, 0.45 * Math.min(absP(subP(A, B)), absP(subP(C, B))));
          const u = scaleP(sz, unitP(subP(A, B)));
          const v = scaleP(sz, unitP(subP(C, B)));
          return { kind: 'poly', points: [addP(B, u), addP(addP(B, u), v), addP(B, v)], closed: false };
        }
        case 'anglemark': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2);
          const r = args.length >= 4 ? asNum(3) : 0.18;
          const rad = Math.min(r, 0.45 * Math.min(absP(subP(A, B)), absP(subP(C, B))));
          const a1 = degP(subP(A, B));
          const a2 = degP(subP(C, B));
          let diff = (a2 - a1) % 360;
          if (diff < 0) {
            diff += 360;
          }
          return diff <= 180
            ? { kind: 'arc', center: B, radius: rad, degStart: a1, degEnd: a1 + diff }
            : { kind: 'arc', center: B, radius: rad, degStart: a2, degEnd: a2 + (360 - diff) };
        }
        case 'pathtick': {
          const A = asPair(0); const B = asPair(1);
          const n = args.length >= 3 ? Math.round(asNum(2)) : 1;
          const len = args.length >= 4 ? asNum(3) : 0.07;
          const gap = args.length >= 5 ? asNum(4) : 0.035;
          const mid = scaleP(0.5, addP(A, B));
          const u = unitP(subP(B, A));
          const perp = { x: -u.y, y: u.x };
          const ticks: GeoPath[] = [];
          for (let i = 0; i < n; i++) {
            const c = addP(mid, scaleP((i - 0.5 * (n - 1)) * gap, u));
            ticks.push({
              kind: 'poly',
              points: [subP(c, scaleP(0.5 * len, perp)), addP(c, scaleP(0.5 * len, perp))],
              closed: false,
            });
          }
          return ticks;
        }
        case 'radicalAxis': {
          const O1 = asPair(0); const r1 = asNum(1); const O2 = asPair(2); const r2 = asNum(3);
          const halfLen = args.length >= 5 ? asNum(4) : 1.6;
          const d = absP(subP(O2, O1));
          const u = scaleP(1 / d, subP(O2, O1));
          const x = (d * d + r1 * r1 - r2 * r2) / (2 * d);
          const foot = addP(O1, scaleP(x, u));
          const v = { x: -u.y, y: u.x };
          return {
            kind: 'poly',
            points: [subP(foot, scaleP(halfLen, v)), addP(foot, scaleP(halfLen, v))],
            closed: false,
          };
        }
        case 'point': {
          const p = asPath(0); const t = asNum(1);
          if (p.kind === 'poly' && p.points.length >= 2) {
            const idx = Math.max(0, Math.min(p.points.length - 1, Math.round(t)));
            return p.points[idx];
          }
          throw new UnsupportedConstructError('point() only supported on polyline indices');
        }
        case 'opacity': return { strokeWidth: 0.75, fillOpacity: asNum(0), strokeOpacity: 1 };
        case 'linewidth': return { strokeWidth: asNum(0), fillOpacity: 1, strokeOpacity: 1 };
        case 'fontsize': return { strokeWidth: 0.75, fillOpacity: 1, strokeOpacity: 1, fontPt: asNum(0) };
        case 'rgb': {
          if (args.length === 1 && typeof args[0] === 'string') {
            return { stroke: '#' + args[0].replace(/^#/, ''), fill: '#' + args[0].replace(/^#/, ''), strokeWidth: 0.75, fillOpacity: 1, strokeOpacity: 1 };
          }
          const toHex = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255))).toString(16).padStart(2, '0');
          const c = `#${toHex(asNum(0))}${toHex(asNum(1))}${toHex(asNum(2))}`;
          return { stroke: c, fill: c, strokeWidth: 0.75, fillOpacity: 1, strokeOpacity: 1 };
        }
        case 'gray': {
          const v = Math.max(0, Math.min(255, Math.round(asNum(0) * 255))).toString(16).padStart(2, '0');
          const c = `#${v}${v}${v}`;
          return { stroke: c, fill: c, strokeWidth: 0.75, fillOpacity: 1, strokeOpacity: 1 };
        }
        case 'defaultpen': {
          if (args[0] && isPen(args[0])) {
            defaultPen = combinePens(defaultPen, args[0]);
            env.defaultpen = defaultPen;
          }
          return defaultPen;
        }
        // Statements / Assertions returning null
        case 'draw': {
          const target = args[0];
          const p = args.length >= 2 && isPen(args[1]) ? combinePens(defaultPen, args[1]) : defaultPen;
          if (Array.isArray(target)) {
            for (const sub of target) {
              draws.push({ kind: 'draw', path: sub, pen: p });
            }
          } else if (isGeoPath(target)) {
            draws.push({ kind: 'draw', path: target, pen: p });
          } else if (isPair(target)) {
            draws.push({ kind: 'dot', point: target, pen: p });
          }
          return null;
        }
        case 'fill':
        case 'filldraw': {
          const pathVal = asPath(0);
          const fPen = args.length >= 2 && isPen(args[1]) ? args[1] : defaultPen;
          const sPen = fn === 'filldraw'
            ? (args.length >= 3 && isPen(args[2]) ? args[2] : defaultPen)
            : undefined;
          draws.push({ kind: 'fill', path: pathVal, fillPen: fPen, strokePen: sPen });
          return null;
        }
        case 'dot':
        case 'label': {
          const isDot = fn === 'dot';
          if (isDot && args.length === 2 && isPair(args[0]) && isPair(args[1])) {
            return dotP(args[0], args[1]);
          }
          if (typeof args[0] === 'string') {
            const text = args[0];
            const pt = asPair(1);
            const direction = args.length >= 3 && isPair(args[2]) ? args[2] : unitP(pt.x === 0 && pt.y === 0 ? pair(0, 1) : pt);
            const penArg = args.find(isPen);
            draws.push({ kind: 'label', text, point: pt, direction, dot: isDot, pen: penArg ? combinePens(defaultPen, penArg) : defaultPen });
          } else {
            draws.push({ kind: 'dot', point: asPair(0), pen: args.find(isPen) ?? defaultPen });
          }
          return null;
        }
        case 'check_perp': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2); const D = asPair(3);
          const msg = typeof args[4] === 'string' ? args[4] : 'check_perp';
          const tol = args.length >= 6 ? asNum(5) : 1e-6;
          const err = Math.abs(dotP(unitP(subP(B, A)), unitP(subP(D, C))));
          checks.push({ name: 'check_perp', message: msg, passed: err < tol, detail: `err=${err.toExponential(2)}` });
          return null;
        }
        case 'check_parallel': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2); const D = asPair(3);
          const msg = typeof args[4] === 'string' ? args[4] : 'check_parallel';
          const tol = args.length >= 6 ? asNum(5) : 1e-6;
          const u = unitP(subP(B, A)); const v = unitP(subP(D, C));
          const err = Math.abs(u.x * v.y - u.y * v.x);
          checks.push({ name: 'check_parallel', message: msg, passed: err < tol, detail: `err=${err.toExponential(2)}` });
          return null;
        }
        case 'check_collinear': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2);
          const msg = typeof args[3] === 'string' ? args[3] : 'check_collinear';
          const tol = args.length >= 5 ? asNum(4) : 1e-6;
          const scale = Math.max(absP(subP(B, A)), absP(subP(C, A)), absP(subP(C, B)), 1.0);
          const area2 = Math.abs((B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x));
          const err = area2 / (scale * scale);
          checks.push({ name: 'check_collinear', message: msg, passed: err < tol, detail: `err=${err.toExponential(2)}` });
          return null;
        }
        case 'check_on_circle': {
          const P = asPair(0); const O = asPair(1); const A = asPair(2);
          const msg = typeof args[3] === 'string' ? args[3] : 'check_on_circle';
          const tol = args.length >= 5 ? asNum(4) : 1e-6;
          const r = absP(subP(A, O));
          const err = Math.abs(absP(subP(P, O)) - r) / Math.max(r, 1.0);
          checks.push({ name: 'check_on_circle', message: msg, passed: err < tol, detail: `err=${err.toExponential(2)}` });
          return null;
        }
        case 'check_cyclic': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2); const D = asPair(3);
          const msg = typeof args[4] === 'string' ? args[4] : 'check_cyclic';
          const tol = args.length >= 6 ? asNum(5) : 1e-5;
          const O = circumcenterPt(A, B, C);
          const r = absP(subP(A, O));
          const err = Math.abs(absP(subP(D, O)) - r) / Math.max(r, 1.0);
          checks.push({ name: 'check_cyclic', message: msg, passed: err < tol, detail: `err=${err.toExponential(2)}` });
          return null;
        }
        case 'check_equal_dist': {
          const A = asPair(0); const B = asPair(1); const C = asPair(2); const D = asPair(3);
          const msg = typeof args[4] === 'string' ? args[4] : 'check_equal_dist';
          const tol = args.length >= 6 ? asNum(5) : 1e-6;
          const d1 = absP(subP(B, A)); const d2 = absP(subP(D, C));
          const err = Math.abs(d1 - d2) / Math.max(d1, d2, 1.0);
          checks.push({ name: 'check_equal_dist', message: msg, passed: err < tol, detail: `err=${err.toExponential(2)}` });
          return null;
        }
        case 'assert': {
          const ok = asNum(0) !== 0;
          const msg = typeof args[1] === 'string' ? args[1] : 'assertion';
          checks.push({ name: 'assert', message: msg, passed: ok });
          return null;
        }
        case 'size':
        case 'usepackage':
        case 'applytheme':
          return null;
        default:
          throw new UnsupportedConstructError(`Unsupported function: ${fn}`);
      }
    };

    const result = parseComparison();
    if (pos < tokens.length) {
      throw new UnsupportedConstructError(`Unexpected trailing token: ${tokens[pos].v}`);
    }
    return result;
  };

  try {
    const stmts = splitStatements(asyBody);
    for (const stmt of stmts) {
      const declMatch = /^(pair|real|int|path|pen|string)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/s.exec(stmt);
      if (declMatch) {
        const [, kind, varName, expr] = declMatch;
        const val = evalExpr(expr);
        env[varName] = val;
        if (kind === 'pair' && isPair(val)) {
          points[varName] = val;
        }
        continue;
      }
      if (/^(?:size|settings|import|include|usepackage)\b/.test(stmt)) {
        continue;
      }
      evalExpr(stmt);
    }
  } catch (err) {
    return {
      supported: false,
      reason: err instanceof Error ? err.message : String(err),
      checks,
      points,
      theme,
      elapsedMs: nowMs() - started,
    };
  }

  const svg = renderDrawsToSvg(draws);
  return {
    supported: true,
    svg,
    checks,
    points,
    theme,
    elapsedMs: nowMs() - started,
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatMathLabel(raw: string): string {
  let clean = raw.trim();
  if (clean.startsWith('$') && clean.endsWith('$') && clean.length >= 2) {
    clean = clean.slice(1, -1);
  }
  clean = clean.replace(/\\ast\b/g, '*');
  const primeMatch = /^([A-Za-z]+)(?:_([A-Za-z0-9]+)|_\{([^}]+)\})?('|\^\{\\ast\}|\*)?$/.exec(clean);
  if (!primeMatch) {
    return escapeXml(clean);
  }
  const [, base, subShort, subLong, sup] = primeMatch;
  const sub = subShort ?? subLong;
  let out = `<tspan font-style="italic">${escapeXml(base)}</tspan>`;
  if (sub) {
    out += `<tspan dy="3" font-size="72%" font-style="italic">${escapeXml(sub)}</tspan><tspan dy="-3"> </tspan>`;
  }
  if (sup) {
    const sym = sup === "'" ? '′' : '*';
    out += `<tspan dy="-3" font-size="80%">${escapeXml(sym)}</tspan>`;
  }
  return out;
}

function renderDrawsToSvg(draws: DrawOp[]): string {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const includePt = (p: Pair, pad = 0) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return;
    }
    minX = Math.min(minX, p.x - pad);
    maxX = Math.max(maxX, p.x + pad);
    minY = Math.min(minY, p.y - pad);
    maxY = Math.max(maxY, p.y + pad);
  };
  const includePath = (g: GeoPath) => {
    if (g.kind === 'circle') {
      includePt(g.center, g.radius);
    } else if (g.kind === 'arc') {
      includePt(g.center, g.radius);
    } else {
      for (const pt of g.points) {
        includePt(pt, 0);
      }
    }
  };

  for (const op of draws) {
    if (op.kind === 'draw') {
      includePath(op.path);
    } else if (op.kind === 'fill') {
      includePath(op.path);
    } else if (op.kind === 'dot') {
      includePt(op.point, 0.06);
    } else {
      includePt(op.point, 0.22);
    }
  }

  if (!Number.isFinite(minX)) {
    minX = -1.2;
    maxX = 1.2;
    minY = -1.2;
    maxY = 1.2;
  }

  const spanX = Math.max(0.2, maxX - minX);
  const spanY = Math.max(0.2, maxY - minY);
  const maxSpan = Math.max(spanX, spanY);
  const pad = Math.max(0.18, maxSpan * 0.08);
  minX -= pad;
  maxX += pad;
  minY -= pad;
  maxY += pad;

  const targetWidthPx = 420;
  const scale = targetWidthPx / (maxX - minX);
  // Direction multipliers are in screen pixels, independent of geometry scale.
  // Reserve a full em per character plus italic overhang and script clearance.
  const labelOffset = 11;
  const labelSize = 13;
  let left = 0, top = 0;
  let right = (maxX - minX) * scale;
  let bottom = (maxY - minY) * scale;
  for (const op of draws) {
    if (op.kind !== 'label') {
      continue;
    }
    const x = (op.point.x - minX) * scale + op.direction.x * labelOffset;
    const y = (maxY - op.point.y) * scale - op.direction.y * labelOffset + 4;
    const halfWidth = Math.max(1, op.text.replace(/^\$|\$$/g, '').length) * labelSize / 2 + 3;
    left = Math.min(left, x - halfWidth);
    right = Math.max(right, x + halfWidth);
    top = Math.min(top, y - labelSize - 4);
    bottom = Math.max(bottom, y + 8);
  }
  const svgW = Math.round((right - left) * 10) / 10;
  const svgH = Math.round((bottom - top) * 10) / 10;
  const tx = (x: number) => ((x - minX) * scale - left).toFixed(2);
  const ty = (y: number) => ((maxY - y) * scale - top).toFixed(2);

  const elements: string[] = [];
  const strokeAttrs = (pen: PenStyle) => {
    if (pen.nullPen) {
      return 'stroke="none"';
    }
    const color = escapeXml(pen.stroke ?? '#000000');
    const w = (pen.strokeWidth * 1.15).toFixed(2);
    const dash = pen.dash && pen.dash !== 'none' ? ` stroke-dasharray="${escapeXml(pen.dash)}"` : '';
    const op = pen.strokeOpacity < 1 ? ` stroke-opacity="${pen.strokeOpacity}"` : '';
    return `stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${dash}${op}`;
  };
  const renderArc = (g: ArcPath, extra: string) => {
    const rad = g.radius * scale;
    const x1 = g.center.x + g.radius * Math.cos(g.degStart * DEG_TO_RAD);
    const y1 = g.center.y + g.radius * Math.sin(g.degStart * DEG_TO_RAD);
    const x2 = g.center.x + g.radius * Math.cos(g.degEnd * DEG_TO_RAD);
    const y2 = g.center.y + g.radius * Math.sin(g.degEnd * DEG_TO_RAD);
    const delta = g.degEnd - g.degStart;
    const largeArc = Math.abs(delta) > 180 ? 1 : 0;
    const sweep = delta >= 0 ? 0 : 1; // y-flipped SVG screen coordinates
    elements.push(`<path d="M ${tx(x1)} ${ty(y1)} A ${rad.toFixed(2)} ${rad.toFixed(2)} 0 ${largeArc} ${sweep} ${tx(x2)} ${ty(y2)}" ${extra}/>`);
  };

  for (const op of draws) {
    if (op.kind === 'fill') {
      const fillColor = op.fillPen.nullPen ? 'none' : escapeXml(op.fillPen.fill ?? op.fillPen.stroke ?? 'none');
      const fillOp = op.fillPen.fillOpacity < 1 ? ` fill-opacity="${op.fillPen.fillOpacity}"` : '';
      const strokePart = op.strokePen ? strokeAttrs(op.strokePen) : 'stroke="none"';
      if (op.path.kind === 'circle') {
        elements.push(
          `<circle cx="${tx(op.path.center.x)}" cy="${ty(op.path.center.y)}" r="${(op.path.radius * scale).toFixed(2)}" fill="${fillColor}"${fillOp} ${strokePart}/>`
        );
      } else if (op.path.kind === 'poly' && op.path.points.length) {
        const pts = op.path.points.map(pt => `${tx(pt.x)},${ty(pt.y)}`).join(' ');
        const tag = op.path.closed ? 'polygon' : 'polyline';
        elements.push(`<${tag} points="${pts}" fill="${fillColor}"${fillOp} ${strokePart}/>`);
      }
    } else if (op.kind === 'draw') {
      const attrs = `fill="none" ${strokeAttrs(op.pen)}`;
      if (op.path.kind === 'circle') {
        elements.push(
          `<circle cx="${tx(op.path.center.x)}" cy="${ty(op.path.center.y)}" r="${(op.path.radius * scale).toFixed(2)}" ${attrs}/>`
        );
      } else if (op.path.kind === 'arc') {
        renderArc(op.path, attrs);
      } else if (op.path.points.length) {
        const pts = op.path.points.map(pt => `${tx(pt.x)},${ty(pt.y)}`).join(' ');
        const tag = op.path.closed ? 'polygon' : 'polyline';
        elements.push(`<${tag} points="${pts}" ${attrs}/>`);
      }
    } else if (op.kind === 'dot') {
      const color = escapeXml(op.pen.stroke ?? '#000000');
      const r = ((op.pen.dotFactor ?? 4.2) * 0.68).toFixed(2);
      elements.push(`<circle cx="${tx(op.point.x)}" cy="${ty(op.point.y)}" r="${r}" fill="${color}"/>`);
    } else if (op.kind === 'label') {
      const color = escapeXml(op.pen.stroke ?? '#000000');
      if (op.dot) {
        const r = ((op.pen.dotFactor ?? 4.2) * 0.68).toFixed(2);
        elements.push(`<circle cx="${tx(op.point.x)}" cy="${ty(op.point.y)}" r="${r}" fill="${color}"/>`);
      }
      const xPx = Number(tx(op.point.x)) + op.direction.x * labelOffset;
      const yPx = Number(ty(op.point.y)) - op.direction.y * labelOffset + 4;
      elements.push(
        `<text x="${xPx.toFixed(1)}" y="${yPx.toFixed(1)}" fill="${color}" font-family="KaTeX_Math, 'Times New Roman', serif" font-size="${labelSize}" text-anchor="middle">${formatMathLabel(op.text)}</text>`
      );
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}">\n  <rect width="100%" height="100%" fill="#ffffff"/>\n  ${elements.join('\n  ')}\n</svg>`;
}
