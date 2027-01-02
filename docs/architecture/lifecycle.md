# 生命周期、任务执行与状态机

## Application 状态机

`app/lifecycle/app-state-machine.ts` 以纯转移表管理应用阶段：

```mermaid
stateDiagram-v2
  [*] --> starting
  starting --> ready: ready
  starting --> quitting: quit-begin
  ready --> quitting: quit-begin
  quitting --> draining: drain
  quitting --> ready: cancel-quit
  draining --> failed: fail
  draining --> exited: exit
  failed --> ready: cancel-quit
  failed --> exited: exit
  quitting --> exited: exit
```

- `quitting` 为 true 覆盖 `quitting / draining / failed`；窗口创建、草稿准备与确认期间拒绝新操作。
- 退出失败保留已完成步骤（`LifecycleRegistry.completedCount()`），重试从失败步骤继续；取消退出回到 `ready`。
- 强制退出仍运行 finalizer（例如 outbound proxy、生命周期清理），随后 `exit`；finalizer 抛错会记录诊断并继续退出，避免停在 `draining`。
- 退出确认后、finalizer 前，`quit-flow.ts` 调用 `shutdownWindowsSandboxSetup()`：拒绝新的 Windows 沙箱安装/卸载，最多等待在途操作 5 秒，超时后取消并尽力终止 helper 进程树（Windows 使用 `taskkill /T /F`；已提权 UAC 子进程的终止行为待 Windows 真机验证）。

## Profile 状态机

`profile/profile-state-machine.ts` 将原先分散的 `phase / connection / quitting / retiringRuntime / taskCloseStarted` 收拢为一个显式状态对象：

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> opening: open
  opening --> ready: activated
  opening --> closed: close-complete
  ready --> suspended: suspended
  suspended --> ready: activated
  suspended --> suspended: suspended
  ready --> recovering: recover-start
  suspended --> recovering: recover-start
  recovering --> recovering: recover-start
  recovering --> ready: activated
  ready --> closing: close-start
  suspended --> closing: close-start
  recovering --> closing: close-start
  opening --> closing: close-start
  closing --> releasing: release-start
  closing --> closed: close-complete
  releasing --> closed: close-complete
```

正交字段：

- `connection: online | sleeping | lost`：挂起/唤醒/运行时丢失都会记录；`lost` 必须显式 `recover()`，不能自动恢复。
- `quitting`：只阻止新准入，不改变资源所有权。
- `retiringRuntime`：恢复期间替换 Runtime 时的重入保护。
- `taskCloseStarted`：恢复中 `taskControl.close()` 已启动但可能未完成，用于在冻结存储失败后补齐清理；`close-complete` 重置。

非法转移直接抛错，避免静默漂移。对应测试：`apps/desktop/test/profile-state-machine.test.ts`、`apps/desktop/test/lifecycle-registry.test.ts`。

## 生命周期注册表

`app/lifecycle/registry.ts` 支持：

- `register(order, name, stop)`：兼容既有跨域统一顺序（`quitOrder`）。
- `registerService({ id, scope, order, dependencies, stop, finalize })`：声明式服务；按 order 优先、依赖约束做拓扑排序。
- 幂等重试：失败步骤保持为第一个未完成项；已成功步骤不重复执行。
- 重复 id、自依赖、未知依赖、循环依赖均在运行前拒绝；运行开始后禁止继续注册。
- `finalize` 在有序 stop 之后即使强制退出也会执行。

## Profile 恢复语义

1. 校验请求 scope/generation 与当前 scope 或已保存的 recovery scope 一致。
2. `quiesce('recover')` 按序停止服务并记录已完成项；冻结存储；退休旧 Runtime（`retiringRuntime`）。
3. `storage.reconcile()` 核对磁盘、重新分配 scope/generation、修复中断任务。
4. 重新装配服务并 `activate`：恢复浏览器交接、启动新 Runtime、重连 TaskController、恢复日程驱动。

## 窗口重建

关闭窗口只隐藏或退出应用；Renderer 崩溃重建只替换窗口及其 IPC sender 绑定，Profile 与 Runtime 不在窗口生命周期内。`main-window.ts` 的 `state.disposeWindowIpc` 清理由 `createIpcRegistration` 拥有的 handler。

## 任务执行与状态机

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
- 取消当前会话只停止当前执行；已受理子代理、后台 Job/Workflow 独立运行。普通 Stop 取消当前会话执行，前台 Workflow 随当前执行取消，后台成员独立；Job 有独立存储与最近输出保留上限。
- 恢复时 `repairInterruptedTasks` 修复中断记录并将未知效果保留为人工核验。

### 并发与所有权

- `TaskController` 串行化命令，维护执行 flight 与取消信号；对话提交队列由 `conversation-execution.ts` 协调。
- `pi-scheduler.ts` 管理主/子代理激活、并发槽位与 turn idle 协调；`actor-activations.ts` 记录运行中的代理。
- `pi-broker.ts` 在 main 与 Runtime 之间转发模型/工具请求并执行 permission gate。
- 工具执行前重验任务/项目/工作区权限；浏览器与 native 动作逐次检查（Native 额外校验 macOS 系统权限与当前应用选择）。

### 取消、重试与模型守卫

- 认领失败或中断的普通命令保留原任务身份，重试不丢用户后续编辑。
- 模型请求重试与 provider failure 由 `execution/models/pi-request-retry.ts`、`pi-provider-failure.ts` 处理；仅有界可重试失败退避重试（最多 5 次、10s 上限），鉴权/4xx/上下文溢出不重试；超时/取消使用显式 AbortSignal。工具批次默认上限 10（对齐 DSH agent-loop），按工具元数据与 MCP 安全注解决定并行。见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)。
- 真实模型发送必须经过 `execution/control/real-model-guard/index.ts` 与原生确认；子代理/答案/唤醒分别记录确认种类（旧 `real-model-command-guard.ts` 兼容门面已删除）。
- 正式装配只执行真实模型；`agent.mode === 'fake'` 任务在正式入口不再保留只读兼容，继续/重试/分支/日程/团队命令与修复/维护均按 Profile 资源中的 `executionPolicy.allowFakeModel` 拒绝。fake 执行仅在独立测试 Harness 或在组合根显式开启该策略的测试夹具中可用，见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)、[ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)。

### 浏览器、Native 与自动化边界

- Browser session 的打开/动作/快照/交接由 `capabilities/browser/` 管理；恢复不自动重放副作用。
- Native 控制仅依赖 macOS 辅助功能与屏幕录制系统权限，不设按应用白名单或逐应用同意；`getApp` 后直接选择应用，系统权限未授权时 `screenshot`/`getState` 等拒绝，权限请求继续经 `native-os-permission` 原生确认。保留会话/任务/scope guard、观察 60s TTL、坐标依赖精确截图、`authorizeImage`/项目 fileAccess 校验、取消与 `NATIVE_EFFECT_UNKNOWN`、helper 生命周期与不重放及 Renderer 不接触 helper 路径/命令的不变量；旧 `native-permissions.json` 停止读写且不迁移。见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)。
- 本机触发接口（HTTP loopback、Bearer 认证、`/run` 与 `/health`、设置/令牌生命周期）、Schedule 投递与历史、MCP 事件触发器、command/script 目标、多项目 group 与项目删除的调度细节统一维护在 [automation-extensions](../modules/automation-extensions.md) 与 [存储与恢复](storage.md)，本页不重复展开。

## 状态机索引

| 状态机                | 实现                                                                    | 事件表/转移                                                             | 测试                                                                   |
| --------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Application           | `app/lifecycle/app-state-machine.ts`                                    | `starting → ready → quitting → draining → exited / failed`              | `lifecycle-registry.test.ts`、`app-state-machine.test.ts`              |
| Profile               | `profile/profile-state-machine.ts`                                      | `closed/open...` + connection/quitting/retiringRuntime/taskCloseStarted | `profile-state-machine.test.ts`                                        |
| Quit 顺序             | `app/lifecycle/registry.ts`                                             | order + dependencies 拓扑；幂等重试与 finalizer                         | `lifecycle-registry.test.ts`                                           |
| Task 持久阶段         | `packages/shared/tasks` + `execution/control/task-state-transitions.ts` | version + attempt 守卫的纯转移函数                                      | `packages/shared/test/task-domain.test.ts`、`execution-guards.test.ts` |
| Usage/模型重试        | `execution/models/pi-request-retry.ts`、`pi-provider-failure.ts`        | 有界退避（最多 5 次）、失败分类、鉴权/4xx 不重试、取消                  | `pi-agent-runtime.test.ts`、`model-request-retry.test.ts`              |
| Conversation 历史读取 | Renderer `conversation-history-controller.ts`                           | 首页/尾页/锚点/合并/陈旧响应拒绝                                        | `conversation-history-controller.test.ts`                              |

ADR：[ADR-0001](../adr/0001-runtime-trust-and-platform.md)、[ADR-0006](../adr/0006-execution-and-model-runtime.md)、[ADR-0005](../adr/0005-project-session-lifecycle.md)、[ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)。测试入口：`apps/desktop/test/execution-guards.test.ts`、`project-removal.test.ts`、`automation-api.test.ts`、`task-state-transitions.test.ts`、`pi-agent-runtime.test.ts`、`delegation.test.ts`。
