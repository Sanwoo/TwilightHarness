# ADR-0040: Shiki 按需分块预算与终端 ANSI 外部输出安全边界

- 状态：已接受
- 日期：2026-12-31
- 影响范围：`apps/renderer` 的 Markdown 代码高亮与资源输出（`src/workbench/markdown/`、`src/workbench/resources/`）、`scripts/check-bundle-budget.mjs` 与 `scripts/bundle-budget.json`、相关文档与测试

## 背景

Renderer 的代码高亮一度依赖静态打包的高亮器，会把大量语法与运行时带入应用入口图和主分块。改为按语言动态加载 Shiki 后，语法块与 Shiki 核心只在可见代码块需要时请求；这些分块若继续计入 1010 KiB 的应用总预算，会使应用自身增长与可选高亮体积相互挤压，无法分别治理。同时，单纯把“Shiki 动态入口可达的所有文件”排除出应用预算，会掩盖两条风险：应用入口重新静态引用 Shiki 运行时（使按需加载退化为首屏加载），以及把与应用共享的 chunk 或任意非 Shiki 动态导入误排除为“可豁免”。

终端输出与文件补丁属于不可信外部内容。进程输出含 ESC/C1 控制序列，若解析不完整，残余控制字符或 OSC 超链接可能进入界面；直接解析超大输入还可能带来无界扫描。ANSI 解析与代码展示需要明确的展示层安全边界，而不是依赖上游输出已经被清理。

## 决策

- **Shiki JS 引擎按需分块单列预算，不改变应用预算。** `scripts/bundle-budget.json` 保留 `totalGzipKb: 1010`、`largestChunkGzipKb: 140`、`markdownVendorGzipKb: 50`，另设独立上限 `shikiOnDemandGzipKb: 340`（当前实测约 331 KiB）。`check-bundle-budget` 将仅由 `src/workbench/markdown/shiki-runtime.ts` 动态入口及其 Shiki 包内语言动态导入可达、且不在应用入口图中的 JS/CSS 计入 `shikiOnDemand` 并单独校验上限；Shiki 预算是完整文件预算，必须随依赖或语法数量增长显式评估与调整，不得靠放宽应用预算解决。
- **Shiki-only 收集有明确边界。** 只有 `shiki-runtime.ts` 和真实 `node_modules` 内 Shiki 包路径（`node_modules/shiki/` 或 pnpm `node_modules/.pnpm/shiki@.../node_modules/shiki/`）的动态导入沿 Shiki 图递归；普通应用路径或 scoped 模块名即使包含 `shiki` 段也不得豁免。其静态 imports 可达文件属于 Shiki-only。应用图从所有 `isEntry` 入口出发，沿静态 `imports` 与所有非 Shiki `dynamicImports`（含 `settings-page`、`builtin-plugin-client` 等应用动态入口）遍历；与 Shiki 图共享的 chunk 仍计入应用总预算，其余动态入口（非 Shiki 路径）默认归入应用预算。只有既属于 Shiki 图又不属于应用图的文件才从应用预算排除。
- **静态可达 Shiki 直接失败。** 只要任一应用入口沿静态 `imports` 可达 `shiki-runtime.ts` 的输出文件，或任一应用动态入口（非 `isEntry` 的应用 chunk）沿静态 `imports` 可达该运行时，或该运行时不再是 `isDynamicEntry`，或 manifest 中找不到唯一的 `shiki-runtime.ts` entry（缺失/重命名），`measureBundle` 即抛出错误，阻止按需高亮退化为入口静态依赖。该保护不依赖预算数字，属于构建门禁的结构性不变量。`measureBundle` 同时校验 manifest 每个 `imports`/`dynamicImports` 指向的 key 存在且计量的 JS/CSS 资产文件真实存在，缺失时明确报错而非静默跳边，避免少边漏计掩盖体积或图关系错误；入口可达插件壳不静态引入代码高亮模块，声明式插件设置编辑模块保持按需加载，入口 chunk 继续受 `largestChunkGzipKb` 约束。
- **ANSI 解析采用有界清理边界。** `parseAnsi` 仅保留安全 SGR 样式（颜色、粗体、暗色、斜体、下划线），继续剥离 OSC（含 OSC 8 超链接）、非 SGR CSI、其他 ESC 序列与 C0/DEL/C1 控制字符，仅保留换行与制表符；ESC 中间序列按 `0x20–0x2f` 中间字节 + `0x30–0x7e` 终字节完整吞掉（如 `ESC ( B`、`ESC # 8`），未终止的合法 ESC/CSI/OSC 序列丢弃至输入末尾；C1 CSI/OSC 与其他 C1 控制字符同样剥离。非法/畸形的 ESC/CSI 序列（扫描中遇到不属于当前序列语法体的字符，例如 `ESC` 或 `ESC [` 后直接换行、非法中间字节或非参数/终字节字符）只丢弃已识别的序列前缀本身，保留并继续解析该字符及其后的正常文本，不吞掉后续内容。DCS/APC/PM/SOS 字符串序列（`ESC P`/`ESC _`/`ESC ^`/`ESC X` 与 C1 `0x90`/`0x98`/`0x9e`/`0x9f`）连同 payload 一起吞掉直到 ST（OSC 还接受 BEL）；危险 bidi 控制字符（`U+061C`、`U+200E`、`U+200F`、`U+202A–U+202E`、`U+2066–U+2069`）直接丢弃。直接调用 `parseAnsi` 的输入上限为 `ansiInputLimit`（131072 字符），但截断点落在完整控制序列与 UTF-16 surrogate 边界上且扫描不超过上限；进程输出尾部由 `truncateAnsiTail` 从安全边界切片，不会从 OSC/CSI payload 或 surrogate 中间开始。相邻同样式 segment 会合并，样式段数上限为 `ansiSegmentLimit`（1024），超限样式变化折叠进末尾一个纯文本段（最多 1025 段），避免流式输出产生无界 span 树；SGR 参数最多处理 256 个，`AnsiText` 只渲染 React span，不注入 HTML、链接或脚本。终端输出组件（进程输出、日程命令输出、Job 输出、PTC 日志）经有界清理与 `AnsiText` 渲染，非终端的命令配置文本不参与 ANSI 解释。
- **跨轮终端输出与 Job 分页保持控制边界。** 进程输出按 chunk/轮次增量调用有界 `pushAnsiStream` 状态机，状态随视图保存并跨轮延续：合法的 CSI/OSC/DCS 等序列在 chunk 边界被切开时继续识别，未闭合控制字符串的后续 payload 在后续轮次仍被吞掉，直到终止符或重置；只有完整的安全 SGR/文本进入尾部累计，随后再经 `truncateAnsiTail` 按安全边界裁剪，因此旧轮 payload 被截断也不会在下一轮变成普通文本；单条 CSI 参数字符串缓存上限 4096 字符，超过即整段丢弃直至终字节。主进程 `ProcessOutput` 环形裁剪按与 `pushAnsiStream` 一致的状态机为每个 chunk 记录起始状态：丢弃前部块时若首个保留块处于未闭合 ESC/中间态/CSI/OSC/DCS/APC/PM/SOS 等控制序列内，继续吞掉 payload 直到终止符/终字节并丢弃整段隐藏块；凡丢块裁剪后仍有保留内容，首个保留块都从安全文本边界开始并前置 C1 ST + SGR 重置标记（隐藏状态在首字符即回到文本的 index 0 情况同样生成，不再产生空标记），块长接近 8192 字符上限时在安全文本边界裁剪保留内容的前缀以容纳完整重置标记，不因长度上限退化为仅 C1 ST 而泄漏旧样式；裁剪在标记改写后继续校验字节上限（≤131072）与块字符上限（≤8192），避免标记把保留量推过 schema 或内存边界；renderer 在 chunk 序号/游标不连续或检索丢块时重置流状态并插入安全 SGR 重置，收到重置标记时同样退出未闭合状态并清除累计样式，因此主进程丢块既不会让截断后的 payload 变成普通文本，也不会因丢失终止符让状态机卡住吞掉后续可见输出。supervisor/worker 的本地待发输出队列同样按该状态机记录每个块的起始状态：溢出丢弃最旧块时继续丢弃隐藏续块或把首个保留块裁剪到安全文本边界，并在首个保留内容前发出带 `truncated` 标记的 C1 ST + SGR 重置块（正常无丢块路径零额外标记）；即使丢块与隐藏续块全部丢弃后队列为空，`pendingReset` 仍通过 `hasOutput`/`shift` 在 flush 与进程结束收尾时只发出一次重置与 `truncated` 标记，不阻塞也不无限循环，且该空队列标记之后仍未终止的控制串续块继续被隐藏直到安全文本边界；标记与文本块长度均不超过 8192 schema 上限，且前景进程、后台 Job 与日程命令共享的回调路径都会收到该重置边界，不会把丢失 opener/终止符后的 payload 当普通文本或卡住吞后续输出。Job 输出分页与保留尾裁剪在主进程按 UTF-8 码点与完整 ANSI 控制序列边界对齐（`readJobAt`/`trimJob`）：`safeOutputStart` 以单次线性扫描找安全边界，ESC/C1 密集的对抗输入不会退化为 O(n²)；C1 ST 只匹配合法 UTF-8 序列 `0xC2 0x9C`，不会把中文等多字节 UTF-8 中的 `0x9C` 续字节误判为 ST；页起点/终点不落在 ESC/CSI/OSC payload 或多字节 UTF-8 中间，过大的控制序列在页首整段跳过而不是泄露 payload 或卡住进度（极小 limit 下至少包含一个完整 UTF-8 码点以保证推进）；`from`/`next` 返回实际调整后的字节偏移，消费者的 `next` 游标与 `lossy` 语义保持一致。Job 记录在裁剪丢弃未终止控制序列开头后保存最小扫描状态（CSI/ESC/中间态/OSC/DCS/APC/PM/SOS），后续 `append` 的续字节继续吞到对应终止符或终字节（OSC 接受 BEL/ST，其他字符串只接受 ST，`ESC` 与 `\` 可跨 append 拆分，ESC 状态被拆开后继续识别 `[`/`]`/`P`/`X`/`^`/`_` 开序符），不会在裁剪后把原 payload 续段当成普通文本返回。
- **Trace 与 CodeBlock 为纯展示原语。** `@workspace/ui` 的 `Trace*`/`CodeBlock*` 统一 `data-slot`、状态枚举与折叠语义，供计划评审、操作审批与其他执行过程复用；业务按钮、表单与策略选择保留在 Trace 外，复制只取原始代码/补丁文本，行号与 diff 标记仅作视觉装饰。`CodeBlockContent` 默认 `tabIndex=0` 且保留调用方 aria；基础样式置于 `@layer components`，允许调用方 Tailwind utilities 与全局样式覆盖，行号最小 3ch 并随位数自适应。`DiffCodeBlock` 按统一 diff 上下文（`diff --git` 重置、`@@` hunk 行数计数）区分文件头与 hunk 内 `++`/`--` 开头的内容行；超过 1000 行或 64 KiB 的 Diff 回退为单文本节点预览并提示截断，复制仍保留完整补丁。

## 替代方案

- 把 Shiki 分块继续计入 1010 KiB 应用预算：可选语言体积会挤压应用代码，且任一新增语法都要求放宽应用总预算，失去预算约束意义。
- 仅按“Shiki 动态入口可达”排除且不设独立上限、不做静态可达检查：动态导入若被误改为静态导入，Shiki 会静默进入首屏而预算仍显示通过；共享 chunk 或无关动态入口也可能被误排除。
- 用白名单字符串或目录前缀排除 Shiki 文件：容易把与应用共享的 chunk 一并豁免，也无法发现静态引用退化；按 manifest 图关系与 `isDynamicEntry` 校验更贴近真实产物。
- 只做（不安全的）strip 或直接渲染带样式的 HTML：残余 ESC/C1 序列或 OSC 8 链接可能漏出，直接注入 HTML 违反 renderer 安全边界；逐字符有界解析 + React span 渲染更简单且可测试。

## 后果

- 正向：应用总预算与按需 Shiki 体积分别治理，Shiki 体积增长有独立上限；静态引用退化会直接失败；应用图真实体积不被动态豁免掩盖。
- 成本与风险：每新增/升级 Shiki 语法需关注 `shikiOnDemandGzipKb` 上限并在报告里说明测量环境与原因；ANSI 解析会截断超过 131072 字符的直接输入，超长 SGR 参数仅处理前 256 个，超长内容应以输出尾部/分页展示；超过 1000 行或 64 KiB 的 Diff 仅展示开头预览，用户需复制完整补丁或打开源文件查看其余内容。
- 不变量：`totalGzipKb`、`largestChunkGzipKb`、`markdownVendorGzipKb` 不因 Shiki 放宽；Shiki-only 必须保持动态入口且应用入口静态图不可达；与 app 共享 chunk 始终计入 app；manifest 引用与计量资产不得静默缺失；`parseAnsi` 输出不含 `0x1b`、`0x80–0x9f`、字符串控制 payload 与 bidi 控制字符且绝不产生链接/HTML 节点，畸形序列仅跳过前缀而不吞后续文本；跨轮进程输出与 Job 分页页边界不泄漏控制 payload，UTF-8 续字节不被当作 C1 终止符，Job/进程输出或 worker 队列裁剪丢块也不把未终止控制串续字节或旧状态泄漏为普通文本，无丢块不插入标记且标记与保留块不超过 schema 上限，Job 线性扫描在 ESC/C2 密集输入下不退化；`DiffCodeBlock`/`HighlightedCodeBlock` 复制文本与可见行号/diff 标记解耦；大 Diff 的 DOM 节点数与 ANSI span 数均有上界。
- 清理条件：若未来移除 Shiki 或改为其他高亮引擎，应删除 `shikiOnDemandGzipKb`、Shiki-only 收集逻辑与相关单测并更新本 ADR；若 ANSI 改为上游统一清洗或 renderer 不再展示终端原始输出，可评估移除 `ansi-parse.ts` 的有界解析与对应安全测试。应用预算放宽不属于本次清理/调整路径。

## 验证

- `scripts/test/check-supply-chain.test.mjs` 覆盖 Shiki 分块独立统计、共享 chunk 与非 Shiki 动态入口仍计入 app、Shiki 超过独立上限失败、应用入口及非 `isEntry` 动态应用入口静态可达 Shiki 失败、Shiki manifest entry 缺失失败、非 dynamic entry 失败、仅真实 `node_modules` Shiki 包路径被豁免，以及 manifest imports/dynamicImports 缺 key、JS/CSS 资产文件缺失时明确失败。
- `apps/renderer/test/browser/code-block.test.tsx` 覆盖 ANSI SGR/OSC 8/非 SGR CSI/C0/C1/`ESC ( B`/`ESC # 8`/DCS/APC/PM/SOS/bidi/未终止序列/畸形 ESC 与 C1 序列保留后续文本/输入长度与 SGR 参数上限、ANSI 安全首尾截断（序列与 surrogate 边界）、增量流式扫描跨 chunk 拆分与跨轮未闭合控制字符串、相邻样式合并与段数上限、日程/Job/PTC 终端输出清理、DiffCodeBlock 统一 diff 上下文/多文件与无 `diff --git` 简单 diff/复制文本/行号/空行/diff 标记、大 Diff 预览与完整复制、代码块焦点与样式覆盖/行号自适应、CodeBlock/Trace 原语展开；`process-output.test.tsx` 覆盖隐藏轮次不发布迟到响应、丢块/序号间隙后 OSC 与 CSI 状态重置、主进程重置标记退出未闭合控制字符串，以及序号间隙与 worker 重置标记后的累计样式重置；`resource-workspace.test.tsx` 覆盖空 workspace 文件在各格式下统一占位且不显示行号；`apps/desktop/test/job-output-paging.test.ts` 覆盖 Job 分页 UTF-8/ANSI 边界重拼、任意偏移落入序列时安全跳过、中文 UTF-8 中 `0x9C` 续字节不被 OSC/DCS 当作 ST、超大控制字符串跳过与进度、保留尾裁剪不截入控制字符串、超长未终止 OSC/CSI/DCS 跨裁剪与 `append` 状态延续、APC/PM/SOS 隐藏、ESC 拆开后的开序符状态转移，以及 ESC/C2 密集输入下分页与裁剪的线性扫描预算；`apps/desktop/test/process-output-ring.test.ts` 覆盖主进程输出环形裁剪跨 OSC/CSI 隐藏 payload、重置标记与丢块序号间隙、无丢块不插标记、首保留块 ESC/中间态/CSI 标记、隐藏状态首字符即回文本的 index 0 标记、普通文本丢块后的首保留块标记、跨块拆分 ST、近 8192 字符上限按安全文本边界裁剪并始终保留 SGR 重置标记、标记与保留块 schema/字节上限；`apps/desktop/test/process-worker-queue.test.ts` 覆盖 worker 本地输出队列溢出丢块后的 OSC/DCS/APC/PM/SOS/CSI 隐藏与重置、可见前缀与未终止 OSC/DCS 加超量 payload 全部丢弃且队列为空后只发一次重置与 truncated 标记、丢弃终止符后的状态重置、空队列重置标记后的隐藏续块继续抑制、跨块拆分 ST、无丢块不插标记与事件文本 schema 上限。
- `apps/renderer/test/browser/shiki-runtime.test.tsx` 覆盖真实 Shiki 懒加载、共享引擎单例、并发语言请求、语法缓存、失败后缓存清理，以及 reset 与在途模块 import/core 创建/grammar 加载的 generation 竞态。
- `scripts/test/check-supply-chain.test.mjs` 另外覆盖 `shiki-runtime.ts` 缺失或重命名直接失败、非 `isEntry` 应用动态入口静态引用 Shiki 失败、仅真实 `node_modules` Shiki 包路径被 Shiki 图豁免。
- `apps/renderer/test/browser/conversation-timeline.test.tsx` 覆盖折叠且非 active 历史轮次不读取 `getSubagents`、展开后加载并在再次展开时刷新；`apps/renderer/test/browser/execution-trace.test.tsx` 覆盖计划评审与操作审批 Trace 状态/展开/折叠与审批策略交互。
- `pnpm build`、`pnpm check:bundle-budget`、`pnpm test:scripts`、`pnpm lint`、`pnpm typecheck` 以及文档门禁 `pnpm check:docs`。
- 文档引用：[测试策略与性能预算](../architecture/testing.md)、[工作台模块](../modules/workbench.md)。
