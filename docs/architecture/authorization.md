# 授权、确认与权限矩阵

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

## 确认类型与规则

`TrustedConfirmationKind` 定义在 `kernel/policy/shared.ts`；策略构造函数按领域拆分在 `kernel/policy/{execution,files,models,capabilities,plugins,automation,native}.ts`，提权动作组装在 `app/privileged-actions/`。

- 确认文案对不可信文本做转义（控制字符、换行、双向控制符）。
- 确认请求由 main 从当前状态构造；Renderer 自报字段不参与授权。
- 无队列操作使用 `requireConfirmation`；Profile 状态变更统一使用 `guardedProfileOperation`。打开项目文件夹（`openProjectFolderGuarded`）同样由 main 选目录：新建项目经原生 `directory-grant` 确认后复核 revision 与目标身份并原子创建项目与根授权；复用已有项目且 `fileAccess` 关闭时在同一流程内经原生 `directory-grant` 确认，绑定项目权限与 revision 漂移并在确认后用现有 `resources.permissions` 原子重新启用，取消不改权限，见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。
- `guardedProfileOperation<Resources, Binding, Result>` 对资源类型泛型化，调用方通过 `controller` 提供 `use`，不再依赖 `ProfileResources` 组合对象。
- 漂移判定同时比较 `binding` 的 canonical JSON 与 `request` 的存在性；确认期间出现或消失的提权都会拒绝。
- 本机触发接口设置使用 `automation-api` 确认（经 guarded action 使用 main `trusted` 原生确认）：启用/端口变化/令牌轮换（含停用态轮换）/缺少可用 token 需原生确认并展示仅 loopback、Bearer 认证、仅运行 active schedule、可选外部 input 作为不可信上下文且不授予任何工具/权限/审批；停用+轮换按原启用状态区分“停用并轮换令牌”/“轮换令牌并保持停用”与旧 token 失效边界；仅停用可无确认但 guarded 仍绑定 settings/revision/token/running；token 明文不进入确认文案。`manageSchedules` 与 REST 日程管理已移除，见 [ADR-0036](../adr/0036-local-trigger-interface.md)。
- 项目永久删除使用 `project-removal` 确认，不使用 main `trusted` 旁路，而经 `ProfileConfirmation`（`resources.confirmation`）由 live main 窗口执行：通道未绑定、窗口不可用或 Profile 挂起时 fail-closed，取消或 suspend 立即 abort 在途确认；确认展示项目名/可选展示路径、精确 counts、不可逆清单与磁盘文件夹不受影响警示；guarded inspect/commit 绑定 revision/project snapshot/counts/`scheduleDigest` 并拒绝漂移。见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。
- 确认、漂移与失败语义：未确认或被拒返回 `OperationCancelledError`，不提交变更；确认期间 binding 或 request 出现状态改变时漂移拒绝；Profile 挂起/lost/冻结返回 `LocalOperationError`（scope/generation expired 或 recovery 提示）；所有 IPC 领域错误统一经 `IpcErrorBoundary` 脱敏。

## 权限面

- `ProjectPermissions`：`fileAccess`、`modelSend`、`browserAccess`。
- 本地数据与自动化：会话删除、项目永久删除（`project-removal`，main `ProfileConfirmation`）、日程自动化与多项目 group、本机触发接口设置与 token（`automation-api`，main trusted 确认，仅立即运行 active 日程并可附带当次不可信 input，无日程管理授权开关）；无窗口后台启动时退出确认 fail-closed（启用日程或事件触发器且无窗口时取消退出）。
- 任务级：`authorization`、`executionSettings`（并列的沙箱权限 `permissionPreset` 与审批策略 `approvalPolicy` 两个独立维度，缺少审批策略按当前预设默认值回退，提升权限仍由 main 原生确认）、审批策略与操作批准。项目级/工具或命令级 `allow`/`ask`/`deny` 与“记住选择”不在当前执行设置模型内，作为后续独立策略引擎设计项，见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)。
- 平台能力：native 系统权限、speech、browser、forge、MCP、web、插件、skills。
- 取消统一返回 `OperationCancelledError`（`domainCategory = operation-cancelled`），IPC 边界只暴露安全文案。

## 权限矩阵

所有条目在领域执行前重验 Profile scope/generation、项目权限、任务/资源归属及授权未撤销。实现细节、判定条件与测试详见对应模块文档与下列 ADR；本表是操作到权限面和确认种类的速查索引。

| 操作                                                    | 权限面                                  | 确认种类                                                                                                                                                                    | 核心测试                                                                                                                                                             |
| ------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 读取本地快照/历史                                       | fileAccess（按项目）                    | 无                                                                                                                                                                          | `ipc-boundary-guards.test.ts`、`conversation-history.test.ts`                                                                                                        |
| 打开文件夹创建/复用项目                                 | 目录授权、fileAccess                    | `directory-grant`                                                                                                                                                           | `project-folder.test.ts`、`policy-confirmations.test.ts`、`workbench-electron.ts`                                                                                    |
| 删除会话                                                | 会话与本地数据                          | 无（降低数据保留，非提权；仅静止会话、8 秒撤销，见 [ADR-0005](../adr/0005-project-session-lifecycle.md)）                                                                   | `session-delete.test.ts`、`session-delete.test.tsx`                                                                                                                  |
| 永久删除项目                                            | 项目与本地数据                          | `project-removal`（main 原生确认，展示项目名/可选路径、会话/日程/触发器精确 counts、不可逆清单与磁盘不受影响警示；见 [ADR-0005](../adr/0005-project-session-lifecycle.md)） | `project-removal.test.ts`、`policy-confirmations.test.ts`、`session-delete.test.ts`、`profile-confirmation.test.ts`、`settings-project-delete.test.tsx`              |
| 本机触发接口设置与触发                                  | 本机触发接口、令牌                      | `automation-api`（仅停用可无确认但仍校验漂移；token 明文不入确认文案，见 [ADR-0036](../adr/0036-local-trigger-interface.md)）                                               | `packages/shared/test/automation-api.test.ts`、`automation-api.test.ts`、`settings-automation-api.test.tsx`、`schedules-trigger.test.tsx`                            |
| 保存草稿                                                | —                                       | 无                                                                                                                                                                          | `profile-storage.test.ts`                                                                                                                                            |
| 选择/导入/撤销目录、修改本地权限                        | 目录授权、fileAccess                    | `directory-grant`、`local-permissions`                                                                                                                                      | `model-and-settings-guards.test.ts`、`ipc-confirmation.test.ts`                                                                                                      |
| 修改执行设置                                            | executionSettings                       | `execution-settings`                                                                                                                                                        | `execution-guards.test.ts`、`capability-authorization.test.ts`                                                                                                       |
| 设置操作审批策略                                        | 操作批准                                | `approval-policy`                                                                                                                                                           | `execution-guards.test.ts`                                                                                                                                           |
| 操作级批准/查看命令                                     | 任务命令                                | `operation-approval`                                                                                                                                                        | `execution-guards.test.ts`                                                                                                                                           |
| 创建任务/发送命令                                       | 任务、模型发送                          | `real-model-task` / `turn` / `child` / `answer` / `wake`                                                                                                                    | `execution-guards.test.ts`、`chat-submission.test.ts`、`workbench-electron.ts`                                                                                       |
| 旧 fake 任务继续/重试/分支/自动化/维护                  | 任务、自动化                            | 拒绝（不进入确认；fork 来源拒绝）                                                                                                                                           | `execution-guards.test.ts`、`legacy-fake-readonly.test.ts`                                                                                                           |
| 模型 Provider 保存/移除                                 | 模型配置与明文 API Key                  | `model-endpoint`、`model-remove`                                                                                                                                            | `model-and-settings-guards.test.ts`                                                                                                                                  |
| 切换默认/任务模型                                       | 模型发送                                | `model-switch`                                                                                                                                                              | `model-and-settings-guards.test.ts`                                                                                                                                  |
| Web 搜索设置/密钥                                       | Web 配置与密钥                          | `web-settings`                                                                                                                                                              | `web-settings.test.ts`、`web-search-providers.test.ts`                                                                                                               |
| MCP 保存/启用/密钥                                      | MCP 配置                                | `mcp-settings`                                                                                                                                                              | `capability-authorization.test.ts`、`mcp-secret-cleanup-guard.test.ts`、`mcp-settings.test.ts`                                                                       |
| MCP OAuth 登录授权/清除                                 | MCP 配置、OAuth                         | `mcp-oauth`                                                                                                                                                                 | `mcp-oauth-ipc.test.ts`、`mcp-oauth.test.ts`、`packages/shared/test/mcp-contracts.test.ts`                                                                           |
| 插件检查/安装/更新/启停                                 | 插件                                    | `plugin-management`                                                                                                                                                         | `capability-authorization.test.ts`、`agent-plugin.test.ts`、`ipc-confirmation.test.ts`                                                                               |
| 内置能力设置（浏览器/Skills/PTC）                       | 内置能力（非外部插件）                  | `plugin-settings`                                                                                                                                                           | `capability-authorization.test.ts`、`builtin-plugin-settings.test.ts`                                                                                                |
| Native 系统权限                                         | Native 能力                             | `native-os-permission`                                                                                                                                                      | `capability-authorization.test.ts`、`native-service.test.ts`                                                                                                         |
| Browser 打开/动作/快照                                  | browserAccess                           | 按动作策略                                                                                                                                                                  | `capability-authorization.test.ts`、`execution-guards.test.ts`                                                                                                       |
| Forge 远端动作                                          | Forge                                   | `forge-action`                                                                                                                                                              | `capability-authorization.test.ts`                                                                                                                                   |
| 日程策略与固定命令/脚本                                 | 文件访问/目录授权、自动化、ProcessHost  | `schedule-automation`                                                                                                                                                       | `schedule-command.test.ts`、`schedule-script.test.ts`、`schedule-policy.test.ts`                                                                                     |
| 日程/目标自动化创建、更新、恢复、立即运行与多项目 group | 自动化、模型发送、无人值守策略          | `schedule-automation`、`goal-automation`                                                                                                                                    | `schedule-host.test.ts`、`schedule-runs.test.ts`、`schedule-run-now.test.ts`、`schedule-groups.test.ts`、`schedule-worktree.test.ts`、`schedule-reliability.test.ts` |
| 打开外部链接/系统打开文件                               | 外部链接/源文件                         | `external-link`、`open-source-file`                                                                                                                                         | `capability-authorization.test.ts`、`resource-ipc.test.ts`                                                                                                           |
| IPC 来源/参数伪造                                       | 全部                                    | 拒绝（Unauthorized）                                                                                                                                                        | `ipc-boundary-guards.test.ts`、`ipc-contracts.test.ts`                                                                                                               |
| Agent 日程工具                                          | 自动化、模型发送、当前项目              | `schedule-automation`（经 `resources.confirmation`，失败返回 `ToolExecutionError`）                                                                                         | `schedule-tools.test.ts`、`profile-confirmation.test.ts`                                                                                                             |
| MCP 事件触发器与日程 Worktree 清理                      | MCP 配置、自动化、模型发送、ProcessHost | `schedule-automation`                                                                                                                                                       | `schedule-events.test.ts`、`schedule-script.test.ts`、`schedule-worktree.test.ts`、`worktree-remove.test.ts`                                                         |

相关模块与流程：[任务执行与生命周期](lifecycle.md)、[存储与恢复](storage.md)、[automation-extensions](../modules/automation-extensions.md)、[桌面运行时](../modules/desktop-runtime.md)；决策见 [ADR-0001](../adr/0001-runtime-trust-and-platform.md)。
