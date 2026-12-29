# ADR-0032: 本地 Schedule 自动化能力收口

- 状态：已接受（其中暂停/恢复目标范围、Agent 工具 schema、命令/脚本/事件与日程管理能力等限制已由 [ADR-0033](0033-schedule-policy-and-command-automation.md)、[ADR-0034](0034-schedule-script-and-event-actions.md)、[ADR-0035](0035-project-deletion-lifecycle.md)、[ADR-0037](0037-schedule-agent-management-background-and-api-management.md) 取代或扩展，现行约束以上述 ADR 为准）
- 日期：2026-12-26
- 影响范围：`packages/shared/src/schedules/*`、`packages/shared/src/capabilities/models.ts`、`apps/desktop/src/automation/schedules/*`、`apps/desktop/src/app/profile-resources*.ts`、`apps/desktop/src/app/privileged-actions/automation.ts`、`apps/desktop/src/kernel/policy/automation.ts`、`apps/desktop/src/storage/local-backup-collect.ts`、`apps/desktop/src/kernel/contracts/profile.ts`

## 背景

[ADR-0031](0031-schedule-standalone-runs.md) 交付了项目级 `new-session` 目标、单 store `pendingLaunch` 启动协议和稳定 `taskId`，并将运行历史页、手动运行、Agent 工具确认桥、事件触发、多项目日程与周期 Worktree 列为延后项。这些能力需要在不引入第六状态机、不新增运行依赖、不削弱既有权限边界的前提下补齐，并让历史、备份、恢复和退出路径可验证。后续 Phase 2 调度策略（jitter/expiresAt/maxRuns/overlap/retry/status 过滤/group 单副本锁）与 Phase 3 固定 Shell 命令目标见 [ADR-0033](0033-schedule-policy-and-command-automation.md)，受监督 Node 脚本与事件触发器 command/script/限额扩展见 ADR-0034，Agent 日程管理与后台/API 管理见 ADR-0037；本 ADR 保留既有目标/历史/事件/group 基线，新增策略/脚本/命令/管理边界以 ADR-0033、ADR-0034、ADR-0037 为准。

## 决策

### 独立运行历史 Store、备份与对账

- 新增 `schedule-history.json`（DurableStore v1，`schedule-history`，上限 16 MiB），与 `schedules.json` 分开；启动时与 `schedules` 同一 Profile 打开序列注册并纳入 handles/seal/recover/release，`validateScheduleHistory` 使用 shared `validateScheduleHistoryState` 校验唯一 `runId`、canonical instant、标题/原因与 worktree 快照。
- 每次 run 结算（timer new-session launched/failed/skipped、session 定时投递 launched/failed/skipped、manual run、event trigger run、overlap skip、recovery）在同一 schedules 串行队列内按 `runId` 幂等 upsert 历史记录；读取/归档元数据与 worktree 清理状态在 upsert 时保留。保留策略按 `finishedAt ?? startedAt` 保留最新 5000 条（`SCHEDULE_HISTORY_LIMIT`），并按记录 JSON UTF-8 字节预算裁剪到安全阈值 `12 MiB`（低于 DurableStore 16 MiB 上限），避免大路径/大量记录触发 `Snapshot exceeds limit`；不按归档单独扩容。
- Session 定时批量投递先在短临界区/串行事务内完成整批 schedules 回执与 advance，并为每行把 timer run 摘要 append 到 `task.runs`；全部 schedule commit 完成后再逐条写 history。投递在途时仅 title/prompt 内容变更且 timing/scheduledAt/target 仍属于本次 occurrence 时，仍按本次投递推进到下一个计划（一次性消耗置 inactive）并保留用户新标题/prompt；回执与 run 结果使用实际发送时的 prompt 快照，而不是编辑后的新 prompt。时序/状态变更仍记录 skipped 并保留新计划。history upsert 失败只 catch/report 并使启动对账失效，不中断剩余 schedule commit 或导致已投递行重发；启动/首次驱动对账从 `pendingLaunch` 及 task/event trigger 内嵌最近 20 条 `runs`（含 session timer run）回填缺失历史，只写历史不触发执行。resolve/followup/flush 失败记录 `failed/投递失败` 到 task.runs 与 history（一次性保持 active 可重试/可见，周期保持计划时间等待下次驱动），不静默失败；同 occurrence 的重复失败去重记录。followup 已受理后 flush/确认失败无法完全避免重试重复投递，该重复风险明确记录为已知边界，同时保证 failed run/history 不静默丢失。
- `listScheduleRuns` 按项目（可选 scheduleId/eventTriggerId/archived/unread）过滤，输出 `unreadCount`（匹配 projectId/可选 scheduleId/eventTriggerId/archived，忽略 unread/cursor/limit），使用 base64url 编码 `${canonicalInstant}|${runId}` 不透明游标与 `SCHEDULE_HISTORY_PAGE_LIMIT=200` 上限；游标解码强制 canonical instant，排序与游标过滤共用同一时间+runId 比较器（同时间 tie 稳定）。`updateScheduleRun` 只读/未读/归档/取消归档；`markAllScheduleRunsRead` 一次 commit 原子将匹配范围全部未读置 readAt 并返回 updated 数量（无匹配不提交）。IPC 先校验 scope 与 projectId。
- 备份格式仍为 5：collect/verify 校验 `schedule-history.json` 版本 1、16 MiB、schema/instant/projectId 归属当前项目集合（`Backup schedule history ownership mismatch`），并随隔离恢复复制；旧备份没有该文件时可正常 verify/restore 为空历史。

### 立即运行、通用暂停与重新确认

- active 日程可 `runNow`：一次性立即消耗置 `inactive`（包括失败与重叠 skip），周期性额外运行不改变 `scheduledAt`/状态；`new-session` 复用 preflight、最近带 `taskId` 运行重叠检查与 `pendingLaunch(source: manual)` 单次 commit，启动在串行队列外执行；`session` 作为 existing-session followup 投递并只写 `runs`/历史，不写定时 `deliveries` 回执，投递期间仅 title/prompt 修改仍按本次已发送结果收束（一次性 inactive、周期不改计划），不会因内容编辑重新投递。
- 暂停/重新确认通用化到任意目标的周期性日程（session/new-session；command/script 的调度策略与暂停/恢复扩展见 ADR-0033/0034，现行范围以 ADR-0033/0034 为准），拒绝一次性 inactive 与 pendingLaunch；session 重新确认校验绑定会话未归档、非子 Agent、非 fake/非真实模型缺失失败关闭、项目模型发送权限，不改目标与路由，并用 shared `renewRecurringScheduleRecord` 重排到未来下一 occurrence；new-session 保留路由、执行策略、Worktree 与凭据重检。
- 对存在 pendingLaunch 的日程，update/delete/pause（含 Agent 工具 update/delete 与 guarded update）拒绝并可读提示；对 pendingLaunch 的事件触发器 update/delete 同样拒绝；reconfirm 保持拒绝。管理操作不改变 pending/active 状态，等待启动完成或恢复对账。Session 定时/手动投递在途时允许 title/prompt/timing update 与 pause（快照语义见上），但拒绝 delete/deleteExpected/group delete/removeSession/removeProject 以避免丢失已投递回执或历史；session 事件投递在途时拒绝 trigger update/delete（含改变目标），防止旧会话投递被记到新 target 或删除后丢 receipt/history。
- `runSchedule` 经 guarded action + 原生确认，确认展示项目/目标/prompt/当前解析 routeState（非仅保存的旧路由）/权限/一次性与周期语义/Worktree/session 后续回合说明；确认前绑定状态与当前 routeState，确认后重检漂移；外部会话 followup 在 schedule 串行队列与 profile 控制器队列外执行，避免慢 I/O 阻塞管理/停止。

### 周期 Worktree 与安全清理

- 周期 new-session 日程允许 Worktree，仍复用 `CreateWorktree`/`applySubmissionWorktree`，每次新 run 独立会话与独立 Worktree；启动时按当时 ref 解析且不允许指定分支名。未指定 `cleanupAfterDays` 时使用 shared `DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS = 7`。
- 启动成功从 conversation 读取 worktree 绑定写入历史精简快照（含 `cleanupAfterDays`）。后台维护在 Profile activation 初次执行并每 6 小时（`setTimeout(...).unref()`，独立于 task timer）扫描到期历史记录，仅当 result task/conversation 仍存在时调用 `Worktrees.remove(taskId, signal)`；`remove` 已有的终态/clean/HEAD==baseCommit/合并与授权检查保证不强删。
- 清理结果写历史 `worktreeCleanupState: 'removed' | 'blocked'`、`worktreeCleanupReason`、`worktreeCleanupCheckedAt`；blocked 记录原因并在 24 小时后重试，不重复写同一状态；任务/会话缺失或 Worktree 宿主不可用时直接 blocked。`cleanupScheduleWorktree` guarded IPC 按 `input.projectId` 查该项目运行历史并校验 task/会话归属，不能凭任意 taskId 清理其他项目/非日程任务；history record 存在但任务/会话（或会话 Worktree 绑定）缺失时不弹确认，直接安全更新历史 `blocked` + 原因 + checkedAt 并返回 false；已 removed 不重复；确认后调用同一 `remove`，blocked 返回 false 并更新历史原因。
- maintenance `suspend`/`dispose` 清除 timer 并 abort 在途清理，dispose 不等待悬挂的 remove。runtime 的 session followup/runNow/事件投递在取消后放弃 commit；new-session preflight 通过请求 signal 可取消且不阻塞 dispose，在途 create/launch 则在 dispose 时等待其收束（signal 先 abort 阻止未开始/排队中的 create，已进入 create 的写入完成后再允许 Profile freeze/seal），取消后保留 pendingLaunch 由启动恢复对账，不写已关闭 store、不产生 unhandled rejection；partial/incomplete task 由 `inspect.complete === false` 记 failed「启动中断」而不误记 launched。suspend/dispose 递增运行 generation 并分离 drive/event dispatch 标记与旧提案，悬挂旧 preflight/launch/followup 在恢复后不再提交，也不阻塞新的 drive/事件 drain。

### Agent 工具确认桥与越权收口

- `schedule_create/update/delete` 在 Agent 工具层经 `resources.confirmation` 走主窗口原生确认；确认文案由 kernel/policy 构造，展示项目、目标、prompt、timing/下一次预览、解析模型端点摘要、Worktree/清理默认值（new-session 无 executionPolicy 字段）及不自动批准工具/子 Agent。确认不可用、取消、拒绝返回 `ToolExecutionError`，不修改状态；确认后重检 scope/generation、项目权限、当前任务/记录、模型路由指纹，漂移拒绝。
- 工具强制绑定当前 `task.projectId`，跨项目写入返回 `schedule_not_found`，子 Agent 拒绝；写操作对 hosted task/root 的 fake 会话拒绝、对 new-session update/delete 同样检查；`schedule_create` 支持 session（当前会话）与 new-session（模型缺省用当前任务模型或 Profile 默认选择，worktree 需项目文件授权）；`schedule_list` 返回当前项目所有 session/new-session 日程摘要（含 target、status、next scheduledAt、最近 runs），工具描述同步为项目级所有日程。`schedule_update/delete` 可操作当前项目内日程；title-only new-session update 确认展示与实际持久化旧路由一致，语义更新确认展示并实际持久化重绑的新路由；delete 提交经服务串行内重新校验 expected/pending 的 `deleteExpected`，减少 TOCTOU；对存在 groupId 的副本拒绝改变 model/executionPolicy/target。工具 schema 仍拒绝 projectId/groupId/事件字段；rrule、policy、executionPolicy 与日程管理/暂停/恢复/运行工具已由 ADR-0037 扩展，以 ADR-0037 为准。

### 多项目 Group 副本

- shared `scheduleMethods` 新增精确契约：`createScheduleGroup`（`harness:schedule:group:create`）、`updateScheduleGroup`（`harness:schedule:group:update`）、`deleteScheduleGroup`（`harness:schedule:group:delete`）；输入 schema 导出 `ScheduleGroupCreateInput/UpdateInput/DeleteInput`。
- group 仅支持 `new-session`、2–20 个唯一项目、禁止 Worktree 与 session 目标；每个副本有独立 `record.id`、各自 `projectId` 与 `target`（含路由/执行策略），共享 `randomUUID()` 生成的 `groupId`；一次 schedules commit 原子添加全部副本，任一项目不可用/权限不满足整体拒绝不写。各副本由独立 runner 运行并写各自 projectId 历史。
- group update 以 `sourceProjectId` 副本的 `expected` 做并发校验，统一应用标题/prompt/定时规则（每个副本独立重算 next）与 model/executionPolicy（及路由重解析），单次 commit 原子更新所有副本；guarded action 逐项目验证存在、`modelSend`、按每个副本自身 model 解析并校验路由与目标，绑定全部副本当前 record/target/route 与逐项目权限/revision，漂移拒绝并展示所有项目副本。更新前强制副本 target kind/model/executionPolicy/route 一致、无 worktree，已分叉返回明确错误不自动改写；route 必须匹配目标 model，禁止把 source route 写到不同 model 副本；单独 update / Agent update 对带 groupId 的任务改变 model/executionPolicy/target 拒绝并引导 group update。`getScheduleGroup`（`harness:schedule:group:get`）服务/IPC/guarded read 校验 projectId 属于组且所有项目快照可用，返回该组全部副本目录。group delete 经 guarded 原生确认（输入必填 projectId 且属于组，展示所有项目/副本/数量），删除全部副本但历史保留可查；pendingLaunch 副本拒绝 update/delete；`removeProject(projectId)` 服务方法删除该项目全部任务、事件触发器与历史，供项目删除生命周期调用（实际项目永久删除生命周期与 Renderer 入口见 [ADR-0035](0035-project-deletion-lifecycle.md)）。

### RRULE 有界运行时接入

- shared 已有无依赖有界 RRULE 子集（`FREQ` HOURLY/DAILY/WEEKLY/MONTHLY/YEARLY、`INTERVAL`、`BYDAY`、`BYMONTHDAY`（不支持与 WEEKLY 组合）、`BYMONTH`、`BYHOUR`、`BYMINUTE`、`COUNT`/`UNTIL`（互斥，`COUNT` 1..10000；`UNTIL` YYYYMMDD 或 UTC YYYYMMDDTHHMMSSZ）、`WKST`，数值 BYDAY ordinal 仅 MONTHLY/YEARLY 且 -53..53、拒绝 0；搜索范围 400 年/四位数年份；拒绝 SECONDLY/MINUTELY，最细 HOURLY；DST 跟随 schedule-zone 语义）。记录 kind `rrule` 存 `expression/timeZone/dtstart/scheduledAt`。桌面 service 的 create/update/reconfirm、runtime `resolveRecurringOccurrence`、`renewRecurringScheduleRecord`、状态校验/备份与恢复全部复用 shared；确认文案展示 rrule 表达式、时区与下一次预览（工具 schema 对 rrule/policy/executionPolicy 的支持及管理工具范围由 ADR-0037 扩展）。

### 无人值守 ExecutionPolicy

- `ScheduleNewSessionTargetWishSchema` 与 stored target 均支持可选 `executionPolicy: { permissionPreset: 'read-only' | 'workspace-write', approvalPolicy: 'never' }`；shared 校验拒绝 `read-only` 与 Worktree 组合、拒绝 group 的 session/Worktree 目标；guarded create/update/reconfirm 解析并绑定该策略，确认文案明确展示权限预设、审批策略 `never`（不会等待审批，需要逐次确认的受保护操作会被拒绝）、沙箱范围与不自动批准工具。
- `launchNewSession` 在存在策略时作为 `TaskCreateOptions.sessionPolicy` 传入 `TaskController.create`，使新会话首个 turn 前即持久化 `approvalPolicies` 覆盖；无策略时保持 Profile 默认不变。preflight/启动恢复/确认漂移均检查策略与路由合法性。

### MCP 事件触发与不可信数据边界

- `schedules.json` 的 `eventTriggers?` 持久化触发器：项目级、标题/prompt、完整 target（含路由/Worktree/executionPolicy）、`serverName`、`method`、可选 JSON 等值 `filter`、状态、`pendingLaunch`、最近 20 条 `runs` 与时间。CRUD IPC 注册 shared event methods（guarded create/update/delete 原生确认，list 授权）；创建/更新校验 MCP server 存在、filter 长度 ≤ `SCHEDULE_EVENT_FILTER_MAX_LENGTH`、内容与目标合法。
- runtime 通过 `resources.mcp.onNotification`（可注入测试源）订阅，仅 Profile active 且未 dispose 时接收事件，suspend 忽略并清空排队事件；dispose 取消订阅并 abort 在途操作。事件 dispatch 使用 generation 令牌，suspend/dispose 分离 `eventRun` 标记，因此悬挂的旧 followup 即使永不 resolve 也不阻塞恢复后的新事件 drain，旧完成因 signal/generation 取消放弃 commit 并 report。匹配 active trigger 的 `projectId` 存在、server/method 精确与 `matchesScheduleEventFilter` 等值后执行；session 事件投递在途期间拒绝该 trigger 的 update/delete；每 trigger 12 次/60s 滑动窗口、全局事件 backlog 16 与串行事件队列（按事件删除的 trigger 清理限流表），超限丢弃并 report 诊断，不无限保存；重叠（pendingLaunch 或最近带 taskId 未终态任务）记录 skipped，新一次触发不再创建并行会话。
- 创建/更新事件触发器校验 `serverName` 存在且 `enabled === true`（更新即使 serverName 未变也重检；禁用/不存在拒绝，文案统一为“MCP 服务器不存在或未启用。”）；`update` 支持 `clearFilter: true` 清空 filter，与同时提供 filter 互斥；确认文案展示 status 变化、当前/新 filter、target/模型、Worktree 清理天数与执行策略变化。pendingLaunch 的 trigger update/delete 拒绝。
- MCP 推送 payload 经 `renderMcpEventFraming` 包装为显式不可信数据块（JSON 转义）。长度语义统一为 JS 字符串长度（UTF-16 code units，与 TypeBox maxLength 一致，非 UTF-8 字节）：session 路径 framing 最大 32 KiB（`MCP_EVENT_FRAMING_MAX_CHARS = 32768` char）并可按 8000 字符分片投递（事件会话投递使用 schedule Inbox 源以允许 100000 字符总预算）；new-session 路径保留完整 saved prompt（≤6000）并按 `8000 - savedPrompt.length - 2` 的字符预算截断 framing/payload，总长严格 ≤8000（`MCP_EVENT_NEW_SESSION_PROMPT_MAX_CHARS`），超限附 `…[truncated]` 标记，避免创建任务后违反 PiCreate prompt maxLength；真实 Host 集成测试验证大 payload 触发成功且 trigger 保持 active、session 大 payload 分片投递成功。`source: mcp-event`、`originKind: event-trigger` 写入 run 摘要/历史。new-session 预检失败、启动失败、session 投递失败记录 failed 并停用 trigger 防止持续刷屏；pendingLaunch 恢复对 trigger 同样只回填不重试；启动对账从 trigger runs 回填缺失历史。

### 生命周期、失败关闭与并发边界

- Session 定时批量投递、runNow 的 session followup、session 事件触发的外部 `resolve`/`followup`/`flush` 均移出 schedules 串行队列/transact，只在短临界区提交状态与回执；慢会话不阻塞 list/pause/update 等管理操作。runScheduleGuarded 在确认并重检后于 profile 控制器队列外调用 `schedules.runNow`，避免慢 followup 占住 Profile 队列。
- runtime 用 AbortController 跟踪在途操作并区分 session 外部 I/O、new-session preflight 与 create/launch：session followup/preflight/dispose 不无限等待，旧完成放弃 commit/report；launch 以 pending runId 跟踪 gate，dispose 等待在途 create 收束后再让 Profile freeze/seal，恢复对账会等待同 runId 的 launch 收束后按 complete 判定 launched/failed；所有取消路径不写已关闭 store、不产生 unhandled rejection。维护 dispose 同样不等待悬挂 remove。
- formal entry 的 session 日程 `scheduleTarget` 要求 mode === 'real'（仅 `allowFakeModel === true` 测试 Harness 例外）；mode 缺失/损坏/fake 拒绝而不是走无确认的 `!real` 分支；Agent 工具写操作也拒绝 fake 会话。
- `schedule-list` 工具行为/描述一致返回当前项目所有会话与 new-session 日程（含 inactive、target、status、next scheduledAt、最近 runs），写操作均原生确认；delete 在服务串行内按 expected/pending 重检。

## 替代方案

- 复用 `schedules.json` 存全部历史：会放大单 store 写放大与备份校验失败面，已由 ADR-0031 暂缓，本阶段独立 store 更清晰。
- 以 cron 近似模拟 RRULE 或引入 RRULE 库：新增依赖且语义受限；有界子集可无依赖并拒绝高频/复杂规则。
- 周期 Worktree 直接强制删除：会丢失未提交现场与分支；复用 `Worktrees.remove` 安全条件并对 blocked 记录原因/周期重试。
- MCP 事件直接作为可信 prompt：外部内容可注入用户指令；采用 framing + 隔离标记 + 超长截断 + 限流与停用。
- 多项目 group 拆成多次单项目写：任一步失败会留下部分副本；单次 schedules commit 原子更新。

## 后果

- 正向：Schedule 具备可搜索/备份的运行历史、立即运行与通用暂停恢复、Agent 工具原生确认、周期 Worktree 与安全清理、多项目 group、RRULE、无人值守策略与 MCP 事件自动化；权限与漂移检查统一走 guarded action/原生确认/工具确认桥。
- 成本与风险：新增 `schedule-history.json` 存储格式与备份校验；group/事件/历史 IPC 扩大既有桥面，需 Renderer 同步接线；worktree 清理依赖 Git 与任务终态，blocked 会保留现场直至人工处理；MCP 事件的外部内容与频率仍由用户确认与限流限制。
- 不变量：历史按 `runId` 幂等且最多 5000 条；Project scope 授权不跨项目；Agent 工具写入必确认；周期 Worktree 不指定分支名且只安全清理；group 副本独立 id 同 groupId；事件外部数据永不进入可信指令或授权路径；无人值守策略仅允许 read-only/workspace-write + never。

## 验证

- Shared：`packages/shared/test/schedule-history.test.ts`、`schedule-tools-schema.test.ts`、`schedule-events.test.ts`、`schedule-state.test.ts`、`schedule-rrule.test.ts`。
- Desktop：既有 `schedule-*.test.ts` 更新并新增 `schedule-history.test.ts`、`schedule-run-now.test.ts`、`schedule-lifecycle.test.ts`、`schedule-worktree.test.ts`、`schedule-groups.test.ts`、`schedule-events.test.ts`、`schedule-reliability.test.ts`、`schedule-ipc.test.ts`、`schedule-tools.test.ts`、`schedule-storage.test.ts`、`mcp-notifications.test.ts`、`profile-confirmation.test.ts`、`task-policy-override.test.ts`、`worktree-remove.test.ts`。历史/备份与元数据保留、跨 store 失败、字节预算、Unread/markAll、真实 Host 大 payload、group 分叉/确认、事件 clearFilter/禁用 server/待启动与投递中边界、慢 I/O/dispose、投递中 title/prompt 编辑不重复、flush 失败记录与重复边界、new-session preflight/launch 取消与恢复对账、suspend/resume 悬挂事件、incomplete task failed 判定、project 清理边界均有回归。
- Renderer：`apps/renderer/test/browser/schedules-new-session.test.tsx`、`schedules-phase2.test.tsx`、`settings-schedule-lifecycle.test.tsx`（phase2 覆盖历史/收件箱/事件触发/多项目组/立即运行/清理确认；不存在独立 act 告警门禁断言，仅要求新增测试尽量不引入 React `act(...)` 告警，等待 Renderer 后续修复时不作虚假宣称）。
- 门禁：`pnpm lint`、`pnpm check:architecture`、`pnpm check:docs`、`pnpm typecheck`、受影响工作区 `test`/`build`；完整全仓门禁由集成阶段执行。
- 文档入口：[automation](../modules/automation.md)、[task-execution](../architecture/task-execution.md)、[storage-recovery](../architecture/storage-recovery.md)、[permission-matrix](../reference/permission-matrix.md)、[storage-layout](../reference/storage-layout.md)、[development](../runbooks/development.md)。
