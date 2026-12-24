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
- 工具执行前重验任务/项目/工作区权限；浏览器与 native 动作逐次检查。

## 取消与重试

- 认领失败或中断的普通命令保留原任务身份，重试不丢用户后续编辑。
- 模型请求重试与 provider failure 由 `execution/models/pi-request-retry.ts`、`pi-provider-failure.ts` 处理；仅有界可重试失败退避重试（最多 5 次、10s 上限），鉴权/4xx/上下文溢出不重试；超时/取消使用显式 AbortSignal。工具批次默认上限 10（对齐 DSH agent-loop），按工具元数据与 MCP 安全注解决定并行。见 [ADR-0019](../adr/0019-settings-simplification.md)。
- 真实模型发送必须经过 `real-model-command-guard.ts` 与原生确认；子代理/答案/唤醒分别记录确认种类。
- 正式装配只执行真实模型；旧 fake 任务在正式入口只读，继续/重试/分支/日程/团队命令被拒绝。fake 执行仅在独立测试 Harness 或显式 `allowFakeModel` 测试夹中可用，见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。

## 浏览器、Native 与自动化

- Browser session 的打开/动作/快照/交接由 `capabilities/browser/` 管理；恢复不自动重放副作用。
- Schedule 依赖 Host 运行，投递回执表示输入已持久受理；实际执行需另读。
- Workflow 前台成员随当前执行取消，后台成员独立；Job 有独立存储与最近输出保留上限。

ADR：[ADR-0006](../adr/0006-task-turn-execution-state-machine.md)、[ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。测试入口：`apps/desktop/test/execution-guards.test.ts`、`task-transition.test.ts`（如有）、`pi-agent-runtime.test.ts`、`delegation.test.ts`。
