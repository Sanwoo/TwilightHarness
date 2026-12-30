# ADR-0044: 内置运行环境启动自检与按需修复

- 状态：已接受；取代 [ADR-0022](0022-execution-settings-secondary-pages.md) 中“执行与运行”常驻运行环境页与进程沙箱合并展示部分
- 日期：2026-12-29
- 影响范围：`apps/renderer/src/app/layout.tsx`、`apps/renderer/src/workbench/resources/runtime-resources.tsx`、`apps/renderer/src/settings/{execution-runtime-settings,settings-page,settings-page-state,settings-page-tabs}.tsx`、`apps/desktop/src/platform/primary-runtime/{runtime-resolver,payload}.ts`、Renderer/Desktop 测试与模块文档

## 背景

“执行与运行”中的常驻“运行环境”页同时展示应用 Runtime、内置运行环境与进程沙箱，并把三种独立状态混在一个“修复”入口下：用户看到页面就以为必须手动维护运行环境，应用 Runtime 或沙箱不可用时也会被误解为内置运行环境资源故障。内置运行环境在首次使用 `RuntimeResolver.resolve()` 时已有自动离线准备语义，健康时无需用户进入设置页确认；真正需要用户处理的只有内置运行环境资源失败。

同时，`RuntimeResolver.status()` 首次调用会进入 `inspectRuntimeState`，读取清单并完整哈希 payload 的全部字节（当前开发 payload 约 491 MiB、7600+ 文件）。启动时无条件调用完整 `status()` 会在每次启动重复全量哈希与 I/O，带来可感知卡顿；但自检又需要发现缺失、清单校验失败与不兼容等真实失败。

## 决策

- **移除设置页常驻运行环境入口与页面。** `ExecutionRuntimeSettings` 的 `runtime` 视图与列表行删除，“执行与运行”只保留执行设置、Node 程序调用与本机触发接口；`SettingsPage` 不再为 execution 分类订阅应用 Runtime 的 `getStatus`/`onStatus`，`RuntimeResourcesPanel` 与 `RuntimePhaseValue` 及其设置页诊断展示移除。应用 Runtime 与进程沙箱状态不再并入内置运行环境修复入口，原 IPC/桥能力不删除。
- **启动自检异步、非阻塞且全局提示。** `AppLayout` 挂载 `RuntimeResourcesBanner`，首屏渲染后在 effect 中通过既有 `RuntimeResourcesBridge` 异步读取 `getRuntimeResources()` 并订阅 `onRuntimeResourcesChanged`；窗口创建与首屏不等待自检。`ready`（含应用 Runtime 已就绪）、`unprepared`、`unsupported`、`cancelled` 与状态读取失败均静默；`preparing` 以非错误 `role="status"` 展示当前进度与“取消准备”；只有 `failed` 以全局非阻塞 `role="alert"` 横幅显示可理解原因。可重试失败（`diagnostic.retryable !== false`）提供主操作“修复运行环境”调用 `prepareRuntimeResources()`，准备中通过推送展示进度并允许 `cancelRuntimeResources()`；修复成功切到 `ready` 后横幅静默消失、不弹成功提示。不可重试失败（如源资源缺失、完整性损坏或版本不兼容）不显示修复按钮，仅按诊断码补充重新安装/检查磁盘权限等说明。横幅提供“稍后处理”，以诊断 `code + message` 记录已关闭故障，同一故障重复事件不再次弹出；离开失败态后重置关闭状态。用户稍后处理或关闭后，真正使用运行环境时仍走既有 `resolve()`/prepare 错误路径。
- **轻量状态自检与完整校验分离。** `RuntimeResolver.status()` 改为轻量元数据检查：校验应用清单锚点、`manifest.json` pin 哈希、清单 schema/平台版本/锁摘要兼容性、payload 文件与链接清单结构（不读取文件字节）以及必需入口路径存在性。完整 payload 逐字节 SHA-256 与指纹校验仍保留在 `resolve()`（首次使用前确认已安装资源）和 `prepare()`（复制前校验源、复制后校验暂存、烟测与发布前复核）；首次使用自动准备语义不变。轻量检查、完整 inspection 与准备 job 继续单飞并共享取消/关闭协调：轻量检查与完整 inspection 串行复用，`prepare()` 中止在途轻量检查与 inspection 后启动唯一 job，`resolve()`/`prepare()` 的状态不会被延迟返回的轻量结果覆盖；中止/取消中的轻量检查或 inspection 不发布失败，同进程已确定的失败状态也不会仅凭轻量元数据被覆写为 `ready`。
- **准确区分失败可重试性。** 已安装运行资源损坏仍可由 `prepare()` 从应用内置源重新复制修复，诊断 `retryable=true`；内置源自身缺失（含源根目录或清单缺失）、完整性失败或平台/版本不兼容不可由重试修复，诊断 `retryable=false` 并引导重新安装应用或检查磁盘权限；轻量状态检查与完整 inspection（含指纹/清单读取）对确定性缺失的源根目录、清单、文件或入口统一转为受控 `missing` 文案并按缺失来源决定可重试性；复制、磁盘、权限、烟测等执行阶段的原始系统错误（含 ENOENT）即使尚未确认安装或校验 pin 也保持 `execution` 与 `retryable=true` 并提示检查磁盘空间或权限；用户取消进入 `cancelled` 而非 `failed`。诊断文案仍经 shared DTO 与 preload schema 校验，不新增 IPC 通道或暴露路径/命令。
- **文档同步。** [ADR-0022](0022-execution-settings-secondary-pages.md) 标注运行环境页部分由本 ADR 取代；Renderer/Platform/Resources/App 模块文档与开发手册按移除设置页、全局自检横幅与轻量/完整校验边界更新。

## 替代方案

- **保留设置页运行环境页作为常驻诊断**：仍让用户误以为需要手动维护，且把应用 Runtime、进程沙箱与内置运行环境混在同一个修复入口；改为仅失败时全局提示，放弃常驻页。
- **启动时直接调用完整 `status()` 全量哈希**：能发现任意字节损坏，但每次启动重复读取并哈希数百 MiB，违背非阻塞、低开销启动目标；改为轻量元数据自检，完整校验保留在真正使用前，放弃启动全量哈希。
- **自检失败时弹模态对话框**：打断用户当前工作且重复弹出风险高；改为 `AppLayout` 非阻塞横幅并提供“稍后处理”，放弃模态弹窗。
- **把应用 Runtime 或进程沙箱失败合并到同一“修复运行环境”**：它们的修复动作不同甚至不在本功能范围内，合并会产生误导；保持独立，本次只处理内置运行环境资源失败。
- **每次收到相同失败事件都重新弹横幅**：主进程推送与操作反馈可能重复同一诊断；按 `code + message` 去重关闭，仅在离开失败态后重置，放弃重复弹窗。

## 后果

- 正向：设置页更短、执行与运行只承载配置；启动窗口先可用，健康/首次未准备/不支持/取消时完全静默；真实失败时用户可在任意页面看到统一原因，并按需修复或取消；每次启动不再全量哈希运行资源。
- 成本与风险：启动轻量自检不校验每个文件字节，已安装 payload 的字节级损坏会在 `resolve()`/`prepare()` 首次使用时由完整校验发现并走既有错误路径；如需在启动时发现任意字节损坏，仍需在真正使用前或后续离线校验中承担全量哈希成本。Renderer 全局横幅仅消费内置运行环境桥，不影响应用 Runtime 状态与进程沙箱能力。
- 不变量：`RuntimeResolver.resolve()` 首次使用仍自动离线准备；`prepare()`/`resolve()` 发布或返回路径前仍完成全量哈希校验与必要烟测；轻量检查、完整检查与准备 job 单飞且取消/关闭安全；仅 `failed` 显示错误横幅，`ready`/`unprepared`/`unsupported`/`cancelled` 不报错；成功的修复不显示成功提示、同一故障关闭后不重复打扰；不新增/不暴露路径、命令或凭据。

## 验证

- `apps/renderer/test/browser/runtime-resources-banner.test.tsx`：AppLayout 异步启动自检不阻塞工作区且 `ready` 静默；`unprepared`/`unsupported`/`cancelled` 与读取失败不报错；`failed` 显示原因与修复按钮、准备进度与取消后静默；修复成功静默消失；同一失败关闭后不重复弹出；不可重试失败（含源根目录缺失）无修复按钮、显示一次安装指引且不重复拼接；可重试的已安装 manifest/入口缺失与准备执行失败保留详情、修复按钮且不显示重装指引；启动时 `preparing` 显示进度与取消。
- `apps/renderer/test/browser/settings-pages.test.tsx`、`settings-automation-api.test.tsx`、`schedules-trigger.test.tsx`：执行与运行首页不再渲染运行环境入口/运行状态页，且不读取运行资源/沙箱/应用 Runtime 状态；既有执行设置保存与插件错误反馈回归。
- `apps/desktop/test/runtime-resolver.test.ts`：伪造内容哈希不匹配的内置负载时 `status()` 轻量元数据检查仍返回 `unprepared` 而不全量哈希；`prepare()` 完整校验失败后诊断 `integrity` 且 `retryable=false`、`status()` 保持失败态；清单损坏 JSON 与非法 schema 统一归为受控文案的 `integrity` 且 `retryable=false`；内置源缺失（含源根目录缺失）与已安装 manifest/入口缺失在轻量 `status()` 与 `resolve()` inspection 中按来源区分 `retryable`、文案一致且不含路径；文件系统/执行错误及准备阶段复制/烟测等原始 ENOENT 在 status、inspection 与 prepare 中保持 `execution` 与 `retryable=true`，诊断不含路径或子进程输出；`prepare()` 并发调用共享同一 job；已安装 payload 元数据 ready 后 `resolve()` 仍执行完整校验并在字节损坏时失败并触发自动准备；取消在途轻量检查后再次 `status()` 可重新自检；轻量 `status()` 不覆写已在同进程确定的失败状态。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`git diff --check`。
