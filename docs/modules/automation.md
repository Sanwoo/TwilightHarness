# 模块：automation

**责任范围**：Schedule（定时投递）、Jobs（后台作业）、Goals（目标驱动）与 Workflows（多步工作流）的持久化、调度、工具与 IPC。
**不拥有**：进程宿主（platform）、任务状态机（execution/shared）。

## 关键文件

- `schedules/`：`schedule-service.ts`、`schedule-runtime.ts`、`schedule-storage.ts`、`schedule-host.ts`、`schedule-tools.ts`。日历/时区语义在 `@workspace/shared/schedules`（`@js-temporal/polyfill` 驱动的 `schedule-zone.ts`、`schedule-fields.ts`、`schedule-instant.ts`、`schedule-calendar.ts`，以及 `croner` 字段解析的 `cron-expression.ts` 与既有 occurrence 算法）。
- `jobs/`：`job-registry.ts`、`job-host.ts`、`job-history.ts`、`job-tools.ts`。
- `goals/`：`goal-host.ts`、`goal-driver.ts`、`goal-tools.ts`；`GoalError` 使用自定义 `code` 分类。
- `workflows/`：`workflow-host.ts`、`workflow-runtime.ts`、`workflow-worker.ts`、`workflow-validation.ts`、`workflow-history.ts`。

## 不变量

- Schedule 依赖 Host 运行；退出后停止调度，下次启动只补最新一次周期。投递回执表示输入已持久受理，实际执行需另读。
- 创建/更新日程、目标自动化的语义变化与启用需原生确认；正式入口拒绝对旧 fake 会话创建/更新日程、投递目标/日程或取消旧 fake Job，来源任务已清理的 live job 仍允许取消；测试 Harness 可显式开启（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- Job/Workflow 输出有界并保留历史元数据；清理/持久确认幂等。
- Workflow 修改类 RPC 串行；员工完成 Promise 复用；前台成员随当前任务取消。

## 端口

使用 `CapabilityResources`、`ConversationResources`、`ExecutionResources`、`TaskApi` 等窄 facet；IPC 适配器可调用 app 授权动作。

## 测试入口

`packages/shared/test/schedule-occurrences.test.ts`、`schedule-validation.test.ts`、`capability-authorization.test.ts`、`apps/renderer/test/browser/settings-schedule-lifecycle.test.tsx`。

文档：[任务执行](../architecture/task-execution.md)。
