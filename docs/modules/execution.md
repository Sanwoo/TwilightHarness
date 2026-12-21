# 模块：execution

**责任范围**：任务控制、Pi Runtime 协议、模型请求/路由/重试、Agent 调度与子代理、工具注册与执行、PTC、审批与真实模型守卫。
**不拥有**：会话日志/存储（sessions/storage）、能力实现（capabilities）、授权确认窗口（app）。

## 端口

使用 `ExecutionResources`、`ModelChatResources`、`WorkspaceResources`、`TaskApi`、`CapabilityResources` 等 facet；`guarded-operation` 不依赖组合对象。

## 关键文件

- `control/task-controller.ts` + `task-state-transitions.ts` / `task-transition.ts`：命令串行、任务状态转移、取消与恢复修复。
- `control/real-model-command-guard.ts`：真实模型发送的前置检查与确认 binding。
- `agent/pi-scheduler.ts` / `pi-broker.ts` / `pi-actors`：代理并发、Runtime 请求转发与工具门禁。
- `models/`：Provider 目录、模型切换事务、请求构建、重试与失败分类。
- `tools/`：工具注册、内置工具与执行错误 `ToolExecutionError`。
- `ptc/`、`runtime/`：PTC host 与 Runtime worker。

## 不变量

- 状态转移由 `version + attempt` 守卫，陈旧执行器不能覆盖。
- 未知外部效果进入 `requires_review`，不自动重放。
- 真实模型请求逐类确认，工具动作逐次重验项目/任务/工作区授权。
- 正式装配只允许真实模型执行；fake 任务命令、维护、inbox/goal 投递与创建仅由 `TaskControllerOptions.allowFakeModel` 的测试夹显式开启。旧 fake 任务在正式入口只读：启动、重连、唤醒与对话推进跳过 fake 根任务，不会暂停、挂起或创建后续 fake turn；fork 来源校验同样拒绝 fake 历史（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- 取消与超时使用 AbortSignal；不吞掉原因。

## 测试入口

`execution-guards.test.ts`、`pi-agent-runtime.test.ts`、`delegation.test.ts`、`context-compaction.test.ts`、`broker-boundaries.test.ts`、`guarded-operation.test.ts`。

文档：[任务执行](../architecture/task-execution.md)、[权限矩阵](../reference/permission-matrix.md)。
