# ADR-0002: Main 持有的可信确认与 Guarded Operation

- 状态：已接受
- 影响范围：`kernel/policy/`、`app/privileged-actions/`、`app/guarded-operation.ts`

## 背景

提权、不可逆外部效果与权限配置修改必须由用户明确确认；确认期间状态可能变化，Renderer 自报字段不可信。

## 决策

- 确认请求由 main 从当前状态构造并显示在原生窗口；Renderer 只能发起请求，不能批准。
- 确认策略为纯函数，位于 `kernel/policy/`；按领域拆分确认请求构造与判定。
- Profile 状态变更统一使用泛型 `guardedProfileOperation<Resources, Binding, Result>`：队列内 inspect → 队列外确认 → 队列内重新 inspect 比对 canonical binding 与 request 出现状态 → commit。
- 无队列操作使用 `requireConfirmation`。
- 不可信文案转义控制字符、换行与双向控制符；取消统一为 `OperationCancelledError`。
- 领域 IPC 通过 `app/privileged-actions/` 调用受保护动作，不自行拼接确认。

## 不做什么

不弱化确认链路、不删除任何 `TrustedConfirmationKind`、不允许新的 `eslint-disable` / `@ts-ignore` 绕过边界检查。

## 后果

- 正向：漂移与自提权风险有统一失败模式。
- 成本：每个写操作需要 inspect/commit 拆分，且 inspect 必须只读当前 main 状态。
- 不变量：未确认提权在 main 侧拒绝；错误文案只暴露 `LocalOperationError` 消息。

## 验证

`guarded-operation.test.ts`、`ipc-confirmation.test.ts`、`capability-authorization.test.ts`、`execution-guards.test.ts`、`model-and-settings-guards.test.ts`。
