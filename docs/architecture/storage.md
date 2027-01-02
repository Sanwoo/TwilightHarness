# 存储、恢复与历史分页

## Profile 目录布局

Profile 目录位于 `<userData>/profiles/<sha256(profileId)>/`：

```text
├── store-format               # conversation-v2\n
├── projects.json              # DurableStore v2：项目、目录授权、项目网络白名单与内部文件引用
├── ui-preferences.json        # 界面偏好与 revision
├── execution-settings.json    # 执行设置（PTC/浏览器/审批等）与 revision
├── models.json                # 模型 Provider 配置与明文 API Key（DurableStore v1；本机私有文件，不进入备份）
├── web-search.json            # 网页检索配置与明文 API Key（DurableStore v1；本机私有文件，不进入备份）
├── speech.json                # 本地语音来源、识别语言与离线目录配置（DurableStore v1；本机私有文件，不进入备份）
├── mcp-settings.json          # MCP 手动/插件配置、秘密引用密文与 OAuth 令牌/客户端/端点元数据（DurableStore v1；手动与插件服务器分区；手动 OAuth wrapper 绑定 serverName+URL+OAuth 配置身份，删除/身份变化自动清理 refs；受保护存储不可用时秘密/令牌仅在 Profile 内存）
├── schedules.json             # 日程、目标、策略、command/script、MCP 事件触发器、显式网络白名单快照（含 []）与最近运行摘要（DurableStore v1；精确当前 schema）
├── schedule-history.json      # 独立运行历史/收件箱/worktree 清理状态与 command/script 有界输出（DurableStore v1；最新 5000 条且 ≤12 MiB 记录字节预算）
├── automation-api.json        # 本机触发接口设置、tokenHint 与 OS 加密 token 密文（DurableStore v1；不进入备份）
├── artifacts/<projectId>/     # 不可变内容 Blob；.partial 启动清理
├── attachments/v1/
│   ├── objects/               # 规范化图片，按哈希寻址
│   └── sources/               # 图片来源记录
├── sessions-v2/
│   ├── storage.json           # 日志/索引元数据
│   ├── *.jsonl / 日志分片     # 会话事实日志（含任务执行设置与可选任务网络白名单覆盖）
│   └── ...                    # 可重建索引
├── plugins/
│   ├── manager.json           # DurableStore v1 envelope：v2 插件记录、收据、marketplaces 名称→根目录绑定（最多 32 项）、hookDiagnostics（最多 64 条）与保留凭据归属
│   ├── cache/.staging/        # 原子写入临时目录；启动清理
│   ├── cache/git/.staging/    # Git 克隆临时目录；启动清理
│   ├── cache/git/<urlHash>/<commitSha>/  # 本地 marketplace Git 条目解析缓存（禁用 hooks/LFS/子模块）
│   ├── cache/<marketplace>/<name>/<version|unversioned>/<digest16>/  # 不可变 Agent Plugins 包快照（版本段仅保留安全字符，纯点号/前导点号被下划线替换；打开与安装/更新/移除后清理无记录引用的孤儿快照）
│   └── data/<hash(pluginId)>/ # PLUGIN_DATA 可写目录（卸载默认保留）
└── cache/                     # 可重建缓存（attachments/request-images、search-output 等）
```

Profile 外还有机器级共享的本地语音模型缓存 `<userData>/speech-models/sensevoice-int8/`（SenseVoice Small int8 + Silero VAD，固定文件 `model.int8.onnx`、`tokens.txt`、`silero_vad.onnx`），所有 Profile 复用同一份文件，不进入 Profile 备份；升级前位于旧 Profile 目录内的缓存保留不动但不自动迁移（见 [ADR-0038](../adr/0038-local-speech-model-cache.md)）。

## 写入不变量与格式登记

- 格式版本集中在 `storage/storage-format.ts`：`PROFILE_FORMAT = conversation-v2\n`、`BACKUP_FORMAT = 5`、`DURABLE_STORE_VERSION = 1`。
- `storage/envelope.ts` 单点编解码；`durable-store.ts` 以临时文件 + 原子替换提交，revision 冲突返回 `RevisionConflict`。磁盘漂移检查比较按精确当前 schema 解析后的已确认状态；已移除的旧字段会被精确 schema 校验拒绝，不再在首次写入时归一化清理（见 [ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。
- 任一业务文件写入失败触发 `onWriteFailure` 冻结存储：停止准入、标记 `recoveryRequired`，必须经 `recover()` 核对磁盘后才能继续（运行时由全局持久错误 toast 中的一次性“重新加载本机数据”触发，见 [ADR-0004](../adr/0004-storage-journal-and-recovery.md)）；日程历史 upsert 失败 catch/report 并使启动对账失效，不中断已完成的 schedules 回执/启动提交，也不重复启动已提交的 pending 意图，恢复后由启动对账从 task/trigger runs（含 session timer runs）回填。
- `schedules.json` 与 `schedule-history.json` 在同一 schedule 串行队列内保留 revision 校验；`schedules.json` 额外持久化可选 policy、tasks 与 eventTriggers 的必填 `completedRuns`、`pendingLaunch.source`、retryState、command/script target 与事件触发器 policy/pendingLaunch，顶层 `eventTriggers` 为必填数组（初始 `[]`）；旧盘缺失必填 `completedRuns`/`source`/`eventTriggers` 或旧 `sessionId` 结构会被精确 schema 拒绝，需清理本地数据或从已验证备份恢复。历史按 `runId` 幂等 upsert 并保留既有 readAt/archivedAt/worktree 清理元数据，记录 `command` 结果（exitCode/output≤8000/durationMs/timedOut/truncated）时必须同时记录 `executionKind`（command/script），无 `command` 时禁止 `executionKind`，按精确 schema 校验，Renderer 仅渲染显式 `executionKind`；按完成/开始时间保留最新 5000 条并按 12 MiB UTF-8 JSON 记录字节预算裁剪（低于 16 MiB store 上限），cursor 使用 canonical instant 与统一时间+runId 比较器；支持 status/unread/unreadCount 与原子 markAll 置 readAt，prune 使用每 runId 字节缓存与未超限快速路径，并在启动对账补齐缺失记录；new-session create 完成前中断或残留 incomplete task 按 failed 回填不误记 launched，command/script pending（task 或 event trigger）中断记 failed「启动中断」（unknown side effect）且不重试，且不会调用 new-session inspect。
- `models.json`（DurableStore v1）由模型服务管理 Provider 元数据与显式 `key: string | null` 明文 API Key（`0600` 文件、Profile `0700` 目录）；编辑留空保留已有 Key，删除 Provider 清除对应 Key，Renderer 仅收到 `hasKey`。存储按精确 `StateSchema` 校验，`key` 必填且不再接受旧 `encrypted` 密文或缺失 `key`；不兼容数据会被拒绝，需清理本地数据或从已验证备份恢复（见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)、[ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。
- `web-search.json`（DurableStore v1）由 Web 搜索服务管理搜索配置与显式 `key: string | null` 明文 API Key（`0600` 文件、Profile `0700` 目录）；同一绑定编辑留空保留已有 Key，显式撤销或 provider/endpoint/binding 变化且无新 Key 时清除旧 Key，`keyless` 不需要 Key，Renderer 仅收到 `hasKey`。存储按精确 `StateSchema` 校验，`key` 必填且不再接受旧 `encrypted`/无 `kind` 的 `LegacyWebSearchConfig`，也不自动把旧 DeepSeek Messages 配置迁移为 `anthropic-messages`；不兼容数据会被拒绝，需清理本地数据或从已验证备份恢复（见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)、[ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。
- `sealing`、`closing`、`releaseStage` 使释放可重试：已关闭 store 不重复关闭；失败保留游标。
- scope/generation 变化后旧请求立即失效。
- `automation-api.json` 只保存 `{revision, settings:{enabled, port 1024..65535}, tokenEncrypted, tokenHint}`（默认 disabled/4789、无 token/hint），按精确 schema 校验；旧数据残留的 `manageSchedules` 会被拒绝，需清理本地数据或从已验证备份恢复；由 `automation/api/automation-api-storage.ts` 管理并注册 Profile handle drain/recover/close。受保护存储可用时 `tokenEncrypted` 为 OS 加密密文（明文不落盘），不可用时 token 仅当前 Profile credentials 内存保留、`tokenEncrypted=null`；同一 Profile 生命周期内 `recover()` 保留/重新加载当前记忆令牌（受保护密文可重新解密；memory-only token 留在 credentials 内存直到 Profile close/重开），`close()` 或重新打开 Profile 后释放内存令牌。`rotate` 生成并替换为新 token（清除旧 token、旧密文与旧 hint，并一次性返回新明文），`disable` 清除 token/hint 与密文并递增 revision；新建 Profile 或从备份恢复后默认 disabled/无 token，重新打开已有受保护 Profile（reload）保留配置/密文，protected 存储可用时可恢复监听（resume），不可用时 `tokenConfigured=false` 且不启动；seal/reconcile/release 与 controller suspend/close 停止 HTTP 监听。

## 启动与格式校验

- 旧 `conversation-v1` 等非 `conversation-v2` 格式不会归档；已有非空目录但缺少格式标记或格式不兼容时保留原文件并直接报错（提示 `本地数据格式不兼容，原文件已保留：<dir>。请清理该 Profile 数据或从已验证的备份恢复。` 或缺少格式标记），不自动删除、覆盖或重新初始化。需要清理该 Profile 数据或从已验证备份恢复。
- 损坏/部分写：DurableStore 冻结；显式恢复流程核对引用与 Blob；备份恢复写入隔离目录并保留待审查标记。`schedule-history.json` 在存在时纳入备份校验，首次写入才创建，缺失是合法状态，不按旧备份兼容或空历史回填处理；`automation-api.json` 不进入备份（见备份范围）。
- 任务/草稿的旧 `mode: 'fake' | 'real'` 兼容已移除：`ChatDocument`/`ChatPrepareInput` 删除 `mode` 字段，旧草稿携带该字段会被精确 schema 拒绝；正式入口拒绝 `agent.mode === 'fake'` 的会话/任务继续执行、评分/重试/分支/日程与团队命令，不再保留旧 fake 任务只读模式，仅测试 Harness 与测试夹具在组合根通过 `executionPolicy.allowFakeModel` 显式开启（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)、[ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。
- `ui-preferences.json` 与 `execution-settings.json` 打开和备份校验均使用精确当前 schema，已移除的 `density` 与旧执行设置字段会被拒绝，不提供忽略/归一化；需清理本地 Profile/备份或从已验证备份恢复（见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)、[ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。
- `projects.json` 打开与备份校验均使用精确当前 `ProjectsStateSchema`：权限仅允许 `{ fileAccess }`，保留 `files` 内部文件引用及其 Blob；不保留旧 Profile/旧任务/旧备份兼容，已移除的 `permissions.modelSend`/`browserAccess`、`draft` 字段以及旧任务、子 Agent、actor 与 fork/seed `authorization` 字段会被精确 schema 拒绝，需要时清理本地 Profile 或从已验证备份恢复（见 [ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。项目草稿 IPC/UI 与批量快照导入/清单已移除。
- **沙箱网络白名单字段（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）**：`projects.json` 的项目记录持有项目级网络白名单（当前 schema 必填）；会话 Journal 中的任务记录持有可选的显式网络白名单覆盖（显式列表替换项目列表，而非追加），清除覆盖（`clearNetworkAllowlist: true`）后删除该字段恢复继承项目列表。条目按 `srt` 校验规则归一化（拒绝单标签主机（仅 `localhost` 例外）、`*.com`、未加方括号 IPv6、前导零端口等；支持带方括号 IPv6 与 IPv4-mapped IPv6）。委派子会话动态继承父会话当前有效白名单并在父收紧/清除时级联更新，不保留与父级脱节的独立快照。`schedules.json` 的日程/固定命令/脚本、多项目 group 的每个副本与 MCP 事件触发器在创建/更新/重新确认时始终持久化显式 `networkAllowlist` 快照（含 `[]`；group 各副本可不同，group 一致性忽略该字段；创建或提交新目标按当时项目白名单快照，group 创建按各副本项目当前白名单；不改变目标的更新/重新确认保留显式空数组；group 更新显式列表覆盖全部副本、未显式列表保留各副本现有快照），项目后续放宽不自动扩大已有无人值守任务。旧开发期日程/命令/事件触发器缺失白名单不再兼容：持久化目标 schema 要求显式 `networkAllowlist`（session 目标除外），不兼容数据会被精确 schema 拒绝，需清理本地数据或从已验证备份恢复；运行时始终使用持久化显式快照，不回退当前项目白名单；白名单修改与扩权（含清除任务覆盖后项目列表更大）经 main 原生确认并绑定 revision/漂移检查，项目内文件不能修改。
- **敏感读拒绝与内置沙箱策略不落 Profile 数据**：所有受限 `ProcessHost` 启动统一注入的 `denyRead` 敏感路径黑名单（Profile 目录与明文密钥配置、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube`、云凭据、`.npmrc`/`.git-credentials`/`.netrc`、浏览器配置目录等，路径以 `srt` `literal` 形式传入避免 glob 误解）及写/网络/平台策略来自 Twilight main 内置可信配置，不写入项目或任务文件、不读取 `~/.srt-settings.json` 或项目内配置，也没有运行时开关；只有 `danger-full-access` 可绕过，且仍需 main 原生确认与审批。

## 错误驱动的恢复入口

- “本地资源”设置页仅保留本地语音输入且不再常驻“本机存储与恢复”区域或“读取本地工作区/核对磁盘并恢复”按钮；正常启动、重开与挂起恢复自动从磁盘加载已确认状态并执行启动对账修复中断任务，自动通知继续驱动 `refreshLocalView`。
- 运行时仅在 IPC 返回显式 `StorageRecoveryError`（`domainCategory='storage-recovery'`）时，`AppLayout` 的 `storage-recovery` 持久错误 toast 显示“重新加载本机数据”唯一按钮；普通读取/操作错误保持既有错误提示与重试，不显示该按钮。IPC 公共边界只额外保留安全错误名称 `StorageRecoveryError`，不暴露 cause/路径/凭据；Renderer 只从 IPC 传输包装中的安全名称经 `ipcErrorCode` 识别类别，不接受未包装错误的自定义 `error.name`，也不匹配消息文案。
- 点击按钮用当前有效 snapshot 的 `{ scopeId, generation }` 经 `runLocal` 调用 `recoverLocalStorage` → main `controller.recover`；恢复期间禁用并阻止并发，失败保留旧 snapshot/toast 并可重试，成功清除错误/toast 并以新 `LocalSnapshot` 更新视图（scope/generation 变化清理草稿、偏好与资源缓存）。没有可用 snapshot 时不调用 IPC，提示重启应用后重试。
- 详见 [ADR-0004](../adr/0004-storage-journal-and-recovery.md)。

## 项目删除与恢复

- 永久删除项目最终移除 `projects.json` 中对应项目行（revision 递增一次），并在此之前按固定顺序清理：取消项目级 approvals/processes/PTC/searches → `schedules.removeProject` 按项目过滤删除 `schedules.json` 任务/事件触发器与 `schedule-history.json` 历史（两个独立 store 各一次提交；拒绝 pendingLaunch/投递在途；Schedule 服务缺失走同过滤 fallback）→ `deleteProjectSessions` 完成 tombstone/orphan 身份并清理 Journal/任务/Job/Workflow/偏好/未引用 artifacts → 按 projectId 清理残留 UiPreferences（reading/resources，包含不存在会话）→ 清理剩余任务并关闭句柄后按真实 Journal 归属（session header projectId、journal project 目录、metadata/value 结构化 projectId、intent task 关联、draft key）删除项目拥有 session 日志（覆盖 actor/intent/fork:seed 等无 metadata projectId 条目；跨项目/宿主会话残留 fail-safe）→ 安全删除 `artifacts/<projectId>/` → 最后在项目行移除前再次完整校验 Journal 无项目归属并移除 `projects.json` 行。
- 项目行最后提交使部分失败保留可重试目标；tombstone、orphan、preferences、Journal session 与 artifacts 清理幂等，重试从剩余状态继续，无跨 store 回滚。磁盘项目文件夹与其他项目数据不删除。
- 预检在破坏前拒绝活动 Job/任务/子 Agent/排队输入/活动 Workflow/PTC/进程、日程/事件 pendingLaunch 或投递在途、跨项目 Journal 残留；确认取消、ProfileConfirmation 不可用/挂起 abort、revision mismatch 或 inspect/commit binding 漂移均不提交清理。删除后的 `schedule-history.json` 与备份 ownership 校验（schedules history、task/actor/chat/conversation/image 归属）不会因已删项目失败，并在移除项目行前做完整归属校验；关闭后重新打开 Profile（reload）可加载剩余项目、日程与历史。
- 图片附件对象/来源收据是 profile-wide 内容寻址存储，不按项目清理；项目删除后未被引用的图片对象可能仍在磁盘残留，但不再被剩余状态引用、不会进入后续备份（仅收集仍被引用图片），也不属于本次项目数据清理承诺。
- 完整决策见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。

## 会话日志、索引与历史分页

- `sessions/session-journal.ts`：会话事实日志、帧追加与恢复，是唯一事实来源；追加事实事件与帧，未完成尾帧可恢复。
- `sessions/conversation-history-index.ts`：从日志扫描并维护可重建索引（消息位置、顺序、元数据）；`locator` 指向行起始 blob，前缀/游标缓存有界并在条目重排或替换时失效。
- `sessions/conversation-history.ts`：读取内容、游标分页、范围查询、搜索与概览。
- journal 条目与可重建索引的 `session` location 固定使用 POSIX 分隔符；Windows 旧索引在打开时按 stale 重建。

```mermaid
sequenceDiagram
  participant UI as conversation-history-controller
  participant IPC as chat IPC
  participant H as conversation-history
  participant J as session-journal
  UI->>IPC: readHistory({scope, conversationId, anchor, cursor})
  IPC->>H: authorize scope + conversation membership
  H->>J: scan/replay indexed prefix
  J-->>H: events
  H-->>UI: {items, nextCursor, revision}
  UI->>UI: controller 合并首页/尾页与锚点窗口
```

不变量：

- 游标携带范围与顺序语义；载体更新时拒绝陈旧游标或返回 `resyncRequired`。
- 索引损坏或版本不符时可丢弃重建，不改变日志事实。
- fork 复制截点历史但保留原身份边界；权限在读取时重验。
- 历史正文与布局分离：布局与阅读锚点独立持久化，正文有保留上限，淘汰后重新读取。
- 同一条消息/历史分页的身份、继承与 fork 边界在读取时重验授权。

Renderer 控制器：`apps/renderer/src/workbench/conversation/conversation-history-controller.ts` 以显式状态模型管理首页、尾页、锚点窗口与加载合并，React 组件只负责绑定与事件；单测见 `apps/renderer/test/conversation-history-controller.test.ts`，Reader 实现见 `conversation-history-reader.ts`。见 [ADR-0004](../adr/0004-storage-journal-and-recovery.md)。

## 备份与恢复范围

包含：项目/偏好/执行设置、`schedules.json`、`schedule-history.json`、Blob、图片对象与来源、会话日志、已发送输入/聊天草稿中引用图片与必要来源记录（项目删除后仅包含剩余项目及其引用图片；各 store 按精确当前 schema 校验，原始合法字节随备份保留；旧字段/旧备份不兼容）。

- `storage/local-backup.ts` 使用 `BACKUP_FORMAT = 5`，各 store 按当前精确 schema 校验并复制已提交状态及其引用的 Blob、图片对象和必要来源记录（聊天草稿与已发送输入中的图片也纳入；缺失或损坏的图片会使校验失败）；不兼容含已移除字段（如旧权限字段、旧 `draft` 字段或旧 draft Blob 记录）或旧 schema 的备份，需清理本地数据或从已验证备份恢复，并校验大小、哈希、归属与引用闭合；`verifyFiles` 仍要求 manifest 文件集合与收集结果精确一致，拒绝未引用额外文件。
- `schedules.json` 与 `schedule-history.json` 纳入备份并按精确当前 schema 校验（v1、16 MiB、合法 projectId/instant、`command`/`executionKind` 配对字段、policy/completedRuns/retryState、command/script target、显式网络白名单快照与事件触发器 command/script/policy；`completedRuns`、`pendingLaunch.source`、顶层 `eventTriggers` 与持久化目标显式 `networkAllowlist` 必填；`schedule-history.json` 仅在存在时收集校验，首次写入才创建；history.projectId 必须属于当前项目集合否则 `Backup schedule history ownership mismatch`）；旧 schema 备份会被拒绝，需清理本地数据或从已验证备份恢复；显式空数组快照在备份/恢复后保留，group 更新显式列表覆盖全部副本、未显式列表保留各副本现有快照。项目网络白名单与任务网络覆盖字段随 `projects.json`/会话 Journal 的当前 schema 纳入备份校验。
- 不包含：模型配置与明文 API Key（`models.json`）、网页检索配置与明文 API Key（`web-search.json`）、本地语音配置（`speech.json`）、本机触发接口设置与 token（`automation-api.json`）、可重建缓存、外部授权目录原始文件、插件缓存与插件数据目录（`plugins/` 单独保留，跨 Profile 不共享）、运行资源。渠道/凭证类 store 的 verify 不含对应秘密字段且仍通过；本机触发接口在新建 Profile 或恢复后默认关闭且无令牌，重新打开已有受保护 Profile（reload）保留配置/密文并可恢复监听。
- 恢复写入新的隔离目录并生成待审查标记；不自动激活目录授权或执行所有权，也不迁移旧格式。
- 轮次工作区 Diff 是当前 Host/Session 的临时比较数据，dispose 或重启后显示不可用；工具自身的持久文件 Diff 仍通过工具历史读取。

## 故障注入与测试

- 损坏/部分写/磁盘失败通过 `DurableStore` 故障注入测试覆盖。
- Golden/格式测试位于 `storage`、`session-journal`、`conversation-history` 相关测试文件。
- 真实 Electron 持久化与重启冒烟：`pnpm test:storage`。

ADR：[ADR-0004](../adr/0004-storage-journal-and-recovery.md)、[ADR-0005](../adr/0005-project-session-lifecycle.md)、[ADR-0036](../adr/0036-local-trigger-interface.md)、[ADR-0031](../adr/0031-schedules-and-automation.md)、[ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)。
