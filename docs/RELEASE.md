# Release Workflow

## Local Development

Install dependencies and run the normal verification steps:

```bash
npm ci
npm run compile
npm run lint
npm test
```

For a real local toolchain smoke test with `tsqx` and `asy` installed:

```bash
npm run smoke:compile -- /absolute/path/to/file.tsqx
```

Example:

```bash
TSQX_THEME=okabe-ito TSQX_THEME_SCRIPT=/path/to/tsqx-guide/book/scripts/tsqx_theme.py \
npm run smoke:compile -- /path/to/tsqx-guide/book/examples/figures/fig1.tsqx
```

## Small Changes

Small fixes can stay as normal local git commits:

```bash
git add -A
git commit -m "fix: adjust auto compile delay setting"
```

No version bump is required for work that is not being released yet.

## Versioned Releases

When a change should become a public release:

1. Update `CHANGELOG.md`.
2. Bump the version:

```bash
npm version patch
```

Use `minor` or `major` when appropriate.

3. Push the version commit and tag:

```bash
git push origin main --follow-tags
```

If a tag push did not create a GitHub Release, run the **Release** workflow manually and supply the existing tag. Leave **Also publish to the VS Code Marketplace** off when that version is already present there.

## What the Release Workflow Does

Pushing a tag like `v0.1.1` triggers `.github/workflows/release.yml`, which:

- verifies the git tag matches `package.json`
- runs `npm run check`
- builds a `.vsix`
- packages the DSH bundle with `npm run package:dsh` and uploads it alongside the `.vsix`
- publishes to the VS Code Marketplace when `VSCE_PAT` is configured
- publishes new `tsqx-compiler` and `dsh-tsqx-compiler` package versions through npm Trusted Publishing

The `v0.7.0`, `v0.8.0`, and `v0.9.0` tags are VSIX-only releases. Their tag pushes skip DSH packaging and npm publishing. Future tags retain the standard behavior.

The workflow can also be started manually for an existing tag. Manual recovery offers separate opt-in switches for Marketplace and npm publishing.

The DSH package has its own version in `plugins/dsh-tsqx-compiler/package.json`. To build the installable tarball locally, run `npm ci` and `npm run package:dsh`. The tarball is written to `dist/`.

## Required Secrets

- `VSCE_PAT`: Visual Studio Marketplace personal access token

GitHub Release creation uses the default `GITHUB_TOKEN`.

For npm, configure both packages to trust the GitHub Actions workflow `release.yml` in `YZDame/tsqx-compiler` with the `npm` environment and direct publishing enabled. The release job passes the verified tarballs to a separate OIDC job. Bump the DSH manifest version when its npm contents change. The npm job skips versions that already exist.
