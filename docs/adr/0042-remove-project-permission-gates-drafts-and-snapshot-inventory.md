# ADR-0042: 移除项目级模型发送/浏览器开关、项目草稿与文件快照清单

- 状态：已接受（后续修订：2027-01-02 开发期旧兼容清理）
- 日期：2027-01-01
- 影响范围：`packages/shared/src/shell/local.ts`、`packages/shared/src/tasks/task-state.ts`、`apps/desktop/src/storage/*`、`apps/desktop/src/kernel/policy/*`、`apps/desktop/src/capabilities/browser/*`、`apps/desktop/src/execution/*`、`apps/desktop/src/automation/schedules/*`、`apps/desktop/src/app/*`、`apps/desktop/src/sessions/*`、`apps/renderer/src/workbench/project-settings*.tsx`、`apps/renderer/src/settings/browser-settings.tsx`、测试与文档

## 背景

项目级权限此前包含 `fileAccess`、`modelSend` 与 `browserAccess` 三个开关，但后两者与已有能力模型重复且造成错误拒绝：

- 真实模型发送已由模型配置/凭据、模型路由确认与 main 原生确认保护；项目级 `modelSend` 让刚打开的项目无法直接使用已配置模型，旧任务/子 Agent 还固化一份可能过时的权限快照，产生不合时宜的“未开启模型发送权限”错误。
- 浏览器能力已由内置 `general` 插件注册工具、全局 `browserEnabled` 设置、动作策略与原生确认保护；项目级 `browserAccess` 使同一内置能力出现第二套授权来源，且默认关闭与“内置插件对每个项目可用”的产品定位冲突。
- 项目草稿是项目设置“内容”页签中的低频编辑区，与聊天结构化草稿/附件语义无关，却占用项目状态、IPC、artifact 清理和备份兼容字段。
- 项目文件快照批量导入（`importDirectory`）与项目设置中的只读文件快照清单只服务于批量快照管理；聊天文件引用、图片附件、浏览器上传/下载仍需要内部 `project.files` 记录与读取能力，不能一并删除。

这是开发中的项目，不保留旧 Profile、旧任务或旧备份兼容：当前权限、`projects.json`、任务/子 Agent/actor/fork 记录与备份 manifest 均使用精确当前 schema；旧 `permissions.modelSend`/`browserAccess`、`draft`、旧 `authorization` 字段以及含旧 draft Blob 的旧备份会被精确校验拒绝，需要时直接清理本地 Profile/备份。

## 决策

- **项目权限只保留 `fileAccess`。** `PermissionsSchema`（项目权限与任务/子代理 authorization 共用）改为精确 `{ fileAccess: boolean }`；`ProjectPermissions` 只保留 `fileAccess`。移除 `modelSend`/`browserAccess` 相关字段、策略类型、确认文案、IPC/授权拒绝、工具可见性过滤与待办错误文案（删除 `MODEL_SEND_UNAUTHORIZED_MESSAGE` 与 `model_send_unauthorized`/`model_permission_revoked` 路径）。模型发送继续校验模型配置、API Key、模型路由漂移与原生确认；真实模型任务、日程、MCP 事件触发器、子 Agent、fork、turn 与队列命令不再被项目级/任务级模型发送开关拒绝。
- **浏览器能力归属内置 `general` 插件与全局设置。** 浏览器工具从注册表固定对角色可见，不再受项目级 `browserAccess` 或任务 `authorization.browserAccess` 门控；`hidden`/不可用仍由内置插件注册、全局 `browserEnabled` 设置、动作策略与 `browserEnabled` 原生确认/关闭清理控制。移除浏览器 IPC、导入、打开、续接、broker permissions 中的 `browserAccess` 条件；保留并恢复原有 `fileAccess` 约束：`ownerPermissionsChanged`、下载导入与 `brokerPermissions.browser` 以及浏览器 IPC 视图/截图/控制操作均检查项目 `permissions.fileAccess` 与 `child?.work?.subagent?.authorization ?? task.authorization` 的 `fileAccess !== false`，上传已有输入文件、下载写入会话目录、截图/图片附件读取与裁剪、附件导入等仍受项目与任务/子代理 `fileAccess` 约束。浏览器设置/资源空状态文案不再要求“在项目中授权浏览器”。
- **移除项目草稿。** 删除 `LocalProject.draftId`、`saveDraft`/`loadDraft` shared 方法与本地 IPC、`ProjectState.draft`、Renderer 草稿 controller/加载/冲突/保存状态、项目设置草稿编辑区、artifact 清理与备份中的 draft 引用记录。当前 `ProjectsStateSchema` 精确拒绝旧 `draft` 字段，不保留旧 `projects.json`/旧备份兼容；聊天结构化草稿（会话 Journal `draft:` 与 `SavedChatDraft`）保持独立、不受影响。
- **移除文件快照清单与批量导入。** 删除项目设置“内容”页签中的 `ProjectFileSection`、`ProjectGrantSection` 的“导入快照”菜单项、`importDirectory` shared 方法/IPC/`ProjectResources` 接口、`storage/project-state.ts` 的批量导入链路与 `storage/local-files.ts` 的 `importGrant` 死代码。保留内部 `project.files` 记录、`LocalFileSchema`、读取与校验链路，用于聊天图片附件/聊天文件引用（含单个文件路径导入 `importSelectedFile`）、浏览器上传/下载及 artifact 备份与项目删除清理；当前 `project.files` 记录按精确 schema 保留并校验，不因功能移除静默丢失。
- **项目设置对话框仅保留访问内容。** 移除项目设置“内容”页签、Tabs 与草稿/文件清单组件后，对话框直接展示项目权限（仅“文件访问”开关）、目录授权（授权/撤销，不再有导入快照）和删除项目危险操作，保留常驻模态 Dialog、焦点返回、懒加载 loading 状态、已撤销目录弱化与键盘可访问性。同步删除不再使用的 project settings CSS。
- **精确当前 schema，不保留旧数据/旧备份兼容。**
  - `PermissionsSchema` 精确为 `{ fileAccess: boolean }`；项目权限、任务/子代理/actor/fork authorization 与 IPC DTO 都直接拒绝 `modelSend`/`browserAccess` 等旧字段。
  - `storage/profile-storage-schema.ts` 删除 legacy 项目/权限 schema 与归一化函数；Profile 打开的 `projects.json` 校验直接使用当前 `ProjectsStateSchema`，`collectBackup` 也使用同一精确 schema，保留原始合法字节写入与现有 `project.files` 引用收集，但不再兼容旧 `draft` 字段、旧权限字段或旧 manifest 中的额外 draft Blob；`verifyFiles` 的精确 manifest 校验保持不变。
  - `packages/shared/src/tasks/task-state.ts` 删除 `normalizeLegacyTaskAuthorization`（及旧权限 helper），`parseTaskState`、`history-pin.ts` 的 `parseForkSeed`/`parseForkRecord`、任务与 actor checkpoint 读取恢复严格 `parseDto`；旧任务/子 Agent/actor/fork 记录中的旧 authorization 字段由精确 schema 拒绝。
- **文档与文案同步。** 更新授权矩阵、存储/备份兼容、测试策略、术语表、工作台/自动化模块文档、开发手册以及仍描述三个项目开关、项目草稿或导入快照的旧 ADR（0005/0019/0031 等），并新增本 ADR。

## 替代方案

- **保留字段但忽略其值**：`projects.json` 与任务 authorization 继续膨胀并持续暴露无用开关，IPC/确认文案仍可能误导；也不采用读取归一化 + 新写入清理，而是直接移除字段并由精确 schema 拒绝旧字段。
- **把 `modelSend`/`browserAccess` 移到默认 `true`**：仍需维护双份权限状态与旧任务继承语义，且无法消除 UI 开关与“为何此处可关闭”的困惑；直接移除并统一到模型配置/全局浏览器设置。
- **把浏览器工具按项目 `fileAccess` 或 `browserEnabled` 从工具目录隐藏**：会混合“工具存在”与“执行可用”语义；工具保留在内置目录，执行时由全局设置、动作策略与文件操作检查 fail-closed，文件上传/下载仍逐次重验 `fileAccess`。
- **保留旧数据归一化与旧备份兼容**：开发阶段不需要旧 Profile/旧任务/旧备份兼容，额外 legacy schema 与归一化层会增加维护面并掩盖旧字段；直接使用精确当前 schema，旧字段与旧备份由校验拒绝，需要时清理本地数据。
- **删除整个 `project.files`**：会破坏聊天文件引用、图片附件、浏览器上传下载与跨会话 Blob 引用；只移除批量导入/清单展示链路，保留内部文件记录与读取能力。
- **保留空“内容”页签或只隐藏控件**：仍保留死路由、查询/状态和可访问性噪音；直接删除 Tabs/组件/样式/状态并在浏览器测试中断言不存在。

## 后果

- 正向：项目设置只保留必要授权；模型任务/日程/子 Agent/fork 不再因冗余项目开关失败；浏览器能力由内置插件与全局设置统一控制；项目草稿和批量快照功能、IPC、存储写入与死代码被移除；当前 schema 与校验逻辑保持单一精确来源。
- 成本与不兼容：开发阶段不保留旧 Profile/旧任务/旧备份兼容；旧 `projects.json` 的 `modelSend`/`browserAccess`/`draft`、旧任务/actor/fork authorization 字段以及含旧 draft Blob 的旧备份会被当前精确 schema 或严格 manifest 校验拒绝，需要时清理本地 Profile/备份。`projects.json` 与任务/actor/fork 读取直接使用当前精确 schema；备份仍保留原始合法字节与 `project.files` 引用收集，精确 manifest 校验拒绝未引用文件；旧批量快照记录作为保留的 `project.files` 继续可用或随项目/授权撤销清理。
- 不变量：新写入的项目权限/任务 authorization 仅含 `fileAccess`；`ProjectsStateSchema`/`PermissionsSchema`/`TaskStateSchema` 仍精确拒绝未知字段；模型发送继续要求有效模型配置/凭据、路由一致与原生确认；浏览器执行继续要求全局 `browserEnabled`、动作策略与原生确认，浏览器会话守卫/下载导入/工具权限/截图附件/上传下载继续检查项目与任务/子代理 `fileAccess`；内部 `project.files` 的聊天引用、附件与备份引用闭合不被破坏；项目设置对话框保持模态、焦点返回与可访问 loading。

## 验证

- `apps/desktop/test/profile-storage.test.ts`：当前 `projects.json` 精确 schema 下文件引用读取、当前备份/恢复，以及旧权限字段、`draft`、`density`、旧执行设置字段与越界子代理上限被精确 schema 拒绝；当前偏好与执行设置可正常持久化。
- `apps/desktop/test/browser-permission.test.ts`：内置 general 插件工具可见性、全局 `browserEnabled` 开关下 `brokerPermissions` 行为，项目与任务/子代理 `fileAccess` 关闭或拒绝时浏览器会话守卫、下载导入及浏览器权限均拒绝；授权下载仍可写入会话目录。
- `apps/desktop/test/{execution-guards,ipc-boundary-guards,ipc-confirmation,automation-api,schedule-*,capability-authorization}.test.ts`：模型任务/日程/事件触发器/子 Agent/fork 无 `modelSend` 仍可执行与确认，权限确认仅文件访问，旧拒绝文案消失。
- Renderer `apps/renderer/test/browser/settings-pages.test.tsx`：项目设置仅“文件访问”开关、无模型发送/浏览器访问开关、无内容页签/草稿/文件快照清单/导入快照菜单。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:architecture`、`pnpm check:docs` 及必要自查。

## 后续修订：开发期旧兼容清理（2027-01-02）

该修订继续沿用本 ADR“开发阶段不保留旧 Profile/旧任务/旧备份兼容、按精确当前 schema 拒绝”的原则，并将上一轮尚未清理的旧归一化、默认回退、归档与兼容入口一并移除。以下决定取代前文或旧 ADR 中的相应兼容表述：

- **Profile 初始化不再归档不兼容格式。** `storage/storage-format.ts` 保持 `PROFILE_FORMAT = conversation-v2\n`、`BACKUP_FORMAT = 5`、`DURABLE_STORE_VERSION = 1`；删除 `RETIRED_PROFILE_FORMATS`/`archiveProfile`。`initializeProfile` 对已有非 `conversation-v2` 目录或缺少格式标记的目录直接报错并保留原文件，不归档 `conversation-v1`，错误提示清理 Profile 数据或从已验证备份恢复；[ADR-0004](0004-storage-journal-and-recovery.md) 的旧归档流程由本修订取代。
- **全部 Profile store 与备份使用精确当前 schema。** `ProjectsStateSchema`/`PreferencesStateSchema`/`ExecutionSettingsStateSchema` 不再归一化或丢弃旧字段；`ProjectStateSchema.networkAllowlist` 与 `SessionCatalog.projectSorts` 必填；`ui-preferences.json` 的 `density` 与执行设置已移除字段（含 `maxActiveSubagents`/`maxDepth`）均被拒绝；执行设置经 `parseExecutionSettings` 精确解析，默认值为 `{}`，子代理限额由 shared 固定部署常量 `64`/`2` 提供。`models.json` 删除旧 `encrypted`、缺失 `key`、`listing`/`retryPolicy`/`modelsMaxAgeMs` 的归一化；`web-search.json` 删除旧 DeepSeek Messages 配置与旧 `encrypted`/缺失 `key` 的归一化；`automation-api.json` 精确 schema 拒绝 `manageSchedules`；`normalizeModelRegistryState` 等旧归一化迁移函数删除。`collectBackup` 按精确 schema 收集与校验，`schedule-history.json` 仅在存在时收集（缺失合法，不是旧备份空历史兼容），`projects.json` 缺失仍返回空当前状态；`UnsupportedBackupError` 消息统一为“旧备份格式不兼容当前版本。”。
- **模型路由与 PTC 精确校验。** `ModelRouteSchema` 移除 `retryPolicy`（`RetryPolicySchema` 仅接受 `{ mode: 'normal' }`），`RecordedModelRouteSchema = ModelRouteSnapshotSchema` 拒绝旧 full route 记录；`sameModelRoute` 不再忽略缺失 `reasoningCapability`，`supportsReasoningLevel` 在无能力时返回 `false`，Renderer 不保留未知显式档位；`reasoningCapability` 仍是当前可选字段，缺省表示能力未解析而非旧数据兼容。`PtcSettingsInputSchema = PtcUserSettingsSchema` 拒绝旧完整对象；PTC worker `parseWorkerLimits` 仅接受 JSON limits，不再接受旧数字字节参数。详见 [ADR-0041](0041-model-reasoning-capability-and-pi-levels.md) 与 [ADR-0010](0010-packaging-supply-chain-and-third-party.md) 的后续修订。
- **Schedule、事件触发器与白名单精确校验。** `ScheduleTask.completedRuns`、`ScheduleEventTrigger.completedRuns`、`SchedulePendingLaunch.source` 必填；持久化目标（`session` 除外）的 `networkAllowlist` 必填，旧 `{ projectId, sessionId, ... }` 记录及缺失字段被精确 schema 拒绝，不再兼容 `sessionId`、归一化旧白名单为 `[]` 或回退项目白名单；顶层 `eventTriggers` 必填（初始 `[]`），`SessionSourceSchema.mode` 必填，历史记录含 `command` 时必须同时提供 `executionKind`（无 `command` 时禁止 `executionKind`），Renderer 只渲染显式 `executionKind` 不再默认 `command`，执行模式未解析时保持未知而不回退 `real`。`parseScheduleState`/`parseScheduleHistoryState` 只做精确解析，不读时钟、不写盘。详见 [ADR-0031](0031-schedules-and-automation.md)、[ADR-0036](0036-local-trigger-interface.md)、[ADR-0043](0043-sandbox-runtime-full-migration.md) 的后续修订。
- **删除旧 fake 只读兼容与旧草稿字段。** 删除 `legacy-fake.ts`；`allowFakeModel` 收敛为组合根策略：组合根创建 Profile 资源时注入 `executionPolicy.allowFakeModel`（正式 `bootstrapDesktop()` 默认 fail-closed，仅测试 Harness 与测试夹具在组合根显式开启），领域动作、IPC 与 guarded action 统一读取该资源，不再接受逐调用选项或生产环境开关。正式入口按 `agent.mode === 'fake'` 与资源策略拒绝 fake 执行，Profile 修复/问题检查/审批不再跳过旧 fake；Renderer 删除 `legacyFakeReadOnly`、只读提示与禁用逻辑。`ChatDocument`/`ChatPrepareInput` 删除 `mode`，旧草稿携带 `mode` 由精确 schema 拒绝；任务 schema 删除 `inbox`/`outbox`，会话日志的旧 `delivery/record` 操作类型与对应字段映射一并移除；`TaskState`/`PiState` 的 `mode` 字段仍保留用于执行记录与测试 Harness 判断。详见 [ADR-0006](0006-execution-and-model-runtime.md) 的后续修订。
- **删除剩余旧入口与兼容回退。** 删除旧 worktree metadata 无 metadata 回退、旧 catalog 缺失 `projectSorts` 兼容、旧审批 parent 推断、`/settings?tab=plugins` 重定向（现停留在设置页）、Windows 沙箱旧“取消”消息兼容、旧 tool observation 文案。插件管理器按精确 `PluginStateSchema` 校验，旧 v1/legacy 记录与缺失身份等被拒绝而非丢弃；手动 MCP 删除旧 `authScope`/`oauth` 与 `configRevision` 缺省兜底，旧记录由精确 schema 拒绝，MCP 连接删除自定义 legacy probe/reconnect 兼容分支，保留 MCP SDK 当前自动协议协商、正常重试/心跳/诊断/工具刷新与 `.codex-plugin`/`legacy-codex` 外部插件布局支持。提问服务删除 `timed` 模式、timeout/deadline/timedOutAt 状态与待办路径，`ask_user_question` 工具只保留前台持续等待（详见 [ADR-0019](0019-settings-and-ui-simplification.md)）。详见 [ADR-0030](0030-plugins-and-extensions.md)、[ADR-0039](0039-worktree-parity-with-opencode.md)、[ADR-0019](0019-settings-and-ui-simplification.md) 的后续修订。
- **兼容门面删除。** 删除 `apps/desktop/src/storage/local-error.ts` 与 `apps/desktop/src/execution/control/real-model-command-guard.ts`，源码与测试直接引用 `kernel/errors/domain-error.ts` 与 `execution/control/real-model-guard/index.ts`；错误分类与真实模型发送守卫契约不变。
- **不变量与验证。** 既有安全语义保持不变：正式环境 fail-closed 拒绝 fake，仅测试 Harness/测试夹具在组合根开启 `executionPolicy.allowFakeModel`；网络白名单 fail-closed、扩权原生确认、快照不随项目放宽；`.codex-plugin`/legacy-codex 布局与 MCP SDK 自动协议协商继续兼容；`eventTriggers` 与 `SessionSourceSchema.mode` 必填（`eventTriggers` 初始 `[]`），带 `command` 的历史记录必须带 `executionKind`，`reasoningCapability` 等当前可选字段保留；审批摘要不再列出固定子代理限额。相应回归见 `profile-storage.test.ts`、`storage-format.test.ts`、`model-registry.test.ts`、`model-reasoning.test.ts`、`model-switch-commit.test.ts`、`session-sort.test.ts`、`worktree-remove.test.ts`、`agent-plugin.test.ts`、`mcp-settings.test.ts`、`automation-api.test.ts`、`schedule-*.test.ts`、`session-journal.test.ts`、`capability-authorization.test.ts`、`legacy-fake-readonly.test.ts`、`plugin-workspace.test.tsx` 与 `settings-simplification.test.ts`。
