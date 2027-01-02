<p align="center">
  <img src="https://raw.githubusercontent.com/YZDame/tsqx-compiler/main/images/icon.png" width="144" height="144" alt="TSQX Compiler logo">
</p>

<h1 align="center">TSQX Compiler</h1>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=LYDT.tsqx-compiler">
    <img src="https://raw.githubusercontent.com/YZDame/tsqx-compiler/main/images/vscode-marketplace-badge.png" width="222" height="32" alt="Install from VS Code Marketplace">
  </a>
</p>

<div align="center">

[![GitHub Release](https://img.shields.io/github/v/release/YZDame/tsqx-compiler)](https://github.com/YZDame/tsqx-compiler/releases/latest)
[![Release Downloads](https://img.shields.io/github/downloads/YZDame/tsqx-compiler/total)](https://github.com/YZDame/tsqx-compiler/releases)
[![DeepSeek Harness Desktop](https://img.shields.io/badge/DeepSeek%20Harness-Desktop-5069ea)](#deepseek-harness)
[![CI](https://github.com/YZDame/tsqx-compiler/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/YZDame/tsqx-compiler/actions/workflows/ci.yml)
[![Release Build](https://github.com/YZDame/tsqx-compiler/actions/workflows/release.yml/badge.svg)](https://github.com/YZDame/tsqx-compiler/actions/workflows/release.yml)
[![License](https://img.shields.io/github/license/YZDame/tsqx-compiler)](LICENSE)
[![GitHub Stars](https://img.shields.io/github/stars/YZDame/tsqx-compiler)](https://github.com/YZDame/tsqx-compiler)

English | [简体中文](https://github.com/YZDame/tsqx-compiler/blob/main/README.zh-CN.md)

</div>

Compile [TSQX](https://github.com/vEnhance/tsqx) geometry files to high-quality PDF diagrams via [Asymptote](https://asymptote.sourceforge.io/), with **live preview**, **syntax highlighting**, and **auto-compile** — all inside VS Code.

## Features

- **Persistent Live Preview** — View a vector preview side-by-side; refreshes retain the panel, zoom, and scroll position.
- **Auto-Compile on Save** — Enabled by default. Every time you save a `.tsqx` file, the PDF is recompiled and refreshed automatically.
- **Syntax Highlighting** — Full TextMate grammar for `.tsqx` files: comments, point definitions, draw commands, built-in functions, Asymptote color names, and operators.
- **TXT File Support** — Right-click any `.txt` file and choose *Set Current File as TSQX* to get full TSQX support.
- **Inline Diagnostics** — Compilation errors and warnings appear directly in the editor's Problems panel.
- **Status Bar** — Shows compilation status and auto-compile toggle (click to switch on/off).
- **Configurable Paths** — Point the extension at custom `tsqx` and `asy` executables if they aren't on `$PATH`.
- **First-Use Setup** — Check the toolchain and choose output and auto-compile behavior from a guided setup.
- **Project Output Directory** — Keep generated files beside sources or under a workspace build folder without filename collisions.
- **Workspace Compilation** — Compile every `.tsqx` file with progress, cancellation, and a result summary.
- **Templates and Snippets** — Start common triangle, center, foot, circle, and drawing constructions quickly.
- **Language Assistance** — Built-in and point completion, hover documentation, document outline, and go-to-definition.
- **SVG and PNG Export** — Convert the generated PDF through Poppler with configurable PNG resolution.
- **Automatic Simplified Chinese & English UI** — Follows VS Code's Display Language (`zh-cn` / `zh-hans` ↔ English fallback) while keeping TSQX V2 syntax, identifiers, and raw compiler errors intact.

## TSQX Ecosystem

- **Chinese handbook and examples:** [TSQX Guide](https://yzdame.github.io/tsqx-guide/) ([syntax reference](https://yzdame.github.io/tsqx-guide/syntax.html))
- **AI-assisted figure generation:** [tsqx-gen-skill](https://github.com/YZDame/tsqx-gen-skill)
- **Language implementation:** [vEnhance/tsqx](https://github.com/vEnhance/tsqx) (upstream)

## Quick Start

1. Open a `.tsqx` file
2. Click the **preview** icon (⧉) in the editor toolbar
3. A persistent vector preview opens beside the editor — edit, save, and it refreshes without replacing the panel

## Requirements

| Tool | Install |
|------|---------|
| **tsqx** (optional, Python backend only) | Needed for the Python backend or when `auto` falls back to it: `pip install git+https://github.com/vEnhance/tsqx.git@v2.0.0` (upstream package); for editable installation clone [vEnhance/tsqx](https://github.com/vEnhance/tsqx), then run `pip install -e .` **there** |
| **Asymptote** | `brew install asymptote` (macOS) / `apt install asymptote` (Linux) / [Windows installer](https://asymptote.sourceforge.io/) |
| **Poppler** | `brew install poppler` (macOS) / `apt install poppler-utils` (Linux); required for persistent preview and SVG/PNG export |
| **VS Code** | ≥ 1.109.0 |

## Commands

| Command | Shortcut | Description |
|---------|----------|-------------|
| TSQX: Preview TSQX Figure | `Cmd+Shift+Alt+V` / `Ctrl+Shift+Alt+V` | Compile and open the persistent vector preview |
| TSQX: Open Generated PDF | — | Open the formal PDF output in VS Code's PDF viewer |
| TSQX: Export Figure as SVG | — | Export a vector SVG through `pdftocairo` |
| TSQX: Export Figure as PNG | — | Export a raster PNG at the configured DPI |
| TSQX: Compile TSQX File | `Cmd+Shift+B` / `Ctrl+Shift+B` | Compile to ASY and PDF |
| TSQX: Open Generated ASY | — | Open the generated `.asy` file beside the editor |
| TSQX: Export Standalone ASY (Inline Theme) | — | Inline `ldgeo.asy` and the active theme into a self-contained `.asy` file for sharing |
| TSQX: Select Diagram Theme | — | Switch between `auto`, `latte`, `tol-muted`, `okabe-ito`, `okabe-ito-v1`, `matlab`, `colormath`, `classic`, `print`, `flexoki`, `slides`, `evan`, and `none` |
| TSQX: Diagnose Toolchain | — | Check `tsqx` / `asy` commands, versions, and current extension settings |
| TSQX: Show Compiler Output | — | Open detailed compiler logs |
| TSQX: Run First-Use Setup | — | Check tools and configure output and auto-compile behavior |
| TSQX: Compile All Files in Workspace | — | Compile `.tsqx` files in parallel and reuse cached artifacts, with progress, cancellation, and summary |
| TSQX: Clean Generated Artifacts | — | Delete the current file's generated ASY and PDF after confirmation |
| TSQX: New Figure from Template | — | Choose a verified construction template and create a named `.tsqx` file |
| TSQX: Toggle Auto Compile on Save | — | Enable / disable auto-compile |
| TSQX: Set Current File as TSQX | — | Mark a `.txt` file as TSQX |

## Settings

```jsonc
{
  "tsqx.autoCompileOnSave": true,      // auto-compile on save (default: true)
  "tsqx.autoCompileDelay": 0,          // delay in ms before auto-compile after save (0 = immediate)
  "tsqx.compilationTimeout": 30,       // max seconds per compilation
  "tsqx.transpilerBackend": "typescript", // built-in TS (default) / "auto" (Python fallback) / "python"
  "tsqx.livePreviewOnType": true,      // use the native renderer for instant previews
  "tsqx.pdfEngine": "asymptote",       // formal PDF engine: "asymptote" (warm worker + cache) / "fast" (direct PDF 1.4)
  "tsqx.tsqxPath": "tsqx",             // path to tsqx executable (when using Python backend)
  "tsqx.asyPath": "asy",               // path to Asymptote executable
  "tsqx.pdfConverterPath": "pdftocairo", // Poppler converter used by Asymptote preview/export and TeX glyph cache
  "tsqx.pngDpi": 900,                  // PNG export resolution (72–1200 DPI)
  "tsqx.outputDirectory": "",          // empty: beside source; e.g. ".tsqx-build"
  "tsqx.extraTsqxArgs": ["-p"],        // extra CLI args; each argument is a separate array item
  "tsqx.theme": "auto",                // semantic theme: auto / latte / tol-muted / okabe-ito / okabe-ito-v1 / matlab / colormath / classic / print / flexoki / slides / evan / none
  "tsqx.scale": "default",             // physical width preset: default / compact (5.5cm) / standard (7.5cm) / wide (11.5cm)
  "tsqx.themeScriptPath": "",          // optional path to book/scripts/tsqx_theme.py (empty checks TSQX_THEME_SCRIPT and workspace ancestors)
  "tsqx.pythonPath": "",               // optional Python interpreter for tsqx_theme.py (empty checks TSQX_PYTHON, then python3/python)
  "tsqx.customLdgeoPath": "",           // optional path to a custom ldgeo.asy (forwarded via --ldgeo when tsqx_theme.py is active)
  "tsqx.instantLivePreview": true      // Enable instant previews while editing; the saved revision upgrades to the compiled SVG
}
```

For example, use `["-p", "-s", "7.5cm"]` to pass a size. Legacy string values remain supported. Commands are executed directly without a shell.

The built-in TypeScript transpiler is the default. In `auto` mode, the extension uses the built-in in-process TSQX TypeScript transpiler for standard arguments (`-p`/`--pre`, `-b`/`--soft-label`, `-t`/`--terse`, `-s`/`--size`, including compact forms like `-pts5cm`) with zero Python startup overhead, and falls back automatically to the upstream Python CLI whenever custom arguments are passed. See [third-party notices](THIRD_PARTY_NOTICES.md) for attribution.

With `"tsqx.theme": "auto"`, the extension first checks ancestor `.tsqxrc.json` (`theme`) and `project.yaml` (`tsqx_theme`) files; otherwise it activates `okabe-ito` automatically whenever semantic tokens (`given`, `aux`, `key`, `fill1`, ...) or `ldgeo.asy` helpers (`otherPt`, `check_perp`, ...) appear in the `.tsqx` source (keeping `.tsqx` files zero-boilerplate).

Relative output directories are resolved from the workspace root. The source folder structure is retained below that directory, so `chapter1/figures/a.tsqx` becomes `.tsqx-build/chapter1/figures/a.pdf`. Absolute paths and the `${workspaceFolder}` / `${fileDirname}` variables are also supported.

## Display Language

The extension follows VS Code's Display Language automatically (`zh-cn` / `zh-hans` switches to Simplified Chinese; English and all other locales fall back to English). Command IDs, setting keys, enum values, TSQX V2 syntax/keywords, file paths, and raw Asymptote/`tsqx` compiler messages remain untranslated so behavior and troubleshooting stay identical across locales.

Contributors adding new user-facing text should use `package.nls.json` / `package.nls.zh-cn.json` for manifest entries and `vscode.l10n.t(...)` with `l10n/bundle.l10n.json` / `l10n/bundle.l10n.zh-cn.json` for runtime and Webview strings.

## Diagram Themes

In the default `okabe-ito` palette, use `circ2` for auxiliary circles (solid #009E73, 0.52 pt), `circ` or `incirc` for known circles (solid, 0.70 pt), and `mark` for right angles, arcs and ticks (#555555, 0.55 pt). To keep earlier Okabe–Ito stroke weights and mark gray, pin those paths to `okabe-ito-v1` in `.tsqxrc.json` via `fileThemes`.

Available primary palettes include Okabe–Ito (`okabe-ito`, default), Catppuccin Latte (`latte`), Paul Tol Muted (`tol-muted`), MATLAB Legacy ColorOrder (`matlab`), and ColorMath (`colormath`), alongside compatibility presets (`okabe-ito-v1`, `classic`, `print`, `flexoki`, `slides`, `evan`) and `none`.

When a theme is active and `book/scripts/tsqx_theme.py` is configured via `tsqx.themeScriptPath` (supporting `${workspaceFolder}` and `${fileDirname}`), `TSQX_THEME_SCRIPT`, or workspace ancestor auto-discovery, the extension pipes raw `.asy` through `tsqx_theme.py --from-asy --theme <theme>` and runs `asy` without `-autoimport ldgeo` (avoiding duplicate definitions). When `theme` resolves to `none`, `tsqx_theme.py` is bypassed completely. Standalone Marketplace users without a `tsqx-guide` checkout fall back gracefully to the bundled `assets/ldgeo.asy`.

Auto leaves plain diagrams unthemed. Pin individual sources by relative path with `{"fileThemes":{"figures/fig1.tsqx":"classic"}}` in a workspace ancestor `.tsqxrc.json`. Update pins when moving files. Use `claim` for an unproved relation, `aux` for construction. Native color names remain available.

## Upstream TSQX v2.0.0 Alignment

The extension targets upstream [vEnhance/tsqx](https://github.com/vEnhance/tsqx) `v2.0.0` (`tsqx -p`). Use standard upstream flags (`-p`, `-s`, `-b`, `-t`); legacy version-switching flags are no longer accepted. The built-in TypeScript transpiler matches upstream `v2.0.0` expression and arithmetic rules directly.

Use `f A -B` for two arguments and `f A - B` for subtraction. Instant rendering supports projection, reflection and intersection indices 0/1 for supported paths. Arbitrary arrays, loops and general Asymptote require the external renderer. Curved path approximations and intersection ordering can differ from Asymptote.

## First-Use Setup

When the first TSQX editor opens, the extension offers to run setup. It checks the selected transpiler, `asy`, and `pdftocairo`, then lets you choose whether outputs stay beside source files or under `.tsqx-build`, and whether save-time compilation is enabled. Run **TSQX: Run First-Use Setup** at any time to repeat it.

## Language Assistance

Builtin function completion and hover help include links to the [TSQX syntax reference](https://yzdame.github.io/tsqx-guide/syntax.html) and [theme guide](https://yzdame.github.io/tsqx-guide/themes.html).

Completion includes documented TSQX and `ldgeo.asy` geometry functions, points already defined in the current document, semantic theme tokens (`given`, `aux`, `key`, `circ`, `fill1`, ...), colors, and pen styles. Hover shows function signatures, semantic role descriptions, or the nearest preceding point definition. The editor also reports live lint warnings when a pen separator `/` is missing before stroke styles, and evaluates `ldgeo.asy` geometric invariant assertions (`check_perp`, `check_parallel`, `check_collinear`, `check_cyclic`, `check_on_circle`, `check_equal_dist`) live as you type.

The `tsqx-line` and `tsqx-path-intersections` snippets work directly with upstream TSQX `v2.0.0`. For a finite path to use with `IP` or `OP`, insert `tsqx-line` and use the resulting endpoint path.

## Diagnostics and Failed Previews

When Asymptote reports an error, the built-in transpiler maps generated `.asy` lines (including shifted lines when `tsqx_theme.py` inlines `ldgeo.asy`) back to exact `.tsqx` source lines in the Problems panel while preserving navigable links to the generated `.asy` location. Upstream Python CLI syntax errors (`tsqx: line N: ...`) also map directly to the offending `.tsqx` line.

If compilation fails while a live preview is open, the extension keeps the last successful drawing visible and displays a warning that it is **not the latest source output**. A successful recompilation refreshes the drawing and clears the warning.

## Preview, Caching, and Export

**Tools & Settings → PNG Resolution** defaults to 900 DPI. Choose 300 for smaller files or 1200 for fine linework. **All Settings** opens the complete extension preferences, including preview padding, zoom, keyboard and wheel sensitivity, refresh timing, and workspace concurrency.

Under **Preview & Export**, choose **Preview Mode → Editing** to drag free points or labels. **Save a Copy…** writes current source edits to a new .tsqx file and keeps the original editor open. Choose **Live Preview** to resume compiled previews.
The preview title bar offers a mode picker, source copy (TSQX or standalone ASY), and export (SVG, PNG, PDF, ASY or TSQX). Existing projects can still use `okabe-ito-v1`.

Use **Tools & Settings → Canvas Background** to select white, black, or transparent (default). Automatic shadows apply only to white and black. Transparent paper follows the VS Code editor. If VS Code cannot save the setting, the extension remembers your choice across sessions. Changing the setting in VS Code clears this fallback. The background covers only the figure. The setting `tsqx.canvasBackground` only affects previews. Dark canvases adjust ink for contrast. Exported colors and files are unchanged. With the canvas focused, press `M` to switch between available instant and compiled previews, or `C` to toggle check details below the figure.

Pan by scrolling in the preview. Pinch or use Ctrl/Cmd + wheel to zoom around the pointer. With the preview focused, press `+` or `-` to zoom and `0` to fit the width.

For pure TSQX + `ldgeo` diagrams, the persistent Webview renders an instant inline vector preview (< 2 ms) powered by the built-in 2D geometry engine and a persistent Computer Modern TeX glyph outline cache — supporting live-as-you-type updates and click-to-source line navigation while preserving zoom and scroll state. Formal `.pdf` builds use a comment-insensitive content-addressed artifact cache (Tier 0) and a persistent warm Asymptote worker / parallel workspace batch pool (Tier 2), with an optional `"tsqx.pdfEngine": "fast"` mode for sub-millisecond direct PDF 1.4 output. Smooth paths (`..`) and unsupported raw Asymptote commands use Asymptote + Poppler preview. Builds with raw `!` statements or an active custom `ldgeo.asy` bypass the artifact cache and pooled Asymptote so dependencies resolve in the source directory. Use **Open Generated PDF** whenever you want to inspect the formal PDF directly.

In **Instant SVG** mode, drag any editable point label to adjust its TSQX direction angle (hold `Shift` for 1° steps; dragging further emits `rRdeg` radial offsets, while compass tokens like `NE` are preserved when snapped to 45° multiples). On release, only that label's direction span is updated via a reversible `WorkspaceEdit` (supporting Undo/Redo while preserving comments, whitespace, and geometry). Click a label without dragging to jump to its source line, press `Esc` to cancel an active drag or clear selection, press `Backspace` / `Delete` to reset an explicit direction back to the default, and press `M` to toggle between the read-only formal preview and the interactive preview. Template-generated (`~triangle` / `~regular`) and raw Asymptote labels are marked read-only.

Free points defined with explicit `(x, y)` coordinates or `dir angle` can also be dragged directly in **Instant SVG** mode (hold `Shift` for finer snapping). While dragging, the shared native geometry engine recomputes dependent constructions, lines, circles, marks, and live `check_*` assertions inside a locked viewport layout; releasing commits a single reversible `WorkspaceEdit` updating only that point's numeric parameter. Constructed points, `~triangle` / `~regular` vertices, and raw Asymptote targets remain read-only. Degenerate configurations (such as collinear circumcenters, parallel extensions, concentric radical axes, or missing intersections) dim the last valid figure, display the failing line and message, and revert on release instead of committing broken coordinates; discrete 2-branch intersection swaps are flagged explicitly below the figure.

Click any point, segment, polygon, circle, arc, or mark in **Instant SVG** mode to open a compact bottom property inspector (keeping the toolbar free of zoom buttons) showing its construction expression, source line, and dependency counts. For editable draw statements, switch semantic outline roles (`given`, `aux`, `aux2`, `key`, `accent`, `circ`, `circ2`, `mark`, `claim`), fill roles (`fill1`, `fill2`, `fillkey` on fillable shapes or already-filled objects), or enter an explicit Asymptote pen expression. Edits write back via a single reversible `WorkspaceEdit` that preserves comments, whitespace, line endings, explicit colors, and pinned themes; raw Asymptote shapes remain read-only.

Live geometric constraint checking evaluates all six `ldgeo.asy` assertions (`check_perp`, `check_parallel`, `check_collinear`, `check_on_circle`, `check_cyclic`, `check_equal_dist`) and reports residuals, tolerances, triggering conditions, remediation hints, and clickable source lines in the preview's toggleable checks banner and VS Code Problems panel — explicitly labeled as **floating-point numerical checks, not formal theorem proofs**. Both static evaluation and continuous free-point drags detect hard degeneracies and near-degeneracy warnings (zero-length segments/radii, coincident points, parallel/near-parallel lines, tangency/small discriminants, collinear/near-collinear triangle vertices, concentric/near-concentric radical axes, and 2-branch intersection swaps) without auto-mutating constructions, retaining the last valid figure dimly when a drag becomes degenerate.

## Development

```bash
npm ci
npm run compile
npm run lint
npm test
```

For a real local smoke test against the installed `tsqx` and `asy` toolchain:

```bash
npm run smoke:compile -- /path/to/file.tsqx
npm run smoke:templates
npm run smoke:export -- /path/to/file.pdf
```

Example:

```bash
TSQX_THEME=okabe-ito TSQX_THEME_SCRIPT=/path/to/tsqx-guide/book/scripts/tsqx_theme.py \
npm run smoke:compile -- /path/to/tsqx-guide/book/examples/figures/fig1.tsqx
```

Release workflow details are documented in [docs/RELEASE.md](./docs/RELEASE.md). The reusable pure TypeScript core and browser build (`tsqx-compiler/core`, `tsqx-compiler/core/browser`, `npm run bench:core`) are documented in [docs/CORE_ARCHITECTURE.md](./docs/CORE_ARCHITECTURE.md). Dynamic parameter sweeps, locus overlays, and the formal theorem-proving feasibility study are documented in [docs/DYNAMIC_LOCUS_PROVER_STUDY.md](./docs/DYNAMIC_LOCUS_PROVER_STUDY.md).

## How It Works

1. Upstream `tsqx -p < input.tsqx > output.asy` (or the built-in TypeScript transpiler) — generates raw Asymptote source
2. When themed and `book/scripts/tsqx_theme.py` is available, pipes `.asy` through `tsqx_theme.py --from-asy --theme <theme>` to inline `ldgeo.asy` (bypassed when `theme` is `none`)
3. `asy output.asy` — compiles to PDF (skipping `-autoimport ldgeo` when already themed)
4. The PDF is converted to a cached SVG for the persistent Webview preview; the formal PDF remains available separately

## Activity Bar

Open **TSQX** in the Activity Bar. Its four panels can be expanded or collapsed independently.

| Panel | What it contains |
| --- | --- |
| **Build** | Create a figure from a template and compile the current file or workspace |
| **Preview & Export** | Open Live Preview, PDF, or ASY and export SVG or PNG |
| **Snippets** | Browse starting shapes, points and intersections, triangle centers and circles, and drawing styles |
| **Tools & Settings** | Toggle auto-compile, clean outputs, view logs, diagnose the toolchain, run setup, and set the file language |

In a TSQX editor, type `tsqx-` to see suggestions, or run **TSQX: Insert Snippet** to search by name, prefix, or description. You can also select a snippet in the sidebar to insert it. Press **Tab** to move through its placeholders. For example, `tsqx-incircle` draws a triangle's incircle and `tsqx-path-intersections` defines both intersection points of two paths.

## DeepSeek Harness

Install the `dsh-tsqx-compiler-0.3.0.tgz` asset from [GitHub Releases](https://github.com/YZDame/tsqx-compiler/releases/download/dsh-v0.3.0/dsh-tsqx-compiler-0.3.0.tgz) using **Add plugin** in DeepSeek Harness. You can paste the tarball URL or use a downloaded copy with `dsh plugin --profile web add ./dsh-tsqx-compiler-0.3.0.tgz`. The plugin provides the `tsqx_snippets` tool and a skill that can compile figures to ASY and PDF through the session shell. See the [DSH plugin guide](plugins/dsh-tsqx-compiler/README.md) for requirements.

Open **TSQX 画布** in the Web sidebar to drag points and labels, edit source, undo changes and export preview SVG or PNG. Exact TeX exports use the session shell after review.

## Development

```bash
git clone https://github.com/yzdame/tsqx-compiler.git
cd tsqx-compiler
npm install
npm run compile   # build once
npm run watch     # rebuild on change
# Press F5 in VS Code to launch the Extension Development Host
```

## Packaging

```bash
npx vsce package
# Produces tsqx-compiler-x.x.x.vsix
```

## License

[MIT](LICENSE)
