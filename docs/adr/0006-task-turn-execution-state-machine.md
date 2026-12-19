# ADR-0006: Task / Turn / Tool 执行状态机

- 状态：已接受
- 影响范围：`execution/`、`sessions/inbox-execution.ts`、`automation/`

## 背景

任务执行包含模型流、工具调用、子代理、审批/浏览器等待与取消；陈旧执行器、未知外部效果与崩溃恢复需要确定行为。

## 决策

- 持久任务状态以 `TaskState` 为准；纯转移函数放 `task-state-transitions.ts` / `task-transition.ts`，并用 `version + attempt` 拒绝陈旧执行器。
- 未知外部效果进入 `requires_review`，暂停/恢复不自动重放工具或浏览器动作。
- 停止范围：普通 Stop 停当前会话；已受理普通子代理、后台 Job 与后台 Workflow 独立；前台 Workflow 随当前执行取消。
- 模型/工具请求通过 Pi Runtime 协议与 `pi-broker` 权限 gate；真实模型发送需逐类确认。
- 后台自动化有界输出与独立历史；定时投递回执仅表示输入已持久受理。

## 不做什么

不重写 Pi Runtime 或工具循环根基；不扩大到无界并行子代理。

## 后果

- 正向：取消、恢复与所有权判断可预测、可测试。
- 成本：执行器每个状态写入需携带版本/attempt 与所有权。
- 不变量：终态不可静默回到运行；未知效果必须人工核验后解除。

## 验证

`execution-guards.test.ts`、`pi-agent-runtime.test.ts`、`delegation.test.ts`、`context-compaction.test.ts`、`inbox-execution.test.ts`。
