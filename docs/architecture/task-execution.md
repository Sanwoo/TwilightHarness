# 任务执行与状态机

## 状态

任务持久状态来自 `@workspace/shared/tasks` 的 `TaskState`，阶段包括 `queued`、`running`、`waiting`、`paused`、`requires_review`、`completed`、`cancelled` 等。纯函数转移集中在 `execution/control/task-state-transitions.ts` 与 `task-transition.ts`：

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: command admitted
  running --> waiting: browser/approval/user wait
  waiting --> running: resumed
  running --> paused: stop / disconnect
  running --> requires_review: unknown external effect
  running --> completed: terminal success
  running --> cancelled: cancel
  paused --> running: explicit resume
  requires_review --> completed: verified
  requires_review --> cancelled: explicit resolution
```

- 每次更新用 `version + attempt` 校验陈旧执行器；不匹配的转移保持原状态。
- `hasUnknownPiEffects` 时暂停进入 `requires_review`，不自动重放工具或浏览器点击。
- 取消当前会话只停止当前执行；已受理子代理、后台 Job/Workflow 独立运行。
- 恢复时 `repairInterruptedTasks` 修复中断记录并将未知效果保留为人工核验。

## 并发与所有权

- `TaskController` 串行化命令，维护执行 flight 与取消信号；对话提交队列由 `conversation-execution.ts` 协调。
- `pi-scheduler.ts` 管理主/子代理激活、并发槽位与 turn idle 协调；`actor-activations.ts` 记录运行中的代理。
- `pi-broker.ts` 在 main 与 Runtime 之间转发模型/工具请求并执行 permission gate。
- 工具执行前重验任务/项目/工作区权限；浏览器与 native 动作逐次检查（Native 额外校验 macOS 系统权限与当前应用选择）。

## 取消与重试

- 认领失败或中断的普通命令保留原任务身份，重试不丢用户后续编辑。
- 模型请求重试与 provider failure 由 `execution/models/pi-request-retry.ts`、`pi-provider-failure.ts` 处理；仅有界可重试失败退避重试（最多 5 次、10s 上限），鉴权/4xx/上下文溢出不重试；超时/取消使用显式 AbortSignal。工具批次默认上限 10（对齐 DSH agent-loop），按工具元数据与 MCP 安全注解决定并行。见 [ADR-0019](../adr/0019-settings-simplification.md)。
- 真实模型发送必须经过 `real-model-command-guard.ts` 与原生确认；子代理/答案/唤醒分别记录确认种类。
- 正式装配只执行真实模型；旧 fake 任务在正式入口只读，继续/重试/分支/日程/团队命令被拒绝。fake 执行仅在独立测试 Harness 或显式 `allowFakeModel` 测试夹中可用，见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。

## 本机触发接口

- 本机触发接口（[ADR-0036](../adr/0036-local-automation-http-api.md)、[ADR-0046](../adr/0046-local-trigger-interface-untrusted-input.md)）仅在当前 Profile 活动时监听 `127.0.0.1`，用 Bearer token 认证本机客户端（scheme 大小写不敏感，SHA-256 摘要 `timingSafeEqual` 常量时间比较，畸形/多 token/空白 401）；设置（enabled/port，默认 disabled/4789）与令牌提示/密文存 `automation-api.json`，旧盘残留 `manageSchedules` 读取剥离、首次确认写入清理，受保护存储不可用时 token 仅当前 Profile 内存、重启不启动；`rotateToken` 替换为新 token（清除旧 token/旧密文/旧 hint，停用态轮换保持停用），停用清除 token/密文/提示；新建 Profile 或从备份恢复后默认停用且无 token，重新打开已有受保护 Profile（reload）保留配置/密文并按 protected 存储可用性恢复监听。设置保存经 `automation-api` 原生确认（停用+轮换确认标题/按钮按原启用状态区分“停用并轮换令牌”/“轮换令牌并保持停用”）与 guarded binding/预绑定端口回滚，只读 `getAutomationApi` 返回 running/boundPort/tokenConfigured/tokenHint；服务在 Profile activate/suspend/resume/close/quit 与 storage seal/reconcile/release 中启动/停止/关闭。
- HTTP 仅开放需认证的 `GET /v1/health` 与 `POST /v1/projects/:projectId/schedules/:scheduleId/run`；原 `/v1/projects/:projectId/schedules` 管理集合、单项与 `pause`/`resume` 端点已移除并返回脱敏 404，`manageSchedules`/`manage_schedules_disabled` 不再存在。协议边界：拒绝非 loopback 和 `Origin`，无 CORS，空 Content-Type（缺失或仅空白）允许、非空非 JSON 415，body ≤16 KiB 且 10s 超时（超时先返回脱敏 408 JSON + `connection: close` 再安全关闭连接，请求读取中 suspend/close 关闭连接）；`/run` 请求体为空/`{}`或精确 `{ "input": "..." }`（纯文本 ≤4000 字符，空或纯空白视作无上下文；非法 JSON、非对象、非字符串/超长 input 或未知字段 400 固定文案，>16 KiB 413），不可信 input 仅附加当次运行 framing（session followup 或 ≤8000 new-session prompt 截断预算），不修改日程配置、不授予工具/权限/审批、不进入 schedules/history/日志/错误；command/script 非空 input 在 pending/run/history 前返回 400 固定错误，空请求仍可触发；每 token 30 次/分钟限流（同设置保存不重置窗口，仅 token 轮换/真正变化或新监听清计数），响应无缓存并脱敏错误，不记录 token/body/input。运行调用 `Schedules.runNow(binding, id, { source:'api', input? })`：`pendingLaunch.source`、task `runs`、`ScheduleRun` 与 `schedule-history.json` 均记 `source='api'`（失败/跳过 run 同样记 `source='api'`），复用周期不推进 scheduledAt、一次性消耗、overlap/preflight/expires/maxRuns/权限语义；并发 session 目标 `runNow` 通过 runtime per-schedule 预约互斥，第二次并发写 skipped「日程重叠」不重复 followup；归档/已删除/不可用会话（`ScheduleTargetUnavailableError`）与 `ScheduleInputError('subagent_session')` 映射 409 `schedule_unavailable`，其他 `ScheduleInputError` 400，初始 pendingLaunch/投递中 409 `schedule_busy`，停用 409 `schedule_inactive`，未知项目/日程 404；事件触发器仍仅 mcp-event。

## 项目删除生命周期

- 项目永久删除必须经 main 原生确认（`project-removal`），由 `removeProjectGuarded` 在 Profile 串行队列内 inspect/commit 两阶段执行；禁止无确认入口。生产 IPC 使用 `resources.confirmation`（`ProfileConfirmation` 通道）：未绑定/窗口不可用/Profile suspend fail-closed，取消或 suspend 立即 abort 在途确认，重复确认不能批准；确认展示转义项目名/可选展示路径、精确“将删除 X 个会话、Y 个定时日程、Z 个事件触发器”counts、不可逆清单与磁盘项目目录不受影响警示（不展示逐条 diff）。inspect 校验 scope、项目存在、`expectedRevision`、全部静止条件并绑定 `{revision, project snapshot, sessionCount, scheduleTaskCount, eventTriggerCount, scheduleDigest}`；同计数日程内容/目标/策略编辑改变 `scheduleDigest` 并漂移拒绝，同计数会话替换由 commit 预检保护；确认期间漂移、活动状态出现或 revision 改变拒绝且不清理。
- 破坏前预检拒绝：活动 Job、非终态或未知副作用任务及子 Agent、排队 turn/outgoing 输入、pending orphan 会话身份、日程/事件 `pendingLaunch` 或投递在途（无 Schedule 服务时 fallback 仅校验持久 pending）、活动 Workflow、活动 PTC 与活动进程、跨项目/宿主 Journal 残留；已归档/终态/静止会话、tombstone 与普通 active/inactive 日程可继续清理。预检不自动停止任务、Job 或进程，也不弹确认。
- 清理顺序：取消项目级 approvals/processes/PTC/searches → 删除项目 schedules/event triggers/history（`schedules.json` 与 `schedule-history.json` 各自一次按项目 commit，无跨 store 事务；service 缺失同 fallback）→ 删除全部项目会话（含完成 tombstone 与 orphan identity，清任务/Journal/偏好/未引用 artifacts）并清理项目下残留 UiPreferences（按 projectId 含不存在会话）→ 清理剩余项目任务 → 关闭句柄并按 Journal session 归属删除拥有日志（覆盖无 metadata projectId 的 actor/intent/fork:seed 等条目；跨项目残留 fail-safe）→ 删除项目私有 artifacts 目录 → 最终 Journal 归属校验通过后移除 `projects.json` 项目行。项目行最后提交，中间失败保留可重试项目；tombstone/orphan、preferences、Journal、artifacts 清理幂等，无跨 store 回滚；不删除磁盘项目文件夹、其他项目数据或 profile-wide 图片对象。完整决策见 [ADR-0035](../adr/0035-project-deletion-lifecycle.md)。

## 浏览器、Native 与自动化

- Browser session 的打开/动作/快照/交接由 `capabilities/browser/` 管理；恢复不自动重放副作用。
- Native 控制仅依赖 macOS 辅助功能与屏幕录制系统权限，不设按应用白名单或逐应用同意；`getApp` 后直接选择应用，系统权限未授权时 `screenshot`/`getState` 等拒绝，权限请求继续经 `native-os-permission` 原生确认。保留会话/任务/scope guard、观察 60s TTL、坐标依赖精确截图、`authorizeImage`/项目 fileAccess 校验、取消与 `NATIVE_EFFECT_UNKNOWN`、helper 生命周期与不重放及 Renderer 不接触 helper 路径/命令的不变量；旧 `native-permissions.json` 停止读写且不迁移。见 [ADR-0039](../adr/0039-native-control-system-permissions-only.md)。
- Schedule 依赖 Host 运行，投递回执或 new-session 启动摘要表示输入/启动意图已持久化，实际执行结果需另读；独立 `schedule-history.json`（按 runId 幂等、最新 5000 条且 12 MiB 字节预算、unread/markAll）记录 timer/manual/MCP event/api 的 launched/failed/skipped 与 worktree 清理状态，session timer run 同步写入 task.runs 供启动对账只回填不重试。慢 session followup/runNow/事件投递在 schedule/profile 串行临界区外执行；suspend/dispose 取消并分离旧 drive/event 令牌，悬挂 followup/preflight 不阻塞关闭且取消后放弃 commit；new-session preflight/launch 传 signal 可取消，在途 create 须收束后才允许 Profile freeze/seal，取消后保留 pendingLaunch 由启动对账（incomplete task 记 failed，不误记 launched）。投递在途仅 title/prompt 修改仍推进本次 occurrence 并保留新标题/prompt，回执用实际发送 prompt；flush 失败可能重试重复但记录 failed。投递中拒绝 schedule delete 与事件 trigger update/delete。new-session 由 `TaskController.create` 的稳定 `taskId`、`source`（日程 `schedule`、MCP 事件 `context`）、`literalPrompt` 与可选 `sessionPolicy`（无人值守 `read-only`/`workspace-write` + `never`，首个 turn 前生效）准入创建独立会话；复用已有 task 校验项目、真实模型、模型选择、prompt 与 Worktree 请求，冲突拒绝不覆盖。周期 Worktree 每次新 run 独立会话，不指定分支名，默认 7 天后后台仅安全清理干净工作区；cleanup IPC 仅按项目历史/任务归属清理，缺失任务记录 blocked。存在 pendingLaunch 的日程/事件触发器拒绝管理修改；formal session entry 要求真实模型模式失败关闭。Schedule policy 支持确定性 jitter（scheduledAt/occurrence 基线不变、startedAt 为实际时间）、expiresAt 过期停用（skipped expired）、maxRuns 仅计 timer 成功受理次数（达到后该次仍执行并置 inactive）、new-session overlap parallel（session/event/command 保持串行）与仅限 timer 自动 new-session preflight 与 session resolve/followup/flush 的安全指数退避重试（attempts≤5，pendingLaunch 后失败/命令失败不重试，手动失败不写 retryState/不漂移 scheduledAt/不自动重试，手动完成或失败统一 requestDrive arm timer；retryState dueAt 驱动 timer；过期优先停用；最终 claim/commit 复检 expiresAt/maxRuns）。pendingLaunch 不被 timer/manual/api 并发覆盖（runNow 初始已有 pendingLaunch 拒绝，并发竞态在后续事务写 skipped「日程重叠」且不清 pending；session 目标并发 runNow 通过 runtime per-schedule 预约互斥），group 单副本 update/pause/reconfirm/delete 拒绝并需组 API。固定 Shell 命令与受监督 Node 脚本目标均为项目级动作，需项目 fileAccess、ProcessHost 与 workspace 授权 cwd，command 经 runScheduledCommand、script 经 runScheduledScript（ProcessHost.startNode）在本机沙箱执行（permissionPreset read-only/workspace-write、timeoutSeconds 1-300 秒与 ProcessHost 300000ms 一致、输出≤8000、abort 取消进程；script 固定项目默认工作目录且无 cwd/Worktree/deliveries；host guard 重验 revision/项目 fileAccess/当前 workspace.processPolicy cwd+policy 与 launch canonical 一致，运行中约每 500ms 轮询 guard，失败取消并记「授权检查失败」）；command/script policy 仅支持 jitter/expiresAt/maxRuns（拒绝 overlap/retry），intent-first pendingLaunch 后外部执行并写 history（`executionKind: command|script` + `command` 有界结果），失败/超时/取消/授权失败/中断记 failed 且不自动重试，suspend/dispose abort 后不写已关闭 store，启动恢复对 command/script pending 记「启动中断」不重跑；group/Agent/session wrapper 排除 command/script，事件触发器支持 command/script 固定动作（不注入事件 payload）。MCP 事件触发器要求 enabled server，支持 session/new-session/command/script 目标与仅 expiresAt/maxRuns 的 policy、completedRuns 计数/达 maxRuns 当次后 inactive、过期/超限跳过并停用、command/script 事件重叠保留 pending、启动/预检/授权失败停用、事件 payload 对 session/new-session 作为不可信数据（session 32 KiB char/8000 分片；new-session 总 prompt ≤8000 char）并限流/失败停用。见 [ADR-0031](../adr/0031-schedule-standalone-runs.md)、[ADR-0032](../adr/0032-local-schedule-automation-completion.md)、[ADR-0033](../adr/0033-schedule-policy-and-command-automation.md)、[ADR-0034](../adr/0034-schedule-script-and-event-actions.md)、[ADR-0036](../adr/0036-local-automation-http-api.md)。
- Workflow 前台成员随当前执行取消，后台成员独立；Job 有独立存储与最近输出保留上限。

ADR：[ADR-0006](../adr/0006-task-turn-execution-state-machine.md)、[ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)、[ADR-0035](../adr/0035-project-deletion-lifecycle.md)、[ADR-0036](../adr/0036-local-automation-http-api.md)、[ADR-0037](../adr/0037-schedule-agent-management-background-and-api-management.md)、[ADR-0039](../adr/0039-native-control-system-permissions-only.md)。测试入口：`apps/desktop/test/execution-guards.test.ts`、`project-removal.test.ts`、`automation-api.test.ts`、`task-state-transitions.test.ts`、`pi-agent-runtime.test.ts`、`delegation.test.ts`。
