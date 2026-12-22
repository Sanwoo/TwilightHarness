# 授权、确认与 Guarded Operation

## 分层

1. **来源校验**：`platform/ipc/ipc-registration.ts` 验证 sender、senderFrame、可信文档 URL 与参数个数。
2. **DTO 校验**：TypeBox schema 只在边界解析一次；领域内部依赖类型。
3. **实际操作授权**：领域读取前再次核对 Profile scope/generation、项目权限、任务归属、资源身份与授权是否被撤销。
4. **提权确认**：由 main 持有的原生窗口完成；Renderer 只能请求，不能批准。
5. **原子提交**：在 Profile 串行队列内 inspect → 队列外确认 → 队列内重新 inspect 比对 binding → commit。

```mermaid
sequenceDiagram
  participant R as Renderer
  participant I as IPC 边界
  participant Q as Profile 队列
  participant T as TrustedConfirmation
  R->>I: invoke(channel, DTO)
  I->>I: 校验 sender / schema
  I->>Q: controller.use()
  Q->>Q: inspect(resources) -> {binding, request?}
  Q-->>I: planned
  I->>T: confirm(request)（队列外）
  T-->>I: allow / deny
  I->>Q: controller.use()
  Q->>Q: re-inspect 比对 binding 与 request 出现状态
  Q->>Q: commit(resources, binding)
  Q-->>R: result（错误经边界脱敏）
```

## 确认类型

`TrustedConfirmationKind` 定义在 `kernel/policy/shared.ts`；策略构造函数按领域拆分在 `kernel/policy/{execution,files,models,capabilities,plugins,automation,native}.ts`，提权动作组装在 `app/privileged-actions/`。

- 确认文案对不可信文本做转义（控制字符、换行、双向控制符）。
- 确认请求由 main 从当前状态构造；Renderer 自报字段不参与授权。
- 无队列操作使用 `requireConfirmation`；Profile 状态变更统一使用 `guardedProfileOperation`。打开项目文件夹（`openProjectFolderGuarded`）同样由 main 选目录、原生 `directory-grant` 确认后复核 revision 并原子创建项目与根授权，见 [ADR-0015](../adr/0015-folder-anchored-project-entry.md)。
- `guardedProfileOperation<Resources, Binding, Result>` 对资源类型泛型化，调用方通过 `controller` 提供 `use`，不再依赖 `ProfileResources` 组合对象。
- 漂移判定同时比较 `binding` 的 canonical JSON 与 `request` 的存在性；确认期间出现或消失的提权都会拒绝。

## 权限面

- `ProjectPermissions`：`fileAccess`、`modelSend`、`browserAccess`。
- 任务级：`authorization`、`executionSettings`、审批策略与操作批准。
- 平台能力：native 应用同意/系统权限、speech、browser、forge、MCP、web、插件、skills。
- 取消统一返回 `OperationCancelledError`（`domainCategory = operation-cancelled`），IPC 边界只暴露安全文案。

矩阵见 [docs/reference/permission-matrix.md](../reference/permission-matrix.md)。ADR：[ADR-0002](../adr/0002-main-owned-trusted-confirmation.md)。
