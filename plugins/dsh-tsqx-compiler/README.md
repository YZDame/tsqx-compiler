<p align="center">
  <img src="https://raw.githubusercontent.com/YZDame/tsqx-compiler/main/images/icon.png" width="144" height="144" alt="TSQX Compiler logo">
</p>

<h1 align="center">TSQX Compiler for DeepSeek Harness</h1>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=LYDT.tsqx-compiler">
    <img src="https://raw.githubusercontent.com/YZDame/tsqx-compiler/main/images/vscode-marketplace-badge.png" width="222" height="32" alt="View the companion VS Code extension">
  </a>
</p>

Install the `dsh-tsqx-compiler-*.tgz` package from the [GitHub release](https://github.com/YZDame/tsqx-compiler/releases/latest). In the Desktop plugin manager, use **Add plugin** and paste the tarball URL. For CLI profiles, download it and run:

```sh
dsh plugin --profile tui add ./dsh-tsqx-compiler-0.1.1.tgz
```

Start the same profile and ask, for example, “Create a TSQX figure for a triangle and its incircle, then compile it to PDF.” The plugin provides the **tsqx-compiler** skill and the **tsqx_snippets** tool with the same snippets and figure templates as the VS Code extension. The skill compiles through the session’s shell tool and returns the ASY and PDF paths with structured diagnostics. Compilation requires `node`, upstream `tsqx` v2.0.0, and Asymptote (`asy`) on the shell PATH (plus optional `TSQX_THEME`, `TSQX_THEME_SCRIPT`, and `TSQX_PYTHON` for `book/scripts/tsqx_theme.py` post-processing). The compiler writes next to the source file.
