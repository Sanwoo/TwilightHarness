# 权限矩阵

所有条目在领域执行前重验 Profile scope/generation、项目权限、任务/资源归属及授权未撤销；下表列出提权确认与关键检查。

| 操作                                   | 权限面                 | 判定条件                                                                                | 确认种类                                                 | 核心测试                                                                               |
| -------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 读取本地快照/历史                      | fileAccess（按项目）   | scope/generation + 项目归属；文件访问按当前授权                                         | 无                                                       | `ipc-boundary-guards.test.ts`、`conversation-history.test.ts`                          |
| 打开文件夹创建/复用项目                | 目录授权、fileAccess   | scope/generation + revision；原生目录选择；扩权确认                                     | `directory-grant`                                        | `project-folder.test.ts`、`workbench-electron.ts`                                      |
| 删除会话                               | 会话与本地数据         | scope/generation + revision；仅静止任务、无活动 Job/日程/队列；Renderer 确认与 8 秒撤销 | 无（降低数据保留，非提权）                               | `session-delete.test.ts`、`session-delete.test.tsx`                                    |
| 保存草稿                               | —                      | scope/generation + revision                                                             | 无                                                       | `profile-storage.test.ts`                                                              |
| 选择/导入/撤销目录、修改本地权限       | 目录授权、fileAccess   | 原生目录对话框；扩权/恢复文件访问/模型发送/浏览器访问                                   | `directory-grant`、`local-permissions`                   | `model-and-settings-guards.test.ts`、`ipc-confirmation.test.ts`                        |
| 修改执行设置                           | executionSettings      | 扩权、PTC 语法/持久化或浏览器等能力开关变化；旧 PTC 完整对象按解析后的部署限额比较      | `execution-settings`                                     | `execution-guards.test.ts`、`capability-authorization.test.ts`                         |
| 设置操作审批策略                       | 操作批准               | 变为更宽松策略                                                                          | `approval-policy`                                        | `execution-guards.test.ts`                                                             |
| 操作级批准/查看命令                    | 任务命令               | 完整命令与参数已展示；策略允许                                                          | `operation-approval`                                     | `execution-guards.test.ts`                                                             |
| 创建任务/发送命令                      | 任务、模型发送         | 项目授权、任务归属、版本匹配；真实模型逐类确认；无可用模型拒绝创建                      | `real-model-task` / `turn` / `child` / `answer` / `wake` | `execution-guards.test.ts`、`chat-submission.test.ts`、`workbench-electron.ts`         |
| 旧 fake 任务继续/重试/分支/自动化/维护 | 任务、自动化           | 正式入口只读拒绝（含启动/重连/唤醒跳过）；仅测试 Harness 以 `allowFakeModel` 开启       | 拒绝（不进入确认；fork 来源拒绝）                        | `execution-guards.test.ts`、`legacy-fake-readonly.test.ts`                             |
| 模型 Provider 保存/移除                | 模型凭据               | 端点/协议变化、删除或密钥变更；revision 校验                                            | `model-endpoint`、`model-remove`                         | `model-and-settings-guards.test.ts`                                                    |
| 切换默认/任务模型                      | 模型发送               | 扩大端点/真实模型风险；重检任务版本/默认 revision                                       | `model-switch`                                           | `model-and-settings-guards.test.ts`                                                    |
| Web 搜索设置/密钥                      | Web 配置与密钥         | 端点、provider 或凭据绑定变化、限额变化；自备搜索默认优先，失败/不可用自动降级 keyless  | `web-settings`                                           | `web-settings.test.ts`、`web-search-providers.test.ts`、`web-search-own.test.ts`       |
| MCP 保存/启用/密钥                     | MCP 配置               | 启用服务器、已有配置或密钥变化                                                          | `mcp-settings`                                           | `capability-authorization.test.ts`                                                     |
| 插件检查/安装/更新/启停                | 插件                   | 安装/更新/启用外部 Agent Plugins 包；确认展示组件、执行面、摘要与不支持项               | `plugin-management`                                      | `capability-authorization.test.ts`、`agent-plugin.test.ts`、`ipc-confirmation.test.ts` |
| 内置能力设置（浏览器/Skills/PTC）      | 内置能力（非外部插件） | 启用内置或能力/PTC 设置变化与技能根目录变化                                             | `plugin-settings`                                        | `capability-authorization.test.ts`、`builtin-plugin-settings.test.ts`                  |
| Native 应用同意/系统权限               | Native 能力            | 选择 id 匹配当前列表；系统权限请求需原生窗口                                            | `native-consent`、`native-os-permission`                 | `capability-authorization.test.ts`                                                     |
| Browser 打开/动作/快照                 | browserAccess          | 项目 browserAccess、任务/子代理归属、会话作用域                                         | 按动作策略                                               | `capability-authorization.test.ts`、`execution-guards.test.ts`                         |
| Forge 远端动作                         | Forge                  | 动作/仓库/分支/PR 等参数由 main 构造                                                    | `forge-action`                                           | `capability-authorization.test.ts`                                                     |
| 日程/目标自动化创建与更新              | 自动化                 | scope/generation、时序语义变化/启用                                                     | `schedule-automation`、`goal-automation`                 | `capability-authorization.test.ts`                                                     |
| 打开外部链接/系统打开文件              | 外部链接/源文件        | 链接或路径纳入确认且路径来自授权项目                                                    | `external-link`、`open-source-file`                      | `capability-authorization.test.ts`、`resource-ipc.test.ts`                             |
| IPC 来源/参数伪造                      | 全部                   | sender == 窗口 webContents、senderFrame == mainFrame、可信文档、参数个数精确            | 拒绝（Unauthorized）                                     | `ipc-boundary-guards.test.ts`、`ipc-contracts.test.ts`                                 |

## 拒绝与失败规则

- 未确认或确认被拒：`OperationCancelledError`，不提交变更。
- 确认期间 binding 或 request 出现状态改变：漂移拒绝，不提交。
- Profile 挂起/lost/冻结：`LocalOperationError`（scope/generation expired 或 recovery 提示）。
- 所有 IPC 领域错误统一经 `IpcErrorBoundary` 脱敏。
