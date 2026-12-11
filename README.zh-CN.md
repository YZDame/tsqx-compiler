<p align="center">
  <img src="https://raw.githubusercontent.com/YZDame/tsqx-compiler/main/images/icon.png" width="144" height="144" alt="TSQX 编译器标志">
</p>

<h1 align="center">TSQX 编译器</h1>

<p align="center">
  <a href="https://marketplace.visualstudio.com/items?itemName=LYDT.tsqx-compiler">
    <img src="https://raw.githubusercontent.com/YZDame/tsqx-compiler/main/images/vscode-marketplace-badge.png" width="222" height="32" alt="在 VS Code Marketplace 安装">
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

[English](https://github.com/YZDame/tsqx-compiler/blob/main/README.md) | 简体中文

</div>

在 VS Code 中将 [TSQX](https://github.com/vEnhance/tsqx) 几何图形文件编译为高质量的 PDF 图表（通过 [Asymptote](https://asymptote.sourceforge.io/)），支持**实时预览**、**语法高亮**和**自动编译**。

## 功能特性

- **持久实时预览** — 并排查看矢量预览；刷新时保留面板、缩放比例和滚动位置
- **保存时自动编译** — 默认启用。每次保存 `.tsqx` 文件时，PDF 会自动重新编译和刷新
- **语法高亮** — 完整的 `.tsqx` 文件 TextMate 语法支持：注释、点定义、绘制命令、内置函数、Asymptote 颜色名称和运算符
- **TXT 文件支持** — 右键点击任意 `.txt` 文件，选择"设置为 TSQX 语言"即可获得完整 TSQX 支持
- **内联诊断** — 编译错误和警告直接显示在编辑器的"问题"面板中
- **状态栏** — 显示编译状态和自动编译开关（点击切换开/关）
- **可配置路径** — 如果 `tsqx` 和 `asy` 不在 `$PATH` 中，可以指向自定义的可执行文件
- **首次使用向导** — 检查工具链，并通过向导设置输出位置和自动编译行为
- **项目输出目录** — 可将产物放在源码旁或统一的工作区构建目录中，同时避免同名文件冲突
- **工作区批量编译** — 带进度、取消和结果汇总地编译全部 `.tsqx` 文件
- **模板与代码片段** — 快速创建常见三角形、中心、垂足、圆和绘制结构
- **语言辅助** — 内置函数与点补全、悬停文档、文档大纲和定义跳转
- **SVG 与 PNG 导出** — 通过 Poppler 转换正式 PDF，并可设置 PNG 分辨率

## TSQX 项目导航

- **中文手册与实例**：[tsqx-book](https://github.com/YZDame/tsqx-book)（[语法参考](https://github.com/YZDame/tsqx-book/blob/main/docs/syntax-reference.md)）
- **AI 辅助几何作图**：[tsqx-gen-skill](https://github.com/YZDame/tsqx-gen-skill)
- **语言实现**：[vEnhance/tsqx](https://github.com/vEnhance/tsqx)（上游）

## 快速开始

1. 打开一个 `.tsqx` 文件
2. 点击编辑器工具栏中的**预览**图标（⧉）
3. 编辑器旁打开持久矢量预览——编辑并保存后会刷新内容，不替换面板

## 环境要求

| 工具 | 安装方式 |
|------|---------|
| **tsqx**（可选，仅 Python 后端） | 仅当 `tsqx.transpilerBackend` 设为 `"python"` 时需要：`pip install tsqx`（上游发行包）；若需可编辑安装，请先克隆 [vEnhance/tsqx](https://github.com/vEnhance/tsqx)，再在**上游仓库**执行 `pip install -e .` |
| **Asymptote** | `brew install asymptote` (macOS) / `apt install asymptote` (Linux) / [Windows 安装程序](https://asymptote.sourceforge.io/) |
| **Poppler** | `brew install poppler`（macOS）/ `apt install poppler-utils`（Linux）；持久预览和 SVG/PNG 导出需要 |
| **VS Code** | ≥ 1.109.0 |

## 命令

| 命令 | 快捷键 | 说明 |
|---------|----------|-------------|
| TSQX: 预览 TSQX 图形 | `Cmd+Shift+Alt+V` / `Ctrl+Shift+Alt+V` | 编译并打开持久矢量预览 |
| TSQX: 打开生成的 PDF | — | 在 VS Code PDF 查看器中打开正式 PDF 产物 |
| TSQX: 导出图形为 SVG | — | 通过 `pdftocairo` 导出矢量 SVG |
| TSQX: 导出图形为 PNG | — | 按设置的 DPI 导出位图 PNG |
| TSQX: 编译 TSQX 文件 | `Cmd+Shift+B` / `Ctrl+Shift+B` | 编译为 ASY 和 PDF |
| TSQX: 打开生成的 ASY | — | 在编辑器旁边打开生成的 `.asy` 文件 |
| TSQX: 导出独立 ASY（内联主题） | — | 将 `ldgeo.asy` 与当前主题内联到单个 `.asy` 文件以便对外分享 |
| TSQX: 选择图形主题 | — | 在 `auto` / `classic` / `print` / `flexoki` / `colormath` / `slides` / `none` 间切换并自动重编 |
| TSQX: 诊断工具链 | — | 检查 `tsqx` / `asy` 命令、版本和当前扩展设置 |
| TSQX: 显示编译器输出 | — | 打开详细编译日志 |
| TSQX: 运行首次使用设置 | — | 检查工具并设置输出位置和自动编译行为 |
| TSQX: 编译工作区中的所有文件 | — | 并发增量编译工作区中已变更的 `.tsqx` 文件（跳过未改动的已缓存产物） |
| TSQX: 清理生成产物 | — | 确认后删除当前文件生成的 ASY 和 PDF |
| TSQX: 从模板新建图形 | — | 选择已核对的作图模板并创建具名 `.tsqx` 文件 |
| TSQX: 切换保存时自动编译 | — | 启用/禁用自动编译 |
| TSQX: 设置当前文件为 TSQX | — | 将 `.txt` 文件标记为 TSQX |

## 设置

```jsonc
{
  "tsqx.autoCompileOnSave": true,   // 保存时自动编译（默认：true）
  "tsqx.autoCompileDelay": 1000,    // 保存后自动编译前的延迟（毫秒）
  "tsqx.compilationTimeout": 30,    // 每次编译的最大秒数
  "tsqx.transpilerBackend": "typescript", // 默认内置零依赖 TypeScript 转译器；可选 `"python"`
  "tsqx.tsqxPath": "tsqx",          // tsqx 可执行文件路径（仅 Python 后端）
  "tsqx.asyPath": "asy",            // Asymptote 可执行文件路径
  "tsqx.pdfConverterPath": "pdftocairo", // 预览/导出使用的 Poppler 转换器
  "tsqx.pngDpi": 144,                // PNG 导出分辨率（72–600 DPI）
  "tsqx.outputDirectory": "",       // 空值：源码旁；例如 ".tsqx-build"
  "tsqx.extraTsqxArgs": ["-p"],     // 额外的 CLI 参数；每个参数单独占一个数组元素
  "tsqx.theme": "auto",             // 语义样式主题：auto / classic / print / flexoki / colormath / slides / none
  "tsqx.scale": "default",          // 物理画幅预设：default / compact (5.5cm) / standard (7.5cm) / wide (11.5cm)
  "tsqx.customLdgeoPath": "",       // 可选自定义 ldgeo.asy 路径；留空使用插件内置版本
  "tsqx.instantLivePreview": true   // 实时毫秒级 SVG 预览与 check_* 几何不变量检验（编译完成后自动升级为 Asymptote 精确图）
}
```

例如，使用 `["-p", "-s", "200"]` 传入尺寸参数。旧版字符串配置仍然兼容。扩展会直接启动命令，不经过 shell。

将 `tsqx.transpilerBackend` 设为 `typescript`，即可试用内置的 TSQX v1.0.0 转译器，无需安装 Python。它支持 `-p`/`--pre`、`-b`/`--soft-label`、`-t`/`--terse` 和 `-s`/`--size`，也支持 `-pts5cm` 这类紧凑写法。默认的 `python` 后端继续支持自定义命令行参数。两个后端都依赖 Asymptote 生成 PDF，并使用 Poppler 预览和导出图片。版权信息见[第三方声明](THIRD_PARTY_NOTICES.md)。

当 `tsqx.theme` 为 `auto` 时，扩展会先向上查找目录中的 `.tsqxrc.json`（`"theme"` 字段）或 `project.yaml`（`tsqx_theme:` 字段）；未配置时，若检测到源码使用了 `given`/`aux`/`key`/`fill1` 等语义令牌或 `otherPt`/`check_perp` 等 `ldgeo` 函数，则自动以 `classic` 主题编译期注入（`.tsqx` 源码保持零样板）。

相对输出目录以工作区根目录为基准，并保留源码的子目录结构。例如 `chapter1/figures/a.tsqx` 会输出为 `.tsqx-build/chapter1/figures/a.pdf`。同时支持绝对路径以及 `${workspaceFolder}`、`${fileDirname}` 变量。

## 首次使用设置

第一次打开 TSQX 编辑器时，扩展会询问是否运行设置向导。向导会检查所选转译器、`asy` 和 `pdftocairo`，然后让你选择将产物放在源码旁或 `.tsqx-build` 中，并设置是否保存时自动编译。之后可随时运行 **TSQX: 运行首次使用设置**。

## 语言辅助

函数代码补全和 Hover 的帮助信息包含 [TSQX 中文语法参考](https://github.com/YZDame/tsqx-book/blob/main/docs/syntax-reference.md) 与 [语义化主题指南](https://github.com/YZDame/tsqx-book/blob/main/docs/theme-guide.md) 的入口。

补全内容包括有文档依据的 TSQX 与 `ldgeo.asy` 几何函数、当前文档已定义的点、语义令牌（`given`、`aux`、`key`、`circ`、`fill1` 等）以及颜色与画笔样式。悬停会显示函数签名、语义角色说明或最近一次点定义；“大纲”视图列出点定义；“转到定义”可跟踪当前文件中的点引用。编辑器还会对 4 类常见 TSQX 解析器词法陷阱（漏写 `/`、`/` 后带括号笔刷、减号带空格、括号表达式直接 `--` 相连）给出实时诊断警告。

代码片段 `tsqx-line` 和 `tsqx-path-intersections` 兼容上游 TSQX 1.0.0 与新版 Python 编译器。如果旧图中的 `Line A B` 在新版编译器中报未定义，绘图时可改用 `line A B`。如果要用 `IP` 或 `OP` 求交点，可通过 `tsqx-line` 创建延长后的两个端点，再用端点连成的路径求交。

## 错误诊断与旧版预览

Asymptote 编译错误的行号属于**生成的 `.asy` 文件**，并不必然对应到 `.tsqx` 的同一行。插件会在原始 TSQX 文件显示失败摘要，并在“问题”面板保留精确的 ASY 位置链接；可使用“打开生成的 ASY”定位具体错误。

如果编译失败，已打开的预览会继续显示上一次成功生成的图，同时提示“当前预览并非最新编译结果”。重新编译成功后会刷新并清除提示。

## 预览与导出

持久预览会把当前 PDF 转换成 SVG，存入扩展私有缓存，再显示在专用 Webview 中。保存后会在同一面板刷新，并保留缩放比例和滚动位置。如果找不到 `pdftocairo`，预览命令会回退到 VS Code 的 PDF 查看器。需要直接检查正式 PDF 时，可使用 **TSQX: 打开生成的 PDF**。

## 开发

```bash
npm ci
npm run compile
npm run lint
npm test
```

如果本机已经安装了 `tsqx` 和 `asy`，可以直接做一次真实 smoke test：

```bash
npm run smoke:compile -- /path/to/file.tsqx
npm run smoke:templates
npm run smoke:export -- /path/to/file.pdf
```

例如：

```bash
npm run smoke:compile -- /Users/leyudame/Documents/tsqx/examples/figures/fig1.tsqx
```

发布流程见 [docs/RELEASE.md](./docs/RELEASE.md)。

## 工作原理

1. `tsqx -p < input.tsqx > output.asy`（或使用实验性内置 TypeScript 转译器）— 生成 Asymptote 源码
2. `asy output.asy` — 编译为 PDF
3. PDF 被转换成缓存 SVG，供持久 Webview 预览；正式 PDF 仍可单独打开

## 活动栏

从活动栏打开 **TSQX**。四个面板可以分别展开或收起。

| 面板 | 内容 |
| --- | --- |
| **Build（编译）** | 从模板新建图形，编译当前文件或整个工作区 |
| **Preview & Export（预览与导出）** | 打开实时预览、PDF 或 ASY，导出 SVG 或 PNG |
| **Snippets（片段）** | 浏览起始图形、点与交点、三角形的中心与圆、绘图样式 |
| **Tools & Settings（工具与设置）** | 切换自动编译、清理产物、看编译日志、诊断工具链、运行初次配置、设置文件语言 |

编辑 TSQX 文件时，可以输入 `tsqx-` 查看补全，也可以运行 **TSQX: Insert Snippet** 按名称、前缀或说明搜索。在侧栏点选片段也能直接插入。按 **Tab** 在占位符之间跳转。例如，`tsqx-incircle` 绘制三角形的内切圆，`tsqx-path-intersections` 定义两条路径的两个交点。

## DeepSeek Harness

从 [GitHub Releases](https://github.com/YZDame/tsqx-compiler/releases/latest) 获取 `dsh-tsqx-compiler-*.tgz`。在 DeepSeek Harness 的 **Add plugin** 中粘贴安装包 URL，也可以下载后运行 `dsh plugin --profile tui add ./dsh-tsqx-compiler-0.1.0.tgz`。插件提供 `tsqx_snippets` 工具，可查询与 VS Code 共用的片段和模板，还能通过会话的终端工具把图形编译成 ASY 和 PDF。依赖见 [DSH 插件说明](plugins/dsh-tsqx-compiler/README.md)。

## 开发

```bash
git clone https://github.com/yzdame/tsqx-compiler.git
cd tsqx-compiler
npm install
npm run compile   # 构建一次
npm run watch     # 监视模式，自动重新构建
# 在 VS Code 中按 F5 启动扩展开发宿主
```

## 打包

```bash
npx vsce package
# 生成 tsqx-compiler-x.x.x.vsix
```

## 许可证

[MIT](LICENSE)
