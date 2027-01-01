# 模块：桌面运行时（app / kernel / platform / profile / storage）

## app（组合根）

**责任范围**：启动编排（`main.ts`）、窗口/IPC 注册、应用与 Profile 生命周期、退出流程、可信确认实现、授权动作组装与 Profile 服务装配。
**不拥有**：业务规则（在 `kernel/policy` 与领域模块）、持久化格式细节（`storage`）、平台适配（`platform`）。

### 公开边界与端口

- `main.ts` / `bootstrap.ts`：`main.ts` 只调用 `bootstrapDesktop()`；`bootstrap.ts` 负责启动编排与 `allowFakeModel` / preload / 测试 IPC 接缝，正式默认不启用 fake。
- `preload.ts` / `app/ipc/desktop-preload.ts`：正式 preload 经 `createDesktopBridge()` 暴露固定桥（无 `testHarness`）；测试 Harness preload 位于 `apps/desktop/test/harness/`，经测试脚本构建到 `.harness/`。preload 经 esbuild 压缩并保留名称，见 `apps/desktop/scripts/build-preload.ts`。
- `app/profile-controller.ts`：Profile 生命周期实现，实现 `kernel/contracts/controller.ts` 的 `ProfileController`。
- `app/profile-resources.ts`：唯一组装完整 `ProfileResources` 的地方；领域只接收窄 facet。
- `app/lifecycle/registry.ts`：跨域退出顺序与依赖。
- `app/guarded-operation.ts`：泛型 guarded operation 管线。
- `app/diagnostics.ts` / `diagnostics-log.ts` / `diagnostics-menu.ts`：有界脱敏诊断快照、JSONL 日志轮转与原生查看/导出入口；`platform/ipc/ipc-observer.ts` 只汇报 IPC 拒绝/失败计数。字段与使用方式见 [诊断、错误与策略参考](../reference/policies-and-diagnostics.md)。
- 领域 `*-ipc.ts` 适配器可调用 `app/privileged-actions/`；非适配器禁止导入 `app/`。

### 依赖方向

`app → domains / storage / platform / profile / kernel`；不得被非适配器领域反向导入。`kernel/contracts` 对领域只允许 `import type`。

### 拥有的数据/生命周期

App 状态机、窗口引用、ProfileController、主服务（插件宿主、Runtime resolver、process host、native、speech、storage）、Profile 生命周期状态机。

### 核心不变量与失败模式

- 启动失败逆序清理已创建资源；退出失败保留游标可重试/取消/强制 finalize。退出失败同时记录脱敏 `quit_failure` 诊断事件。
- 单实例锁与 host profile 解析发生在 ready 前；测试 userData 必须在临时目录前缀下。
- `--background`/`--hidden` 在存在托盘或 macOS Dock 恢复入口时以无窗口方式进入 ready；托盘创建失败在非 macOS 回退创建可见窗口，macOS 保留 Dock fallback；托盘/Dock/`second-instance` 经 `restoreWindow` 创建或显示窗口。托盘菜单提供可选“登录时启动（后台）”。有启用日程且无可用窗口时退出确认 fail-closed（取消退出），不为了弹窗新建窗口；详见 [ADR-0031](../adr/0031-schedules-and-automation.md)。
- 诊断只记录固定 token 字段与计数；任何路径/凭据/自由文本被替换为 `redacted`；诊断或日志写入失败绝不阻塞启动、IPC 或退出。
- 启动首屏不等待内置运行环境自检；`AppLayout` 异步挂载全局运行环境 toast，启动自检不显示检测/加载或成功 toast，`ready`/`unprepared`/`unsupported`/`cancelled` 与读取失败等静默结果不创建 toast，仅内置运行环境真正失败/准备中时呈现全局持久错误/进度提示；可重试失败仅提供“修复”（执行阶段失败文案提示检查磁盘空间或权限后重试），不可重试失败由主进程诊断消息给出“请重装应用”指引并提供“稍后处理”，准备中允许取消；迟到读取/操作响应受状态代际保护，不覆盖更新的推送状态（含 `preparing` 进度与 rejected 响应）；不把应用 Runtime 或进程沙箱状态混入同一修复入口（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- IPC 只绑定可信窗口与文档，重复 dispose 幂等；Harness IPC disposer 与普通窗口 IPC 同一生命周期释放。
- 正式装配拒绝 fake 运行，旧 fake 任务/来源的继续、分支与自动化执行在 main 侧拒绝；Profile 打开/恢复时的中断修复、问题与审批清理以及退出清理跳过旧 fake 任务与会话；Harness 才开启测试替身。详见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)。

### 测试与扩展

`lifecycle-registry.test.ts`、`guarded-operation.test.ts`、`ipc-boundary-guards.test.ts`、`ipc-confirmation.test.ts`、`profile-state-machine.test.ts`、`lifecycle` 状态机测试。
新增授权动作放 `kernel/policy` 纯策略 + `app/privileged-actions` 组装，并同步权限矩阵与确认测试。

文档：[架构总览与进程模型](../architecture/overview.md)、[授权与权限矩阵](../architecture/authorization.md)、[生命周期](../architecture/lifecycle.md)。

## kernel（契约、错误与授权策略）

**责任范围**：纯类型端口 `contracts/profile.ts`、`contracts/controller.ts`；结构化领域错误 `errors/domain-error.ts`；不可信文本转义与确认请求构造的纯策略 `policy/`。
**不拥有**：Electron 窗口、存储实现、领域服务实例。

- `kernel/contracts/profile.ts`：`ProfileScopeResources`、`ProjectResources`、`WorkspaceResources`、`ConversationResources`、`ModelChatResources`、`ExecutionResources`、`CapabilityResources`、`ProfileScopePort`、`TaskApi`、`PluginRuntime`、`LocalIdentity`；组合视图命名为 `ProfileResourceSet`，由 app 别名为 `ProfileResources`。
- `kernel/contracts/controller.ts`：`ProfileController` 与 `TransientResources` 端口。
- `kernel/errors/domain-error.ts`：`LocalOperationError`、`OperationCancelledError`、`ModelUnavailableError`、`RevisionConflict`、`StorageRecoveryError`、`domainErrorCode`。
- `kernel/policy/index.ts`：确认策略与 `TrustedConfirmation` 类型。

依赖规则：

- `kernel/policy`、`kernel/errors` 不依赖领域或 `app/`。
- `kernel/contracts` 引用领域类型必须 `import type`，且不可在运行时依赖领域实现（见 `scripts/check-architecture.mjs`）。

不变量：

- `TrustedConfirmation` 只由 main 实现，Renderer 没有决策入口。
- 不可信文本进入确认前转义控制字符、换行与双向控制符。
- 领域错误公共消息从 `LocalOperationError` 派生；`domainCategory` 用于日志与错误目录（见 [诊断、错误与策略参考](../reference/policies-and-diagnostics.md)）。

测试与扩展：`guarded-operation.test.ts`（泛型资源管线）、`domain-error` 相关测试；新增确认种类需更新 `TrustedConfirmationKind`、对应策略函数、权限矩阵与测试。

## platform

**责任范围**：Electron/Node 平台适配器：主运行时解析与 payload 验证、进程宿主与 worker、多平台沙箱（Windows runner/进程）、网络出站代理、IPC 注册/预加载校验基础设施、可信窗口策略、打包资源声明。
**不拥有**：业务授权策略（kernel/policy/app）、领域规则。

关键文件：

- `ipc/ipc-registration.ts`：sender/URL/参数校验、错误脱敏与 handler dispose。
- `ipc/preload-invoke.ts`：preload 侧 DTO 校验与固定方法映射；正式 preload 与独立测试 Harness preload 共用该基础设施，Harness 仅通过固定窄通道追加 `testHarness`（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- `electron/window-policy.ts`：可信文档匹配、权限/请求/导航/预览窗口策略。
- `resources/packaged-resources.ts`：worker/static/module 资源清单。
- `primary-runtime/`：目标平台/架构定义、运行时解析器、payload 哈希验证；`status()` 轻量校验清单锚点/兼容性/清单结构与入口存在性，`resolve()`/`prepare()` 保留全量逐字节 SHA-256 与发布前烟测/复核，轻量检查、完整 inspection 与准备 job 单飞并协调取消；内置源缺失/完整性/不兼容失败不可重试并引导重装，已安装 payload 或准备阶段 profile 目录/staging 复制校验等本地失败可重试，悬空/循环符号链接、符号链接目标嵌套 `ENOTDIR`、符号链接 manifest 以及源根目录被普通文件替换等场景转为受控 `missing`/`integrity` 文案且不泄漏路径（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- `process/`：ProcessHost、process-tools、worker、平台 PTY 适配。
- `sandbox/`：macOS/Windows 沙箱与受限 token 进程。
- `network/`：出站代理环境与安装。

依赖规则：`platform` 不得引用 `app/`；`kernel` 契约对领域只允许 type-only 引用。平台条件留在适配器，不在领域散落。

不变量：

- IPC 注册校验 sender、senderFrame、可信文档 URL、参数个数；错误只透传 `LocalOperationError` 消息。
- 打包资源哈希/供应链固定；Windows 沙箱与 ConPTY 差异由适配器处理。
- 内置运行环境轻量状态校验不读取 payload 字节；真正使用或准备运行环境前仍完成全量哈希校验并保留首次使用自动准备语义；诊断文案受控且不暴露路径、命令或子进程输出（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- 文件路径 canonical 身份统一使用 native realpath 长路径。
- Windows 控制子进程的 fd 7 管道使用 overlapped 模式。
- 出站代理仅接受 HTTP(S) 代理；无效或不受支持的代理环境变量安全回退为直连或由显式协议代理覆盖，并按变量名/原因写入主进程诊断（不输出原始 URL），Runtime 进程不重复告警。
- 出站代理 finalizer 在退出时释放。

测试入口：`packaging-target.test.ts`、`preview-window-policy.test.ts`、`ipc-boundary-guards.test.ts`、`broker-boundaries.test.ts`、`ptc-result-transfer.test.ts`、`windows-sandbox.test.ts`（Windows 平台）。

相关：[架构总览与进程模型](../architecture/overview.md)、[平台适配 ADR](../adr/0001-runtime-trust-and-platform.md)。

## profile

**责任范围**：Profile 目录定位与格式初始化（`directory.ts`）、Profile 生命周期状态机（`profile-state-machine.ts`）。
**不拥有**：Electron 窗口、Profile 服务创建（`app/profile-controller.ts`）与领域业务。

- `directory.ts`：`hostProfile(argv)`、`localDirectory(userData, identity)`、`initializeProfile`、`LocalIdentity`。
- `profile-state-machine.ts`：`transitionProfileLifecycle` 纯函数与单实例状态机 harness。

数据与不变量：

- Profile 名称来自 host 参数，不允许 Renderer 指定目录；目录名为 SHA-256。
- 空目录初始化写入 `store-format`（`wx`、`0600`）；`conversation-v1` 归档后重建；未知格式/缺 marker 保留并报错。
- 状态机相位与正交字段统一管理；非法转移抛错，不静默修正。

测试入口：`apps/desktop/test/profile-state-machine.test.ts`、`profile-storage.test.ts`、`test/fixtures/inbox.ts`。

文档：[生命周期](../architecture/lifecycle.md)、[存储与恢复](../architecture/storage.md)。

## storage

**责任范围**：Profile 持久化基础设施：DurableStore、envelope、原子 JSON、文件摘要、路径 containment、凭据存储、备份/恢复、runtime probe 存储、本地错误兼容导出。
**不拥有**：业务 schema（各领域/profile）、Electron 窗口与生命周期（app）。

关键文件：

- `durable-store.ts`：revision 冲突、临时文件原子替换、onWriteFailure 冻结与恢复。
- `envelope.ts` / `storage-format.ts`：版本化编解码与格式登记。
- `atomic-json.ts` / `fs-sync.ts` / `file-digest.ts`：同步持久化与哈希。
- `local-files.ts`：Blob 导入限额、读取、目录授权目标与项目文件夹名校验。
- `local-backup.ts`：format 5 备份、校验与隔离恢复。
- `credential-storage.ts`：受保护存储探测与加解密接口；模型 Provider（`models.json`）与 Web 搜索（`web-search.json`）的明文 API Key 不走此接口，由各自服务直接保存在 Profile 本机配置文件中（见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)）。
- `runtime-probe-checkpoints.ts` / `runtime-probe-store.ts`：Runtime probe 检查点存储（`shell-state.json`，仅用于自动化测试与内部排障，设置页不展示探针入口）。
- `profile-storage-schema.ts`、`project-state.ts`、`ui-preferences.ts`：Profile 业务 schema/状态辅助；项目打开文件夹时原子创建项目、首条目录授权与只读文件夹摘要（`folder`），同一规范文件夹复用已有项目。`local-files.ts` 的 `deleteBlob` 仅删除经项目命名空间校验的不可变 artifact；会话删除的墓碑与独占 Blob 清理见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。`web-search` 设置存储使用显式 `key: string|null` 明文保存搜索 API Key（`0600` 文件、不进入备份），兼容旧 DeepSeek Messages 配置并迁移到通用搜索 provider，旧 `encrypted` 密文归一化丢弃为 `key: null`，见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)。

不变量：

- 写入失败冻结存储，必须显式 `recover()` 核对；释放失败保留游标、不重复 close。
- 备份校验大小/哈希/归属/引用闭合；恢复不自动激活目录授权或执行所有权。
- 不迁移未知格式；旧 `conversation-v1` 归档后重新初始化。旧 Profile 的已移除设置字段在打开时由领域校验归一化：执行设置删除 `maxParallelToolCalls`、`allowParallelInProgress` 与 `userQuestions`，忽略旧的最大活跃子代理/最大嵌套深度并固定回填为 `64` / `2`，界面偏好删除已退役的 `density`（紧凑布局固定为默认，不再可通过偏好切换），模型 Provider 删除 `listing`/`retryPolicy`/`modelsMaxAgeMs` 以及旧 `encrypted` 密文并将缺失的 `key` 置 `null`，Web 搜索删除旧 `encrypted` 密文并将缺失的 `key` 置 `null`；`DurableStore` 磁盘漂移校验与备份收集均比较归一化后的已确认状态，使首次确认写入安全落盘清理旧字段，见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)、[ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)。旧任务的 `mode` 与 `ChatDocument.mode` 仅兼容读取，不删除字段、不新增迁移；产品写路径剥离 mode（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- 打开/恢复时修复中断任务与清理问题/审批在正式装配中跳过旧 fake 任务与会话，避免修改只读历史（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- 路径 containment 检查覆盖符号链接/逃逸。

测试入口：`profile-storage.test.ts`、`conversation-history.test.ts`、`session-journal.test.ts`、`resource-reader.test.ts`、`pnpm test:storage`。

文档：[存储与恢复](../architecture/storage.md)。
