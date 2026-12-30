# 存储与恢复

## 目录布局

Profile 目录位于 `<userData>/profiles/<sha256(profileId)>/`，布局摘要：

```text
store-format                   业务格式标记（conversation-v2）
projects.json                  项目、目录授权、文件引用（DurableStore v2）
ui-preferences.json            本机界面偏好
execution-settings.json        执行设置
models.json                    模型 Provider 配置与明文 API Key（DurableStore v1；本机私有文件，不进入备份）
web-search.json                网页检索配置与明文 API Key（DurableStore v1；本机私有文件，不进入备份）
schedules.json                 日程、目标、事件触发器与内嵌运行摘要（DurableStore v1；旧 sessionId 读取归一化不写盘）
automation-api.json            本机触发接口设置、tokenHint 与加密 token（DurableStore v1；不进入备份）
schedule-history.json          独立运行历史与 worktree 清理状态（DurableStore v1；最多 5000 条）
artifacts/<projectId>/         不可变内容 Blob 与 partial 文件
attachments/v1/objects/        规范化图片（按哈希寻址）
attachments/v1/sources/        图片来源记录
sessions-v2/                   会话日志、storage.json、可重建索引
cache/                         可重建缓存（请求图片、搜索输出等）
```

完整说明见 [reference/storage-layout.md](../reference/storage-layout.md)。

## 写入不变量

- 格式版本集中在 `storage/storage-format.ts`：`PROFILE_FORMAT`、`BACKUP_FORMAT`、`DURABLE_STORE_VERSION`。
- `storage/envelope.ts` 单点编解码；`durable-store.ts` 以临时文件 + 原子替换提交，revision 冲突返回 `RevisionConflict`。磁盘漂移检查比较领域校验/归一化后的已确认状态，旧 Profile 的已移除字段可在首次写入时清理（见 [ADR-0019](../adr/0019-settings-simplification.md)）。
- 任一业务文件写入失败触发 `onWriteFailure` 冻结存储：停止准入、标记 `recoveryRequired`，必须经 `recover()` 核对磁盘后才能继续（运行时由全局错误横幅中的一次性“重新加载本机数据”触发，见 [ADR-0040](../adr/0040-error-driven-storage-recovery.md)）；日程历史 upsert 失败 catch/report 并使启动对账失效，不中断已完成的 schedules 回执/启动提交，也不重复启动已提交的 pending 意图，恢复后由启动对账从 task/trigger runs（含 session timer runs）回填。
- `schedules.json` 与 `schedule-history.json` 在同一 schedule 串行队列内保留 revision 校验；`schedules.json` 额外持久化可选 policy、completedRuns（tasks 与 eventTriggers）、retryState、command/script target 与事件触发器 policy/pendingLaunch，旧盘缺失 completedRuns 归一化为 0；历史按 `runId` 幂等 upsert 并保留既有 readAt/archivedAt/worktree 清理元数据，记录 executionKind command/script 与 command 结果（exitCode/output≤8000/durationMs/timedOut/truncated，旧记录缺省 executionKind 兼容）；按完成/开始时间保留最新 5000 条并按 12 MiB UTF-8 JSON 记录字节预算裁剪（低于 16 MiB store 上限），cursor 使用 canonical instant 与统一时间+runId 比较器；支持 status/unread/unreadCount 与原子 markAll 置 readAt，prune 使用每 runId 字节缓存与未超限快速路径，并在启动对账补齐缺失记录；new-session create 完成前中断或残留 incomplete task 按 failed 回填不误记 launched，command/script pending（task 或 event trigger）中断记 failed「启动中断」（unknown side effect）且不重试，且不会调用 new-session inspect。
- `models.json` 由模型服务管理 Provider 元数据与明文 API Key（`0600` 文件、Profile `0700` 目录），Renderer 仅收到 `hasKey`；旧 `encrypted` 密文在归一化时丢弃、缺失 `key` 补 `null`，首次确认写入清理旧字段（见 [ADR-0038](../adr/0038-model-key-storage-without-session-toggle.md)）。
- `web-search.json` 由 Web 搜索服务管理搜索配置与明文 API Key（`0600` 文件、Profile `0700` 目录），Renderer 仅收到 `hasKey`；旧 DeepSeek Messages 配置迁移为 `anthropic-messages`，旧 `encrypted` 密文在归一化时丢弃、缺失 `key` 补 `null`，首次确认写入清理旧字段，编辑留空保留同绑定 Key，显式清除或绑定变化清除旧 Key（见 [ADR-0045](../adr/0045-web-search-plaintext-key-and-settings-simplification.md)）。
- `sealing`、`closing`、`releaseStage` 使释放可重试：已关闭 store 不重复关闭；失败保留游标。
- scope/generation 变化后旧请求立即失效。
- `automation-api.json` 设置包含 `{enabled, port}`，旧数据残留的 `manageSchedules` 读取归一化时剥离（不改其他字段、不自动写盘，首次确认保存提交后清理）；由 `automation/api/automation-api-storage.ts` 管理并注册 Profile handle drain/recover/close；受保护存储可用时 `tokenEncrypted` 为 OS 加密密文（明文不落盘），不可用时 token 仅当前 Profile credentials 内存保留、`tokenEncrypted=null`；同一 Profile 生命周期内 `recover()` 保留/重新加载当前记忆令牌（受保护密文可重新解密；memory-only token 留在 credentials 内存直到 Profile close/重开），`close()` 或重新打开 Profile 后释放内存令牌；`rotate` 生成并替换为新 token（清除旧 token、旧密文与旧 hint，并一次性返回新明文），`disable` 清除 token/hint 与密文并递增 revision；token/明文与配置文件不进入 local-backup，verify 不含设置与 token 且仍通过；新建 Profile 或从备份恢复后默认 disabled/无 token，重新打开已有受保护 Profile（reload）保留配置/密文，protected 存储可用时可恢复监听（resume），不可用时 `tokenConfigured=false` 且不启动；seal/reconcile/release 与 controller suspend/close 停止 HTTP 监听。

## 错误驱动的恢复入口

- “本地资源”设置页仅保留本地语音输入且不再常驻“本机存储与恢复”区域或“读取本地工作区/核对磁盘并恢复”按钮；正常启动、重开与挂起恢复自动从磁盘加载已确认状态并执行启动对账修复中断任务，自动通知继续驱动 `refreshLocalView`。
- 运行时仅在 IPC 返回显式 `StorageRecoveryError`（`domainCategory='storage-recovery'`）时，`AppLayout` 全局错误横幅显示“重新加载本机数据”唯一按钮；普通读取/操作错误保持既有错误提示与重试，不显示该按钮。IPC 公共边界只额外保留安全错误名称 `StorageRecoveryError`，不暴露 cause/路径/凭据；Renderer 只从 IPC 传输包装中的安全名称经 `ipcErrorCode` 识别类别，不接受未包装错误的自定义 `error.name`，也不匹配消息文案。
- 点击按钮用当前有效 snapshot 的 `{ scopeId, generation }` 经 `runLocal` 调用 `recoverLocalStorage` → main `controller.recover`；恢复期间禁用并阻止并发，失败保留旧 snapshot/横幅并可重试，成功清除错误/横幅并以新 `LocalSnapshot` 更新视图（scope/generation 变化清理草稿、偏好与资源缓存）。没有可用 snapshot 时不调用 IPC，提示重启应用后重试。
- 详见 [ADR-0040](../adr/0040-error-driven-storage-recovery.md)。

## 项目删除与恢复

- 项目永久删除（[ADR-0035](../adr/0035-project-deletion-lifecycle.md)）按固定顺序清理：取消项目级 approvals/processes/PTC/searches；`schedules.removeProject` 按项目过滤删除 `schedules.json` 任务/事件触发器与 `schedule-history.json` 历史（两个独立 store 各一次提交；拒绝 pendingLaunch/投递在途，Schedule 服务缺失走同过滤 fallback）；`deleteProjectSessions` 完成 tombstone/orphan 身份并清理 Journal/任务/Job/Workflow/偏好/未引用 artifacts；按 projectId 清理残留 UiPreferences（reading/resources，包含不存在会话）；清理剩余任务并关闭句柄后按真实 Journal 归属（session header projectId、journal project 目录、metadata/value 结构化 projectId、intent task 关联、draft key）删除项目拥有 session 日志，覆盖 actor/intent/fork:seed 等无 metadata projectId 条目；跨项目/宿主会话残留 fail-safe；安全删除 `artifacts/<projectId>/`；最后在项目行移除前再次完整校验 Journal 无项目归属并移除 `projects.json` 行、递增 revision 一次。项目行最后提交使部分失败保留可重试目标；tombstone、orphan、preferences、Journal session 与 artifacts 清理幂等，重试从剩余状态继续，无跨 store 回滚。磁盘项目文件夹与其他项目数据不删除。
- 预检在破坏前拒绝活动 Job/任务/子 Agent/排队输入/活动 Workflow/PTC/进程、日程/事件 pendingLaunch 或投递在途、跨项目 Journal 残留；确认取消、ProfileConfirmation 不可用/挂起 abort、revision mismatch 或 inspect/commit binding 漂移均不提交清理。删除后的 `schedule-history.json` 与备份 ownership 校验（schedules history、task/actor/chat/conversation/image 归属）不会因已删项目失败：项目删除会清理 actor/intent/fork 等残留，并在移除项目行前做完整归属校验；关闭后重新打开 Profile（reload）可加载剩余项目、日程与历史。
- 图片附件对象/来源收据是 profile-wide 内容寻址存储，不按项目清理；项目删除后未被引用的图片对象可能仍在磁盘残留，但不再被剩余状态引用、不会进入后续备份（仅收集仍被引用图片），也不属于本次项目数据清理承诺。

## 会话日志与索引

- `session-journal.ts` 追加事实事件与帧；未完成尾帧可恢复。
- journal 条目与可重建索引的 `session` location 固定使用 POSIX 分隔符；Windows 旧索引在打开时按 stale 重建。
- `conversation-history.ts` / `conversation-history-index.ts` 读日志、索引与游标；索引可重建，日志是事实来源。
- 同一条消息/历史分页的身份、继承与 fork 边界在读取时重验授权。

## 备份与恢复

- `local-backup.ts` 使用 `BACKUP_FORMAT = 5`，打包已提交状态及引用 Blob/图片，校验大小、哈希、归属与引用闭合；当前包含并校验 `schedules.json` 与 `schedule-history.json`（v1、16 MiB、合法 projectId/instant、executionKind/command 字段、policy/completedRuns/retryState、command/script target 与事件触发器 command/script/policy，history.projectId 必须属于当前项目集合否则 `Backup schedule history ownership mismatch`），旧备份缺少 `schedule-history.json` 可正常 verify/restore 为空历史；项目删除后备份只收集剩余项目数据与仍被引用图片；本机触发接口设置与 token 始终不包含在备份内（verify 仍通过）。
- 备份不包含模型配置与明文 API Key（`models.json`）、网页检索配置与明文 API Key（`web-search.json`）、可重建缓存或外部授权目录原始文件。
- 恢复写入新的隔离目录并生成待审查标记；不自动激活目录授权或执行所有权。
- 旧 `conversation-v1` Profile 启动时整体归档为同级备份目录后重新初始化；未知格式或缺少 marker 的数据保留并报错。

## 故障注入与测试

- 损坏/部分写/磁盘失败通过 `DurableStore` 故障注入测试覆盖。
- Golden/格式测试位于 `storage`、`session-journal`、`conversation-history` 相关测试文件。
- 真实 Electron 持久化与重启冒烟：`pnpm test:storage`。

ADR：[ADR-0004](../adr/0004-storage-format-backup-and-recovery.md)、[ADR-0005](../adr/0005-session-journal-and-history-pagination.md)、[ADR-0035](../adr/0035-project-deletion-lifecycle.md)、[ADR-0036](../adr/0036-local-automation-http-api.md)、[ADR-0037](../adr/0037-schedule-agent-management-background-and-api-management.md)、[ADR-0046](../adr/0046-local-trigger-interface-untrusted-input.md)、[ADR-0040](../adr/0040-error-driven-storage-recovery.md)。
