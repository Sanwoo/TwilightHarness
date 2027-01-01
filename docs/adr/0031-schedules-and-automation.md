# ADR-0031: 日程调度、自动化策略与 Agent 管理

- 状态：已接受
- 合并来源：ADR-0031、ADR-0032、ADR-0033、ADR-0034、ADR-0037
- 日期：2026-12-26 至 2026-12-28（2026-12-30 按主题合并）
- 影响范围：`packages/shared/src/schedules/*`、`packages/shared/src/capabilities/models.ts`、`apps/desktop/src/automation/schedules/*`、`apps/desktop/src/app/privileged-actions/automation.ts`、`apps/desktop/src/kernel/policy/*`、`apps/desktop/src/kernel/contracts/profile.ts`、`apps/desktop/src/app/{bootstrap,recovery,quit-flow,profile-controller-services,profile-resources-assembly,profile-resources-storage}.ts`、`apps/desktop/src/capabilities/process/{scheduled-command,scheduled-process-error,scheduled-script}.ts`、`apps/desktop/src/storage/local-backup-collect.ts`、`apps/renderer/src/automation/*`、`apps/renderer/src/settings/automation-api-settings.tsx`、测试与文档

## 背景

原有 Schedule 只绑定 `projectId + sessionId`，到期向该会话 Inbox 写入 followup。后续需要让日程在到期时于指定项目创建全新独立会话、执行无模型的固定命令或受监督脚本、按 MCP 事件触发，并提供可审计的运行历史、可恢复的启动协议、多项目组、策略控制、Agent 工具管理与统一管理台；同时保留已有会话日程的投递、批量合并、回执、`stopSession`/`removeSession` 与项目删除生命周期。

核心约束：

- 日程存储沿用既有 `schedules.json` DurableStore，不新增独立运行依赖、备份文件或 Profile 注册（Phase 2 仅新增独立的 `schedule-history.json` 历史 store）。
- 外部创建或执行不能占用日程串行队列，否则长时间 `create`/命令/脚本会阻塞日程管理、其他投递与 Profile 停止。
- 崩溃或重启不能把“已推进周期但未完成外部效果”误判为成功，也不能自动重跑已产生的副作用。
- 固定命令与脚本不能落入 session/new-session 的模型权限假设（`modelSend`、fake/route、Worktree、Inbox 投递），必须经 ProcessHost 的路径授权、沙箱策略与输出边界执行。
- 新建会话日程是项目级资源，不能被会话归档、删除或 `stopSession` 连带清理；Agent 工具在基础边界上仅操作当前项目的日程，且不得接触 command/script 或泄露 prompt/脚本内容。
- 不引入云端、新 HTTP 依赖或第六状态机/人工核对流程，不削弱既有权限边界。

历史修订关系：Phase 1 中“不新增独立历史 / 仅一次性 Worktree / 仅 Session 工具确认桥 / 不支持事件与脚本”等限制已被同组后续 ADR 扩展；[ADR-0036](0036-local-trigger-interface.md) 取代了 ADR-0037 的 P3 `manageSchedules` 与本地 API 日程管理端点，现行本机触发接口契约以该 ADR 为准，本 ADR 保留 P0–P2 及全部有效约束。

## 决策

### 数据模型与旧盘兼容

- `ScheduleTarget` 区分 `session` 与 `new-session`，并扩展支持 `command`（固定 Shell 命令）与 `script`（受监督 Node 脚本）。`ScheduleTask` 增加 `target`、`pendingLaunch?`、有界 `runs`（最多 20 条、最新在前）；`runs` 只保存启动摘要、失败/跳过原因和可打开结果的 `taskId`/`sessionId`，不保存完整 prompt。
- `new-session` 持有 `ModelSelection`、持久化路由指纹 `ModelRouteState`（与 `modelRouteState` 输出同构，schema 位于 `@workspace/shared/capabilities`）、可选 `worktree: { repository, from }`（不允许用户指定分支名）与可选 `executionPolicy`。
- 记录 `kind` 支持 `once`/周期与 `rrule`；`rrule` 存储 `expression/timeZone/dtstart/scheduledAt`。`policy` 为可选整体对象（字段与范围见调度策略）。
- 存储版本仍为 `DURABLE_STORE_VERSION=1`。磁盘兼容 schema 同时接受旧 `{projectId, sessionId, ...}` 与新结构；`validateSchedules` 在读取时幂等归一化旧记录为 `target: { kind: 'session', sessionId }` 与 `runs: []`，不读时钟、不写盘；首次真实写入才整份按新结构保存。DurableStore 的磁盘未变校验继续比较归一化结果。
- 备份复用 `schedules.json`（校验时使用磁盘兼容 schema 后再归一化），不新增独立备份文件；`eventTriggers?` 也持久化在 `schedules.json` 内。
- shared 精确契约覆盖 `ScheduleCommandTarget`、`ScheduleScriptTarget`、`ScheduleEventTarget`、`policy`/`completedRuns`/`executionKind` 等新增字段，所有范围与组合由 shared schema/parse 校验，非法范围不被持久化；旧记录缺省字段（`completedRuns`、旧 history 缺省 `executionKind` 等）读取时兼容归一化。

### 运行历史、审计、备份与对账

- 新增 `schedule-history.json`（DurableStore v1，`schedule-history`，上限 16 MiB），与 `schedules.json` 分开；启动时与 `schedules` 在同一 Profile 打开序列注册并纳入 handles/seal/recover/release。`validateScheduleHistory` 使用 shared `validateScheduleHistoryState` 校验唯一 `runId`、canonical instant、标题/原因与 worktree 快照。
- 每次 run 结算（timer new-session launched/failed/skipped、session 定时投递、manual run、event trigger run、overlap skip、recovery）在同一 schedules 串行队列内按 `runId` 幂等 upsert 历史记录；读取/归档元数据与 worktree 清理状态在 upsert 时保留。
- 保留策略按 `finishedAt ?? startedAt` 保留最新 5000 条（`SCHEDULE_HISTORY_LIMIT`），并按记录 JSON UTF-8 字节预算裁剪到安全阈值 `12 MiB`（低于 DurableStore 16 MiB 上限），避免大路径/大量记录触发 `Snapshot exceeds limit`；不按归档单独扩容。prune 采用每 `runId` 字节缓存与未超限快速路径（不排序、不重复 stringify），超限仍按时间+`runId` 排序裁剪。
- 历史记录包含有界执行结果：`executionKind: 'command' | 'script'`、command 字段 `{ exitCode, output<=8000, durationMs, timedOut, truncated }`、`source`、`originKind`、`eventTriggerId` 等；旧记录缺省字段保持兼容。历史写有界输出与截断 detail；历史结果写失败时仍可由 task/trigger `runs` 对账回填 run 摘要，但无法恢复完整命令输出。
- Session 定时批量投递先在短临界区/串行事务内完成整批 schedules 回执与 advance，并为每行把 timer run 摘要 append 到 `task.runs`；全部 schedule commit 完成后再逐条写 history。投递在途时仅 title/prompt 内容变更且 timing/`scheduledAt`/target 仍属于本次 occurrence 时，仍按本次投递推进到下一个计划（一次性消耗置 inactive）并保留用户新标题/prompt；回执与 run 结果使用实际发送时的 prompt 快照，而不是编辑后的新 prompt。时序/状态变更仍记录 skipped 并保留新计划。
- history upsert 失败只 catch/report 并使启动对账失效，不中断剩余 schedule commit 或导致已投递行重发；启动/首次驱动对账从 `pendingLaunch` 及 task/event trigger 内嵌最近 20 条 `runs`（含 session timer run）回填缺失历史，只写历史不触发执行。
- `resolve`/`followup`/`flush` 失败记录 `failed/投递失败` 到 `task.runs` 与 history（一次性保持 active 可重试/可见，周期保持计划时间等待下次驱动），不静默失败；同 occurrence 的重复失败去重记录。`followup` 已受理后 flush/确认失败无法完全避免重试重复投递，该重复风险明确记录为已知边界，同时保证 failed run/history 不静默丢失。
- `listScheduleRuns` 按项目（可选 `scheduleId`/`eventTriggerId`/`archived`/`unread`/`status`）过滤，输出 `unreadCount`（匹配 projectId/可选 scheduleId/eventTriggerId/archived，忽略 unread/cursor/limit；`unreadCount` 与记录过滤同样尊重 `status`）。使用 base64url 编码 `${canonicalInstant}|${runId}` 不透明游标与 `SCHEDULE_HISTORY_PAGE_LIMIT=200` 上限；游标解码强制 canonical instant，排序与游标过滤共用同一时间+`runId` 比较器（同时间 tie 稳定）。`updateScheduleRun` 只读/未读/归档/取消归档；`markAllScheduleRunsRead` 一次 commit 原子将匹配范围全部未读置 readAt 并返回 updated 数量（无匹配不提交），`markAllRunsRead` 契约不含 status；IPC 先校验 scope 与 projectId。
- 备份格式仍为 5：collect/verify 校验 `schedule-history.json` 版本 1、16 MiB、schema/instant/projectId 归属当前项目集合（`Backup schedule history ownership mismatch`），并随隔离恢复复制；旧备份没有该文件时可正常 verify/restore 为空历史。history 对账/备份兼容 `executionKind` 与新增 `policy`/`completedRuns`。

### 触发周期、RRULE 与定时语义

- Runtime 保留单 timer、最早 `scheduledAt`、串行队列与启动扫描；周期日程仍只补最新一次。Session 目标保持原有批量合并与投递回执语义；`collectRecurringGroup` 只合并同会话的 Session 目标。
- shared 已有无依赖有界 RRULE 子集：`FREQ` HOURLY/DAILY/WEEKLY/MONTHLY/YEARLY、`INTERVAL`、`BYDAY`、`BYMONTHDAY`（不支持与 WEEKLY 组合）、`BYMONTH`、`BYHOUR`、`BYMINUTE`、`COUNT`/`UNTIL`（互斥，`COUNT` 1..10000；`UNTIL` YYYYMMDD 或 UTC YYYYMMDDTHHMMSSZ）、`WKST`；数值 BYDAY ordinal 仅 MONTHLY/YEARLY 且 -53..53、拒绝 0；搜索范围 400 年/四位数年份；拒绝 SECONDLY/MINUTELY，最细 HOURLY；DST 跟随 schedule-zone 语义。
- 桌面 service 的 create/update/reconfirm、runtime `resolveRecurringOccurrence`、`renewRecurringScheduleRecord`、状态校验/备份与恢复全部复用 shared RRULE 实现；确认文案展示 rrule 表达式、时区与下一次预览。

### 调度策略：抖动、过期、次数、重叠与重试

- `policy` 字段与范围：`jitterSeconds` 0..3600、`expiresAt`、`maxRuns` 1..1,000,000、`overlap: skip | parallel`、`retry: { maxRetries 0..5, backoffSeconds 30..86400 }`。create 校验 `expiresAt` 为 canonical 且晚于当前时间；update 对 `policy` 采用替换语义：缺省保留当前值、`{}` 清空、给定字段整体替换；group create/update 将同一策略应用到全部副本，并要求组内副本策略一致（分叉拒绝）。策略字段与当前整个 task canonical 纳入 guarded binding，确认期间漂移拒绝；确认文案展示/对比完整策略。
- 确定性 jitter 使用 shared `scheduleJitterOffsetMs(record.id, record.scheduledAt, jitterSeconds)`（确定性 FNV-1a hash）：实际 timer fire = scheduledAt + offset；`scheduledAt` 仍是 occurrence 基线，`startedAt` 是实际开始时间。`runNow` 手动/API 立即运行忽略 jitter；`retryState.dueAt` 不使用 jitter。timer arm/到期扫描统一使用 `taskTimerDeadlineMs`（fire 与 `expiresAt` 的较早者）；jitter 后跨过下一 occurrence 保持现有“只补最新到期 occurrence”语义。
- `completedRuns` 仅统计 timer 自动触发真正受理执行次数：session 成功投递、new-session 提交 `pendingLaunch`、command/script claim 在同一次 schedules commit 中 +1；manual、skipped、overlap、preflight failure、retry 未成功与 event 非成功受理不计数；达到 `maxRuns` 的该次仍允许执行，但同次 commit 将 status 置 `inactive`。
- `retryState` 持久化待重试 occurrence/attempts（已失败次数）/dueAt；new-session launch 已提交 `pendingLaunch` 后的失败/任务已存在、command/script 任何失败（非零退出/超时/取消/启动失败/预检失败/授权失败）都不自动重试。
- 过期/最大次数在触发前检查：`now >= expiresAt` 或 `completedRuns >= maxRuns` 时不执行，status `inactive`、清 `retryState`/`pending`，写 skipped run/history（reason `expired`/`maxRuns`，中文 detail），不重复扫描。`expiresAt` 早于 `retryState.dueAt` 时在 `expiresAt` 停用。
- `overlap` 默认 `skip` 保持现有行为（包括一次性 overlap skip 消耗为 inactive）；仅 new-session timer/manual 在 `overlap: 'parallel'` 时绕过最近任务未结束检查，允许并行启动多个会话。event trigger 保持串行/重叠 skip。command/script 只支持 jitter/`expiresAt`/`maxRuns`，在 create/update/reconfirm/service/guarded/preflight 时拒绝任何 overlap 字段（含 skip/parallel）与 retry 字段（`固定命令不支持 overlap/并行重叠策略。`、`固定命令不支持 retry/失败重试策略。`），confirmation 也不展示或绑定这些非法字段；shared `assertSchedulePolicyForTarget` 统一拒绝。
- 安全重试只用于无外部副作用的 timer 自动失败：new-session timer preflight failure 与 session timer resolve/followup/flush failure（resolve 在 followup 前失败，可安全重试；文档与实现统一包含 resolve）。失败后 attempts+1（共享契约 attempts<=5）；若 attempts <= maxRetries 则设置 `retryState`（`dueAt = now + min(backoffSeconds*1000*2^(attempts-1), 7 天)`），保持 active 且不推进 `scheduledAt`/不消耗一次性；耗尽后 new-session 置 inactive，session 周期性按当前 occurrence 推进到下一计划、一次性 inactive，避免过期 `scheduledAt` 卡死。重试成功清 `retryState` 并正常 advance/consume。重试由 timer arm 按 `retryState.dueAt` 驱动，不立即在同一 drive 重复；suspend/resume 保留 `retryState`。
- 手动 `runNow` 失败（session/new-session/command/script）不写入 `retryState`、不改周期 `scheduledAt`、不触发自动后台重试，只记录 failed run/history；手动一次性失败保持已消耗 inactive（manual new-session/command/script 预检失败亦 inactive 并清 `retryState`）。手动运行完成或失败后统一调用 `context.requestDrive()` 重新计算并 arm timer，确保手动命令横跨计划时间后下一次 timer 不丢失。
- timer drive 与 manual runNow 并发：timer 的 stale/prepared 事务发现 `pendingLaunch`（manual/timer/event 其他 run）直接中止本 drive，不写 skipped、不覆盖/清除 pending；manual/runNow 在 service serial 内重读 pending 拒绝或 skip 且不覆盖；`acceptTimerRun` 拒绝已有 pending；command timer 同样不得把 `pendingLaunch` 误判为“日程已变更”并清掉。
- 所有最终 claim/commit 事务统一复检 `expiresAt`/`maxRuns`（new-session/session/command/script、timer/manual、异步 preflight 跨过边界、retry），命中通过统一 helper 写 skipped run/history（`expired`/`maxRuns`）、status `inactive`、清 pending/`retryState` 且不启动/不投递/不执行；command/script final skip 也立即提交 skipped history（不静默 return）。
- inactive 周期日程 reconfirm 前再次拒绝 `expiresAt <= now` 或 `completedRuns >= maxRuns`（提示编辑/新建）；inactive 不接受单副本编辑/假恢复。group 副本（有 `groupId`）拒绝单副本 update（含 policy）、reconfirm、pause、delete/deleteExpected，统一提示使用组 API；`updateGroup` 是唯一编辑入口并保持 target/policy 一致与逐副本 route 校验，`deleteGroup` 是唯一组删除入口。
- 缺少 `newSession`/command/script runtime 时到期的日程记一次 failed「执行器不可用」并 inactive，避免 `nextScheduleInstant` 对 pending/不可执行任务反复 arm delay0。new-session update/reconfirm 校验 route model 与 target model 一致；`removeProject` 拒绝 `pendingLaunch`。

### 启动协议、意图先于外部效果与失败恢复

- `new-session` 到期流程：预检（项目、`permissions.modelSend`、路由指纹、`runtimeKey`、`models.prepare` 后再次核对路由；有 Worktree 时额外校验 `permissions.fileAccess`、项目授权范围与 Worktree 能力，且不发送模型请求）→ 与最近带 `taskId` 的未结束运行重叠时记录 `skipped/日程重叠` 并推进/停用 → 预检失败记录可读 `failed` 并使日程 `inactive` → 串行内重读确认仍 active 且 `record + target` 与当前计划时间未变，否则记录可读 `skipped`（含计划时间被更新/日程停用）且不启动 → **同一次 schedules commit** 写入 `pendingLaunch` 并推进周期 `scheduledAt` 或把一次性日程置 `inactive` → 串行外经 `modelTransaction` 调用 `taskControl.create` → 串行内回填 `launched` 或 `failed` 并清除 `pendingLaunch`。
- 一次性启动失败保留日程行和 `runs` 失败记录，不静默删除。启动失败不影响 Runtime 为下一个 active 日程 arm timer。
- 启动恢复：服务首次驱动时先处理遗留 `pendingLaunch`：`findTask(runId)` 存在则回填 `launched` 与任务/会话标识，不存在则记录 `failed/启动中断` 并清除意图；不重试、不补跑，恢复后再扫描到期。`partial`/incomplete task 由 `inspect.complete === false` 记 failed「启动中断」而不误记 launched。
- command/script 与 event 的 timer/manual 共用 intent-first：单次 schedules commit 写 `pendingLaunch`（source timer/manual/mcp-event）、推进/消费一次性、timer 计入 `completedRuns` 并按 `maxRuns` 置 inactive，然后串行外执行命令/脚本。恢复时 command/script pending 记 failed「启动中断」、清 pending、不调用 new-session inspect、不重跑（未知外部副作用不保证未执行）；在途 command/script 以 `runId` 标记，同一 runtime 后续 drive 的 recovery 不误判当前执行中的 pending，abort 时清除 in-flight 标记。
- `TaskController.create` / `createTaskSubmission` 增加可选 `TaskCreateOptions`：`taskId?`、`source?`、`literalPrompt?`。`taskId` 仅允许没有 fork、已有会话或结构化输入的新会话路径；落到已有 `createTask` 幂等能力。复用已有 task 前校验项目、真实模型 agent、模型选择、prompt artifact 一致以及 Worktree 请求严格一致（任一存在/缺失不匹配或 `from` 无法核验均失败关闭，不静默复用）；不一致抛错不覆盖、不重初始化。
- `startInboxTurn` 参数化首轮 source；调度创建传 `{ kind: 'schedule', id: scheduleId }`，普通创建保持 `user`。`literalPrompt` 旁路 `/plan` 控制命令解析，避免 prompt 中的 `/plan` 被当作仅切换模式命令。会话 ID 在现有 `setupSubmissionConversation` 路径回填。
- `suspend`/`dispose` 沿用单 timer 与 running 等待机制：`suspend` 后不再领取新运行，未开始的启动放弃并由下次恢复按中断处理；已在途的异步 `create` 收束后再结束，避免引入复杂异步屏障。

### new-session 执行策略与周期 Worktree 清理

- `ScheduleNewSessionTargetWishSchema` 与 stored target 均支持可选 `executionPolicy: { permissionPreset: 'read-only' | 'workspace-write', approvalPolicy: 'never' }`；shared 校验拒绝 `read-only` 与 Worktree 组合、拒绝 group 的 session/Worktree 目标；guarded create/update/reconfirm 解析并绑定该策略，确认文案明确展示权限预设、审批策略 `never`（不会等待审批，需要逐次确认的受保护操作会被拒绝）、沙箱范围与不自动批准工具。
- `launchNewSession` 在存在策略时作为 `TaskCreateOptions.sessionPolicy` 传入 `TaskController.create`，使新会话首个 turn 前即持久化 `approvalPolicies` 覆盖；无策略时保持 Profile 默认不变。preflight/启动恢复/确认漂移均检查策略与路由合法性。
- 周期 new-session 日程允许 Worktree，仍复用 `CreateWorktree`/`applySubmissionWorktree`，每次新 run 独立会话与独立 Worktree；启动时按当时 ref 解析且不允许指定分支名。未指定 `cleanupAfterDays` 时使用 shared `DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS = 7`。
- 启动成功从 conversation 读取 worktree 绑定写入历史精简快照（含 `cleanupAfterDays`）。后台维护在 Profile activation 初次执行并每 6 小时（`setTimeout(...).unref()`，独立于 task timer）扫描到期历史记录，仅当 result task/conversation 仍存在时调用 `Worktrees.remove(taskId, signal)`；`remove` 已有的终态/clean/`HEAD==baseCommit`/合并、当前项目 `fileAccess`、共享绑定、会话最新任务与空闲输入守卫、按会话身份串行互斥（等待可中止）/恢复前绑定重验检查保证不强删且不为并发清理重建孤儿现场；后台维护在 `taskControl.maintain` 的 `workspace` flight 内执行，`taskControl` 不可用时 fail closed 记录 blocked，历史 taskId 记录同样 blocked。
- 清理结果写历史 `worktreeCleanupState: 'removed' | 'blocked'`、`worktreeCleanupReason`、`worktreeCleanupCheckedAt`；blocked 记录原因并在 24 小时后重试，不重复写同一状态；任务/会话缺失或 Worktree 宿主不可用时直接 blocked；`remove` 返回未移除但当前会话双绑定均已消失（并发清理已完成）时按 `removed` 对账。后台自动清理只调用不带 `force` 的 `remove`，不会强制丢弃现场；用户显式在会话工作区二次确认后的强制移除另见 [ADR-0039](0039-worktree-parity-with-opencode.md)。`cleanupScheduleWorktree` guarded IPC 按 `input.projectId` 查该项目运行历史并校验 task/会话归属，不能凭任意 `taskId` 清理其他项目/非日程任务；正常清理确认前拒绝已撤销的项目 `fileAccess`；history record 存在但任务/会话缺失时不对账，直接安全更新历史 `blocked` + 原因 + checkedAt 并返回 false；会话存在但既无 `worktree` 也无 `pendingWorktree` 绑定视为已清理，不弹确认、不调用 Git，直接记录 `removed`（guarded 路径以 `reconciled` 模式提交）；仅存在 `pendingWorktree` 的未完成创建继续 `blocked` 且不触碰文件；已 removed 不重复；确认后调用同一 `remove`，并发清理后绑定消失按 `removed` 对账，blocked 返回 false 并更新历史原因。

### 固定 Shell 命令与受监督 Node 脚本

- shared 新增 `ScheduleCommandTarget`（kind `command`、可选 `cwd`、`timeoutSeconds` 1..300、`permissionPreset: 'read-only' | 'workspace-write'`；与 ProcessHost 单进程 `timeoutMs` 300000ms 上限一致，backend 在 create/update/reconfirm/guarded/preflight 独立校验 1-300，拒绝 301 等越界值）与 `ScheduleScriptTarget`（`{ kind: 'script', timeoutSeconds: 1..300, permissionPreset }`，无 `cwd`/`model`/`worktree`/`executionPolicy`）。两者加入 `ScheduleTarget` 与 IPC `ScheduleTargetWish`；`record.prompt` 分别复用为命令文本与脚本内容（trim 非空）。禁止 `deliveries`/Worktree/`executionPolicy`；group、session wrapper 与 Agent 工具排除/隐藏 command/script（工具层 raw wish 拒绝，`schedule_list` 过滤且不泄露命令/脚本内容）；shared event trigger 目标允许 session/new-session/command/script（见 MCP 事件触发），group 仍仅支持 new-session。桌面 service/guard 保留 runtime 拒绝检查以覆盖直接调用/旧数据。
- 项目级 guarded create/update/reconfirm/run 对 command/script 校验项目存在、`permissions.fileAccess`、ProcessHost 可用与静态 target（command 的 cwd 无空字符/首尾空白、timeout 1-300、preset 合法；script 的 timeout/preset 合法），不要求 `modelSend`/fake/route。command/script 错误统一由 `capabilities/process/scheduled-process-error.ts` 做有界脱敏（路径、Authorization/Bearer、query 参数与常见密钥键）。
- 确认展示完整命令/脚本文本（JSON 转义）、cwd/默认项目根、超时、沙箱 preset、项目权限、策略与“不会创建模型会话/自动发送模型；直接在本机沙箱执行；不自动批准工具”等边界，不展示不真实的模型路由；update 展示旧/新脚本 JSON 与策略 diff；binding 含 canonical task/target/policy 与项目权限/ProcessHost 可用性，确认后重检漂移。
- 运行时 preflight 每轮重检：项目存在/fileAccess、ProcessHost、revision；默认工作目录来自项目活动目录授权（`workspace.cwd` synthetic task/session）或 command 的 `target.cwd`（相对拼接到默认根、绝对路径原样），script 固定使用项目默认授权工作目录、不读取 `target.cwd`；通过 `workspace.processPolicy` 重新授权并检查 cwd 存在/授权，resolved policy 覆盖为 `{...policy, mode: target.permissionPreset}`，绝不启用 `danger-full-access`；`timeoutMs = timeoutSeconds*1000`。预检失败写 failed run/history 并置 inactive（无自动重试）；异步预检后的最终 claim 再复检 `expiresAt`/`maxRuns`，跨过边界则按统一 skip helper 写 skipped history。
- 执行：timer/runNow claim 采用 intent-first，单次 schedules commit 写 `pendingLaunch`（source timer/manual）、推进/消费一次性、timer 计入 `completedRuns`/按 `maxRuns` 置 inactive，然后在串行队列外调用 `runScheduledCommand(ProcessHost, {command,cwd,policy,timeoutMs,signal,guard})` 或 `runScheduledScript(ProcessHost, {...})`；script 经 `ProcessHost.startNode` 受监督执行，不经 shell。host guard 闭包每轮重验 Profile revision、目标项目存在/fileAccess、按当前 `workspace.processPolicy` 重算 cwd/policy 并与启动时 canonical（cwd + roots + 目标 preset mode）一致且目录授权仍有效；runner 约每 500ms（unref）轮询 guard，guard 抛错时取消进程并返回 `guardFailed`。
- 结果在短临界区清 `pendingLaunch`、append run 与 history：`executionKind: 'command' | 'script'`、`command: { exitCode, output<=8000, durationMs, timedOut, truncated }`；exit 0 且无 guardFailed/timeout/error/cancel 记 launched，否则 failed。`guardFailed` 优先记 reason「授权检查失败」（不是“命令已取消”，detail 截断≤2000），其后超时（`timedOut`）/已取消/失败（command 为「命令失败」、script 为「脚本失败」/「脚本超时」/「脚本已取消」，detail 含退出码或脱敏错误并截断≤2000）；command/script 不自动重试，失败不设置 `retryState`；周期后续计划仍按 claim 时推进。项目权限撤销期间 guard 失败会取消运行中进程并记录 failed history。
- runNow command/script 手动立即执行并返回最终 `ScheduleRun`（不等待计划时间，不使用 jitter/retry，不计入 `completedRuns`，不改变周期 `scheduledAt`，一次性消耗 inactive）；手动失败不写 `retryState` 不漂移计划，完成后统一 `requestDrive()` 重新 arm。`pendingLaunch` 期间再次手动运行拒绝，timer 扫描跳过 `pendingLaunch`；timer preflight 与 manual claim 并发时发现 pending 直接中止而不写 skipped/不覆盖/不孤儿。
- timeout/cancel/guardFailed race 由 core 依据 `result.timedOut`/`result.guardFailed` 优先判定并截断 detail；授权撤销由 host guard 闭包 + capability 周期轮询共同 fail-closed。
- Profile controller 的 `createSchedulesService` 将 `options.processHost` 写入 Profile resources 并传给 `createSchedules`；CapabilityResources 增加 `processHost?`。无 ProcessHost 的 profile/headless 用法仍可创建普通 schedule，但 command/script 预检/创建 guard 失败关闭。

### 项目级所有权、确认与多项目 Group

- `list({ projectId?, sessionId? })` 有 `sessionId` 时只返回匹配的 Session 目标；否则返回项目/Profile 全部。`create/update/reconfirm/pause/delete` 项目级寻址；`stopSession/removeSession` 只匹配 Session 目标。
- `update` 的 `expected` 同时比对 `record + target`，禁止 Session 与 new-session 互换或改绑已有会话；仅 new-session 可修改模型/Worktree/executionPolicy，Worktree 只允许一次性日程（周期允许见上，group 禁止）；new-session 的语义更新即使省略 `target` 也会持久化确认时解析的路由指纹；纯标题修改不重绑路由。对存在 `groupId` 的副本拒绝改变 model/executionPolicy/target。
- 暂停/恢复通用化到任意目标（session/new-session/command/script）的周期性日程：`pauseSchedule` 简单 IPC 无副作用地把 active 置 inactive；`reconfirmSchedule` 通过受保护确认重新检查项目、模型发送（new-session）/模型选择/路由与凭据/策略/Worktree/fake 失败关闭，确认后更新 `target.route`、恢复 active 并把 `scheduledAt` 设为当前时刻之后下一个 occurrence（不补暂停期间）。Session 重新确认校验绑定会话未归档、非子 Agent、非 fake/非真实模型缺失失败关闭、项目模型发送权限，不改目标与路由，并用 shared `renewRecurringScheduleRecord` 重排到未来下一 occurrence；一次性已消耗 inactive 不恢复。
- 创建/更新/恢复确认继续使用 `guardedProfileOperation`：确认前绑定当前任务、目标、解析路由、策略与项目权限，确认后重检，漂移拒绝。确认文案披露新会话每次自动发送真实模型请求、不自动批准工具/子 Agent，以及 Worktree 启动时按当时 ref 解析且不自动删除。
- 对存在 `pendingLaunch` 的日程，update/delete/pause（含 Agent 工具 update/delete 与 guarded update）拒绝并可读提示；对 `pendingLaunch` 的事件触发器 update/delete 同样拒绝；reconfirm 保持拒绝。管理操作不改变 pending/active 状态，等待启动完成或恢复对账。Session 定时/手动投递在途时允许 title/prompt/timing update 与 pause（快照语义见上），但拒绝 delete/deleteExpected/group delete/removeSession/removeProject 以避免丢失已投递回执或历史；session 事件投递在途时拒绝 trigger update/delete（含改变目标），防止旧会话投递被记到新 target 或删除后丢 receipt/history。
- `runSchedule` 经 guarded action + 原生确认，确认展示项目/目标/prompt/当前解析 routeState（非仅保存的旧路由）/权限/一次性与周期语义/Worktree/session 后续回合说明；确认前绑定状态与当前 routeState，确认后重检漂移；外部会话 followup 在 schedule 串行队列与 profile 控制器队列外执行，避免慢 I/O 阻塞管理/停止。
- 多项目 Group：shared `scheduleMethods` 新增精确契约 `createScheduleGroup`（`harness:schedule:group:create`）、`updateScheduleGroup`（`harness:schedule:group:update`）、`deleteScheduleGroup`（`harness:schedule:group:delete`）、`getScheduleGroup`（`harness:schedule:group:get`）；输入 schema 导出 `ScheduleGroupCreateInput/UpdateInput/DeleteInput`。
- group 仅支持 `new-session`、2–20 个唯一项目、禁止 Worktree 与 session 目标、禁止 command/script（Agent/group 始终排除）；每个副本有独立 `record.id`、各自 `projectId` 与 `target`（含路由/执行策略），共享 `randomUUID()` 生成的 `groupId`；一次 schedules commit 原子添加全部副本，任一项目不可用/权限不满足整体拒绝不写。各副本由独立 runner 运行并写各自 projectId 历史。
- group update 以 `sourceProjectId` 副本的 `expected` 做并发校验，统一应用标题/prompt/定时规则（每个副本独立重算 next）与 model/executionPolicy/policy（及路由重解析），单次 commit 原子更新所有副本；guarded action 逐项目验证存在、`modelSend`、按每个副本自身 model 解析并校验路由与目标，绑定全部副本当前 record/target/route/policy 与逐项目权限/revision，漂移拒绝并展示所有项目副本。更新前强制副本 target kind/model/executionPolicy/route/policy 一致、无 worktree，已分叉返回明确错误不自动改写；route 必须匹配目标 model，禁止把 source route 写到不同 model 副本；单独 update / Agent update 对带 `groupId` 的任务改变 model/executionPolicy/policy/target 拒绝并引导 group update。
- `getScheduleGroup` 服务/IPC/guarded read 校验 projectId 属于组且所有项目快照可用；group delete 经 guarded 原生确认（输入必填 projectId 且属于组，展示所有项目/副本/数量），删除全部副本但历史保留可查；pendingLaunch 副本拒绝 update/delete；group update 与 delete 均原子提交。
- `removeProject(projectId)` 服务方法删除该项目全部任务、事件触发器与历史，供项目删除生命周期调用（实际项目永久删除生命周期与 Renderer 入口见 [ADR-0005](0005-project-session-lifecycle.md)）。

### MCP 事件触发器与不可信数据边界

- `schedules.json` 的 `eventTriggers?` 持久化触发器：项目级、标题/prompt、完整 target（session/new-session/command/script，含路由/Worktree/executionPolicy）、`serverName`、`method`、可选 JSON 等值 `filter`、可选 `policy`（仅 `expiresAt`/`maxRuns`）、`completedRuns`（可选非负整数，旧盘/缺省归一化为 0，create 初始化为 0，update 保留）、状态、`pendingLaunch`、最近 20 条 `runs` 与时间。CRUD IPC 注册 shared event methods（guarded create/update/delete 原生确认，list 授权）；创建/更新校验 MCP server 存在且 `enabled === true`（更新即使 serverName 未变也重检；禁用/不存在拒绝，文案统一为“MCP 服务器不存在或未启用。”）、filter 长度 ≤ `SCHEDULE_EVENT_FILTER_MAX_LENGTH`、内容与目标合法。
- 事件触发器目标规则：session/new-session 保持 fake/route/`modelSend` 校验；command/script 使用与 schedule 相同的目标校验（项目/fileAccess/ProcessHost/timeout 1..300/preset/默认 cwd；guard 校验权限与宿主，host preflight 解析授权 cwd/processPolicy）；group/Agent 工具继续排除。shared `ScheduleEventTarget`/`ScheduleEventTargetWish` 允许 session/new-session/command/script。
- `policy` 仅允许 `expiresAt`/`maxRuns`（shared `validateScheduleEventPolicy` 拒绝 jitter/overlap/retry，`{}` 清空合法）；create/update 校验 `expiresAt` canonical 且晚于当前时间，update 缺省保留旧值、`{}` 清空（guarded 确认必须显式展示清空 diff，不得把旧策略回退显示为新策略）；event trigger list/directory 输出含 policy 与 `completedRuns`。
- `update` 支持 `clearFilter: true` 清空 filter，与同时提供 filter 互斥；guarded 原生确认展示/绑定完整 target/command/script/status/filter/policy 与 diff（更新展示当前/新策略及提示词/命令/脚本），确认后任一字段/权限/宿主/路由漂移拒绝；delete 确认保留 prompt/命令/脚本、target 与 policy；update/delete 继续拒绝 `pendingLaunch`。
- runtime 通过 `resources.mcp.onNotification`（可注入测试源）订阅，仅 Profile active 且未 dispose 时接收事件，suspend 忽略并清空排队事件；dispose 取消订阅并 abort 在途操作。事件 dispatch 使用 generation 令牌，suspend/dispose 分离 `eventRun` 标记，因此悬挂的旧 followup 即使永不 resolve 也不阻塞恢复后的新事件 drain，旧完成因 signal/generation 取消放弃 commit 并 report。
- 匹配 active trigger 的 `projectId` 存在、server/method 精确与 `matchesScheduleEventFilter` 等值后先检查 `expiresAt <= now` 或 `completedRuns >= maxRuns`；命中则置 trigger inactive、记录一次 skipped run/history（reason `expired`/`maxRuns`，中文 detail）、不执行（后续 inactive 不再处理，避免事件洪水）；若存在在途 pending 则保留 pending 不孤儿。每 trigger 12 次/60s 滑动窗口、全局事件 backlog 16 与串行事件队列（按事件删除的 trigger 清理限流表），超限丢弃并 report 诊断，不无限保存；重叠（`pendingLaunch` 或最近带 `taskId` 未终态任务）记录 skipped `事件重叠`（有界 runs/history），不清除/覆盖 pending，新一次触发不再创建并行会话。
- `completedRuns` 只在成功受理一次自动事件动作时 +1，并与执行意图同次 commit 原子：session 事件在 followup+flush 成功收束时 +1；new-session 事件在 `pendingLaunch` claim 时 +1；command/script 事件在 `pendingLaunch` claim 时 +1；达到 `maxRuns` 的该次执行后同次提交置 inactive。失败/跳过/限流丢弃/重叠 skip 不计数；事件没有自动重试。
- session/new-session 事件保持既有不可信 framing/rate limit/backlog/overlap skip/preflight/failure 停用/launch/history；新增 `completedRuns` 计数与 `maxRuns` 收口；preflight/claim 时复检 policy。new-session 已有 `pendingLaunch` 时 overlap skip 必须保留 `pendingLaunch`（含重启恢复 pending），不得清空后让 launch/恢复丢对账或产生孤儿 run；session 事件投递在途期间拒绝该 trigger 的 update/delete。
- command/script 事件：无 `scheduledAt`/jitter；匹配后异步 preflight（项目/fileAccess/ProcessHost/cwd/policy）→ 单次 commit 写 `pendingLaunch(source: 'mcp-event')`、`completedRuns+1` 与按 `maxRuns` 置 inactive → 串行外以 event operation signal 与 host guard 执行 `runScheduledCommand`/`runScheduledScript`；结果写 history（`originKind: 'event-trigger'`、`eventTriggerId`、`source: 'mcp-event'`、`executionKind: command|script`、`command` 有界输出与 `durationMs`）；exit 0 记 launched，非零/超时/取消记 failed；预检失败、执行启动失败（error 且无 exitCode、非 timeout/cancel/guardFailed）、guardFailed 授权失败记 failed 并置 trigger inactive；非零命令/脚本执行失败保持 trigger active（除非 maxRuns/expiry）——真实 runner 非零退出可能同时返回 `exitCode != null` 与 error（如 Command exited with code N），必须以 exitCode 非空视为已执行结果而非启动失败。事件 payload 不注入固定命令/脚本，事件仅用于 server/method/filter 匹配并保持“不可信外部数据”边界，固定命令/脚本文本始终来自保存的 trigger prompt。
- pending 恢复按 target kind 分支：new-session 继续 inspect task；command/script pending 记 failed「启动中断」、清 pending、不调用 new-session inspect、不重跑；旧 generation/已 suspend 的事件事务在 commit 前复查取消状态，不写 skipped/launch。rate limit/backlog/suspend/resume/dispose 对 command/script 事件同样适用：共用 12 次/分钟滑动窗口、全局 backlog 16、事件串行队列、`beginOperation('external')` 信号；suspend/dispose abort 在途执行并分离旧 generation/event token，旧完成不 commit；resume 后 recovery 处理残余 pending；事件执行不阻塞管理队列或 dispose。
- MCP 推送 payload 经 `renderMcpEventFraming` 包装为显式不可信数据块（JSON 转义）。长度语义统一为 JS 字符串长度（UTF-16 code units，与 TypeBox maxLength 一致，非 UTF-8 字节）：session 路径 framing 最大 32 KiB（`MCP_EVENT_FRAMING_MAX_CHARS = 32768` char）并可按 8000 字符分片投递（事件会话投递使用 schedule Inbox 源以允许 100000 字符总预算）；new-session 路径保留完整 saved prompt（≤6000）并按 `8000 - savedPrompt.length - 2` 的字符预算截断 framing/payload，总长严格 ≤8000（`MCP_EVENT_NEW_SESSION_PROMPT_MAX_CHARS`），超限附 `…[truncated]` 标记，避免创建任务后违反 `PiCreate` prompt maxLength；真实 Host 集成测试验证大 payload 触发成功且 trigger 保持 active、session 大 payload 分片投递成功。
- `source: 'mcp-event'`、`originKind: 'event-trigger'` 写入 run 摘要/历史。new-session 预检失败、启动失败、session 投递失败记录 failed 并停用 trigger 防止持续刷屏；`pendingLaunch` 恢复对 trigger 同样只回填不重试；启动对账从 trigger runs 回填缺失历史。

### 权限确认、Agent 工具与管理台

- `schedule_create/update/delete` 在 Agent 工具层经 `resources.confirmation` 走主窗口原生确认；确认文案由 kernel/policy 构造，展示项目、目标、prompt、timing/下一次预览、解析模型端点摘要、Worktree/清理默认值（new-session 无 `executionPolicy` 字段）及不自动批准工具/子 Agent。确认不可用、取消、拒绝返回 `ToolExecutionError`，不修改状态；确认后重检 scope/generation、项目权限、当前任务/记录、模型路由指纹、策略绑定，漂移拒绝。
- 工具强制绑定当前 `task.projectId`，跨项目写入返回 `schedule_not_found`，子 Agent 拒绝；写操作对 hosted task/root 的 fake 会话拒绝、对 new-session update/delete 同样检查；`schedule_create` 支持 session（当前会话）与 new-session（模型缺省用当前任务模型或 Profile 默认选择，worktree 需项目文件授权）；`schedule_list` 返回当前项目所有 session/new-session 日程摘要（含 target、status、next scheduledAt、最近 runs），工具描述同步为项目级所有日程。`schedule_update/delete` 可操作当前项目内日程；title-only new-session update 确认展示与实际持久化旧路由一致，语义更新确认展示并实际持久化重绑的新路由；delete 提交经服务串行内重新校验 expected/pending 的 `deleteExpected`，减少 TOCTOU；对存在 `groupId` 的副本拒绝改变 model/executionPolicy/target。工具 schema 仍拒绝 `projectId`/`groupId`/事件字段。
- P0 扩展：`scheduleToolSchemas` 的 `schedule_create`/`schedule_update` 支持完整选择器（含 `rrule`）、可选 `policy` 与 new-session `executionPolicy`；新增 `schedule_pause`、`schedule_resume`、`schedule_run`（仅 `{ id }`）。Agent 不开放 command/script：工具 schema 拒绝 command/script target，写操作按 id 查询时过滤并可读拒绝 command/script 日程。所有写操作继续经 `resources.confirmation` 主窗口原生确认，确认后重检 scope/generation、权限、任务/记录/目标/模型路由与策略绑定。pause 复用 `schedulePauseConfirmation`；resume 复用 reconfirm 确认与 `renewRecurringScheduleRecord`（仅 inactive 周期、拒绝过期/达 maxRuns、不补跑错过的 occurrence）；run 复用 `runSchedule` 语义（拒绝 pending/inactive/过期/达 maxRuns，手动运行不计 maxRuns）。group/pending/fake/一次性等边界均拒绝且不弹确认。
- `schedule_list` 返回当前项目 session/new-session 安全摘要（不含 prompt/runs 或 command/script 内容）；`schedule-list` 工具行为/描述一致返回当前项目所有会话与 new-session 日程（含 inactive、target、status、next scheduledAt、最近 runs）；写操作均原生确认；delete 在服务串行内按 expected/pending 重检。
- formal entry 的 session 日程 `scheduleTarget` 要求 `mode === 'real'`（仅 `allowFakeModel === true` 测试 Harness 例外）；mode 缺失/损坏/fake 拒绝而不是走无确认的 `!real` 分支；Agent 工具写操作也拒绝 fake 会话。
- Renderer 编辑器补齐快捷预设（1 小时后、每小时、每天 09:00、工作日 09:00）、最多 3 次未来 occurrence 预览和折叠策略高级选项；创建默认目标修正为项目级默认 `new-session`、会话内预选当前会话及对应项目；目录 `ScheduleDirectorySchema` 增加可选 `unreadCount`，基于运行历史未读/未归档记录按项目/会话聚合。侧栏与页面入口轮询目录以在对话工具创建/运行后刷新并展示未读角标。
- 新增顶层 `/scheduled` 路由与懒加载 `ScheduledPage`（P1 管理台），侧栏入口 `ScheduledNavItem` 显示全局未读角标。页面提供项目选择器，页面内保留“新建日程”编辑器入口；按“活跃日程 / 已暂停 / 事件触发器 / 收件箱”四个分区复用既有 `SchedulesDirectoryList`、`ScheduleEventTriggersPanel`、`ScheduleHistoryPanel` 与确认/编辑逻辑。不新增独立数据模型或 IPC。

### 无窗口后台启动与窗口恢复

- `bootstrapDesktop` 解析 `--background` / `--hidden`：单实例锁与 Profile/Runtime/托盘初始化照常执行；存在托盘或 macOS Dock 恢复入口时跳过首次 `createWindow`，以 background-ready 进入 ready。托盘创建失败时保留 macOS Dock 作为恢复入口；其他平台回退创建可见窗口。
- 托盘点击、macOS Dock `activate` 与 `second-instance` 继续调用 `restoreWindow` 创建/显示并聚焦窗口；启动竞态中的恢复请求通过 `restoreRequested` 延迟到窗口创建器就绪后可见启动；`window-all-closed` 不结束后台进程。托盘菜单在 macOS/Windows 提供可选的“登录时启动（后台）”开关（Windows 通过 `setLoginItemSettings` 传 `--background`，macOS 仅设置登录项并用启动时 `wasOpenedAtLogin` 推导后台模式，Linux 不显示该项目；异常时仅记录错误，不影响主流程），不强制开启。
- 退出前有启用日程或事件触发器时若无可用窗口，`confirmScheduledExit` fail-closed：发送 `cancel-quit` 并拒绝退出，不为了弹窗而新建窗口或绕过确认；桌面冒烟/无启用对象保持既有路径。

### 生命周期、失败关闭与并发边界

- Session 定时批量投递、runNow 的 session followup、session 事件触发的外部 `resolve`/`followup`/`flush` 均移出 schedules 串行队列/transact，只在短临界区提交状态与回执；慢会话不阻塞 list/pause/update 等管理操作。`runScheduleGuarded` 在确认并重检后于 profile 控制器队列外调用 `schedules.runNow`，避免慢 followup 占住 Profile 队列。
- runtime 用 AbortController 跟踪在途操作并区分 session 外部 I/O、new-session preflight 与 create/launch：session followup/preflight/dispose 不无限等待，旧完成放弃 commit/report；launch 以 pending runId 跟踪 gate，dispose 等待在途 create 收束后再让 Profile freeze/seal，恢复对账会等待同 runId 的 launch 收束后按 complete 判定 launched/failed；所有取消路径不写已关闭 store、不产生 unhandled rejection。
- maintenance `suspend`/`dispose` 清除 timer 并 abort 在途清理；`dispose` 不等待悬挂的 remove 或 command execute。runtime 的 session followup/runNow/事件投递在取消后放弃 commit；new-session preflight 通过请求 signal 可取消且不阻塞 dispose，在途 create/launch 则在 dispose 时等待其收束（signal 先 abort 阻止未开始/排队中的 create，已进入 create 的写入完成后再允许 Profile freeze/seal），取消后保留 `pendingLaunch` 由启动恢复对账，不写已关闭 store、不产生 unhandled rejection。suspend/dispose 递增运行 generation 并分离 drive/event dispatch 标记与旧提案，悬挂旧 preflight/launch/followup 在恢复后不再提交，也不阻塞新的 drive/事件 drain。
- command/script suspend/dispose abort 在途 command signal（由 `runScheduledCommand` 取消进程）；取消后的完成放弃 commit 并 report，不写已关闭 store；`pendingLaunch` 的 in-flight 标记在 abort 时清除；dispose 不等待悬挂 command execute。
- 所有取消/旧 generation 路径均不写已关闭 store；不产生未处理拒绝。

## 替代方案与边界

- Phase 1 复用 `schedules.json` 存全部历史：会放大单 store 写放大与备份校验失败面，Phase 2 改为独立 `schedule-history.json`。
- 在串行队列内直接调用 `taskControl.create`/命令/脚本：会阻塞日程管理、其他日程投递与 Profile 停止；采用意图先提交、串行外执行、串行内回填。
- 提供完整六状态机、`specDigest`/`scheduleRevision`/人工核对 acknowledge、`getScheduleRuns` IPC、`needs-review`/`needs-confirmation` 状态：Phase 1 只需要可见失败原因和同 id 重新确认恢复，超出简化版范围。
- 以 cron 近似模拟 RRULE 或引入 RRULE 库：新增依赖且语义受限；有界子集可无依赖并拒绝高频/复杂规则。
- 周期 Worktree 直接强制删除：会丢失未提交现场与分支；复用 `Worktrees.remove` 安全条件并对 blocked 记录原因/周期重试。
- MCP 事件直接作为可信 prompt：外部内容可注入用户指令；采用 framing + 隔离标记 + 超长截断 + 限流与停用。
- 多项目 group 拆成多次单项目写：任一步失败会留下部分副本；单次 schedules commit 原子更新。
- 在 service 内执行命令或复用 session 投递：会绕过 ProcessHost 沙箱/授权/有界输出，且污染模型权限模型；采用独立 command/script target 与 `runScheduledCommand`/`runScheduledScript`。
- 直接 `eval`/shell 执行脚本：绕过 ProcessHost 沙箱/授权/有界输出；经 `ProcessHost.startNode` 受监督执行。
- 允许 script 使用自定义 cwd/Worktree/模型策略：扩大权限边界；script 固定项目默认授权工作目录，只保留 timeout 与 sandbox preset。
- 允许 command/script 事件注入事件 payload 或自动重试：可能把不可信外部数据/重复外部副作用引入固定动作；明确拒绝 payload 注入与自动重试。
- 对过期/超限事件触发器保留 active：会造成事件洪水与重复 skipped；命中一次即 inactive 并记录历史。
- 对 command/已提交启动失败自动重试：可能重复外部副作用；只在 preflight 与 session followup 等可安全重试失败上重试。
- 用随机延迟而非确定性 jitter：难以测试且崩溃/恢复后不稳定；使用 shared 确定性 FNV-1a hash。
- 允许 command parallel 或 group/event/Agent command：扩大攻击面与授权边界；显式拒绝并保持默认串行/项目级 guarded。
- Agent 开放 command/script：会扩大模型可触发的本机固定动作面；保持封闭，由 Renderer/guarded action 管理。
- 先改打包结构或引入 CLI/云端：超出当前离线验收范围；先用 HTTP + curl。
- 后台启动失败时静默无入口：会导致不可恢复的无窗口进程；托盘失败回退可见窗口，无窗口退出确认 fail-closed。
- 启动后台即隐藏 Dock：macOS 丢失恢复入口；保留 Dock 并用托盘/Dock/second-instance 恢复。

## 后果

- 正向：日程具备可搜索/备份的运行历史、立即运行与通用暂停恢复、Agent 工具原生确认与管理、周期 Worktree 与安全清理、多项目 group、RRULE、无人值守策略、固定命令与受监督脚本、MCP 事件自动化、统一 `/scheduled` 管理台与无窗口后台运行；权限与漂移检查统一走 guarded action/原生确认/工具确认桥。
- 成本与风险：新增 `schedule-history.json` 存储格式与备份校验；group/事件/历史 IPC 扩大既有桥面，需 Renderer 同步接线；worktree 清理依赖 Git 与任务终态，blocked 会保留现场直至人工处理；受监督 Node 脚本与 command 仍是在 ProcessHost 沙箱内运行本地代码/进程，安全边界依赖 `permissionPreset`（永不 `danger-full-access`）、fileAccess、workspace 目录授权与 guard 轮询，撤销权限到下一次 ≤500ms 轮询取消之间存在短窗口；command/script 中断恢复仅记录未知副作用 failed，不保证外部未执行；事件内容不注入固定动作意味着无法按事件参数动态构造命令/脚本；event policy 过期/次数在事件到达时检查，若恰好在执行期间过期/达上限，已受理执行按自身结果收束后不再接受新事件；`schedules.json`/history schema 增加兼容归一化分支，需要真实 Profile/Controller 测试；Agent 工具确认缺口与 fake 会话拒绝作为边界记录；无窗口退出确认在存在启用日程时会拒绝来自托盘的退出，需要先恢复窗口确认；后台模式下部分依赖窗口的能力（提示确认/渲染侧操作）需先打开窗口；登录启动为托盘菜单可选操作，不保证跨平台失败时自动重试；Renderer `act(...)` 告警无独立门禁断言，仅要求新增测试尽量不引入告警。
- 不变量：单 store 意图先于外部效果；历史按 `runId` 幂等且最多 5000 条、字节预算 12 MiB；Project scope 授权不跨项目；Agent 工具写入必确认、永不暴露/管理 command/script 或 prompt/脚本内容；周期/一次性 Worktree 不指定分支名且只安全清理；group 副本独立 id 同 groupId 且仅 group API 可改/暂停/恢复/删除；事件外部数据永不进入可信指令、授权路径或 command/script payload；无人值守策略仅允许 read-only/workspace-write + never；`completedRuns` 仅 timer/event 成功受理计数；maxRuns 触发次仍执行后 inactive；expiresAt 精确到期边界停用；retry 不重复外部副作用且手动不写 retryState；`pendingLaunch` 不被并发 timer/manual/event 覆盖；command/script 永远项目级、fileAccess + ProcessHost 双授权、无 deliveries/Worktree、policy 无 retry/overlap；guardFailed 记授权检查失败并停用事件触发器；command 输出 history ≤8000 字符；事件外部数据永不进入可信指令或授权路径；过期/超限事件只跳过一次并 inactive；无窗口确认 fail-closed；所有取消/旧 generation 不写已关闭 store。

## 验证

- Shared：`packages/shared/test/schedule-state.test.ts`（旧 `sessionId` 归一化幂等、新 schema、Worktree、`runs` 校验与有界裁剪）、`schedule-history.test.ts`、`schedule-tools-schema.test.ts`、`schedule-events.test.ts`、`schedule-rrule.test.ts`、`schedule-policy.test.ts`、`schedule-command.test.ts`、`schedule-script.test.ts`（script target/policy、`executionKind` 历史、event command/script 目标与 policy/`completedRuns` 归一化）。
- Desktop：`schedule-runs.test.ts`、`schedule-host.test.ts`、`schedule-tools.test.ts`（含 pause/resume/run 确认与生命周期边界、Agent command/script 隐藏/拒绝、policy/rrule/executionPolicy 展示与漂移拒绝、group 单副本拒绝）、`schedule-storage.test.ts`（含 command history 备份 round-trip）、`schedule-editing.test.ts`、`execution-guards.test.ts`、`schedule-history.test.ts`、`schedule-run-now.test.ts`、`schedule-lifecycle.test.ts`、`schedule-worktree.test.ts`、`schedule-groups.test.ts`、`schedule-events.test.ts`、`schedule-reliability.test.ts`、`schedule-ipc.test.ts`、`mcp-notifications.test.ts`、`profile-confirmation.test.ts`、`task-policy-override.test.ts`、`worktree-remove.test.ts`、`schedule-policy.test.ts`、`schedule-command.test.ts`、`schedule-script.test.ts`、`scheduled-command.test.ts`、`scheduled-script.test.ts`、`automation-api.test.ts`（本机触发接口管理移除相关回归）、`policy-confirmations.test.ts`。覆盖 Session 投递/批量合并/stop/remove、new-session 意图先提交/启动恢复/重叠跳过/预检失败/路由与权限漂移、稳定 taskId/source/literalPrompt、暂停/重新确认/确认漂移、工具隔离、项目级删除/归档/会话删除不影响 new-session、旧盘读取不写盘与备份兼容、历史/备份与元数据保留、跨 store 失败、字节预算、Unread/markAll、真实 Host 大 payload、group 分叉/确认、事件 clearFilter/禁用 server/待启动与投递中边界、慢 I/O/dispose、投递中 title/prompt 编辑不重复、flush 失败记录与重复边界、new-session preflight/launch 取消与恢复对账、suspend/resume 悬挂事件、incomplete task failed 判定、project 清理边界、策略 schema 范围校验/替换/清空/group/confirmation/binding、jitter 确定性/跨下一 occurrence、maxRuns、expiry 与 retry 交互、parallel overlap、timer resolve retry、new-session/session retry/exhaust、手动失败不重试/不漂移计划与 arm timer、async preflight 跨过期/maxRuns final skip、reconfirm 过期/maxRuns 拒绝、route model 一致性、legacy storage 校验、command/script CRUD/event/group/parallel/retry 拒绝、timeout 1-300、timer preflight/pending/execute/history、非零/超时/guardFailed/预检失败不重试、manual runNow/overlap/跨计划时间触发下一 timer、timer/manual 竞争双向、final claim expiry skip、suspend/dispose/recovery、真实 `createSchedules` Host + fake ProcessHost 的 cwd/preset/timeout 集成、guarded 确认/更新/恢复/运行、fake host 权限撤销 + 真实 runner guard 轮询取消、缺失 newSession/command/script runtime 不忙循环、prune 缓存快速路径语义回归等。后台启动/恢复/退出确认相关回归覆盖于 `policy-confirmations.test.ts`、`project-removal.test.ts` 与桌面生命周期测试。
- Renderer：`apps/renderer/test/browser/schedules-new-session.test.tsx`、`schedules-phase2.test.tsx`、`settings-schedule-lifecycle.test.tsx`、`schedules-management.test.tsx`（预设/3 次预览/折叠高级选项/默认目标/管理台分区/项目选择/未读角标/侧栏入口/历史/收件箱/事件触发/多项目组/立即运行/清理确认），以及既有日程/设置回归；不存在独立 `act` 告警门禁断言，仅要求新增测试尽量不引入 React `act(...)` 告警。
- 门禁：`pnpm lint`、`pnpm check:architecture`、`pnpm check:docs`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm test:storage`、`pnpm test:workbench`、`pnpm --filter @workspace/desktop check-types`、`git diff --check`；完整全仓门禁由集成阶段执行。
- 文档入口：[automation](../modules/automation-extensions.md)、[task-execution](../architecture/lifecycle.md)、[development](../runbooks/development.md)、[permission-matrix](../architecture/authorization.md)、[storage-recovery](../architecture/storage.md)、[storage-layout](../architecture/storage.md)、[testing](../architecture/testing.md)、[ADR-0036](0036-local-trigger-interface.md)。
