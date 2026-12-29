# ADR-0031: Schedule 项目级新建会话目标与单 Store 启动协议

- 状态：已接受（Phase 1 历史决策；其中运行历史、手动运行、Agent 工具确认桥、事件触发、周期 Worktree、多项目组等延后项及“不新增独立历史/仅一次性 Worktree/仅 Session 工具”等限制已由 [ADR-0032](0032-local-schedule-automation-completion.md)、[ADR-0033](0033-schedule-policy-and-command-automation.md)、[ADR-0034](0034-schedule-script-and-event-actions.md)、[ADR-0037](0037-schedule-agent-management-background-and-api-management.md) 取代或扩展，现行约束以上述 ADR 为准）
- 日期：2026-12-26
- 影响范围：`packages/shared/src/schedules/*`、`packages/shared/src/capabilities/models.ts`、`apps/desktop/src/automation/schedules/*`、`apps/desktop/src/execution/control/*`、`apps/desktop/src/kernel/policy/automation.ts`、`apps/desktop/src/app/privileged-actions/automation.ts`、`apps/renderer/src/automation/*`

## 背景

原有 Schedule 只绑定 `projectId + sessionId`，到期向该会话 Inbox 写入 followup。部分自动化需要在到期时于指定项目创建一个全新的独立会话并发送保存的 prompt，同时保留已有会话日程的投递、批量合并、回执与 `stopSession`/`removeSession` 行为。

关键约束：

- 日程存储只使用现有 `schedules.json` DurableStore，不新增独立运行历史 store、备份文件或 Profile 注册。
- 外部创建任务不能在保留日程串行队列时执行，否则长时间 `create` 会阻塞日程管理与 Profile 停止。
- 崩溃或重启不能把“已推进周期但会话没有创建”误判为成功，也不能自动重跑已产生的副作用。
- 新建会话日程是项目级资源，不能被会话归档、删除或 `stopSession` 连带清理；Agent 工具必须继续只操作当前项目的当前会话目标。

## 决策

### 数据模型与旧盘兼容

- `ScheduleTarget` 区分 `session` 与 `new-session`。`new-session` 持有 `ModelSelection`、持久化路由指纹 `ModelRouteState`（与 `modelRouteState` 输出同构，schema 位于 `@workspace/shared/capabilities`）以及可选 `worktree: { repository, from }`（不允许用户指定分支名）。
- `ScheduleTask` 增加 `target`、`pendingLaunch?`、有界 `runs`（最多 20 条、最新在前）；`runs` 只保存启动摘要、失败/跳过原因和可打开结果的 `taskId`/`sessionId`，不保存完整 prompt。
- 存储版本仍为 `DURABLE_STORE_VERSION=1`。磁盘兼容 schema 同时接受旧 `{projectId, sessionId, ...}` 与新结构；`validateSchedules` 在读取时幂等归一化旧记录为 `target: { kind: 'session', sessionId }` 与 `runs: []`，不读时钟、不写盘；首次真实写入才整份按新结构保存。DurableStore 的磁盘未变校验继续比较归一化结果。
- 备份仍复用 `schedules.json`，校验时使用磁盘兼容 schema 后再归一化；不新增备份文件。

### 单 Store 意图先于外部效果

- Runtime 保留单 timer、最早 `scheduledAt`、串行队列与启动扫描；周期日程仍只补最新一次。Session 目标保持原有批量合并与投递回执语义；`collectRecurringGroup` 只合并同会话的 Session 目标。
- `new-session` 到期流程：预检（项目、`permissions.modelSend`、路由指纹、`runtimeKey`、`models.prepare` 后再次核对路由；有 Worktree 时额外校验 `permissions.fileAccess`、项目授权范围与 Worktree 能力，且不发送模型请求）→ 与最近带 `taskId` 的未结束运行重叠时记录 `skipped/日程重叠` 并推进/停用 → 预检失败记录可读 `failed` 并使日程 `inactive` → 串行内重读确认仍 active 且 `record + target` 与当前计划时间未变，否则记录可读 `skipped`（含计划时间被更新/日程停用）且不启动 → **同一次 schedules commit** 写入 `pendingLaunch` 并推进周期 `scheduledAt` 或把一次性日程置 `inactive` → 串行外经 `modelTransaction` 调用 `taskControl.create` → 串行内回填 `launched` 或 `failed` 并清除 `pendingLaunch`。
- 一次性启动失败保留日程行和 `runs` 失败记录，不静默删除。启动失败不影响 Runtime 为下一个 active 日程 arm timer。
- 启动恢复：服务首次驱动时先处理遗留 `pendingLaunch`：`findTask(runId)` 存在则回填 `launched` 与任务/会话标识，不存在则记录 `failed/启动中断` 并清除意图；不重试、不补跑，恢复后再扫描到期。
- `suspend`/`dispose` 沿用现有单 timer 与 running 等待机制：`suspend` 后不再领取新运行，未开始的启动放弃并由下次恢复按中断处理；已在途的异步 `create` 收束后再结束，避免引入复杂异步屏障。

### 稳定 taskId、source 与 literalPrompt

- `TaskController.create` / `createTaskSubmission` 增加可选 `TaskCreateOptions`：`taskId?`、`source?`、`literalPrompt?`。
- `taskId` 仅允许没有 fork、已有会话或结构化输入的新会话路径；落到已有 `createTask` 幂等能力。复用已有 task 前校验项目、真实模型 agent、模型选择、prompt artifact 一致以及 Worktree 请求严格一致（任一存在/缺失不匹配或 `from` 无法核验均失败关闭，不静默复用）；不一致抛错不覆盖、不重初始化。
- `startInboxTurn` 参数化首轮 source；调度创建传 `{ kind: 'schedule', id: scheduleId }`，普通创建保持 `user`。
- `literalPrompt` 旁路 `/plan` 控制命令解析，避免 prompt 中的 `/plan` 被当作仅切换模式的命令。会话 ID 在现有 `setupSubmissionConversation` 路径回填。

### 项目级所有权、寻址与工具隔离

- `list({ projectId?, sessionId? })` 有 `sessionId` 时只返回匹配的 Session 目标；否则返回项目/Profile 全部。`create/update/reconfirm/pause/delete` 项目级寻址；`stopSession/removeSession` 只匹配 Session 目标。
- `update` 的 `expected` 同时比对 `record + target`，禁止 Session 与 new-session 互换或改绑已有会话；仅 new-session 可修改模型/Worktree，Worktree 只允许一次性日程。new-session 的语义更新即使省略 `target` 也会持久化确认时解析的路由指纹；纯标题修改不重绑路由。
- Agent 工具 schema 不新增 target/project/model/worktree，并在执行层强制使用当前项目与当前会话的 Session 目标封装，不能列出、修改、删除或恢复 new-session，也不能跨项目。既有 Session 工具缺少原生确认仍是已知风险，本阶段不扩权、不新增工具确认桥。
- 暂停/恢复仅支持周期性 new-session：`pauseSchedule` 简单 IPC 无副作用地把 active 置 inactive；`reconfirmSchedule` 通过受保护确认重新检查项目、模型发送、模型选择/路由与凭据，确认后更新 `target.route`、恢复 active 并把 `scheduledAt` 设为当前时刻之后下一个 occurrence（不补暂停期间）。一次性已消耗 inactive 不恢复；Session 目标行为不变。
- 创建/更新/恢复确认继续使用 `guardedProfileOperation`：确认前绑定当前任务、目标、解析路由与项目权限，确认后重检，漂移拒绝。确认文案披露新会话每次自动发送真实模型请求、不自动批准工具/子 Agent，以及 Worktree 启动时按当时 ref 解析且不自动删除。

### 明确延后

- 不新增 `schedule-runs` 独立 DurableStore/备份文件/Profile 注册，不新增复杂六状态机、`specDigest`/`scheduleRevision`/人工核对 acknowledge、`getScheduleRuns` IPC、`needs-review`/`needs-confirmation` 状态。
- 不实现 `runNow`/手动运行、完整运行历史页面、事件/API/GitHub/云端触发、定时 shell/脚本、Agent 工具原生确认桥。

## 替代方案

- 独立运行历史 store：需要跨 store 对账、备份与 Profile 生命周期注册；单 store `runs` 摘要已能展示最近失败/成功原因与恢复入口，复杂度更低。
- 在串行队列内直接调用 `taskControl.create`：实现简单但会阻塞日程管理、其他日程投递与 Profile 停止；改为意图先提交、串行外创建、串行内回填。
- 提供完整状态机与人工核对流程：Phase 1 只需要可见失败原因和同 id 重新确认恢复；六状态机和 acknowledge 超出简化版范围。

## 后果

- 正向：项目级定时自动创建独立会话具备可审计的最近运行摘要、可打开结果会话、失败后同 id 恢复与明确路由/权限漂移保护；Session 日程行为不回归。
- 成本与风险：`schedules.json` schema 增加兼容归一化分支；新增 new-session 预检与启动恢复路径需要真实 Profile/Controller 测试；Agent 工具确认缺口继续作为已知风险记录。
- 不变量：单 store 意图先于外部效果；周期 Worktree 禁止；一次性失败行保留；Agent 工具只能操作当前项目当前会话的 Session 目标；旧盘读取不写盘、首次写入整份升级。

## 验证

- Shared：`packages/shared/test/schedule-state.test.ts` 覆盖旧 `sessionId` 归一化幂等、新 schema、Worktree 仅一次性、`runs` 校验与有界裁剪。
- Desktop：`schedule-runs.test.ts`、`schedule-host.test.ts`、`schedule-tools.test.ts`、`schedule-storage.test.ts`、`schedule-editing.test.ts`、`execution-guards.test.ts` 覆盖 Session 投递/批量合并/stop/remove、new-session 意图先提交、启动恢复、重叠跳过、预检失败/路由与权限漂移、稳定 taskId/source/literalPrompt、暂停/重新确认/确认漂移、工具隔离、项目级删除/归档/会话删除不影响 new-session、旧盘读取不写盘与备份兼容。
- Renderer：`apps/renderer/test/browser/schedules-new-session.test.tsx` 与 `settings-schedule-lifecycle.test.tsx` 覆盖项目级列表、目标选择、模型/Worktree、runs/失败原因/结果会话链接、暂停与重新确认入口。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:architecture`、`pnpm test:storage`、`pnpm test:workbench`、`pnpm check:docs`。文档入口：[automation](../modules/automation.md)、[task-execution](../architecture/task-execution.md)、[development](../runbooks/development.md)、[permission-matrix](../reference/permission-matrix.md)、[storage-recovery](../architecture/storage-recovery.md)、[storage-layout](../reference/storage-layout.md)。
