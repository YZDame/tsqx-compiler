# TSQX Compiler Pure TypeScript Core Architecture

This document defines the reusable, environment-independent TypeScript core extracted into `src/core/` (API version `1.0.0`). It serves both the VS Code extension and browser / Web Worker consumers (such as TSQX Book Playground) from a single implementation without Node.js, VS Code, Electron, or native desktop dependencies.

Upstream [`vEnhance/tsqx`](https://github.com/vEnhance/tsqx) `v2.0.0` remains the authoritative language specification.

## 1. Module Boundaries

### Pure Core (`src/core/`)

All files in `src/core/` use ES-module-compatible `.js` relative import specifiers and are built to both:

- CommonJS (`out/core/*.js`) via `tsconfig.json` for VS Code and Node.js (`tsqx-compiler/core`).
- Zero-Node ES2022 (`out-browser/*.js`) via `tsconfig.browser.json` (`types: []`, `lib: ["ES2022", "DOM"]`) for browsers, Web Workers, and bundlers (`tsqx-compiler/core/browser`).

`scripts/build-browser-core.mjs` verifies that no generated file in `out-browser/` references `node:`, `vscode`, Node built-in modules, `require()`, `Buffer`, `process`, `__dirname`, or `__filename`.

| Module | Responsibility |
| --- | --- |
| `src/core/types.ts` | `CORE_API_VERSION`, `SourceSpan`, `SourceLineInfo`, `LiteralSpan`, `DIAGNOSTIC_CODES`, `CoreDiagnostic`, `GlyphProvider`, `EditableSpan`, `LabelEditReadOnlyReason`, `PointEditReadOnlyReason`, `FreePointDragEncodeOptions`, `FreePointEditValue`, `NativeSceneLayout`, `NativeIntersectionRecord`, `IntersectionBranchSwitch`, `LabelDragEncodeOptions`, `EncodedLabelDirection`, `DependencyGraph`, `TextPatch`, `EditIntent`, `PatchResult`, `SupportMatrixEntry`. |
| `src/core/themes.ts` | Pure theme preset definitions (`okabe-ito`, `okabe-ito-v1`, `latte`, `tol-muted`, `matlab`, `colormath`, `classic`, `print`, `flexoki`, `slides`, `evan`, `none`), `NAMED_COLORS`, `semanticPens`, `usesLdgeoFeatures`, `parseSizeToPt`, and `inlineLdgeoContentIntoAsy`. |
| `src/core/v2Expression.ts` | V2 expression parser (`parseV2`, `parseV2Detailed`) returning exact token ranges, slash offsets, numeric literal spans, pen tokens, and referenced identifiers. |
| `src/core/transpiler.ts` | CRLF-preserving `scanSourceLines`, structured `parseTsqxDocument`, `transpileTsqxWithSourceMap`, `transpileTsqx`, `shiftLineMapForInlinedLdgeo`, and CLI argument parser. |
| `src/core/languageModel.ts` | Documented TSQX/`ldgeo.asy` builtins, semantic tokens, colors, definition parsing, and `lintTsqxSource` (with structured diagnostic codes). |
| `src/core/diagnostics.ts` | Structured diagnostic creation and classification (`SYNTAX_ERROR`, `LINT_MISSING_PEN_SLASH`, `EVAL_DEGENERATE`, `EVAL_NEAR_DEGENERATE`, `EVAL_INTERSECTION_MISSING`, `EVAL_BRANCH_SWITCH`, `EVAL_ASSERTION_FAILED`, `UNSUPPORTED_*`, `PATCH_*`) with remediation hints and numerical metadata. |
| `src/core/constraints.ts` | Pure numerical constraint & degeneracy model (`NUMERICAL_CHECK_DISCLAIMER`, `DEFAULT_GEOMETRY_TOLERANCES`, `ConstraintCheckReport`, `DegeneracyFinding`, `GeometryConstraintReport`, `describeCheckCondition`, `buildRemediationHint`, `detectCoincidentNamedPoints`, `buildConstraintReport`). |
| `src/core/dependency.ts` | `buildDependencyGraph` and `getTransitiveDependents` resolving symbol dependencies, reverse dependents, and editability rules (`free-coords`, `free-dir`, `draw-style`, `constructed`, `template-generated`, `raw-asymptote`), plus `label-direction-insert` spans for default-labeled points. |
| `src/core/patch.ts` | Reversible minimal text patches (`applyTextPatches`, `createEditPatch`) and drag encoders (`encodeLabelDirection`, `isCompassDirection`, `encodeFreePointValue`) for label direction, free `(x, y)` / `dir angle` points, and draw style tokens, preserving comments, whitespace, and line endings. |
| `src/core/interactiveSession.ts` | Pure in-memory free-point drag session (`createFreePointDragSession`, `detectIntersectionBranchSwitches`) with locked viewport layout, dependent construction recalculation, explicit degeneracy & near-degeneracy reporting, and discrete 2-branch intersection swap warnings. |
| `src/core/inspector.ts` | Pure object inspection and semantic style editing (`PRIMARY_OUTLINE_ROLES`, `LEGACY_OUTLINE_ROLES`, `FILL_ROLES`, `getSemanticStyleCatalog`, `inspectTsqxObject`, `computeDrawStyleEdit`) separating preview RGB swatches from semantic TSQX style tokens. |
| `src/core/locus.ts` | Experimental dynamic parameter sweep & locus sampler (`sampleParameterLocus`, `renderLocusSvgOverlay`, `OLYMPIAD_LOCUS_PROTOTYPES`) and symbolic proof blueprint extractor (`extractSymbolicProofBlueprint`). See `docs/DYNAMIC_LOCUS_PROVER_STUDY.md`. |
| `src/core/nativeEngine.ts` | Pure 2D Euclidean evaluator (`evaluateTsqxNative`) tracking intersection candidates, `ldgeo.asy`-aligned degeneracy guards, near-degeneracy warnings, and all 6 `check_*` reports; SVG renderer (`renderNativeSvg`) accepting an injected `GlyphProvider` + optional `fixedLayout` and emitting label/dot/shape editability and root coordinate-transform metadata; and `Uint8Array` PDF 1.4 preview emitter (`renderNativePdfBytes`). |
| `src/core/livePreviewEngine.ts` | Instant live SVG renderer (`renderInstantPreview`) retained for compatibility. |
| `src/core/supportMatrix.ts` | `CORE_SUPPORT_MATRIX` separating Native Core capabilities from the official Asymptote + LaTeX backend. |
| `src/core/index.ts` / `src/core/browser.ts` | Public entrypoints exporting `analyzeTsqx`, `evaluateGeometryConstraints`, and all core modules. |

### Host Adapters (Outside `src/core/`)

All filesystem, subprocess, cache, environment variable, and editor integrations remain in root-level adapter files:

- `src/themes.ts`: `DEFAULT_LDGEO_PATH`, cached `ldgeo.asy` reading, `.tsqxrc.json` / `project.yaml` discovery, Python and `tsqx_theme.py` path resolution, and `inlineLdgeoIntoAsy`.
- `src/texGlyphCache.ts`: Node/Poppler/`pdflatex` implementation of the pure `GlyphProvider` interface.
- `src/nativeEngine.ts`: Re-exports `./core/nativeEngine` plus Node `Buffer` wrapper `renderNativePdf()`.
- `src/compiler.ts`, `src/asyWorkerPool.ts`, `src/artifactCache.ts`, `src/pdfConverter.ts`: Subprocess compilation, warm worker pool, artifact cache, and Poppler export.
- `src/labelSync.ts`: VS Code `WorkspaceEdit` adapter (`applyLabelDirectionEdit`) checking document versions and text preconditions before applying minimal label-direction patches.
- `src/pointSync.ts`: VS Code `WorkspaceEdit` adapter (`applyFreePointEdit`) checking document versions and text preconditions before applying minimal free-point coordinate/angle patches.
- `src/styleSync.ts`: VS Code `WorkspaceEdit` adapter (`applyDrawStyleEdit`) checking document versions and text preconditions before applying minimal semantic/explicit draw-style patches.
- `src/extension.ts`, `src/diagnostics.ts`, `src/previewManager.ts`, `src/languageFeatures.ts`, `src/sidebarProvider.ts`, `src/snippetView.ts`, `src/templates.ts`: VS Code host integration.
- `src/v2Expression.ts`, `src/transpiler.ts`, `src/languageModel.ts`, `src/livePreviewEngine.ts`: Thin backward-compatibility shims re-exporting `./core/*`.

## 2. Shared Contracts for Interactive Features

Downstream consumers (`LEY-13` label dragging, `LEY-14` free-point dragging, `LEY-15` property inspector, `LEY-16` constraint/degeneracy diagnostics, and `LEY-23` TSQX Book Playground) share these stable identifiers and contracts:

- **Object IDs**:
  - Points: `point:<asyName>` (or `point:<asyName>#<n>` on redefinition)
  - Special macros: `special:L<line>` (with generated points `point:<name>`)
  - Draw statements: `draw:L<line>`
  - Raw Asymptote statements: `raw:L<line>`
  - Scene elements: `shape:L<line>:<idx>`, `dot:<pointName|L<line>>:<idx>`, `label:<pointName|L<line>>:<idx>` (emitted in SVG as `data-tsqx-line`, `data-tsqx-id`, `data-tsqx-kind`).
- **Label drag metadata (`NativeLabel` & SVG attributes)**:
  - `NativeLabel` includes optional `targetId`, `editable`, `readOnlyReason` (`template-generated` | `raw-asymptote` | `no-label` | `unsupported-syntax`), and `directionText`.
  - `renderNativeSvg` emits `data-tsqx-editable`, `data-tsqx-anchor-x`, `data-tsqx-anchor-y`, `data-tsqx-offset-pt`, `data-tsqx-label-x`, `data-tsqx-label-y`, plus optional `data-tsqx-target-id`, `data-tsqx-readonly-reason`, `data-tsqx-dir-token`, and `data-tsqx-point-name` after positional attributes (`x`/`y` or `transform`). TeX glyph `<g>` elements include a transparent hit-target `<rect>` for easier pointer selection.
  - `encodeLabelDirection(dxMathPt, dyMathPt, options)` snaps math-space (Y-up) drag vectors into TSQX degree tokens, `rRdeg` radial offsets (when radius ratio > `1.35`, clamped to `[1.4, 5.0]`), or compass tokens when `preferCompass` is enabled (`isCompassDirection`).
- **Free-point drag & dependency recalculation (`NativeDot`, `interactiveSession.ts`, & SVG attributes)**:
  - `NativeDot` includes optional `targetId`, `editable`, `freePointKind` (`coords` | `dir`), `readOnlyReason` (`constructed` | `template-generated` | `raw-asymptote` | `unsupported-syntax`), and `dependentCount`.
  - `renderNativeSvg` emits root `<svg data-tsqx-min-x data-tsqx-max-y data-tsqx-scale data-tsqx-margin>`, wraps each dot in `<g data-tsqx-kind="dot" ...>` with a 12×12pt transparent hit `<rect>` and single `<circle cx="..." cy="..." .../>`, accepts `{ fixedLayout }` to keep the viewport stable during drags, and returns `layout`.
  - `createFreePointDragSession` locks the initial layout, encodes drags via `encodeFreePointValue`, recomputes all downstream objects through `evaluateTsqxNative`, flags discrete 2-candidate intersection swaps via `detectIntersectionBranchSwitches` (`TSQX_EVAL_BRANCH_SWITCH`), preserves `lastValidSvg` while returning `status: 'degenerate'` on invalid geometry, and refuses degenerate commits.
- **Property inspector & semantic styles (`NativeShape`, `inspector.ts`, & SVG attributes)**:
  - `NativeShape` includes optional `targetId`, `editable`, `readOnlyReason` (`raw-asymptote` | `unsupported-syntax`), and `shapeKind` (`segment` | `polygon` | `circle` | `arc` | `mark` | `path`), emitted after positional/fill/stroke attributes as `data-tsqx-editable`, `data-tsqx-target-id`, `data-tsqx-readonly-reason`, `data-tsqx-role`, and `data-tsqx-shape-kind`.
  - `getSemanticStyleCatalog(theme)` returns theme-resolved preview swatches (defaulting to `okabe-ito` when `theme === 'none'`), while preserving pinned themes (`okabe-ito-v1`, `evan`, etc.).
  - `inspectTsqxObject(source, targetId, options)` aggregates AST expression, source span, dependency links, and evaluated styles; `computeDrawStyleEdit(source, targetId, update, options)` produces minimal reversible patches that strip explicit colors only when explicitly replacing an outline role, clear slots cleanly on `null`, leave explicit outlines untouched when updating `fillRole` alone, and reject TSQX delimiters or read-only targets.
- **Constraints & degeneracy diagnostics (`constraints.ts`, `evaluateGeometryConstraints`)**:
  - `GeometryConstraintReport` explicitly sets `verificationKind: 'numerical'` and `isFormalProof: false` alongside `NUMERICAL_CHECK_DISCLAIMER`.
  - Reports both passed and failed `check_*` predicates with exact `residual`, `tolerance`, `condition`, `line`, `span`, and actionable `remediationHint` (never auto-mutating constructions or guessing hypotheses).
  - Detects near-degeneracy warnings (`zero-length`, `coincident-points`, `parallel-lines`, `tangency-small-discriminant` using dimensionless half-chord ratio `h / max(r, 1)`, `collinear-points`, `concentric-circles`, `branch-switch`) and hard degeneracies (`TSQX_EVAL_DEGENERATE`, `TSQX_EVAL_INTERSECTION_MISSING`) aligned with `assets/ldgeo.asy`.
- **Source spans**: Every `SourceSpan` uses 1-based `line` and 0-based UTF-16 `start`/`end` (line-local) plus `startOffset`/`endOffset` (full original document, preserving `\r\n` and `\r`). `LiteralSpan` retains its original `{ line, start, end, text }` shape.
- **Edit intents & undo**: `createEditPatch` matches exact object IDs first (disambiguating duplicate symbols like `point:P` vs `point:P#2`) and falls back to latest-definition symbol lookup. It checks target editability (`constructed`, `template-generated`, and `raw-asymptote` geometry edits, plus `~triangle`/`~regular`, raw, and unlabeled label edits without an existing direction span, are rejected with `TSQX_PATCH_UNSUPPORTED_TARGET`, while label direction edits remain allowed on constructed labeled points). `applyTextPatches` checks exact `expectedText` preconditions (failing with `TSQX_PATCH_PRECONDITION_FAILED`) and returns exact `inversePatches` for byte-for-byte undo.
- **Diagnostic codes**:
  - `TSQX_SYNTAX_ERROR`
  - `TSQX_LINT_MISSING_PEN_SLASH`
  - `TSQX_EVAL_DEGENERATE`
  - `TSQX_EVAL_NEAR_DEGENERATE`
  - `TSQX_EVAL_INTERSECTION_MISSING`
  - `TSQX_EVAL_BRANCH_SWITCH`
  - `TSQX_EVAL_ASSERTION_FAILED`
  - `TSQX_UNSUPPORTED_SMOOTH_PATH` (`fallbackRequired: true`)
  - `TSQX_UNSUPPORTED_RAW_ASYMPTOTE` (`fallbackRequired: true`)
  - `TSQX_UNSUPPORTED_CONSTRUCT` (`fallbackRequired: true`)
  - `TSQX_UNSUPPORTED_EMPTY_SCENE` (`fallbackRequired: true`)
  - `TSQX_PATCH_PRECONDITION_FAILED`
  - `TSQX_PATCH_UNSUPPORTED_TARGET`

## 3. Native Core vs Official Asymptote Support & Fallback Matrix

The native core provides fast interactive SVG preview and semantic analysis; it does **not** replace the official Asymptote + LaTeX backend for formal PDF publication.

| Category | Feature | Native Core | Asymptote Backend | Notes |
| --- | --- | --- | --- | --- |
| Syntax | TSQX v2 expressions, precedence, transform chains | Supported | Supported | Matches upstream `vEnhance/tsqx` `v2.0.0`. |
| Syntax | `~triangle`, `~regular` | Supported | Supported | Generated points are `template-generated` (geometry read-only). |
| Editing | Source spans, CRLF preservation, stable IDs, minimal patches & inverse undo | Supported | N/A | Covers label direction, free `(x, y)` / `dir angle`, and draw styles. |
| Geometry | `circumcenter`, `incenter`, `excenter`, `orthocenter`, `centroid`, `foot`, `extension`, `midpoint`, `interp` | Supported | Supported | Matches `geometry.asy` to `< 1e-9` when non-degenerate. |
| Geometry | `CP`, `CR`, `circle`, `unitcircle`, `circumcircle`, `incircle`, `arc`, `rotate`, `reflect`, `projection`, `shift`, `scale` | Supported | Supported | Native uses exact Euclidean circles; Asymptote approximates `unitcircle` with 4 cubic Beziers. |
| Geometry | `IP`, `OP`, `intersectionpoints(...)[0\|1]`, `plain.intersectionpoints(...)[0\|1]` | Approximate | Supported | Branch order may differ from Asymptote; prefer `otherPt`/`other`. |
| Geometry | `point(path, i)` | Supported | Supported | Supported on polyline paths (e.g., `radicalAxis` endpoints). |
| `ldgeo` | `otherPt`, `other`, `perpPt`, `paraPt`, `bisectorPt`, `extBisectorPt`, `tangentPt`, `tangentPtR`, `rightanglemark`, `anglemark`, `pathtick`, `radicalAxis` | Supported | Supported | Evaluated identically in Node and browser builds. |
| Diagnostics | `check_perp`, `check_parallel`, `check_collinear`, `check_on_circle`, `check_cyclic`, `check_equal_dist` | Supported | Supported | Numerical checks only, not formal theorem proofs. |
| Styling | All 12 presets (`okabe-ito`, `okabe-ito-v1`, `latte`, `tol-muted`, `matlab`, `colormath`, `classic`, `print`, `flexoki`, `slides`, `evan`, `none`) | Supported | Supported | Config file discovery stays in Node adapter `src/themes.ts`. |
| Typography | Computer Modern TeX math labels | Approximate | Supported | Uses injected `GlyphProvider`; falls back to XML-escaped SVG `<text>`. |
| Curves | Smooth Bezier curves (`..`) | Fallback | Supported | `TSQX_UNSUPPORTED_SMOOTH_PATH` (`fallbackRequired: true`). |
| Escape hatch | Imperative raw Asymptote (`!for`, `!while`, `!if`, functions, `!include`, `!assert`) | Fallback | Supported | `TSQX_UNSUPPORTED_RAW_ASYMPTOTE` (`fallbackRequired: true`). |
| Compatibility | Legacy v1 syntax | Fallback | Supported | Use upstream Python backend explicitly when legacy syntax is required. |
| Output | Formal PDF | Approximate | Supported | `renderNativePdfBytes()` is preview-only PDF 1.4; formal PDFs use Asymptote + LaTeX. |

See `CORE_SUPPORT_MATRIX` in `src/core/supportMatrix.ts` for the machine-readable table.

## 4. Performance Baseline

Measured via `npm run bench:core` on Node `v22.23.5` (warmup=15, runs=100):

| Fixture | transpile median (ms) | transpile p95 (ms) | analyze+SVG median (ms) | analyze+SVG p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Basic triangle | 0.043 | 0.275 | 0.208 | 0.558 |
| Orthocenter & Euler line | 0.183 | 0.463 | 0.941 | 1.716 |
| Nine-point circle | 0.205 | 0.550 | 0.936 | 1.470 |
| Symmedian + `otherPt` | 0.177 | 0.412 | 0.814 | 1.723 |
| Radical axis (3 circles) | 0.108 | 0.219 | 0.617 | 1.191 |

## 5. Verification Commands

```bash
npm run compile        # Builds out/ (CJS) + out-browser/ (zero-Node ESM) and checks purity
npm run lint           # ESLint across src/
npm run test:unit      # Unit, golden, and Node/browser parity tests
npm run bench:core     # Re-measure core transpile and analyze+SVG latency
```
