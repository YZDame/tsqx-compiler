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
- **自动简体中文与英文界面** — 随 VS Code 显示语言自动切换（`zh-cn` / `zh-hans` ↔ 默认英文回退），保留 TSQX V2 语法、标识符与原始编译器报错

## TSQX 项目导航

- **中文手册与实例**：[TSQX Guide](https://yzdame.github.io/tsqx-guide/)（[语法参考](https://yzdame.github.io/tsqx-guide/syntax.html)）
- **AI 辅助几何作图**：[tsqx-gen-skill](https://github.com/YZDame/tsqx-gen-skill)
- **语言实现**：[vEnhance/tsqx](https://github.com/vEnhance/tsqx)（上游）

## 快速开始

1. 打开一个 `.tsqx` 文件
2. 点击编辑器工具栏中的**预览**图标（⧉）
3. 编辑器旁打开持久矢量预览——编辑并保存后会刷新内容，不替换面板

## 环境要求

| 工具 | 安装方式 |
|------|---------|
| **tsqx**（可选，仅 Python 后端） | 使用 Python 后端或 `auto` 回退到 Python 时需要：`pip install git+https://github.com/vEnhance/tsqx.git@v2.0.0`（上游发行包）；若需可编辑安装，请先克隆 [vEnhance/tsqx](https://github.com/vEnhance/tsqx)，再在**上游仓库**执行 `pip install -e .` |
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
| TSQX: 选择图形主题 | — | 在 `auto` / `latte` / `tol-muted` / `okabe-ito` / `okabe-ito-v1` / `matlab` / `colormath` 和兼容主题 / `none` 间切换并自动重编 |
| TSQX: 诊断工具链 | — | 检查 `tsqx` / `asy` 命令、版本和当前扩展设置 |
| TSQX: 显示编译器输出 | — | 打开详细编译日志 |
| TSQX: 运行首次使用设置 | — | 检查工具并设置输出位置和自动编译行为 |
| TSQX: 编译工作区中的所有文件 | — | 并行编译工作区中的 `.tsqx` 文件，复用可用的缓存产物，并支持进度显示与取消 |
| TSQX: 清理生成产物 | — | 确认后删除当前文件生成的 ASY 和 PDF |
| TSQX: 从模板新建图形 | — | 选择已核对的作图模板并创建具名 `.tsqx` 文件 |
| TSQX: 切换保存时自动编译 | — | 启用/禁用自动编译 |
| TSQX: 设置当前文件为 TSQX | — | 将 `.txt` 文件标记为 TSQX |

## 设置

```jsonc
{
  "tsqx.autoCompileOnSave": true,      // 保存时自动编译（默认：true）
  "tsqx.autoCompileDelay": 0,          // 保存后自动编译前的延迟（毫秒，0 表示保存即刻编译）
  "tsqx.compilationTimeout": 30,       // 每次编译的最大秒数
  "tsqx.transpilerBackend": "typescript", // 内置 TS（默认）/ "auto"（可回退 Python）/ "python"
  "tsqx.livePreviewOnType": true,      // 即时预览使用原生渲染器
  "tsqx.pdfEngine": "asymptote",       // 正式 PDF 引擎："asymptote"（常驻温热 worker + 缓存）/ "fast"（直出 PDF 1.4）
  "tsqx.tsqxPath": "tsqx",             // tsqx 可执行文件路径（仅 Python 后端使用）
  "tsqx.asyPath": "asy",               // Asymptote 可执行文件路径
  "tsqx.pdfConverterPath": "pdftocairo", // Asymptote 预览/导出与 TeX 字形缓存使用的 Poppler 转换器
  "tsqx.pngDpi": 900,                  // PNG 导出分辨率（72–1200 DPI）
  "tsqx.outputDirectory": "",          // 空值：源码旁；例如 ".tsqx-build"
  "tsqx.extraTsqxArgs": ["-p"],        // 额外的 CLI 参数；每个参数单独占一个数组元素
  "tsqx.theme": "auto",                // 语义样式主题：auto / latte / tol-muted / okabe-ito / okabe-ito-v1 / matlab / colormath / classic / print / flexoki / slides / evan / none
  "tsqx.scale": "default",             // 物理画幅预设：default / compact (5.5cm) / standard (7.5cm) / wide (11.5cm)
  "tsqx.themeScriptPath": "",          // 可选 book/scripts/tsqx_theme.py 路径（留空时依次检查 TSQX_THEME_SCRIPT 与工作区上级目录）
  "tsqx.pythonPath": "",               // 可选执行 tsqx_theme.py 的 Python 解释器（留空时检查 TSQX_PYTHON，默认 python3/python）
  "tsqx.customLdgeoPath": "",           // 可选自定义 ldgeo.asy 路径（启用 tsqx_theme.py 时通过 --ldgeo 传入）
  "tsqx.instantLivePreview": true      // 启用编辑时的即时预览；保存后用对应版本的编译 SVG 更新预览
}
```

例如，使用 `["-p", "-s", "7.5cm"]` 传入尺寸参数。旧版字符串配置仍然兼容。扩展会直接启动命令，不经过 shell。

默认使用内置 TypeScript 转译器。在 `auto` 模式下，标准参数（`-p`/`--pre`、`-b`/`--soft-label`、`-t`/`--terse`、`-s`/`--size`，含 `-pts5cm` 等紧凑写法）会直接走进程内 TypeScript 转译器（零 Python 启动开销），遇到自定义上游 CLI 参数时自动无感回退至上游 Python `tsqx`。版权信息见[第三方声明](THIRD_PARTY_NOTICES.md)。

当 `tsqx.theme` 为 `auto` 时，扩展会先向上查找目录中的 `.tsqxrc.json`（`"theme"` 字段）或 `project.yaml`（`tsqx_theme:` 字段）；未配置时，若检测到源码使用了 `given`/`aux`/`key`/`fill1` 等语义令牌或 `otherPt`/`check_perp` 等 `ldgeo` 函数，则自动以 `okabe-ito` 主题应用（`.tsqx` 源码保持零样板）。

相对输出目录以工作区根目录为基准，并保留源码的子目录结构。例如 `chapter1/figures/a.tsqx` 会输出为 `.tsqx-build/chapter1/figures/a.pdf`。同时支持绝对路径以及 `${workspaceFolder}`、`${fileDirname}` 变量。

## 界面语言与本地化

扩展会随 VS Code 的显示语言自动切换界面语言（`zh-cn` / `zh-hans` 显示简体中文；英文及其他未支持语言默认回退为英文）。命令 ID、设置键、枚举值、TSQX V2 语法与关键字、文件路径以及原始 Asymptote / `tsqx` 编译器报错保持原样，确保中英文环境下编译与排查行为一致。

新增用户可见文案时，请沿用 VS Code 原生本地化机制：清单字段写入 `package.nls.json` 与 `package.nls.zh-cn.json`，运行时与预览 Webview 文案通过 `vscode.l10n.t(...)` 与 `l10n/bundle.l10n.json`、`l10n/bundle.l10n.zh-cn.json` 维护。

## 图形配色

默认 `okabe-ito` 下，辅助圆用 `circ2`（绿色 #009E73，0.52 pt 实线），已知圆用 `circ` 或 `incirc`（均为 0.70 pt 实线）。直角、角弧和等长刻度统一用 `mark`（#555555，0.55 pt）。如需保留早期 Okabe–Ito 线宽与标记灰度，可在 `.tsqxrc.json` 的 `fileThemes` 中将对应路径固定为 `okabe-ito-v1`。

主要配色包括 Okabe–Ito（`okabe-ito`，默认）、Catppuccin Latte（`latte`）、Paul Tol Muted（`tol-muted`）、MATLAB Legacy ColorOrder（`matlab`）及 ColorMath（`colormath`），同时保留兼容预设（`okabe-ito-v1`、`classic`、`print`、`flexoki`、`slides`、`evan`）与 `none`。

启用主题且通过 `tsqx.themeScriptPath`（支持 `${workspaceFolder}` 和 `${fileDirname}`）、`TSQX_THEME_SCRIPT` 或工作区上级目录自动发现找到 `book/scripts/tsqx_theme.py` 时，扩展会将原始 `.asy` 通过管道交给 `tsqx_theme.py --from-asy --theme <theme>` 后处理，并在调用 `asy` 时跳过 `-autoimport ldgeo`（避免重复定义）；主题解析为 `none` 时完全跳过该脚本。未克隆 `tsqx-guide` 的独立 Marketplace 用户会自动回退到插件内置的 `assets/ldgeo.asy`。

普通图自动使用 `none`。工作区内的 `.tsqxrc.json` 可写入 `{"fileThemes":{"figures/fig1.tsqx":"classic"}}` 固定单图主题，移动文件时同步更新相对路径。待证关系用 `claim`，辅助构造用 `aux`，原生命名色始终可用。

## 上游 TSQX v2.0.0 对齐

扩展统一面向上游 [vEnhance/tsqx](https://github.com/vEnhance/tsqx) `v2.0.0`（`tsqx -p`），仅使用上游标准参数（`-p`、`-s`、`-b`、`-t`），不再接受旧版版本切换参数。内置 TypeScript 转译器的表达式与算术规则已与上游 `v2.0.0` 直接对齐。

`f A -B` 传两个参数，`f A - B` 表示相减。即时预览支持投影、反射和已支持路径的交点索引 0/1，任意数组、循环等需外部渲染。曲线近似及交点顺序可能与 Asymptote 有差异。

## 首次使用设置

第一次打开 TSQX 编辑器时，扩展会询问是否运行设置向导。向导会检查所选转译器、`asy` 和 `pdftocairo`，然后让你选择将产物放在源码旁或 `.tsqx-build` 中，并设置是否保存时自动编译。之后可随时运行 **TSQX: 运行首次使用设置**。

## 语言辅助

函数代码补全和 Hover 的帮助信息包含 [TSQX 中文语法参考](https://yzdame.github.io/tsqx-guide/syntax.html) 与 [语义化主题指南](https://yzdame.github.io/tsqx-guide/themes.html) 的入口。

补全内容包括有文档依据的 TSQX 与 `ldgeo.asy` 几何函数、当前文档已定义的点、语义令牌（`given`、`aux`、`key`、`circ`、`fill1` 等）以及颜色与画笔样式。悬停会显示函数签名、语义角色说明或最近一次点定义；“大纲”视图列出点定义；“转到定义”可跟踪当前文件中的点引用。编辑器还会在描边样式前缺少 `/` 时给出实时诊断警告，并在键入时实时求值 `ldgeo.asy` 几何不变量断言（`check_perp`、`check_parallel`、`check_collinear`、`check_cyclic`、`check_on_circle`、`check_equal_dist`）。

代码片段 `tsqx-line` 和 `tsqx-path-intersections` 直接兼容上游 TSQX `v2.0.0`。如果要用 `IP` 或 `OP` 求交点，可通过 `tsqx-line` 创建延长后的两个端点，再用端点连成的路径求交。

## 错误诊断与旧版预览

使用内置 TypeScript 转译器时，Asymptote 编译报错的行号（包括 `tsqx_theme.py` 内联 `ldgeo.asy` 后的偏移行号）会自动反向映射回原始 `.tsqx` 的准确行号，并在“问题”面板保留跳转到生成 `.asy` 精确位置的关联链接；上游 Python CLI 的语法报错（`tsqx: line N: ...`）也会直接映射到对应 `.tsqx` 行。

如果编译失败，已打开的预览会继续显示上一次成功生成的图，同时提示“当前预览并非最新编译结果”。重新编译成功后会刷新并清除提示。

## 预览、缓存与导出

在「工具与设置 → PNG 分辨率」选择导出精度，默认 900 DPI。需要小文件时选 300，精细线稿可选 1200。「全部设置」可调整留白、初始缩放、键盘与滚轮灵敏度、刷新间隔及工作区编译并发数。

在左侧「预览与导出」点击「预览模式切换 → 编辑模式」即可拖动自由点或标签。松手更新编辑器中的源码，点击「另存新版本…」可将当前内容写入新的 .tsqx 文件，编辑器仍打开原稿。点击「实时预览」恢复编译预览。
预览标题栏从左到右提供模式切换、复制源码（TSQX 或独立 ASY）和导出（SVG、PNG、PDF、ASY 或 TSQX）。旧项目仍可沿用 `okabe-ito-v1`。

在左侧「工具与设置 → 画布背景」选择白色、黑色或透明（默认）。自动悬浮效果仅用于黑白画布。透明背景跟随 VS Code 编辑器。背景只覆盖图片范围。如果 VS Code 无法写入设置，插件会自行保存选择，重启后仍然有效。直接在 VS Code 设置中修改背景即可清除这份备用记录。设置 `tsqx.canvasBackground` 仅影响预览，深色背景会调整线条对比度，导出文件及配色保持不变。聚焦画布后，按 `M` 切换只读与编辑模式，按 `C` 展开或收起图下方的检查详情。

在预览区内滚动可平移，双指捏合或按住 Ctrl/Cmd 滚动滚轮可围绕指针缩放。聚焦预览区后，按 `+` 或 `-` 缩放，按 `0` 适应窗口宽度。

对于纯 TSQX + `ldgeo` 图形，持久 Webview 预览默认由内置 2D 几何引擎与持久化 Computer Modern TeX 字形轮廓缓存直接驱动（< 2 ms 内存直推内联 SVG），支持键入即预览、点击图形跳转源码行，并保持缩放与滚动位置。正式 `.pdf` 编译结合语义级内容寻址缓存（Tier 0）与常驻温热 Asymptote 工作进程 / 多核并行工作区批处理（Tier 2），亦可通过 `"tsqx.pdfEngine": "fast"` 开启亚毫秒直出 PDF 1.4。平滑路径（`..`）和内置引擎无法处理的原生 Asymptote 语句交由 Asymptote + Poppler 预览。含 `!` 语句或启用自定义 `ldgeo.asy` 的图形跳过产物缓存和 Asymptote 进程池，从源文件目录解析依赖。需要直接检查正式 PDF 时，可使用 **TSQX: 打开生成的 PDF**。

在**即时 SVG**模式下，可直接拖动可编辑点的数学标签调整方向角（按住 `Shift` 可按 1° 微调；拉远后自动写入 `rRdeg` 径向偏移，原为 `NE` 等方位词时在 45° 倍数上自动保留方位词）。松手后仅通过可撤销的 `WorkspaceEdit` 最小修改该标签的方向区间，保留注释、空白与全部几何定义（支持 Undo/Redo）。轻点标签可跳转到对应源码行，按 `Esc` 取消拖拽或清除选中，按 `Backspace` / `Delete` 将显式方向重置为默认，按 `M`可在只读正式预览与交互式预览之间切换。由 `~triangle` / `~regular` 模板生成以及原生 Asymptote 语句定义的标签会明确标为只读。

以显式坐标 `(x, y)` 或 `dir angle` 定义的自由点同样可在**即时 SVG**模式下直接拖拽（按住 `Shift` 可启用更精细吸附）。拖动过程中，共享原生几何引擎会在锁定视口布局内实时重算下游构造、线段、圆、角标与 `check_*` 断言；松手后仅通过一次可撤销的 `WorkspaceEdit` 更新该自由点的数值参数，构造公式、注释与其余行保持不变。构造点、`~triangle` / `~regular` 模板顶点与原生 Asymptote 目标保持只读。若拖动导致构造退化（如三点共线求外心、平行线交点、同心圆根轴或无交点），预览会半透明保留上一有效图形并标注出错行号与原因，松手后自动回退；双候选交点发生分支切换时也会在图下方明确提示。

在**即时 SVG**模式下，点击任意点、线段、多边形、圆、圆弧或角标/刻度标记可打开底部简洁属性检查器（不恢复顶部缩放按钮），查看其构造式、源码行号与依赖数量。对可编辑的绘图语句，可直接切换语义描边角色（`given`、`aux`、`aux2`、`key`、`accent`、`circ`、`circ2`、`mark`、`claim`）、填充角色（`fill1`、`fill2`、`fillkey`，仅对可填充形状或已有填充的对象显示），或输入显式 Asymptote 画笔表达式。修改通过单次可撤销的 `WorkspaceEdit` 回写源码，保留注释、空白、换行符、显式颜色与已固定的旧主题；原生 Asymptote 形状保持只读。

实时几何约束检验会求值全部 6 类 `ldgeo.asy` 断言（`check_perp`、`check_parallel`、`check_collinear`、`check_on_circle`、`check_cyclic`、`check_equal_dist`），在图下方可展开的检验详情及 VS Code“问题”面板中展示残差、公差、触发条件、修复提示与可点击的源码行跳转，并明确标注其为**浮点数值检验，而非严格数学定理证明**。静态求值与自由点连续拖拽均会检测硬退化与近退化边界（零长度线段/圆半径、重合点、平行/近平行线、相切/小判别式、三点共线/近共线导致外心/垂心/旁心不稳定、同心/近同心圆根轴及双分支交点切换），不会自动修改构造，并在拖拽退化时半透明保留上一有效图形并显式标注失效。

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
TSQX_THEME=okabe-ito TSQX_THEME_SCRIPT=/path/to/tsqx-guide/book/scripts/tsqx_theme.py \
npm run smoke:compile -- /path/to/tsqx-guide/book/examples/figures/fig1.tsqx
```

发布流程见 [docs/RELEASE.md](./docs/RELEASE.md)。纯 TypeScript 可复用核心与浏览器构建入口（`tsqx-compiler/core`、`tsqx-compiler/core/browser`、`npm run bench:core`）说明见 [docs/CORE_ARCHITECTURE.md](./docs/CORE_ARCHITECTURE.md)。动态参数、轨迹叠加原型与定理证明可行性研究见 [docs/DYNAMIC_LOCUS_PROVER_STUDY.md](./docs/DYNAMIC_LOCUS_PROVER_STUDY.md)。

## 工作原理

1. 上游 `tsqx -p < input.tsqx > output.asy`（或内置 TypeScript 转译器）— 生成原始 Asymptote 源码
2. 启用主题且存在 `book/scripts/tsqx_theme.py` 时，通过 `tsqx_theme.py --from-asy --theme <theme>` 后处理并内联 `ldgeo.asy`（`none` 主题跳过该脚本）
3. `asy output.asy` — 编译为 PDF（已由脚本内联主题时跳过 `-autoimport ldgeo`）
4. PDF 被转换成缓存 SVG，供持久 Webview 预览；正式 PDF 仍可单独打开

## 活动栏

从活动栏打开 **TSQX**。四个面板可以分别展开或收起。

| 面板 | 内容 |
| --- | --- |
| **Build（编译）** | 从模板新建图形，编译当前文件或整个工作区 |
| **Preview & Export（预览与导出）** | 打开实时预览、PDF 或 ASY，导出 SVG 或 PNG |
| **Snippets（代码片段）** | 浏览起始图形、点与交点、三角形的中心与圆、绘图样式 |
| **Tools & Settings（工具与设置）** | 切换自动编译、清理产物、看编译日志、诊断工具链、运行初次配置、设置文件语言 |

编辑 TSQX 文件时，可以输入 `tsqx-` 查看补全，也可以运行 **TSQX: Insert Snippet** 按名称、前缀或说明搜索。在侧栏点选片段也能直接插入。按 **Tab** 在占位符之间跳转。例如，`tsqx-incircle` 绘制三角形的内切圆，`tsqx-path-intersections` 定义两条路径的两个交点。

## DeepSeek Harness

从 [GitHub Releases](https://github.com/YZDame/tsqx-compiler/releases/download/dsh-v0.3.0/dsh-tsqx-compiler-0.3.0.tgz) 获取 `dsh-tsqx-compiler-0.3.0.tgz`。在 DeepSeek Harness 的 **Add plugin** 中粘贴安装包 URL，也可以下载后运行 `dsh plugin --profile web add ./dsh-tsqx-compiler-0.3.0.tgz`。插件提供 `tsqx_snippets` 工具，可查询与 VS Code 共用的片段和模板，还能通过会话的终端工具把图形编译成 ASY 和 PDF。依赖见 [DSH 插件说明](plugins/dsh-tsqx-compiler/README.md)。

在 Web 右侧栏打开 **TSQX 画布**，可拖动自由点和标签、编辑源码、撤销重做并导出预览 SVG 或 PNG。TeX 精排通过对话草稿请求，在检查后使用会话终端执行。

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
