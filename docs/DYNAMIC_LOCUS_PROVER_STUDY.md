# TSQX 动态参数、轨迹与定理证明可行性研究（LEY-17）

> 状态：调研与小规模原型完成（实验性核心模块：`src/core/locus.ts`）。本文档明确区分**渲染层**、**数值检验层**与**严格形式证明层**，不承诺在当前仓库内自研完整定理证明内核。

## 1. 研究目标与三层边界

在 `LEY-20`（纯 TypeScript 核心）、`LEY-13`–`LEY-16`（标签拖拽、自由点拖拽、属性检查器、数值约束与退化检测）落地后，本文档评估两类远期方向：

1. **动态参数与轨迹（Dynamic Parameters & Loci）**：参考 **Eukleides** 的参数化点与轨迹思路，评估在保留上游 [`vEnhance/tsqx`](https://github.com/vEnhance/tsqx) `v2.0.0` 语法与正式 Asymptote + LaTeX PDF 流程前提下，为 VS Code 预览和 TSQX Book 互动例题提供可复用动态轨迹采样的成本与收益。
2. **严格自动几何证明（Automated Geometric Theorem Proving）**：参考 **GCLC** 的面积法（Area Method）、吴方法（Wu's Method）和 Gröbner 基方法，分析从 TSQX `DependencyGraph` 与 `check_*` 断言映射到符号命题的可行性、求解器选型与开源许可证边界。

### 严格分离的三层模型

| 层级 | 模块 / 工具 | 输出物 | 数学地位 |
| --- | --- | --- | --- |
| 1. 图形渲染 | `src/core/nativeEngine.ts`（即时 SVG）与 Asymptote + LaTeX（正式 PDF） | SVG / PDF 图形 | 视觉呈现，允许像素/贝塞尔近似 |
| 2. 数值检验 | `src/core/constraints.ts`（`check_*` 与退化检测）、`sampleParameterLocus` 采样统计 | 残差、公差、通过/失败标志、近退化警告 | **仅浮点数值检验**，单图或有限采样成立**不是**定理证明 |
| 3. 严格形式证明 | 本文调研的面积法 / 吴方法 / Gröbner 基求解器（当前仅提供蓝图提取原型 `extractSymbolicProofBlueprint`） | 带非退化条件（NDG）的符号化证明脚本或多项式零点判定 | 严格数学证明（当前仓库**未执行**求解器） |

## 2. Eukleides 动态参数与轨迹调研

Eukleides 以声明式脚本描述欧几里得构造，其动态性来自少量自由参数（如圆上动点角度或线段比例 `t`）驱动整个构造重算。与 TSQX v2 对照：

- **零语法分叉（保留 `vEnhance/tsqx` `v2.0.0`）**：
  - `P = dir θ` 天然表达单位圆上的动点参数（可由滑块控制角度 `θ`）。
  - `P = (x, y)` 天然表达平面上自由点或沿线段参数 `t ∈ [0, 1]` 移动的动点。
  - `sampleParameterLocus` 直接复用 `createEditPatch` + `evaluateTsqxNative`，无需发明专有动态关键字，也完全不影响正式 `.pdf` 的 Asymptote + LaTeX 编译流程。
- **轨迹采样与断口切分**：
  - 在每一采样帧执行 `evaluateTsqxNative` 并通过 `detectIntersectionBranchSwitches` 检测双候选交点（`IP`/`OP`/`other`/`otherPt`/`tangentPtR`）分支切换。
  - 当遇到退化帧、点缺失、分支切换或相邻点跳变超过 `maxJumpDistance` 时，自动断开为独立 `LocusPolyline`，避免出现跨越渐近线或分支割线的虚假连线。
- **动画与交互适用范围**：
  - 教学场景中适合：圆上动点轨迹（垂足/Simson 线、垂心轨迹、中点轨迹）、角平分线与圆交点包络观察、拖拽滑块触发即时 SVG 局部重算。
  - 动画不适合写入正式 PDF；轨迹叠加层仅通过 `renderLocusSvgOverlay` 生成 `<g data-tsqx-kind="locus-overlay">` 供 VS Code 即时预览或 TSQX Book Web Playground 使用。

## 3. GCLC 自动证明方法与构造图映射分析

参考 [GCLC](https://poincare.matf.bg.ac.rs/~predrag.janicic/gclc/) 将构造步骤转化为可证命题的做法，`src/core/locus.ts` 中的 `extractSymbolicProofBlueprint` 原型演示了如何将 `ParsedTsqxDocument` + `DependencyGraph` + `check_*` 映射为结构化证明蓝图：

| TSQX 构造 / 断言 | 面积法（Area Method） | 吴方法 / Gröbner 基 | 说明 |
| --- | --- | --- | --- |
| 自由点 `P = (x, y)` | 适用 | 适用 | 引入两个自由坐标变量 |
| 圆上动点 `P = dir θ` | 不直接适用 | 适用 | 转化为代数约束 $x^2 + y^2 - 1 = 0$ |
| 线性/有理构造（`midpoint`、`interp`、`centroid`、`orthocenter`、`circumcenter`、`foot`、`extension`、`projection`、`reflect`、`perpPt`、`paraPt`、`rotate`、`shift`、`scale`） | 适用 | 适用 | 可消除为有理式或线性方程组 |
| 二次/选支构造（`incenter`、`excenter`、`bisectorPt`、`extBisectorPt`、`IP`、`OP`、`other`、`otherPt`、`tangentPt`、`tangentPtR`） | 不直接适用 | 条件适用 | 涉及开方/分支选择，需补充辅助圆或方向符号假设 |
| `check_perp`、`check_parallel`、`check_collinear`、`check_on_circle`、`check_cyclic`、`check_equal_dist` | 适用 | 适用 | 已映射到明确的多项式目标表达式与非退化条件（NDG） |

### 求解器方案对比与开源许可证审查

`tsqx-compiler` 采用 **MIT 许可证**。在引入任何外部代码前，必须严格核查许可证传染性：

| 方案 / 项目 | 方法 | 许可证（核实口径） | 浏览器/WASM 可行性 | 结论与接入策略 |
| --- | --- | --- | --- | --- |
| **GCLC / OpenGeoProver** | 面积法、吴方法、Gröbner 基 | GPL-3.0 | 需 C++/Java 编译或后端服务 | **禁止直接 vendoring 进 MIT 核心**；未来仅可作为可选外部 CLI 导出目标（生成 `.gcl`） |
| **Eukleides** | 声明式绘图与交互轨迹 | GPL-3.0 | 独立 C 桌面程序 | 仅借鉴设计观念，不复用源码 |
| **GeoGebra / Giac** | 符号计算与 Gröbner 基 | GPL-3.0 | WASM 体积大（数 MB–数十 MB） | 不适合默认打包进轻量 VS Code 扩展或静态电子书 |
| **Singular** | 高性能 Gröbner 基引擎 | GPL-2.0 / GPL-3.0 | 后端/独立进程 | 仅适合服务端可选调用 |
| **SymPy / Algebrite** | 通用 CAS（多项式 Gröbner 基） | BSD-3-Clause / MIT | Algebrite 为纯 JS，但缺乏完备几何面积法与 NDG 自动推导 | 若后续有需求，可做轻量化外部实验，但自研吴方法/面积法维护成本极高 |
| **自研完整证明内核** | 面积法 + Ritt-Wu + Buchberger/F4 | MIT（自研） | 纯 TS | 工程复杂度与正确性验证成本远超当前项目优先级，**No-Go** |

> 许可证准则：严禁将 GPL 源码复制或静态链接入 `tsqx-compiler`（MIT）仓库。若将来需要严格自动证明，只采用**单向导出中间表示（如 `.gcl` / JSON 代数系统）+ 用户自行安装外部求解器**的松耦合适配器模式。

## 4. 可复现高中竞赛小规模原型

原型实现位于 [src/core/locus.ts](file:///home/antigravity/YZDame/tsqx-compiler/src/core/locus.ts)，回归测试位于 [src/unit/locusStudy.test.ts](file:///home/antigravity/YZDame/tsqx-compiler/src/unit/locusStudy.test.ts)（通过 `npm run test:unit` 一键复现，全部样例均保持标准 TSQX v2 语法并可由 `transpileTsqx` 正常输出 `.asy`）：

1. **`moving-point-midpoint-locus`（圆上动点中点轨迹）**
   - 固定 $A = \text{dir } 0$，动点 $P = \text{dir } \theta$（$\theta \in [0^\circ, 360^\circ]$），跟踪中点 $M = \text{midpoint } A\text{--}P$。
   - 结果：37 帧全部有效且闭合为单条轨迹，$M$ 到 $(0.5, 0)$ 的距离恒等于 $0.5$（误差 `< 1e-9`）。
2. **`orthocenter-circumcircle-locus`（外接圆上动点的垂心轨迹）**
   - 固定 $B = \text{dir } 210, C = \text{dir } 330$，动点 $A = \text{dir } \theta$，跟踪垂心 $H = \text{orthocenter } A\, B\, C$ 并附 `!check_perp(A, H, B, C, "AH perp BC")`。
   - 结果：安全弧段上 $H$ 到 $B + C$ 的距离恒为 $1$（误差 `< 1e-9`）且 `check_perp` 全帧通过；跨越 $A = B$ / $A = C$ 的全圆扫描会显式计入 `degenerateFrames > 0` 并自动断开为多条有限折线。
3. **`simson-pedal-foot-locus`（西姆松线与垂足轨迹）**
   - 固定单位圆内接 $\triangle ABC$，动点 $P = \text{dir } \theta$，跟踪三垂足 $D, E, F$ 并附 `!check_collinear(D, E, F, "Simson line")`。
   - 结果：全扫描区间 `check_collinear` 全帧通过，`renderLocusSvgOverlay` 生成可直接叠加在即时 SVG 视口上的 `<g data-tsqx-kind="locus-overlay">` 图层。

## 5. 支持矩阵与技术风险

| 能力 | 当前状态 | 适用端 | 主要风险与缓解 |
| --- | --- | --- | --- |
| 参数化扫描 `dir-angle` / `coords-segment` | 原型可用（`src/core/locus.ts`） | Node / 浏览器 / VS Code / Book | 高步数主线程阻塞：Web 端应置于 Web Worker，限制最大帧数 |
| 断口切分（退化 / 分支切换 / 大跳变） | 原型可用 | 同上 | 快速越过奇点可能漏检单点退化：结合 `LEY-16` 警告与较小步长 |
| SVG 轨迹叠加层 `renderLocusSvgOverlay` | 原型可用 | 即时 SVG 预览 | 不自动进入正式 Asymptote PDF：正式图仍需显式静态几何或 Asymptote 导出 |
| 证明蓝图提取 `extractSymbolicProofBlueprint` | 原型可用（不执行证明） | AI / 教师 / 未来适配器 | `dir` 与二次选支无法直接进纯面积法；缺失 NDG 易产生伪命题 |
| 严格自动定理证明器 | 未实现（暂缓） | 未来可选外部适配器 | GPL 许可证传染风险、CAS/WASM 体积膨胀、自研 Ritt-Wu/F4 成本过高 |

## 6. Go / No-Go 明确结论与分阶段建议

- **GO（优先推进）**：基于 `src/core/locus.ts` 为 **VS Code 预览** 与 **TSQX Book 互动例题** 提供轻量可复用的参数滑块与轨迹叠加层（保留零语法分叉与正式 PDF 工作流）。
- **DEFER / CONDITIONAL（延后评估）**：待共享核心、交互画布和诊断模型稳定后，如教学确有强需求，再评估单向导出 `.gcl` / 代数方程组至用户自装外部证明器（保持仓库 MIT 纯净）。
- **NO-GO（明确不做）**：不在 `tsqx-compiler` 中构建独立桌面动态几何软件（DGS），不自研完整 Gröbner/吴方法证明内核，也不向 MIT 仓库直接合入 GPL 证明器代码。
