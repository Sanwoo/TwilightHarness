# ADR-0007: Renderer 状态、运行环境资源与全局通知

- 状态：已接受；合并自原 ADR-0007、ADR-0044、ADR-0048。其中原 ADR-0044 取代原 ADR-0022（现 [ADR-0019](0019-settings-and-ui-simplification.md)）中“执行与运行”常驻运行环境页与进程沙箱合并展示部分；原 ADR-0048 将原 ADR-0044 与 ADR-0040（现 [ADR-0004](0004-storage-journal-and-recovery.md)）中的全局横幅修订为 Sonner 持久 Toast。
- 合并来源：ADR-0007、ADR-0044、ADR-0048
- 日期：2026-12-30
- 影响范围：`apps/renderer/src/app/`、`apps/renderer/src/workbench/`、`apps/renderer/src/settings/`、`apps/renderer/src/automation/`、`apps/renderer/src/plugins/`、`apps/desktop/src/platform/primary-runtime/{runtime-resolver,payload}.ts`、`apps/renderer/src/workbench/resources/runtime-resources.tsx`、Renderer/Desktop 测试、模块文档与运行手册

## 背景

Electron 本地 IPC 无网络语义，但通知、窗口重建与迟到响应可能让组件状态陈旧或互相覆盖；组件直接访问 `window.harness` 会分散入口与错误处理。

“执行与运行”中的常驻“运行环境”页同时展示应用 Runtime、内置运行环境与进程沙箱，并把三种独立状态混在一个“修复”入口下：用户看到页面就以为必须手动维护运行环境，应用 Runtime 或沙箱不可用时也会被误解为内置运行环境资源故障。内置运行环境在首次使用 `RuntimeResolver.resolve()` 时已有自动离线准备语义，健康时无需用户进入设置页确认；真正需要用户处理的只有内置运行环境资源失败。同时，`RuntimeResolver.status()` 首次调用会进入 `inspectRuntimeState`，读取清单并完整哈希 payload 的全部字节（当前开发 payload 约 491 MiB、7600+ 文件），启动时无条件调用完整 `status()` 会在每次启动重复全量哈希与 I/O，带来可感知卡顿；但自检又需要发现缺失、清单校验失败与不兼容等真实失败。

工作区顶部此前并存多套全局横幅（`.workspace-alert`）：Profile 读取失败、本机存储恢复、内置运行环境自检、退出前待处理输入、工作台首页错误与资源布局失败，以及插件操作进行中状态。它们占据工作区顶部布局、样式各自为政，并与应用已有 Sonner toast 重复；同时这些通知多数需要用户显式处理，不能按瞬时成功/信息提示自动消失。表单字段校验、读取/加载失败、草稿冲突、安全上下文与加载/状态骨架属于上下文内联反馈，不应被全局化；用户主动操作的瞬时成功/失败结果可经统一 toast 反馈并保留对话框与输入。

## 决策

### Renderer 状态归属与查询

- main 已提交状态只进入 TanStack Query 缓存；key 包含 domain + scopeId + generation；只由提交通知与显式失效刷新，禁止 focus/reconnect/network 启发式。
- 纯 UI 状态用 Zustand slice 或组件 state；复杂交互使用显式 controller/reducer。
- 所有桌面桥访问集中在 `apps/renderer/src/app/clients/desktop-bridge.ts`（按领域拆分的客户端均经它访问 `window.harness`）；组件与 feature hook 不直接引用 `window.harness`。
- preload 完成 DTO 校验；Renderer 客户端不重复 schema 校验，只负责领域封装与错误归整。
- 读取后核对同时代 epoch/sequence；Profile 清空或切换时清理缓存。
- 不引入远程状态服务器；不为本地 IPC 添加轮询或焦点刷新。

### 移除设置页运行环境入口与页面

- `ExecutionRuntimeSettings` 的 `runtime` 视图与列表行删除，“执行与运行”只保留执行设置、Node 程序调用与本机触发接口。
- `SettingsPage` 不再为 execution 分类订阅应用 Runtime 的 `getStatus`/`onStatus`；`RuntimeResourcesPanel` 与 `RuntimePhaseValue` 及其设置页诊断展示移除。
- 应用 Runtime 与进程沙箱状态不再并入内置运行环境修复入口；原 IPC/桥能力不删除。当前进程沙箱实现为 [ADR-0043](0043-sandbox-runtime-full-migration.md) 的 `sandbox-runtime`，其不可用/初始化失败由受限执行路径 fail-closed 返回受控错误，不合并到内置运行环境“修复”toast。

### 内置运行环境启动自检与按需修复

- **启动自检异步、非阻塞且全局提示。** `AppLayout` 挂载 `RuntimeResourcesToast`，首屏渲染后在 effect 中通过既有 `RuntimeResourcesBridge` 异步读取 `getRuntimeResources()` 并订阅 `onRuntimeResourcesChanged`；窗口创建与首屏不等待自检。
- 启动自检不显示检测/加载 toast 或成功 toast，静默结果（`ready` 含应用 Runtime 已就绪、`unprepared`、`unsupported`、`cancelled` 与状态读取失败）不创建任何 toast；`failed`/`preparing` 由 `runtime-resources` 按统一状态与呈现规则显示持久 toast：`failed` 以全局非阻塞持久 `role="alert"` error toast 显示可理解原因，`preparing` 以非错误 `role="status"` 展示当前进度与“取消准备”。
- `getRuntimeResources()` 初始读取、`prepareRuntimeResources()`、`cancelRuntimeResources()` 与 `onRuntimeResourcesChanged` 推送共享状态代际：任何被采纳的推送/状态变化（含 `preparing` 进度）都会推进代际并使在途旧 `prepare`/`cancel` 响应过期，迟到的旧响应（含 rejected）不会覆盖更新的推送状态，也不会写入 `actionError`；请求派发时同步触发的推送属于该请求自身，不使其响应过期；状态离开 `preparing` 时清理 `requesting`/`cancelling` 忙碌标记（推送失败同样清理 `cancelling`），失败键变化或离开失败态时清理 `actionError`；组件卸载时清理 toast 并使在途响应失效。
- 可重试失败（`diagnostic.retryable !== false`）仅提供单一主操作“修复”调用 `prepareRuntimeResources()`，诊断用精简文案直接说明缺少的资源类型（仅白名单 node/pnpm/python/office，未知来源回退通用说明）或清单/根目录缺失/损坏状态且不暴露文件路径，并仅提供“修复”；准备中通过推送展示进度并允许 `cancelRuntimeResources()`；修复成功切到 `ready` 后 toast 静默消失、不弹成功提示。
- 不可重试失败（如源资源缺失、完整性损坏或版本不兼容）不显示修复按钮，并提供“稍后处理”关闭提示；引导文案由主进程诊断 `message` 提供（仅提示“请重装应用”），渲染器不再按诊断码追加“检查磁盘权限”等文案。
- 不可重试失败的“稍后处理”以诊断 `code + message` 记录已关闭故障，同一故障重复事件不再次弹出；离开失败态后重置关闭状态。用户稍后处理或关闭后，真正使用运行环境时仍走既有 `resolve()`/prepare 错误路径。

### 轻量状态自检与完整校验分离

- `RuntimeResolver.status()` 为轻量元数据检查：校验应用清单锚点、`manifest.json` pin 哈希、清单 schema/平台版本/锁摘要兼容性、payload 文件与链接清单结构（不读取文件字节）以及必需入口路径存在性。
- 完整 payload 逐字节 SHA-256 与指纹校验仍保留在 `resolve()`（首次使用前确认已安装资源）和 `prepare()`（复制前校验源、复制后校验暂存、烟测与发布前复核）；首次使用自动准备语义不变。
- 轻量检查、完整 inspection 与准备 job 继续单飞并共享取消/关闭协调：轻量检查与完整 inspection 串行复用，`prepare()` 中止在途轻量检查与 inspection 后启动唯一 job，`resolve()`/`prepare()` 的状态不会被延迟返回的轻量结果覆盖；中止/取消中的轻量检查或 inspection 不发布失败，同进程已确定的失败状态也不会仅凭轻量元数据被覆写为 `ready`。

### 失败可重试性与诊断语义

- 已安装运行资源损坏，以及 `prepare()` 在确认内置源后发生的 profile 准备目录异常（含目录符号链接）、staging 复制后校验失败等本地失败，均可从应用内置源重新复制修复，诊断 `retryable=true`，不提示重装应用。
- 内置源自身缺失（含源根目录或清单缺失）、完整性失败或平台/版本不兼容不可由重试修复，诊断 `retryable=false`，`message` 末尾追加“请重装应用”（不包含“检查磁盘权限”指引）。
- 轻量状态检查与完整 inspection（含指纹/清单读取与 payload 遍历）对确定性缺失的源根目录、清单、文件、链接或入口统一转为受控 `missing` 文案；源根目录被普通文件替换等 `ENOTDIR` 场景、符号链接目标经过普通文件的嵌套 `ENOTDIR` 以及符号链接 manifest（含目标 `ENOTDIR`）统一转为受控 `integrity` 文案（manifest 问题为清单无效），悬空或循环符号链接分别转为受控 `missing`/`integrity` 文案，并按来源决定可重试性。
- 复制、磁盘、权限、烟测等执行阶段以及 pin 读取的原始系统错误（含 status/inspection 的 pin 目录 EISDIR、prepare 执行阶段 ENOENT）即使尚未确认安装或校验 pin 也保持 `execution` 与 `retryable=true`，诊断文案提示检查磁盘空间或权限；用户取消进入 `cancelled` 而非 `failed`。
- 诊断文案仍经 shared DTO 与 preload schema 校验，不新增 IPC 通道或暴露路径/命令；文件/链接缺失与损坏文案按白名单资源归属生成，未知归属使用通用回退，悬空/循环链接诊断同样不泄漏路径。

### 统一全局通知为 Sonner 持久 Toast

- **移除全局顶部横幅，经 `AppToaster` 统一为单一右上角 Sonner `<Toaster>` 栈。** 删除 `.workspace-alert` 与旧 `.plugin-operation-status`、`.session-delete-toast` 样式；`AppLayout` 只挂载一个 `<AppToaster theme={theme} position="top-right" containerAriaLabel="通知" />`，不设置全局 `duration`。单一栈使用 `position="top-right"`、`expand` 与 `visibleToasts={Number.MAX_SAFE_INTEGER}`，持久通知与瞬时反馈共用同一右上角区域，不再维护独立持久栈或 `toasterId` 路由；`offset` 与 `mobileOffset` 顶部固定为 `56px` 以避开 `.workspace-toolbar`。展开栈通过 `ResizeObserver`/`MutationObserver` 计算已挂载 toast 的目标高度写入 `--app-toast-stack-height`，CSS 以视口可用高度上限（桌面 `100dvh - offset-top - 24px`、移动端 `100dvh - mobile-offset-top - 16px`）与 `overflow-y: auto` 限高滚动，使任意数量 toast 不缩放、不重叠、不溢出视口且持久操作按钮保持可命中。由 `MutationObserver` 将渲染出的 toast 设 `tabIndex=-1`，把 `data-visible="false"`、`data-removed="true"` 或 `data-expanded="false" && data-front="false"` 的隐藏/折叠/退出项标为 `inert`/`aria-hidden`（恢复可见时移除），并为含 `AppToast` 的自定义 toast 容器设置 `aria-live="off"`，保留 `AppToast` 内部 `role="alert"`/`status` 语义同时避免与 Sonner 外层 polite live region 重复播报；普通瞬时 toast 通过视觉呈现而不以隐藏底层界面阻断操作。
- **持久化需要用户处理的通知。** 新增 Renderer 局部 `AppToast` 呈现组件与 `useAppToasts` 同步 Hook：每个通知使用稳定 id、`role="alert"` 或 `role="status"`、可选操作按钮；通过 `toast.custom` 下发 `duration: Infinity`，默认 `dismissible: false`，需要允许滑动/关闭时显式传入 `dismissible: true`。状态变化以同一 id 重新下发自定义 toast 以原地更新内容，避免叠加；状态移除或组件卸载时延迟触发 Sonner 关闭并保留内容直到退出动画与卸载完成，同一 id 在 200ms 关闭延迟内重建时复用原 Sonner toast 与稳定外部 id，在 Sonner 已开始移除后的退出窗口内重建时改用内部 `id#n` 隔离旧 toast，避免 Sonner 2.0.8 同 id 更新保留旧 `delete: true` 而吞掉新内容或误触发新 `onDismiss`；内部状态、动作与 `onDismiss` 始终按稳定外部 id 映射，保持静默时不创建 toast。瞬时成功/信息反馈继续使用 Sonner 默认有限时长，不将全局 Toaster 默认时长设为无限。
- **按语义划分通知归属。** Profile 读取失败、存储恢复、内置运行环境失败/准备中、退出前待处理输入、工作台页面/资源布局错误与插件操作状态经 `AppToast` 持久展示，并提供显式操作（重试、修复、取消、稍后处理、关闭提示、打开会话、管理标签等）；可重试或忙碌动作使用 disabled/`aria-busy` 反馈。内置运行环境启动轻量自检、静默结果与呈现规则遵循上文“内置运行环境启动自检与按需修复”：仅 `failed`/`preparing` 创建持久 toast。
- 会话删除的 8 秒撤销与失败提示迁入共享 `AppToast` 呈现，同时保留既有延迟删除 store、稳定 `session-delete-*` id 与 `dismissible: true` 行为。
- **操作结果统一 toast，上下文状态保留 inline。** 用户主动触发的瞬时操作成功/失败反馈（侧栏排序、会话管理/分支、Agent Team 写操作、子代理续接/停止、审批策略变更、插件操作、日程/事件触发器/历史操作、原生权限、Skill 根写入、语音操作、模型选择、项目删除、外部触发与文件路径复制、Job 取消等）经 Sonner toast（稳定 id 去重）反馈；字段/表单校验、读取/加载失败、草稿恢复/冲突、只读/目录/权限状态、审批安全上下文、阻塞原因与需要就地重试的目录/模型不可用说明保持 inline。插件 `inspect` 来源读取失败与 `list`/目录读取失败保持来源/目录 inline 错误，插件 MCP secret 与 OAuth 写操作失败经 toast（`plugin-mcp-secret`/`plugin-mcp-oauth`）；语音设置取消准备与取消捕获确认失败经 `ipcErrorMessage` 脱敏后 toast，语音资源/预览状态保持 inline。同一错误不在持久 toast 与 inline 提示中重复展示：首页加载兜底出现时不再额外推送相同本地错误 toast，加载兜底的说明与重试按钮保留；目标对话框不重复渲染任务提交错误或已由 toast 提示的结果。
- **反馈文案明确动作与原因。** toast 与 inline 错误优先展示具体公开原因（经 `ipcErrorMessage` 传播 `LocalOperationError` 或领域白名单消息）并保留动作上下文（如“新建任务失败”“执行设置未保存”“运行环境修复未能启动”等前缀与字段/资源名称），不使用泛化“操作未完成/未确认/失败”替代已知原因；通用 fallback 仅用于未分类内部错误，且读取/打开失败 inline 必须展示具体错误文本与重试/返回动作，不静默吞掉错误原因。插件操作状态显示具体动作（安装/检查/启用等），GitHub PR 动作/结果、Agent Team 动作、后台 Job 状态/取消原因与清理残留提示以明确中文展示；任务/会话/聊天定制 IPC 边界不得再把公开权限错误（如所选模型尚未配置 Key）替换为通用 fallback。
- **清理无主与旧样式。** 不再使用的横幅 CSS 与 `.plugin-operation-status` 删除；保留 `plugin-spin` 与既有设计 token、角色与键盘可达按钮。`RuntimeResourcesBanner` 重命名为 `RuntimeResourcesToast`，相关测试文件名同步为 toast 语义；测试在用例间调用 `toast.dismiss()` 清理状态并验证持久 toast 不随默认时长自动消失。
- **统一 toast 视觉契约。** `AppToast` 通过 `tone` 语义（`info`/`loading`/`success`/`warning`/`error`）渲染与 Sonner 一致的 16px 前置图标，默认由 `role` 推导（`alert` 映射错误、`status` 映射信息）；准备中与插件操作使用旋转加载图标，失败使用错误图标。卡片图标、文案与操作按钮顶部/垂直居中对齐；文案保留换行并允许在任意位置折行（`white-space: pre-line`、`overflow-wrap: anywhere`），卡片随长文案动态增高而不做单行省略号截断。操作按钮只使用 shadcn `Button` 的 `secondary`（主操作，默认）或 `ghost`（次要/取消/关闭），尺寸 `sm`，不使用 `outline`/`link` 及 hover 下划线。卡片使用 `--card` 表面与 `--width` 共享宽度；Sonner 普通 toast 与卡片共用 `--card` 表面和宽度 token；单一栈始终展开并限高滚动，保证持久通知不被瞬时通知折叠或遮挡，普通瞬时 toast 与持久 `AppToast` 操作按钮均保持可命中。

### 文档同步

Renderer/Platform/Resources/App 模块文档与开发手册按移除设置页、全局自检 toast、统一全局通知与轻量/完整校验边界更新；设置简化相关文档按本 ADR 标注运行环境页部分已由本 ADR 取代。

## 替代方案与边界

- **保留设置页运行环境页作为常驻诊断**：仍让用户误以为需要手动维护，且把应用 Runtime、进程沙箱与内置运行环境混在同一个修复入口；改为仅失败时全局提示，放弃常驻页。
- **启动时直接调用完整 `status()` 全量哈希**：能发现任意字节损坏，但每次启动重复读取并哈希数百 MiB，违背非阻塞、低开销启动目标；改为轻量元数据自检，完整校验保留在真正使用前，放弃启动全量哈希。
- **自检失败时弹模态对话框**：打断用户当前工作且重复弹出风险高；改为 `AppLayout` 非阻塞持久 toast，可重试失败提供“修复”，不可重试失败提供“稍后处理”，放弃模态弹窗。
- **把应用 Runtime 或进程沙箱失败合并到同一“修复”入口**：它们的修复动作不同甚至不在本功能范围内，合并会产生误导；保持独立，本次只处理内置运行环境资源失败。
- **每次收到相同失败事件都重新弹 toast**：主进程推送与操作反馈可能重复同一诊断；按 `code + message` 去重关闭，仅在离开失败态后重置，放弃重复弹窗。
- **保留顶部横幅**：占用工作区布局且与 Sonner 反馈割裂；改为统一 toast，放弃。
- **把需要处理的通知也设为自动消失**：用户未处理时错误/恢复入口会意外丢失；改为持久 toast + 显式操作，放弃。
- **将字段校验/读取失败等上下文内联反馈都改为 toast**：破坏表单/对话框/DraftConflict 的上下文关联与可访问性；仅操作结果使用 toast，校验/读取失败/冲突/安全上下文保持内联，放弃一刀切迁移。
- **为所有 toast 设置全局无限时长**：会让普通成功/信息提示长期堆积；仅在需要处理的持久通知上设置，放弃。
- 不引入远程状态服务器；不为本地 IPC 添加轮询或焦点刷新；应用 Runtime 与进程沙箱状态保持独立，不并入内置运行环境修复入口。

## 后果

- 正向：数据刷新可预测，交互竞态集中到 controller 测试；设置页更短、执行与运行只承载配置；启动窗口先可用，自检过程与静默结果不打扰用户；真实失败时用户可在任意页面看到统一原因，并按需重新准备或取消；每次启动不再全量哈希运行资源；全局通知位置、视觉与交互一致，不再挤压工作区内容，需要用户处理的错误与恢复入口保持可见且带明确动作，旧横幅与重复样式收敛到单一 `AppToast`/`useAppToasts` 设施。
- 成本与风险：新增查询必须声明 scope/generation key 与失效路径；启动轻量自检不校验每个文件字节，已安装 payload 的字节级损坏会在 `resolve()`/`prepare()` 首次使用时由完整校验发现并走既有错误路径，如需在启动时发现任意字节损坏，仍需在真正使用前或后续离线校验中承担全量哈希成本；自定义 toast 状态更新需依赖稳定 id 并在状态变化时重新下发，Sonner 自定义 toast 不参与默认卡片样式与自动关闭，样式由 Renderer 自行维护，测试需要等待 Sonner 退出动画后断言移除；Sonner 按全局 id 存储且没有同步移除或取消退出中 toast 的 API；同 id 在 200ms 关闭延迟内重建仍复用原 Sonner toast 与稳定外部 id，仅在延迟到期、旧 toast 进入 Sonner 移除/退出阶段后重建时才改用内部 `id#n` 隔离。因此外部代码仅在旧 toast 已进入 Sonner 退出窗口后重建的受限窗口内直接按稳定 id 调用 `toast.dismiss`/`toast.getToasts` 无法命中替代 toast（约 700ms 为 Sonner 退出动画时长，并非整个期间都替换 id；本应用内部状态、动作、`onDismiss` 与卸载清理始终按稳定外部 id 映射，不依赖外部直接查询）；Renderer 全局 toast 仅消费内置运行环境桥，不影响应用 Runtime 状态与进程沙箱能力。
- 不变量：任何隐藏窗口/重建/错过通知后都能从 main 快照恢复；`RuntimeResolver.resolve()` 首次使用仍自动离线准备；`prepare()`/`resolve()` 发布或返回路径前仍完成全量哈希校验与必要烟测；轻量检查、完整检查与准备 job 单飞且取消/关闭安全；启动自检不显示检测/加载或成功 toast，仅 `failed`/`preparing` 创建持久 toast（`ready`/`unprepared`/`unsupported`/`cancelled` 与读取失败完全静默）；成功的修复不显示成功提示、同一故障关闭后不重复打扰；不新增/不暴露路径、命令或凭据；`AppLayout` 仅挂载一个单栈 `AppToaster`（单一右上角 Sonner 栈、`expand`、`visibleToasts={Number.MAX_SAFE_INTEGER}`、`offset`/`mobileOffset` 顶部 56px 避开工作区工具栏、展开栈限高并可在视口内滚动、所有 toast 不进入键盘 tab 顺序、隐藏/折叠非前景/退出中项 `inert`/`aria-hidden`、自定义 `AppToast` 容器 `aria-live="off"` 且保留 `role=alert/status`、普通瞬时 toast 非阻塞）；持久通知 `duration: Infinity`、默认不可滑动关闭；瞬时反馈仍按默认时长关闭且不挤占持久通知；操作结果 toast 与内联反馈边界稳定（字段校验、读取/加载失败、草稿冲突、安全上下文等保持内联，不重复提示）；无 toast 时静默且卸载不残留；保留 `role="alert"`/`role="status"`、`aria-busy` 与可操作按钮；所有持久 toast 保留语义前置图标、长文本折行动态高度，操作按钮仅使用 `secondary`/`ghost` 且无链接下划线。

## 验证

- `apps/renderer/test/browser/runtime-resources-toast.test.tsx`：AppLayout 异步启动自检不阻塞工作区且健康时无 toast，即使 `ready` 立即返回也保持静默；`failed` 显示持久错误 toast 的原因与单一“修复”且无检测状态 toast；`unprepared`/`unsupported`/`cancelled` 与读取失败及静默推送完全不显示 toast；推送状态不被延迟初始读取覆盖；`failed` 显示原因与修复按钮、点击修复尚未进入 `preparing` 时保持 `disabled`/`aria-busy`、推送 `preparing` 后才展示进度与取消且取消后静默；修复成功静默消失；不可重试失败关闭后同一故障不重复弹出；不可重试失败（含源根目录缺失）无修复按钮、保持主进程诊断原文与“稍后处理”；请求修复期间推送的非可重试失败不被迟到修复响应覆盖，推送新失败后 `requesting` 清理并保持修复可用，迟到的取消响应也不覆盖推送失败；在途 `prepare`/`cancel` 收到更新的 `preparing` 推送后迟到响应（含 rejected）不覆盖新进度且不写入 `actionError`，推送失败清理 `cancelling` 忙碌状态；可重试的已安装 manifest/入口缺失与准备执行失败保留精简缺失项/故障说明、仅显示“修复”按钮且不显示重装指引；长文案折行动态增高且不截断；启动时 `preparing` 显示进度与取消；移除时保留内容直到退出动画、退出窗口内同 id 重建显示新故障；持久性与关闭去重。
- `apps/renderer/test/browser/storage-recovery-toast.test.tsx`：存储恢复 toast、失败重试、恢复成功清除与持久性。
- `apps/renderer/test/browser/toast-notifications.test.tsx`：Profile 重试、退出前待处理输入、首页/资源错误动作、首页加载兜底期间不重复推送本地错误 toast、插件操作取消及卸载清理；<200ms 关闭延迟内同 id 重建复用稳定 Sonner id 并显示新内容；StrictMode 下 `useAppToasts` 不产生重复 toast、可原地更新、重放后实际 Sonner 关闭触发替换后的新 `onDismiss` 且卸载不误触发 `onDismiss`；同一 id 持久 toast 在 Sonner 退出窗口内重建保留新内容、不误触发新 `onDismiss` 且保留相邻持久提示；单一右上角展开栈与 56px 桌面/移动端偏移避开工作区工具栏、持久与瞬时 toast 全量展开且互不重叠/无缩放/不溢出视口、操作按钮点击命中不被遮挡、大量 toast 时栈限高滚动后可访问并触发持久操作、`data-visible=false`/`data-expanded=false && data-front=false`/`data-removed=true` 均设 `inert`/`aria-hidden` 且恢复可见后移除、自定义 toast 容器 `aria-live="off"` 并保留 Sonner polite live region。
- `apps/renderer/test/browser/session-delete.test.tsx`：删除撤销与失败 toast 的共享呈现与独立 id；撤销 toast 在退出窗口内重建保留新 offer。
- `apps/renderer/test/browser/settings-pages.test.tsx`、`composer-layout.test.tsx`、`plugin-workspace.test.tsx`、`settings-automation-api.test.tsx`、`schedules-trigger.test.tsx`：执行与运行首页不再渲染运行环境入口/运行状态页，且不读取运行资源/沙箱/应用 Runtime 状态；既有执行设置保存与插件错误反馈回归；语音取消准备与取消捕获失败均经 `ipcErrorMessage` 脱敏 toast 而非 inline/原始 IPC 错误；插件 `inspect` 来源读取失败恢复为添加/来源区域 inline 且不产生 toast，插件 MCP secret/OAuth 写失败经 toast。
- `apps/desktop/test/runtime-resolver.test.ts`：伪造内容哈希不匹配的内置负载时 `status()` 轻量元数据检查仍返回 `unprepared` 而不全量哈希；`prepare()` 完整校验失败后诊断 `integrity` 且 `retryable=false`、`status()` 保持失败态；清单损坏 JSON 与非法 schema 统一归为受控文案的 `integrity` 且 `retryable=false`；pin 缺失或内容非法在 `status()`/`prepare()` 直接断言为不可重试的受控 `missing`/`integrity` 且不含路径；内置源缺失（含源根目录缺失）与已安装 manifest/入口缺失在轻量 `status()` 与 `resolve()` inspection 中按来源区分 `retryable`、文案一致且不含路径；源或已安装 payload 根目录被普通文件替换等 `ENOTDIR` 场景映射为受控 `integrity`（源侧不可重试并引导重装、已安装侧 `retryable=true`）且不泄漏路径；profile 准备目录符号链接与 staging 复制后校验/缺文件等本地准备失败为可重试 `integrity`/`missing` 且不提示重装，失败路径清理 `.preparing-*` staging 目录；悬空与循环 payload 符号链接转为受控 `missing`/`integrity` 文案，符号链接目标经过普通文件的嵌套 `ENOTDIR` 归为受控 `integrity`，符号链接 manifest（含目标 `ENOTDIR`）归为受控清单无效 `integrity`，源侧不可重试并引导重装、已安装侧保持 `retryable=true`，均不泄漏路径；pin 为目录（EISDIR）在 status、inspection 与 prepare 中保持 `execution` 与 `retryable=true`，prepare 执行阶段 ENOENT（缺失解释器或命令失败）保持 `execution` 与 `retryable=true`，诊断不含路径或子进程输出；在途 `prepare()` 取消返回 `cancelled` 并清理 staging；`prepare()` 并发调用共享同一 job；已安装 payload 元数据 ready 后 `resolve()` 仍执行完整校验并在字节损坏时失败并触发自动准备；取消在途轻量检查后再次 `status()` 可重新自检；轻量 `status()` 不覆写已在同进程确定的失败状态。
- Renderer 浏览器测试（`test/browser/*.test.tsx`）、`pnpm check:comments`（禁止未登记桥访问/豁免）、`apps/renderer/test/conversation-history-controller.test.ts`。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`、`git diff --check`。
