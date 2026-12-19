# 模块：kernel（契约、错误与授权策略）

**责任范围**：纯类型端口 `contracts/profile.ts`、`contracts/controller.ts`；结构化领域错误 `errors/domain-error.ts`；不可信文本转义与确认请求构造的纯策略 `policy/`。
**不拥有**：Electron 窗口、存储实现、领域服务实例。

## 公开边界

- `kernel/contracts/profile.ts`：`ProfileScopeResources`、`ProjectResources`、`WorkspaceResources`、`ConversationResources`、`ModelChatResources`、`ExecutionResources`、`CapabilityResources`、`ProfileScopePort`、`TaskApi`、`PluginRuntime`、`LocalIdentity`；组合视图命名为 `ProfileResourceSet`，由 app 别名为 `ProfileResources`。
- `kernel/contracts/controller.ts`：`ProfileController` 与 `TransientResources` 端口。
- `kernel/errors/domain-error.ts`：`LocalOperationError`、`OperationCancelledError`、`ModelUnavailableError`、`RevisionConflict`、`StorageRecoveryError`、`domainErrorCode`。
- `kernel/policy/index.ts`：确认策略与 `TrustedConfirmation` 类型。

## 依赖规则

- `kernel/policy`、`kernel/errors` 不依赖领域或 `app/`。
- `kernel/contracts` 引用领域类型必须 `import type`，且不可在运行时依赖领域实现（见 `scripts/check-architecture.mjs`）。

## 不变量

- `TrustedConfirmation` 只由 main 实现，Renderer 没有决策入口。
- 不可信文本进入确认前转义控制字符、换行与双向控制符。
- 领域错误公共消息从 `LocalOperationError` 派生；`domainCategory` 用于日志与错误目录。

## 测试与扩展

`guarded-operation.test.ts`（泛型资源管线）、`domain-error` 相关测试；新增确认种类需更新 `TrustedConfirmationKind`、对应策略函数、权限矩阵与测试。

文档：[授权流程](../architecture/authorization.md)、[错误目录](../reference/error-catalog.md)。
