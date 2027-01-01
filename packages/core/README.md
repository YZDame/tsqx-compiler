# TSQX Core

TSQX Core provides the TSQX Compiler's shared TypeScript core as ESM with type declarations. It runs in browsers, Web Workers, and ESM-capable Node.js. It has no runtime dependencies.

```sh
npm install tsqx-core
```

```js
import { analyzeTsqx } from 'tsqx-core';

const source = 'A = (0, 0)\nB = (2, 0)\nC = (1, 1)\nA--B--C--cycle\n';
const result = analyzeTsqx(source);

if (result.supported && result.svg) {
  // Use the SVG in your preview.
  console.log(result.svg);
} else {
  console.log(result.fallbackReason, result.diagnostics);
}
```

The same entry point exposes the transpiler, diagnostics, constraint reports, and interactive geometry APIs. Inspect `result.transpiled?.asy` for generated Asymptote source. Native preview supports the geometry and drawing commands listed in the [support matrix](https://github.com/YZDame/tsqx-compiler/blob/main/src/core/supportMatrix.ts). For full Asymptote and TeX output, use the [Compiler toolchain](https://github.com/YZDame/tsqx-compiler) or see the [official tutorial](https://yzdame.github.io/tsqx-guide/).

## Package the SDK

From the Compiler repository root:

```sh
npm ci
node scripts/package-core.mjs
```

The script builds the existing browser entry point and writes `dist/tsqx-core-<version>.tgz`. The **Core SDK** workflow verifies the tarball and uploads it as the `tsqx-core-npm` artifact. An authorized npm maintainer can publish that verified tarball. Run the command against the reviewed artifact from the merged commit.

```sh
npm publish ./tsqx-core-0.1.0.tgz --ignore-scripts --access public
```

SDK releases use the version in `packages/core/package.json`. See [LICENSE](https://github.com/YZDame/tsqx-compiler/blob/main/LICENSE) and [third-party notices](https://github.com/YZDame/tsqx-compiler/blob/main/THIRD_PARTY_NOTICES.md).
