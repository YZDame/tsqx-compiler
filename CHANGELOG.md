# Changelog

All notable changes to the TSQX Compiler extension will be documented in this file.

## [Unreleased]

### Added
- DeepSeek Harness plugin 0.3.0: a right-sidebar TSQX canvas in the Web profile, built on the `tsqx-core` SDK, with direct dragging, undo, a highlighted source view, "add to chat", and SVG, PNG, PDF, Asymptote and TSQX export.

## [0.10.4]

- Export PNG at 900 DPI by default, with sidebar presets and custom values up to 1200 DPI.
- Open all extension settings from the sidebar and tune preview geometry, timing and parallel compilation.

## [0.10.3]

- Restore cached TeX labels, align canvas margins and add optional paper shadows.
- Add native preview mode, source copy and export menus. Default to transparent paper.

## [0.10.2]

- Add Edit Figure and Save a Copy to the sidebar. Keep interactive mode active through background compilation.
- Limit preview backgrounds to the figure and remember the selection in extension storage if VS Code cannot write the setting.
- Show localized theme names and brief usage suggestions without internal numbering.

## [0.10.1] - 2026-12-31

- Remove the preview toolbar. Focus the canvas and press `M` to switch renderers or `C` to show check details below the figure.
- Add white, black and editor-matched transparent preview backgrounds in Tools & Settings. Export colors stay unchanged.

## [0.10.0] - 2026-12-31

### Added
- Drag labels and free points in the preview with reversible source edits and dependency recalculation.
- Inspect geometric objects and edit semantic styles.
- Check geometric constraints and detect degenerate constructions.

### Changed
- Restore the original 0.8.0 icon in the extension and README files.

## [0.9.0] - 2026-12-31

### Added
- Extract a reusable TypeScript geometry and compilation core for Node.js and browser consumers, with source spans, dependency analysis, diagnostics and reversible source patches.
- Add Simplified Chinese localization for VS Code commands, settings, views, notifications, and the preview interface.

### Changed
- Use the shared four-color TSQX Canvas brand icon in the extension and repository documentation.
- Point handbook, syntax, theme and sample links to the independent TSQX Guide.

### Fixed
- Reject unsupported fractional path parameters in the fast native evaluator so Asymptote can render them correctly. Validate label directions against the TSQX grammar before editing source.

## [0.8.0] - 2026-12-30

### Changed
- TSQX v2 is now the default for compilation, both SVG previews and editor diagnostics. Use `"tsqx.extraTsqxArgs": ["-p", "--v1"]` in workspace settings before rebuilding legacy diagrams. Explicit `--v2` remains supported.
- The Python backend checks CLI grammar support before compiling. Stock upstream v2 runs without a wrapper flag. Incompatible versions produce an error instead of silently switching grammar.
- The status bar shows the selected grammar. Completion and hover help for `refl`, `reflpoint` and `second` follow that selection.

## [0.7.0] - 2026-12-30

### Added
- Preview geometry as SVG while editing, inspect invariant failures and zoom around the viewport.
- Opt in to TSQX v2 geometry with `"tsqx.extraTsqxArgs": ["-p", "--v2"]`. The built-in transpiler still defaults to v1.
- Select semantic palettes across SVG and PDF. New semantic figures use Okabe–Ito with thinner auxiliary circles and clearer angle and tick marks. Pin older artwork to `okabe-ito-v1` before rebuilding to preserve the original pens.

### Changed
- Compile with the built-in TypeScript transpiler by default. Python remains optional. Standard PDF output still requires Asymptote and LaTeX.
- Cancel superseded builds, compile workspace files in parallel and reuse cached output. The optional fast PDF engine handles supported geometry in process.

## [0.6.1] - 2026-12-04

### Changed
- Carry the centered TSQX logo and dedicated VS Code Marketplace badge into the packaged README.
- Match the DeepSeek Harness README branding to the VS Code extension and use hosted images across package listings.

## [0.6.0] - 2026-12-03

### Added
- Support ldgeo semantic theme presets, standalone themed Asymptote export, and editor warnings for common TSQX syntax traps.
- Add an optional experimental TypeScript transpiler compatible with the upstream TSQX 1.0.0 Python CLI.

### Changed
- Replace the Marketplace icon with a compact 2×2 TSQX mark made of blue, green, and gold geometric shapes.
- Use portable TSQX in the extended-line and two-path intersection snippets and suggest the native Asymptote line in completions.

### Testing
- Compile the built-in templates and affected snippets to PDF with both the PyPI toolchain and upstream main.

## [0.5.1] - 2026-11-16

### Fixed
- Surface Asymptote failures in the source file and link to the precise location in the generated ASY.
- Keep the previous drawing visible with a stale-preview warning when recompilation fails.

### Changed
- Link the TSQX handbook from completion and hover help.

## [0.5.0] - 2026-11-16

### Added
- Browse, search, and insert 21 TSQX snippets, including intersections, triangle centers, and circle constructions.
- Release the DeepSeek Harness plugin as an installable tarball with shared snippets, templates, and compilation.

### Changed
- Split the Activity Bar into Build, Preview & Export, Snippets, and Tools & Settings views.
- Redraw the Marketplace icon with a light background and a triangle-and-incircle mark.

## [0.4.1] - 2026-08-12

### Changed
- Refresh README badges in the published extension documentation

## [0.4.0] - 2026-08-12

### Changed
- Redesign the Marketplace icon while preserving the TSQX triangle-and-incircle identity
- Organize Activity Bar commands into collapsible create/compile, preview/export, and tools/settings groups

### Fixed
- Update the VS Code extension test runner for current macOS application bundle layouts

## [0.3.1] - 2026-08-11

### Fixed
- Normalize expanded output paths and use portable absolute fixtures on Windows

## [0.3.0] - 2026-08-11

### Changed
- Run `tsqx` and `asy` without a shell and accept argument arrays while retaining legacy string configuration support
- Queue compilation per file so saves during an active compile trigger a final up-to-date rebuild
- Replace generated outputs only after validating non-empty artifacts and recompile stale previews
- Attach Asymptote diagnostics to the generated `.asy` file instead of misleading TSQX source locations

### Added
- First-use setup for validating the toolchain and configuring output and auto-compile behavior
- Configurable output directories with workspace-relative subfolder preservation
- Workspace-wide compilation with progress, cancellation, and result summaries
- Confirmed cleanup of generated ASY and PDF artifacts
- Figure templates and reusable TSQX snippets for common geometry constructions
- Completion for builtins, document points, colors, and pen styles
- Hover documentation, document symbols, and current-file go-to-definition
- Syntax highlighting for numbered points, label flags, and direction modifiers used by the TSQX parser
- Persistent SVG live preview that preserves its panel, zoom, and scroll state across refreshes
- Explicit PDF opening plus SVG and configurable-DPI PNG export commands
- `pdftocairo` diagnosis and safe PDF-conversion fallback behavior
- Resolved executable paths in setup details and `.tsqx`-named files created from templates

### Fixed
- Make status-bar error clicks open compiler output and keep auto-compile toggles scoped to the workspace
- Repair release workflow validation and support manual recovery for an existing tag

### Testing
- Add cross-platform unit jobs and direct coverage for argument parsing, stale outputs, compiler failures, timeouts, atomic output preservation, and per-file scheduling
- Exclude test and development sources from release VSIX packages

## [0.2.0] - 2026-03-22

### Added
- Configurable `tsqx.autoCompileDelay` setting with a default of 1000 ms
- Command to open the generated `.asy` file directly from the extension
- Toolchain diagnosis command for checking `tsqx`, `asy`, and extension settings
- Local smoke test script for real `tsqx` -> `asy` -> `pdf` verification
- GitHub Actions CI and release workflows
- Release process documentation and repository agent guidance

### Fixed
- Asymptote PDF output now targets the source file directory reliably

## [0.1.0] - 2026-03-06

### Added
- Compile TSQX files to Asymptote (.asy) and PDF
- Live PDF preview in side panel
- Auto-compile on save with debounce (default: on)
- TextMate syntax highlighting for `.tsqx` files
- Activity Bar sidebar with compile/preview/toggle commands
- Inline diagnostics (errors and warnings in Problems panel)
- Status bar with compilation status indicator
- Support marking `.txt` files as TSQX language
- Configurable paths for `tsqx` and `asy` executables
- Cross-platform support (macOS, Linux, Windows)
