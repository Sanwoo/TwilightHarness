# 模块：execution

**责任范围**：任务控制、Pi Runtime 协议、模型请求/路由/重试、Agent 调度与子代理、工具注册与执行、PTC、审批与真实模型守卫。
**不拥有**：会话日志/存储（sessions/storage）、能力实现（capabilities）、授权确认窗口（app）。

## 端口

使用 `ExecutionResources`、`ModelChatResources`、`WorkspaceResources`、`TaskApi`、`CapabilityResources` 等 facet；`guarded-operation` 不依赖组合对象。

## 关键文件

- `control/task-controller.ts` + `task-state-transitions.ts` / `task-transition.ts`：命令串行、任务状态转移、取消与恢复修复。
- `control/real-model-command-guard.ts`：真实模型发送的前置检查与确认 binding。
- `agent/pi-scheduler.ts` / `pi-broker.ts` / `pi-actors`：代理并发、Runtime 请求转发与工具门禁。
- `models/`：Provider 目录（元数据与明文 API Key 保存于 Profile `models.json`，Renderer 视图仅暴露 `hasKey`）、模型切换事务、请求构建、重试与失败分类。
- `tools/`：工具注册、内置工具与执行错误 `ToolExecutionError`。
- `ptc/`、`runtime/`：PTC host 与 Runtime worker；PTC 在受管 Node 环境内通过 `@earendil-works/pi-codemode`（QuickJS WASM worker thread）执行，持久状态为 JSON `store/load`（`per-call` 新 VM；`persistent-in-memory` 与持久化 `vm-script` 共享 JSON 状态，不保留 live JS 变量/闭包）。

## 不变量

- 状态转移由 `version + attempt` 守卫，陈旧执行器不能覆盖。
- 未知外部效果进入 `requires_review`，不自动重放。
- 真实模型请求逐类确认，工具动作逐次重验项目/任务/工作区授权。
- 正式装配只允许真实模型执行；fake 任务命令、维护、inbox/goal 投递与创建仅由 `TaskControllerOptions.allowFakeModel` 的测试夹显式开启。旧 fake 任务在正式入口只读：启动、重连、唤醒与对话推进跳过 fake 根任务，不会暂停、挂起或创建后续 fake turn；fork 来源校验同样拒绝 fake 历史（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- 取消与超时使用 AbortSignal；不吞掉原因。
- 模型请求仅对有界可重试失败（空响应、限流、服务端、超时、传输）退避重试，最多 5 次、延迟 500ms 起且上限 10s；鉴权、4xx、上下文溢出不再重试，历史 `always` 策略仅保留事件可读性（见 [ADR-0019](../adr/0019-settings-simplification.md)）。
- 工具批次上限固定为 10（对齐 DSH agent-loop），由工具 `isConcurrencySafe` 元数据决定并行；MCP 仅在显式只读或非破坏性幂等且非开放世界注解下并行。PTC 用户配置只保留语法与持久化，六个资源限额由 `ptcDeploymentLimits` 统一提供；PTC 输出/超时/权限变化清空 JSON 状态，失败求值不提交 store 写入（见 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)）。模型目录默认每 10 分钟自动同步并保留手动刷新；旧 Provider 字段在 Profile 打开时归一化。
- 内置运行环境状态自检只做轻量元数据校验（清单锚点、兼容性、payload 清单结构与入口存在性），启动时异步进行且不阻塞窗口；完整 payload 哈希校验保留在 `RuntimeResolver.resolve()`/`prepare()`，首次使用自动离线准备语义不变。仅真正 `failed` 时由 Renderer 全局非阻塞横幅提供可重试“修复运行环境”或不可重试安装/磁盘指引，`ready`/`unprepared`/`unsupported`/`cancelled` 静默（见 [ADR-0044](../adr/0044-runtime-resources-startup-self-check.md)）。
- 执行设置保留两个独立权限维度：沙箱权限 `permissionPreset` 与审批策略 `approvalPolicy`（缺省审批策略按当前预设默认值回退读取），提升为 `danger-full-access` 或有效策略变为 `never` 仍由 main 原生确认；子代理并发/深度对齐 OpenCode 默认（最大嵌套深度固定 `2`、最大活跃子代理固定内部安全上限 `64`），不再在设置 UI 暴露。运行期 `ask_user_question` 固定 legacy 持续等待（`userQuestions` 服务的显式 timed 能力仍保留），待办固定允许多项 `in_progress`，不再读取已移除的全局 `userQuestions`/`allowParallelInProgress` 设置；旧 Profile 由 `normalizeExecutionSettings` 删除旧字段并忽略旧子代理上限、回填固定默认（见 [ADR-0042](../adr/0042-execution-settings-model-simplification.md)）。项目级/工具或命令级细粒度 `allow`/`ask`/`deny` 策略引擎不在当前模型内，作为后续独立设计项。

## 测试入口

`execution-guards.test.ts`、`pi-agent-runtime.test.ts`、`delegation.test.ts`、`context-compaction.test.ts`、`broker-boundaries.test.ts`、`guarded-operation.test.ts`、`model-request-retry.test.ts`、`mcp-concurrency.test.ts`。

文档：[任务执行](../architecture/task-execution.md)、[权限矩阵](../reference/permission-matrix.md)。
