# ADR-0042: 移除项目级模型发送/浏览器开关、项目草稿与文件快照清单

- 状态：已接受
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

- `apps/desktop/test/profile-storage.test.ts`：当前 `projects.json` 精确 schema 下文件引用读取、当前备份/恢复，以及旧权限字段和 `draft` 字段被精确 schema 拒绝；既有偏好/执行设置 legacy 行为继续保留覆盖。
- `apps/desktop/test/browser-permission.test.ts`：内置 general 插件工具可见性、全局 `browserEnabled` 开关下 `brokerPermissions` 行为，项目与任务/子代理 `fileAccess` 关闭或拒绝时浏览器会话守卫、下载导入及浏览器权限均拒绝；授权下载仍可写入会话目录。
- `apps/desktop/test/{execution-guards,ipc-boundary-guards,ipc-confirmation,automation-api,schedule-*,capability-authorization}.test.ts`：模型任务/日程/事件触发器/子 Agent/fork 无 `modelSend` 仍可执行与确认，权限确认仅文件访问，旧拒绝文案消失。
- Renderer `apps/renderer/test/browser/settings-pages.test.tsx`：项目设置仅“文件访问”开关、无模型发送/浏览器访问开关、无内容页签/草稿/文件快照清单/导入快照菜单。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:architecture`、`pnpm check:docs` 及必要自查。
