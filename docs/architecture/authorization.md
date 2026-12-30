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
- 本机触发接口设置使用 `automation-api` 确认（经 guarded action 使用 main `trusted` 原生确认）：启用/端口变化/令牌轮换（含停用态轮换）/缺少可用 token 需原生确认并展示仅 loopback、Bearer 认证、仅运行 active schedule、可选外部 input 作为不可信上下文且不授予任何工具/权限/审批、停用+轮换按原启用状态区分“停用并轮换令牌”/“轮换令牌并保持停用”与旧 token 失效边界；仅停用可无确认但 guarded 仍绑定 settings/revision/token/running；token 明文不进入确认文案。`manageSchedules` 与 REST 日程管理已移除，见 [ADR-0036](../adr/0036-local-automation-http-api.md) 与 [ADR-0046](../adr/0046-local-trigger-interface-untrusted-input.md)。
- 项目永久删除使用 `project-removal` 确认，不使用 main `trusted` 旁路，而经 `ProfileConfirmation`（`resources.confirmation`）由 live main 窗口执行：通道未绑定、窗口不可用或 Profile 挂起时 fail-closed，取消或 suspend 立即 abort 在途确认；确认展示项目名/可选展示路径、精确 counts、不可逆清单与磁盘文件夹不受影响警示；guarded inspect/commit 绑定 revision/project snapshot/counts/`scheduleDigest` 并拒绝漂移。见 [ADR-0035](../adr/0035-project-deletion-lifecycle.md)。

## 权限面

- `ProjectPermissions`：`fileAccess`、`modelSend`、`browserAccess`。
- 本地数据与自动化：会话删除、项目永久删除（`project-removal`，main `ProfileConfirmation`）、日程自动化与多项目 group、本机触发接口设置与 token（`automation-api`，main trusted 确认，仅立即运行 active 日程并可附带当次不可信 input，无日程管理授权开关）；无窗口后台启动时退出确认 fail-closed（启用日程或事件触发器且无窗口时取消退出）。
- 任务级：`authorization`、`executionSettings`（并列的沙箱权限 `permissionPreset` 与审批策略 `approvalPolicy` 两个独立维度，缺少审批策略按当前预设默认值回退，提升权限仍由 main 原生确认）、审批策略与操作批准。项目级/工具或命令级 `allow`/`ask`/`deny` 与“记住选择”不在当前执行设置模型内，作为后续独立策略引擎设计项，见 [ADR-0042](../adr/0042-execution-settings-model-simplification.md)。
- 平台能力：native 系统权限、speech、browser、forge、MCP、web、插件、skills。
- 取消统一返回 `OperationCancelledError`（`domainCategory = operation-cancelled`），IPC 边界只暴露安全文案。

矩阵见 [docs/reference/permission-matrix.md](../reference/permission-matrix.md)。ADR：[ADR-0002](../adr/0002-main-owned-trusted-confirmation.md)。
