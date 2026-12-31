# ADR-0007: Renderer 状态、运行环境资源与全局通知

- 状态：已接受；合并自原 ADR-0007、ADR-0044、ADR-0048。其中原 ADR-0044 取代原 ADR-0022（现 [ADR-0019](0019-settings-and-ui-simplification.md)）中“执行与运行”常驻运行环境页与进程沙箱合并展示部分；原 ADR-0048 将原 ADR-0044 与 ADR-0040（现 [ADR-0004](0004-storage-journal-and-recovery.md)）中的全局横幅修订为 Sonner 持久 Toast。
- 合并来源：ADR-0007、ADR-0044、ADR-0048
- 日期：2026-12-30
- 影响范围：`apps/renderer/src/app/`、`apps/renderer/src/workbench/`、`apps/renderer/src/settings/`、`apps/renderer/src/automation/`、`apps/renderer/src/plugins/`、`apps/desktop/src/platform/primary-runtime/{runtime-resolver,payload}.ts`、`apps/renderer/src/workbench/resources/runtime-resources.tsx`、Renderer/Desktop 测试、模块文档与运行手册

## 背景

Electron 本地 IPC 无网络语义，但通知、窗口重建与迟到响应可能让组件状态陈旧或互相覆盖；组件直接访问 `window.harness` 会分散入口与错误处理。

“执行与运行”中的常驻“运行环境”页同时展示应用 Runtime、内置运行环境与进程沙箱，并把三种独立状态混在一个“修复”入口下：用户看到页面就以为必须手动维护运行环境，应用 Runtime 或沙箱不可用时也会被误解为内置运行环境资源故障。内置运行环境在首次使用 `RuntimeResolver.resolve()` 时已有自动离线准备语义，健康时无需用户进入设置页确认；真正需要用户处理的只有内置运行环境资源失败。同时，`RuntimeResolver.status()` 首次调用会进入 `inspectRuntimeState`，读取清单并完整哈希 payload 的全部字节（当前开发 payload 约 491 MiB、7600+ 文件），启动时无条件调用完整 `status()` 会在每次启动重复全量哈希与 I/O，带来可感知卡顿；但自检又需要发现缺失、清单校验失败与不兼容等真实失败。

工作区顶部此前并存多套全局横幅（`.workspace-alert`）：Profile 读取失败、本机存储恢复、内置运行环境自检、退出前待处理输入、工作台首页错误与资源布局失败，以及插件操作进行中状态。它们占据工作区顶部布局、样式各自为政，并与应用已有右下角 Sonner toast 重复；同时这些通知多数需要用户显式处理，不能按瞬时成功/信息提示自动消失。表单校验、对话框错误、设置页内联提示、`plugin-detail-banner`、`DraftConflict` 与加载/状态骨架属于上下文内联反馈，不应被全局化。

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
- 应用 Runtime 与进程沙箱状态不再并入内置运行环境修复入口；原 IPC/桥能力不删除。

### 内置运行环境启动自检与按需修复

- **启动自检异步、非阻塞且全局提示。** `AppLayout` 挂载 `RuntimeResourcesToast`，首屏渲染后在 effect 中通过既有 `RuntimeResourcesBridge` 异步读取 `getRuntimeResources()` 并订阅 `onRuntimeResourcesChanged`；窗口创建与首屏不等待自检。
- 启动自检不显示检测/加载 toast 或成功 toast，静默结果（`ready` 含应用 Runtime 已就绪、`unprepared`、`unsupported`、`cancelled` 与状态读取失败）不创建任何 toast；`failed`/`preparing` 由 `runtime-resources` 按统一状态与呈现规则显示持久 toast：`failed` 以全局非阻塞持久 `role="alert"` error toast 显示可理解原因，`preparing` 以非错误 `role="status"` 展示当前进度与“取消准备”。
- `getRuntimeResources()` 初始读取与 `onRuntimeResourcesChanged` 推送更新同一组件状态并应用相同规则；保留推送已到达后忽略延迟初始读取结果的守卫，并在卸载时清理 toast。
- 可重试失败（`diagnostic.retryable !== false`）提供主操作“重新准备运行环境”调用 `prepareRuntimeResources()`，准备中通过推送展示进度并允许 `cancelRuntimeResources()`；修复成功切到 `ready` 后 toast 静默消失、不弹成功提示。
- 不可重试失败（如源资源缺失、完整性损坏或版本不兼容）不显示重试按钮，仅按诊断码补充重新安装/检查磁盘权限等说明。
- toast 提供“稍后处理”，以诊断 `code + message` 记录已关闭故障，同一故障重复事件不再次弹出；离开失败态后重置关闭状态。用户稍后处理或关闭后，真正使用运行环境时仍走既有 `resolve()`/prepare 错误路径。

### 轻量状态自检与完整校验分离

- `RuntimeResolver.status()` 为轻量元数据检查：校验应用清单锚点、`manifest.json` pin 哈希、清单 schema/平台版本/锁摘要兼容性、payload 文件与链接清单结构（不读取文件字节）以及必需入口路径存在性。
- 完整 payload 逐字节 SHA-256 与指纹校验仍保留在 `resolve()`（首次使用前确认已安装资源）和 `prepare()`（复制前校验源、复制后校验暂存、烟测与发布前复核）；首次使用自动准备语义不变。
- 轻量检查、完整 inspection 与准备 job 继续单飞并共享取消/关闭协调：轻量检查与完整 inspection 串行复用，`prepare()` 中止在途轻量检查与 inspection 后启动唯一 job，`resolve()`/`prepare()` 的状态不会被延迟返回的轻量结果覆盖；中止/取消中的轻量检查或 inspection 不发布失败，同进程已确定的失败状态也不会仅凭轻量元数据被覆写为 `ready`。

### 失败可重试性与诊断语义

- 已安装运行资源损坏仍可由 `prepare()` 从应用内置源重新复制修复，诊断 `retryable=true`。
- 内置源自身缺失（含源根目录或清单缺失）、完整性失败或平台/版本不兼容不可由重试修复，诊断 `retryable=false` 并引导重新安装应用或检查磁盘权限。
- 轻量状态检查与完整 inspection（含指纹/清单读取）对确定性缺失的源根目录、清单、文件或入口统一转为受控 `missing` 文案，并按缺失来源决定可重试性。
- 复制、磁盘、权限、烟测等执行阶段的原始系统错误（含 ENOENT）即使尚未确认安装或校验 pin 也保持 `execution` 与 `retryable=true`，并提示检查磁盘空间或权限；用户取消进入 `cancelled` 而非 `failed`。
- 诊断文案仍经 shared DTO 与 preload schema 校验，不新增 IPC 通道或暴露路径/命令。

### 统一全局通知为 Sonner 持久 Toast

- **移除全局顶部横幅，统一使用单一 Sonner `<Toaster>`。** 删除 `.workspace-alert` 与旧 `.plugin-operation-status`、`.session-delete-toast` 样式；`AppLayout` 只保留一个 `<Toaster theme={theme} position="bottom-right" containerAriaLabel="通知" />`，不设置全局 `duration`。上下文内联错误/提示保持原位，不迁移为 toast。
- **持久化需要用户处理的通知。** 新增 Renderer 局部 `AppToast` 呈现组件与 `useAppToasts` 同步 Hook：每个通知使用稳定 id、`role="alert"` 或 `role="status"`、可选操作按钮；通过 `toast.custom` 下发 `duration: Infinity`，默认 `dismissible: false`，需要允许滑动/关闭时显式传入 `dismissible: true`。状态变化以同一 id 重新下发自定义 toast 以原地更新内容，避免叠加；状态移除或组件卸载时按所属 id 关闭，保持静默时不创建 toast。瞬时成功/信息反馈继续使用 Sonner 默认有限时长，不将全局 Toaster 默认时长设为无限。
- **按语义划分通知归属。** Profile 读取失败、存储恢复、内置运行环境失败/准备中、退出前待处理输入、工作台页面/资源布局错误与插件操作状态经 `AppToast` 持久展示，并提供显式操作（重试、修复、取消、稍后处理、关闭提示、打开会话、管理标签等）；可重试或忙碌动作使用 disabled/`aria-busy` 反馈。内置运行环境启动轻量自检、静默结果与呈现规则遵循上文“内置运行环境启动自检与按需修复”：仅 `failed`/`preparing` 创建持久 toast。
- 会话删除的 8 秒撤销与失败提示迁入共享 `AppToast` 呈现，同时保留既有延迟删除 store、稳定 `session-delete-*` id 与 `dismissible: true` 行为。
- **清理无主与旧样式。** 不再使用的横幅 CSS 与 `.plugin-operation-status` 删除；保留 `plugin-spin` 与既有设计 token、角色与键盘可达按钮。`RuntimeResourcesBanner` 重命名为 `RuntimeResourcesToast`，相关测试文件名同步为 toast 语义；测试在用例间调用 `toast.dismiss()` 清理状态并验证持久 toast 不随默认时长自动消失。
- **统一 toast 视觉契约。** `AppToast` 通过 `tone` 语义（`info`/`loading`/`success`/`warning`/`error`）渲染与 Sonner 一致的 16px 前置图标，默认由 `role` 推导（`alert` 映射错误、`status` 映射信息）；准备中与插件操作使用旋转加载图标，失败使用错误图标。卡片固定单行，图标、文案与操作按钮垂直居中；文案不换行，超出宽度以省略号截断并保留完整 `title` 提示。操作按钮只使用 shadcn `Button` 的 `secondary`（主操作，默认）或 `ghost`（次要/取消/关闭），尺寸 `sm`，不使用 `outline`/`link` 及 hover 下划线。卡片使用 `--card` 表面与 `--width` 共享宽度；Sonner 普通 toast 与卡片共用 `--card` 表面和宽度 token，`AppLayout` 提高可见 toast 数量，避免持久错误被折叠隐藏。

### 文档同步

Renderer/Platform/Resources/App 模块文档与开发手册按移除设置页、全局自检 toast、统一全局通知与轻量/完整校验边界更新；设置简化相关文档按本 ADR 标注运行环境页部分已由本 ADR 取代。

## 替代方案与边界

- **保留设置页运行环境页作为常驻诊断**：仍让用户误以为需要手动维护，且把应用 Runtime、进程沙箱与内置运行环境混在同一个修复入口；改为仅失败时全局提示，放弃常驻页。
- **启动时直接调用完整 `status()` 全量哈希**：能发现任意字节损坏，但每次启动重复读取并哈希数百 MiB，违背非阻塞、低开销启动目标；改为轻量元数据自检，完整校验保留在真正使用前，放弃启动全量哈希。
- **自检失败时弹模态对话框**：打断用户当前工作且重复弹出风险高；改为 `AppLayout` 非阻塞持久 toast 并提供“稍后处理”，放弃模态弹窗。
- **把应用 Runtime 或进程沙箱失败合并到同一“重新准备运行环境”入口**：它们的修复动作不同甚至不在本功能范围内，合并会产生误导；保持独立，本次只处理内置运行环境资源失败。
- **每次收到相同失败事件都重新弹 toast**：主进程推送与操作反馈可能重复同一诊断；按 `code + message` 去重关闭，仅在离开失败态后重置，放弃重复弹窗。
- **保留顶部横幅**：占用工作区布局且与右下角 Sonner 反馈割裂；改为统一 toast，放弃。
- **把需要处理的通知也设为自动消失**：用户未处理时错误/恢复入口会意外丢失；改为持久 toast + 显式操作，放弃。
- **将全体内联错误都改为 toast**：破坏表单/对话框/DraftConflict 的上下文关联与可访问性；保持内联，放弃。
- **为所有 toast 设置全局无限时长**：会让普通成功/信息提示长期堆积；仅在需要处理的持久通知上设置，放弃。
- 不引入远程状态服务器；不为本地 IPC 添加轮询或焦点刷新；应用 Runtime 与进程沙箱状态保持独立，不并入内置运行环境修复入口。

## 后果

- 正向：数据刷新可预测，交互竞态集中到 controller 测试；设置页更短、执行与运行只承载配置；启动窗口先可用，自检过程与静默结果不打扰用户；真实失败时用户可在任意页面看到统一原因，并按需重新准备或取消；每次启动不再全量哈希运行资源；全局通知位置、视觉与交互一致，不再挤压工作区内容，需要用户处理的错误与恢复入口保持可见且带明确动作，旧横幅与重复样式收敛到单一 `AppToast`/`useAppToasts` 设施。
- 成本与风险：新增查询必须声明 scope/generation key 与失效路径；启动轻量自检不校验每个文件字节，已安装 payload 的字节级损坏会在 `resolve()`/`prepare()` 首次使用时由完整校验发现并走既有错误路径，如需在启动时发现任意字节损坏，仍需在真正使用前或后续离线校验中承担全量哈希成本；自定义 toast 状态更新需依赖稳定 id 并在状态变化时重新下发，Sonner 自定义 toast 不参与默认卡片样式与自动关闭，样式由 Renderer 自行维护，测试需要等待 Sonner 退出动画后断言移除；Renderer 全局 toast 仅消费内置运行环境桥，不影响应用 Runtime 状态与进程沙箱能力。
- 不变量：任何隐藏窗口/重建/错过通知后都能从 main 快照恢复；`RuntimeResolver.resolve()` 首次使用仍自动离线准备；`prepare()`/`resolve()` 发布或返回路径前仍完成全量哈希校验与必要烟测；轻量检查、完整检查与准备 job 单飞且取消/关闭安全；启动自检不显示检测/加载或成功 toast，仅 `failed`/`preparing` 创建持久 toast（`ready`/`unprepared`/`unsupported`/`cancelled` 与读取失败完全静默）；成功的修复不显示成功提示、同一故障关闭后不重复打扰；不新增/不暴露路径、命令或凭据；单一 Toaster 位于 `AppLayout` 且位置为右下角；持久通知 `duration: Infinity`、默认不可滑动关闭；瞬时反馈仍按默认时长关闭；内联上下文反馈保持不变；无 toast 时静默且卸载不残留；保留 `role="alert"`/`role="status"`、`aria-busy` 与可操作按钮；所有持久 toast 保留语义前置图标，卡片固定单行且图标/文案/按钮垂直居中、长文本省略号截断，操作按钮仅使用 `secondary`/`ghost` 且无链接下划线。

## 验证

- `apps/renderer/test/browser/runtime-resources-toast.test.tsx`：AppLayout 异步启动自检不阻塞工作区且健康时无 toast，即使 `ready` 立即返回也保持静默；`failed` 显示持久错误 toast 的原因与“重新准备运行环境”/“稍后处理”且无检测状态 toast；`unprepared`/`unsupported`/`cancelled` 与读取失败及静默推送完全不显示 toast；推送状态不被延迟初始读取覆盖；`failed` 显示原因与重试按钮、准备进度与取消后静默；修复成功静默消失；同一失败关闭后不重复弹出；不可重试失败（含源根目录缺失）无重试按钮、显示一次安装指引且不重复拼接；可重试的已安装 manifest/入口缺失与准备执行失败保留详情、重试按钮且不显示重装指引；启动时 `preparing` 显示进度与取消；持久性与关闭去重。
- `apps/renderer/test/browser/storage-recovery-toast.test.tsx`：存储恢复 toast、失败重试、恢复成功清除与持久性。
- `apps/renderer/test/browser/toast-notifications.test.tsx`：Profile 重试、退出前待处理输入、首页/资源错误动作、插件操作取消及卸载清理。
- `apps/renderer/test/browser/session-delete.test.tsx`：删除撤销与失败 toast 的共享呈现与独立 id。
- `apps/renderer/test/browser/settings-pages.test.tsx`、`settings-automation-api.test.tsx`、`schedules-trigger.test.tsx`：执行与运行首页不再渲染运行环境入口/运行状态页，且不读取运行资源/沙箱/应用 Runtime 状态；既有执行设置保存与插件错误反馈回归。
- `apps/desktop/test/runtime-resolver.test.ts`：伪造内容哈希不匹配的内置负载时 `status()` 轻量元数据检查仍返回 `unprepared` 而不全量哈希；`prepare()` 完整校验失败后诊断 `integrity` 且 `retryable=false`、`status()` 保持失败态；清单损坏 JSON 与非法 schema 统一归为受控文案的 `integrity` 且 `retryable=false`；内置源缺失（含源根目录缺失）与已安装 manifest/入口缺失在轻量 `status()` 与 `resolve()` inspection 中按来源区分 `retryable`、文案一致且不含路径；文件系统/执行错误及准备阶段复制/烟测等原始 ENOENT 在 status、inspection 与 prepare 中保持 `execution` 与 `retryable=true`，诊断不含路径或子进程输出；`prepare()` 并发调用共享同一 job；已安装 payload 元数据 ready 后 `resolve()` 仍执行完整校验并在字节损坏时失败并触发自动准备；取消在途轻量检查后再次 `status()` 可重新自检；轻量 `status()` 不覆写已在同进程确定的失败状态。
- Renderer 浏览器测试（`test/browser/*.test.tsx`）、`pnpm check:comments`（禁止未登记桥访问/豁免）、`apps/renderer/test/conversation-history-controller.test.ts`。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`、`git diff --check`。
