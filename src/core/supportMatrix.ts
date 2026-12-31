import type { SupportMatrixEntry } from './types.js';

/**
 * Authoritative compatibility matrix separating the pure TypeScript core
 * (native fast SVG preview & semantic analysis) from the official Asymptote
 * + LaTeX backend (formal PDF output).
 */
export const CORE_SUPPORT_MATRIX: readonly SupportMatrixEntry[] = [
  {
    feature: 'TSQX v2 expressions, operator precedence, transform chains',
    category: 'Syntax',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'Matches upstream vEnhance/tsqx v2.0.0 rules (`f A -B` vs `f A - B`, `foot`, `refl`, `second`, `reflpoint`).',
  },
  {
    feature: 'Source spans, CRLF preservation, stable object IDs',
    category: 'Editing',
    nativeCore: 'supported',
    asymptoteBackend: 'n/a',
    notes: 'UTF-16 offsets reference the exact original source without newline normalization.',
  },
  {
    feature: 'Minimal text patches & inverse undo patches',
    category: 'Editing',
    nativeCore: 'supported',
    asymptoteBackend: 'n/a',
    notes: 'Covers label direction (`encodeLabelDirection`: degree snap, `rRdeg` radial offset, compass preservation) / option, free numeric `(x, y)` / `dir angle` points (`encodeFreePointValue`, `createFreePointDragSession` with dependency recalculation, locked viewport layout, degeneracy guards, and intersection branch-switch warnings), and draw style tokens (`inspectTsqxObject`, `getSemanticStyleCatalog`, `computeDrawStyleEdit` preserving explicit colors and pinned themes). Constructed geometry, `~triangle`/`~regular` templates, unlabeled points without a direction span, and raw Asymptote targets remain read-only.',
  },
  {
    feature: 'Special macros (`~triangle`, `~regular`)',
    category: 'Syntax',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'Generated points are marked `template-generated` (geometry read-only).',
  },
  {
    feature: 'Euclidean constructions (`circumcenter`, `incenter`, `excenter`, `orthocenter`, `centroid`, `foot`, `extension`, `midpoint`, `interp`)',
    category: 'Geometry',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'Matches Asymptote geometry.asy to < 1e-9 in non-degenerate configurations.',
  },
  {
    feature: 'Circles, arcs, transforms (`CP`, `CR`, `circle`, `unitcircle`, `circumcircle`, `incircle`, `arc`, `rotate`, `reflect`, `projection`, `shift`, `scale`)',
    category: 'Geometry',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'Native core uses exact Euclidean circles; Asymptote approximates `unitcircle` with a 4-segment cubic Bezier spline (~2.7e-4 max radial error).',
  },
  {
    feature: 'Path intersections (`IP`, `OP`, `intersectionpoints(...)[0|1]`, `plain.intersectionpoints(...)[0|1]`)',
    category: 'Geometry',
    nativeCore: 'approximate',
    asymptoteBackend: 'supported',
    notes: 'Supported for segments, polylines, and circles with index 0/1. Branch ordering can differ from Asymptote; prefer `otherPt`/`other` when excluding a known vertex.',
  },
  {
    feature: 'Polyline point indexing (`point(path, i)`)',
    category: 'Geometry',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'Supported on polyline paths (e.g., `radicalAxis` endpoints inside `check_*` assertions).',
  },
  {
    feature: '`ldgeo.asy` helpers (`otherPt`, `other`, `perpPt`, `paraPt`, `bisectorPt`, `extBisectorPt`, `tangentPt`, `tangentPtR`, `rightanglemark`, `anglemark`, `pathtick`, `radicalAxis`)',
    category: 'ldgeo',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'All 12 helpers evaluate natively in both Node and browser builds.',
  },
  {
    feature: '`check_*` invariant assertions & degeneracy detection (`check_perp`, `check_parallel`, `check_collinear`, `check_on_circle`, `check_cyclic`, `check_equal_dist`)',
    category: 'Diagnostics',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'Shared `src/core/constraints.ts` reports residuals, tolerances, triggering conditions, remediation hints, near-degeneracy warnings (`TSQX_EVAL_NEAR_DEGENERATE`), and branch-switch warnings (`TSQX_EVAL_BRANCH_SWITCH`). Numerical floating-point checks only (not formal theorem proofs).',
  },
  {
    feature: 'Semantic themes & legacy theme pins (`okabe-ito`, `okabe-ito-v1`, `latte`, `tol-muted`, `matlab`, `colormath`, `classic`, `print`, `flexoki`, `slides`, `evan`, `none`)',
    category: 'Styling',
    nativeCore: 'supported',
    asymptoteBackend: 'supported',
    notes: 'Pure theme tables live in `src/core/themes.ts`. `.tsqxrc.json` / `project.yaml` discovery lives in Node adapter `src/themes.ts`.',
  },
  {
    feature: 'Computer Modern TeX math labels',
    category: 'Typography',
    nativeCore: 'approximate',
    asymptoteBackend: 'supported',
    notes: 'Core accepts an injected `GlyphProvider` (cached outlines via `TexGlyphCache` on Node). Without outlines, SVG emits XML-escaped fallback math `<text>` with subscript/superscript spans.',
  },
  {
    feature: 'Smooth Bezier curves (`..`)',
    category: 'Curves',
    nativeCore: 'fallback',
    asymptoteBackend: 'supported',
    notes: 'Rejected with `TSQX_UNSUPPORTED_SMOOTH_PATH` and `fallbackRequired: true`.',
  },
  {
    feature: 'Arbitrary raw Asymptote (`!for`, `!while`, `!if`, functions, `!include`, `!assert`)',
    category: 'Escape hatch',
    nativeCore: 'fallback',
    asymptoteBackend: 'supported',
    notes: 'Simple `!pair`/`!path`/`!real` declarations, `!draw`/`!filldraw`/`!dot`/`!label`, and `!check_*` are supported; imperative code emits `TSQX_UNSUPPORTED_RAW_ASYMPTOTE` with `fallbackRequired: true`.',
  },
  {
    feature: 'Legacy v1 syntax',
    category: 'Compatibility',
    nativeCore: 'fallback',
    asymptoteBackend: 'supported',
    notes: 'Built-in core targets upstream TSQX v2.0.0. Legacy `--v1`/`--v2` flags are rejected; use the upstream Python backend explicitly when legacy syntax is needed.',
  },
  {
    feature: 'Formal PDF output',
    category: 'Output',
    nativeCore: 'approximate',
    asymptoteBackend: 'supported',
    notes: '`renderNativePdfBytes()` produces a minimal vector PDF 1.4 (`Uint8Array`) with fallback Times-Italic labels for fast preview. Formal publication PDFs always use Asymptote + LaTeX.',
  },
  {
    feature: 'Dynamic parameter sweeps & locus overlay (experimental prototype)',
    category: 'Diagnostics',
    nativeCore: 'approximate',
    asymptoteBackend: 'n/a',
    notes: 'Shared `src/core/locus.ts` (`sampleParameterLocus`, `renderLocusSvgOverlay`) reuses standard TSQX v2 syntax with discontinuity splitting. See `docs/DYNAMIC_LOCUS_PROVER_STUDY.md`.',
  },
  {
    feature: 'Formal automated theorem proving (Area / Wu / Groebner)',
    category: 'Diagnostics',
    nativeCore: 'fallback',
    asymptoteBackend: 'n/a',
    notes: '`extractSymbolicProofBlueprint()` produces unproved structural blueprints only (`isFormalProof: false`). No formal solver is bundled; see `docs/DYNAMIC_LOCUS_PROVER_STUDY.md`.',
  },
];
