# ADR-0034: 受监督 Node 脚本日程与 MCP 事件动作扩展

- 状态：已接受
- 日期：2026-12-27
- 影响范围：`packages/shared/src/schedules/*`、`apps/desktop/src/automation/schedules/*`、`apps/desktop/src/app/privileged-actions/automation.ts`、`apps/desktop/src/kernel/policy/automation.ts`、`apps/desktop/src/capabilities/process/scheduled-script.ts`、`apps/renderer/src/automation/*`、`apps/renderer/test/browser/schedules-*.test.tsx`、`docs/*`

## 背景

[ADR-0033](0033-schedule-policy-and-command-automation.md) 交付了调度策略增强与固定 Shell 命令日程，但明确将事件触发器限制为 session/new-session 目标，且 fixed command 只有 shell 执行器。仍缺少两类能力：

1. 受监督 Node 脚本动作（`script` target）：无模型、项目级、经 ProcessHost `startNode` 在沙箱内执行，不落入 shell/模型会话权限假设；
2. MCP 事件触发器动作扩展与限额：事件触发器支持 fixed command/script，支持 `expiresAt`/`maxRuns` 策略与 `completedRuns` 计数，并明确失败/限流/恢复语义。

## 决策

### Phase 4：受监督 Node 脚本目标（script target）

- shared 契约新增 `ScheduleScriptTarget`：`{ kind: 'script', timeoutSeconds: 1..300, permissionPreset: 'read-only' | 'workspace-write' }`，无 `cwd`/`model`/`worktree`/`executionPolicy`；`record.prompt` 复用为脚本内容（非空 trim）。加入 `ScheduleTarget` 与 IPC `ScheduleTargetWish`，但 group wish、session wrapper、Agent 工具仍排除/隐藏 command/script；Agent `schedule_list` 过滤两者且不泄露脚本内容；shared event target 允许 script（扩展规则见下文 MCP 事件触发器扩展）。
- command/script policy 只允许 `jitterSeconds`/`expiresAt`/`maxRuns`：shared `assertSchedulePolicyForTarget` 拒绝任何 `overlap`/`retry`；service 在 create/update/reconfirm 与 guarded validate 时直接使用 shared `validateSchedulePolicy`/`assertSchedulePolicyForTarget`，拒绝 retry/overlap；command/script 失败（非零/超时/取消/授权失败/预检失败/启动中断）不自动重试、不写 `retryState`。
- guarded IPC（create/update/reconfirm/run）对 script 校验项目存在、`permissions.fileAccess`、ProcessHost 可用与 `timeoutSeconds` 1-300 / preset 合法，不要求 `modelSend`/fake/route；确认文案展示完整脚本 JSON（转义）、项目、默认项目工作目录、超时（1-300）、sandbox preset（永不 `danger-full-access`）、权限与策略，并明确“不创建模型会话/不自动发送模型请求、在受监督 Node 沙箱执行脚本、输出写入运行历史”；update 展示旧/新脚本 JSON 与策略 diff；binding 含 canonical task/target/policy、权限与 ProcessHost 可用性，确认后重检漂移；session/new-session 原有确认保持。
- 执行：host preflight 每轮重检项目存在/fileAccess、ProcessHost、revision；默认 cwd 固定来自项目活动工作目录授权（`workspace.cwd` synthetic task/session），经 `workspace.processPolicy` 解析并校验目录授权/存在，不读取 `target.cwd`；resolved policy 为 `{...processPolicy.policy, mode: target.permissionPreset}`。执行通过 `runScheduledScript(ProcessHost, {script,cwd,policy,timeoutMs,signal,guard})` 调用 `ProcessHost.startNode`（受监督 Node，不经 shell）；host guard 闭包每轮重验 revision、项目存在/fileAccess、当前 `workspace.processPolicy` cwd/policy canonical 与启动时 prepared 一致且目录授权仍有效；runner 约每 500ms（unref）轮询 guard，撤销权限/目录变化时取消进程并返回 `guardFailed`。
- timer/runNow 与 command 共用 intent-first 流程：单次 schedules commit 写 `pendingLaunch`（timer/manual）、推进/消费一次性、timer 原子计入 `completedRuns`/按 `maxRuns` 置 inactive，异步预检后的最终 claim 再复检 `expiresAt`/`maxRuns` 并写 skipped history；串行队列外执行，不占管理串行队列；结果在短临界区清 pending 并写 `runs` 与 history：`executionKind: 'script'`、`command: {exitCode, output≤8000, durationMs, timedOut, truncated}`（command 历史同步写 `executionKind: 'command'`，旧记录缺省字段兼容）；exit 0 且无 guardFailed/timeout/error/cancel 记 launched，否则 failed，reason 为 `脚本失败`/`脚本超时`/`脚本已取消`/`授权检查失败`，detail 含退出码或脱敏错误并截断 ≤2000；失败不自动重试。
- 手动 runNow 失败不写 `retryState`、不漂移周期 `scheduledAt`、不触发后台重试，只记 failed run/history；脚本手动预检失败置 inactive 并清 `retryState`；手动完成/失败后统一 `requestDrive()` 重算 arm timer，跨计划时间的手动运行完成后触发下一 timer occurrence。timer 与 manual 并发发现 `pendingLaunch` 直接中止/跳过，不覆盖/清除 pending、不孤儿执行。
- suspend/dispose abort 在途执行 signal；取消后的完成不 commit 已关闭/旧 generation store；在途 process run 以 runId 标记，同一 runtime 后续 drive 不误判；启动恢复对 command/script `pendingLaunch` 记 failed「启动中断」、清 pending、不 inspect task、不重跑（未知外部副作用不保证未执行）。dispose 不等待悬挂执行，旧 generation 完成被丢弃；缺失 script runtime 的到期 timer 记一次 failed「执行器不可用」并 inactive，避免 zero-delay busy loop。
- 脚本策略的 jitter/expiresAt/maxRuns 与 command 一致：jitter 使用确定性 `scheduleJitterOffsetMs`；`expiresAt`/`maxRuns` 在触发前/timer 最终 claim 复检，命中写 skipped `expired`/`maxRuns` 并 inactive；脚本默认串行 pending 守卫（policy 不接受 overlap/retry）。

### MCP 事件触发器扩展（command/script + expiresAt/maxRuns）

- shared/桌面解除事件触发器仅 session/new-session 限制：`ScheduleEventTarget`/`ScheduleEventTargetWish` 允许 session/new-session/command/script；command/script 事件目标使用与 schedule 相同的目标校验（项目/fileAccess/ProcessHost/timeout 1..300/preset/默认 cwd；guard 校验权限与宿主，host preflight 解析授权 cwd/processPolicy），session/new-session 保持 fake/route/modelSend 校验；group/Agent 工具继续排除。
- 事件触发器 schema/create/update 支持可选 `policy`，但仅允许 `expiresAt`/`maxRuns`（shared `validateScheduleEventPolicy` 拒绝 jitter/overlap/retry，`{}` 清空合法）；create/update 校验 `expiresAt` canonical 且晚于当前时间，update 缺省保留旧值、`{}` 清空（guarded 确认必须显式展示清空 diff，不得把旧策略回退显示为新策略）；`completedRuns` 可选非负整数，旧盘/缺省归一化为 0，create 新 trigger 初始化为 0，update 保留。event trigger list/directory 输出含 policy 与 completedRuns。guarded 原生确认展示/绑定完整 target/command/script/status/filter/policy 与 diff（更新展示当前/新策略及提示词/命令/脚本），确认后任一字段/权限/宿主/路由漂移拒绝；delete 确认保留 prompt/命令/脚本、target 与 policy；update/delete 继续拒绝 `pendingLaunch`。
- 事件匹配与运行时 policy：匹配 active trigger 时先检查 `expiresAt <= now` 或 `completedRuns >= maxRuns`；命中则置 trigger inactive、记录一次 skipped run/history（reason `expired`/`maxRuns`，中文 detail）、不执行（后续 inactive 不再处理，避免事件洪水）；若存在在途 pending 则保留 pending 不孤儿。`completedRuns` 只在成功受理一次自动事件动作时 +1，并与执行意图同次 commit 原子：session 事件在 followup+flush 成功收束时 +1；new-session 事件在 pendingLaunch claim 时 +1；command/script 事件在 pendingLaunch claim 时 +1；达到 `maxRuns` 的该次执行后同次提交置 inactive。失败/跳过/限流丢弃/重叠 skip 不计数；事件没有自动重试。
- session/new-session 事件保持既有不可信 framing/rate limit/backlog/overlap skip/preflight/failure 停用/launch/history；新增 completedRuns 计数与 maxRuns 收口；preflight/claim 时复检 policy。
- command/script 事件：无 `scheduledAt`/jitter；匹配后异步 preflight（项目/fileAccess/ProcessHost/cwd/policy）→ 单次 commit 写 `pendingLaunch(source: 'mcp-event')`、`completedRuns+1` 与按 `maxRuns` 置 inactive → 串行外以 event operation signal 与 host guard 执行 `runScheduledCommand`/`runScheduledScript`；结果写 history（`originKind: 'event-trigger'`、`eventTriggerId`、`source: 'mcp-event'`、`executionKind: command|script`、`command` 有界输出与 `durationMs`）；exit 0 记 launched，非零/超时/取消记 failed；预检失败、执行启动失败（error 且无 exitCode、非 timeout/cancel/guardFailed）、guardFailed 授权失败记 failed 并置 trigger inactive；非零命令/脚本执行失败保持 trigger active（除非 maxRuns/expiry）——真实 runner 非零退出可能同时返回 exitCode != null 与 error（如 Command exited with code N），必须以 exitCode 非空视为已执行结果而非启动失败；事件 payload 不注入固定命令/脚本，事件仅用于 server/method/filter 匹配并保持“不可信外部数据”边界，固定命令/脚本文本始终来自保存的 trigger prompt。
- command/script 事件重叠/在途：发现 `pendingLaunch` 或仍在执行时记录 skipped `事件重叠`（有界 runs/history），不清除/覆盖 pending；session/new-session overlap skip 保持语义，其中 new-session 已有 `pendingLaunch` 时 overlap skip 必须保留 pendingLaunch（含重启恢复 pending），不得清空后让 launch/恢复丢对账或产生孤儿 run。pending 恢复按 target kind 分支：new-session 继续 inspect task；command/script pending 记 failed「启动中断」、清 pending、不调用 new-session inspect、不重跑；history 对账/备份兼容 `executionKind` 与新增 policy/completedRuns。旧 generation/已 suspend 的事件事务在 commit 前复查取消状态，不写 skipped/launch。
- rate limit/backlog/suspend/resume/dispose 对 command/script 事件同样适用：共用 12 次/分钟滑动窗口、全局 backlog 16、事件串行队列、`beginOperation('external')` 信号；suspend/dispose abort 在途执行并分离旧 generation/event token，旧完成不 commit；resume 后 recovery 处理残余 pending；事件执行不阻塞管理队列或 dispose。

## 替代方案

- 直接 `eval`/shell 执行脚本：绕过 ProcessHost 沙箱/授权/有界输出；采用 `runScheduledScript` 经 `ProcessHost.startNode` 受监督执行。
- 允许 script 使用自定义 cwd/Worktree/模型策略：扩大权限边界；script 固定项目默认授权工作目录，只保留 timeout 与 sandbox preset。
- 允许 command/script 事件注入事件 payload 或自动重试：可能把不可信外部数据/重复外部副作用引入固定动作；明确拒绝 payload 注入与自动重试。
- 对过期/超限事件触发器保留 active：会造成事件洪水与重复 skipped；命中一次即 inactive 并记录历史。

## 后果与风险

- 正向：项目级自动化可安全执行固定脚本动作，事件触发器可执行固定命令/脚本并按过期/次数限额自动收口；全部 action 可审计（`executionKind`/有界输出/原因/detail），确认绑定完整目标与策略，Agent/group/session 持续隔离。
- 成本与风险：script/event policy/completedRuns/executionKind 扩展持久 schema、备份与共享校验；受监督 Node 脚本仍是在 ProcessHost 沙箱内运行任意项目代码，安全边界依赖 `permissionPreset`（永不 danger-full-access）、fileAccess、workspace 目录授权与 guard 轮询，撤销权限到下一次 ≤500ms 轮询取消之间存在短窗口；command/script 启动中断仅记录未知副作用 failed，不保证外部未执行；事件内容不注入固定动作意味着无法按事件参数动态构造命令/脚本；event policy 过期/次数在事件到达时检查，若恰好在执行期间过期/达上限，已受理执行按自身结果收束后不再接受新事件；history 写失败时可由 runs 对账回填运行摘要但无法恢复完整命令输出；Renderer act 告警无独立门禁，仅要求新增测试尽量不引入告警。
- 不变量：script 仅项目级、`timeoutSeconds` 1-300、permissionPreset read-only/workspace-write、policy 无 overlap/retry、不要求模型发送、无 Worktree/deliveries/Agent/group/session 创建；command/script 失败不自动重试、手动失败不写 retryState/不漂移计划；pendingLaunch 不被并发 timer/manual/event 覆盖；event policy 仅 expiresAt/maxRuns；completedRuns 仅成功受理自动事件动作计数；过期/超限事件只跳过一次并 inactive；固定命令/脚本不注入事件 payload；guardFailed 记授权检查失败并停用事件触发器；取消/旧 generation 不写已关闭 store。

## 验证

- Shared：`packages/shared/test/schedule-script.test.ts`、`schedule-command.test.ts`、`schedule-events.test.ts`、`schedule-history.test.ts`、`schedule-policy.test.ts`、`schedule-state.test.ts`、`schedule-tools-schema.test.ts`（script target/policy、executionKind 历史、event command/script 目标与 policy/completedRuns 归一化）。
- Desktop：`apps/desktop/test/schedule-script.test.ts`（script CRUD/policy 拒绝 overlap/retry/timeout 1-300/group·session 排除、timer/manual/once/preflight/pending/history executionKind/失败分类不重试/suspend/dispose/启动恢复、真实 `createSchedules` Host + fake ProcessHost `startNode` cwd/policy/timeout/guarded 确认/权限撤销 guard 取消）、`schedule-events.test.ts`（event command/script CRUD/policy 替换清空/completedRuns/list、guarded 确认/策略 diff/漂移/权限与宿主校验、固定命令/脚本执行无 payload 注入/maxRuns/历史 executionKind、过期与 maxRuns 跳过停用、非零/超时/授权失败/预检失败/重叠保留 pending/suspend 恢复/启动 pending 恢复不 inspect/session·new-session completedRuns 回归）、`schedule-command.test.ts`（command 历史 executionKind 与 event command 允许）、`schedule-tools.test.ts`（Agent 隐藏/拒绝 command 与 script）、`schedule-policy.test.ts`、`schedule-groups.test.ts`、`schedule-host.test.ts`、`schedule-reliability.test.ts`、`schedule-history.test.ts`、`schedule-storage.test.ts`、`scheduled-command.test.ts`、`scheduled-script.test.ts`；既有 schedule 测试保持通过。
- Renderer：`apps/renderer/test/browser/schedules-new-session.test.tsx`、`schedules-phase2.test.tsx`、`settings-schedule-lifecycle.test.tsx` 覆盖日程/策略/命令/脚本/事件触发与历史状态；对应 Renderer 变更测试入口为上述三个文件。
- 门禁：`pnpm --filter @workspace/desktop check-types`、`lint`、`test`、`build`、`pnpm check:architecture`、`node scripts/check-docs.mjs`、`git diff --check`。
- 文档：[automation](../modules/automation.md)、[task-execution](../architecture/task-execution.md)、[storage-recovery](../architecture/storage-recovery.md)、[permission-matrix](../reference/permission-matrix.md)、[storage-layout](../reference/storage-layout.md)、[testing](../architecture/testing.md)、[development](../runbooks/development.md)。
