# 模块：工作台（sessions / execution / resources / renderer）

## sessions

**责任范围**：会话日志、对话持久化与投影、历史搜索/分页、任务检查点与输入执行、Agent Team 协调、fork。
**不拥有**：模型循环（execution）、UI 渲染（renderer）、项目存储（storage）。

端口：消费 `ConversationResources`、`WorkspaceResources`、`ModelChatResources`、`TaskApi`、`PluginRuntime` 等窄 facet；不引用 `ProfileResources`。

关键文件：

- `session-journal.ts`：追加事实事件、尾帧恢复。
- `session-manager.ts`：会话目录投影、排序、新建与受版本约束的管理动作。
- `session-journal-delete.ts` / `session-delete.ts`：受控会话树日志删除、墓碑与跨 Journal/任务/偏好/artifact 的永久删除协调（见 [ADR-0005](../adr/0005-project-session-lifecycle.md)）。
- `conversation-store.ts` / `conversation-history*.ts`：对话记录、索引扫描、游标分页与搜索。
- `task-checkpoints.ts`：任务持久检查点与 `TaskApi` 实现。
- `chat-service.ts`：聊天请求构建/校验。
- `inbox-execution.ts`：队列输入执行。
- `agent-team.ts`：团队任务与消息协调；其 `team-task-rules` 纯规则（`applyTeamTaskUpdate`、`required`、`teamTaskReady`、`writeScopes`、`TeamError`）经共享 tasks subpath 公开为团队任务规则契约，供共享规则测试与桌面消费方（当前消费 `TeamError` 等公共类型/错误）使用。
- `session-fork*.ts`：截点 fork 与身份边界。
- `*-ipc.ts` / `*-preload.ts`：IPC 适配器（可委托 app 授权动作）。

数据与不变量：

- 日志是事实来源；索引可重建；未完成尾帧不污染已提交历史。
- 永久删除会话先写入隐藏墓碑，再清理 Journal/任务/偏好/独占 artifact 并移除目录条目；只允许静止会话，启动/恢复补完未完成删除；独立 Fork 会话保留，共享 artifact 不误删（见 [ADR-0005](../adr/0005-project-session-lifecycle.md)）。
- 读取历史时重验 scope/generation、会话成员与授权。
- 会话排序按项目保存；旧目录缺少 `projectSorts` 时所有项目继承全局 `sort`，手动移动只切换所属项目为 `manual`（见 [ADR-0005](../adr/0005-project-session-lifecycle.md)）。
- Fork 复制截点历史，不还原工作区文件；正式入口拒绝 fake 来源分支与旧 fake 会话继续执行，只有测试 Harness 传入 `allowFakeModel`。
- 旧 fake 任务、会话历史与 `ChatDocument.mode` 保持只读兼容，不删除存储字段、不迁移；产品保存与结构化输入不再写入 mode（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- 团队改派只更新记录，旧 worker 可继续运行；正式入口团队操作拒绝旧 fake 会话继续执行。

测试入口：`session-journal.test.ts`、`session-sort.test.ts`、`conversation-history.test.ts`、`session-history-search.test.ts`、`chat-submission.test.ts`、`inbox-execution.test.ts`、`session-delete.test.ts`。历史分页详见 [存储、恢复与历史分页](../architecture/storage.md)。

## execution

**责任范围**：任务控制、Pi Runtime 协议、模型请求/路由/重试、Agent 调度与子代理、工具注册与执行、PTC、审批与真实模型守卫。
**不拥有**：会话日志/存储（sessions/storage）、能力实现（capabilities）、授权确认窗口（app）。

端口：使用 `ExecutionResources`、`ModelChatResources`、`WorkspaceResources`、`TaskApi`、`CapabilityResources` 等 facet；`guarded-operation` 不依赖组合对象。

关键文件：

- `control/task-controller.ts` + `task-state-transitions.ts` / `task-transition.ts`：命令串行、任务状态转移、取消与恢复修复。
- `control/real-model-command-guard.ts`：真实模型发送的前置检查与确认 binding。
- `agent/pi-scheduler.ts` / `pi-broker.ts` / `pi-actors`：代理并发、Runtime 请求转发与工具门禁。
- `models/`：Provider 目录（元数据与明文 API Key 保存于 Profile `models.json`，Renderer 视图仅暴露 `hasKey`）、模型切换事务、请求构建、重试与失败分类。
- `tools/`：工具注册、内置工具与执行错误 `ToolExecutionError`。
- `ptc/`、`runtime/`：PTC host 与 Runtime worker；PTC 在受管 Node 环境内通过 `@earendil-works/pi-codemode`（QuickJS WASM worker thread）执行，持久状态为 JSON `store/load`（`per-call` 新 VM；`persistent-in-memory` 与持久化 `vm-script` 共享 JSON 状态，不保留 live JS 变量/闭包）。

不变量：

- 状态转移由 `version + attempt` 守卫，陈旧执行器不能覆盖。
- 未知外部效果进入 `requires_review`，不自动重放。
- 真实模型请求逐类确认，工具动作逐次重验项目/任务/工作区授权。
- 浏览器工具由内置 `general` 插件注册并始终对角色可见，执行权限由全局 `browserEnabled` 设置（原生确认，关闭清理本机浏览器）与动作审批控制，不再有项目级 `browserAccess`；会话守卫、工具权限、下载导入、上传/下载/截图附件与 IPC 可控视图继续检查项目及任务/子代理 `fileAccess`（见 [ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。
- 正式装配只允许真实模型执行；fake 任务命令、维护、inbox/goal 投递与创建仅由 `TaskControllerOptions.allowFakeModel` 的测试夹显式开启。旧 fake 任务在正式入口只读：启动、重连、唤醒与对话推进跳过 fake 根任务，不会暂停、挂起或创建后续 fake turn；fork 来源校验同样拒绝 fake 历史（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- 取消与超时使用 AbortSignal；不吞掉原因。
- 模型请求仅对有界可重试失败（空响应、限流、服务端、超时、传输）退避重试，最多 5 次、延迟 500ms 起且上限 10s；鉴权、4xx、上下文溢出不再重试，历史 `always` 策略仅保留事件可读性（见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)）。
- 工具批次上限固定为 10（对齐 DSH agent-loop），由工具 `isConcurrencySafe` 元数据决定并行；MCP 仅在显式只读或非破坏性幂等且非开放世界注解下并行。PTC 用户配置只保留语法与持久化，六个资源限额由 `ptcDeploymentLimits` 统一提供；PTC 输出/超时/权限变化清空 JSON 状态，失败求值不提交 store 写入（见 [ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)）。模型目录默认每 10 分钟自动同步并保留手动刷新；旧 Provider 字段在 Profile 打开时归一化。模型推理能力按供应商 `/models` 的主流结构（OpenRouter/Reflection、models.dev/OpenCode、Anthropic `capabilities.effort/thinking`、xAI/Copilot effort 列表、Vercel `reasoning_options`、Google `models[].thinking` 及布尔/数组 `supported_parameters`）与 Pi 内置目录（含未知中转站按模型 ID 回退）解析为 `reasoningCapability`（Pi 档位 `levels`、`map` 与可选 `default`），缺省选择保留为默认并由运行时解析模型默认档位，显式 `off` 与默认区分；路由/任务快照保留能力并传给 Pi `thinkingLevelMap`，协议请求字段仍由 Pi 决定，详见 [ADR-0041](../adr/0041-model-reasoning-capability-and-pi-levels.md)。
- 内置运行环境状态自检只做轻量元数据校验（清单锚点、兼容性、payload 清单结构与入口存在性），启动时异步进行且不阻塞窗口；完整 payload 哈希校验保留在 `RuntimeResolver.resolve()`/`prepare()`，首次使用自动离线准备语义不变。启动轻量检测不显示检测/加载或成功 toast，`ready`/`unprepared`/`unsupported`/`cancelled` 与读取失败等静默结果保持完全无提示；仅 `failed`/`preparing` 由全局持久 toast 呈现，`failed` 明确展示缺失项或故障原因：可重试时仅提供“修复”（仅可重试的 `execution` 准备失败文案提示检查磁盘空间或权限），不可重试的 `missing`/`integrity`/`incompatible` 仅提示“请重装应用”并提供“稍后处理”（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- 执行设置保留两个独立权限维度：沙箱权限 `permissionPreset` 与审批策略 `approvalPolicy`（缺省审批策略按当前预设默认值回退读取），提升为 `danger-full-access` 或有效策略变为 `never` 仍由 main 原生确认；子代理并发/深度对齐 OpenCode 默认（最大嵌套深度固定 `2`、最大活跃子代理固定内部安全上限 `64`），不再在设置 UI 暴露。运行期 `ask_user_question` 固定 legacy 持续等待（`userQuestions` 服务的显式 timed 能力仍保留），待办固定允许多项 `in_progress`，不再读取已移除的全局 `userQuestions`/`allowParallelInProgress` 设置；旧 Profile 由 `normalizeExecutionSettings` 删除旧字段并忽略旧子代理上限、回填固定默认（见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)）。项目级/工具或命令级细粒度 `allow`/`ask`/`deny` 策略引擎不在当前模型内，作为后续独立设计项。执行设置页仅提供沙箱权限与审批策略；Windows 客户端额外挂载 `windows-sandbox-setup.tsx`，显示 Windows 沙箱组件状态（覆盖 `credPresent`/`seclogon`/`loopback-mismatch` 等固定中文状态，探测失败不回显原始错误）并提供“安装 Windows 沙箱组件”/“卸载 Windows 沙箱组件”入口（仅 Windows UA；非 Windows 不挂载；经三个无输入固定 IPC 调用，安装/卸载异步非阻塞 main、串行互斥，退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证），UAC 取消保留已有状态、结果按返回状态提示，卸载前二次确认，处理 busy/`aria-busy`/toast；仅在 macOS 经 typecheck/lint、单元与 browser mock 测试，Windows 真机 UAC、状态与卸载流程尚未验证），不展示其他沙箱支持状态或网络摘要。
- 进程沙箱统一由 `@anthropic-ai/sandbox-runtime` 承担（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）：受限模式默认断网并注入 main 内置的敏感路径读拒绝（路径以 `srt` `literal` 形式传入），`read-only` 零写（含封堵 `srt` 默认可写例外）；`workspace-write` 仅工作区、额外授权可写根与每次执行临时目录——macOS/Linux（POSIX）将 `HOME`/`APPDATA`/缓存目录与 `TMPDIR`/`TMP`/`TEMP` 重定向到每进程私有临时目录（会话级 `allowWrite` 不含共享 session 根，私有 temp 由 customConfig/包装收窄），Windows `srt-win` 保留共享 session 临时根且受限子进程 `HOME`/`TEMP`/`APPDATA` 使用 `srt-sandbox` 账户自身 profile/temp（同机共享，不是每进程私有 HOME/TEMP）。网络白名单由 main 持有并按 `srt` 规则归一化（支持带方括号 IPv6 与 IPv4-mapped IPv6）：项目级白名单配合任务显式列表覆盖（显式替换而非追加项目列表，扩权需 main 原生确认），任务审批面板支持清除自定义列表（`clearNetworkAllowlist: true`）恢复继承项目白名单；委派子会话动态继承父会话有效白名单并在父收紧/清除时级联更新，项目/任务白名单或审批策略变更与 workflow 运行期间白名单变更取消受影响的受管进程与 workflow 进程。日程（含 group 副本）与 MCP 事件触发器在创建/更新/重新确认时始终持久化显式白名单快照（含 `[]`；创建或提交新目标按当时项目白名单快照，group 创建按各副本项目当前白名单；不改变目标的更新/重新确认保留显式空数组；group 更新显式列表覆盖全部副本、未显式列表保留各副本现有快照），旧数据缺失白名单按空列表（默认断网）处理且更新/重新确认归一化为 `[]`，不回退当前项目白名单，项目后续放宽不自动扩大已有无人值守任务；事件触发器确认/运行文案与落盘快照一致。`srt` 或平台前置条件不可用/初始化失败时受限执行 fail-closed，只有显式 `danger-full-access` 可绕过且仍须 main 原生确认与审批；该沙箱只覆盖 shell/Node `ProcessHost` 执行路径，MCP stdio、插件 hooks、Browser 与 Native 不在 shell 沙箱内。Windows 受限模式因 `srt-win` 0.0.84 子进程无控制台/TTY 且不转发 stdin，拒绝 PTY 与非空 stdin（`PROCESS_UNSUPPORTED_MODE`），仅显式 `danger-full-access` 可用交互 PTY。日程固定命令/脚本与 MCP 事件触发器保持 `read-only`/`workspace-write` + `approvalPolicy: never`，受限模式不可用时 fail-closed。

测试入口：`execution-guards.test.ts`、`pi-agent-runtime.test.ts`、`delegation.test.ts`、`context-compaction.test.ts`、`broker-boundaries.test.ts`、`guarded-operation.test.ts`、`model-request-retry.test.ts`、`mcp-concurrency.test.ts`。文档：[生命周期与任务执行](../architecture/lifecycle.md)、[授权与权限矩阵](../architecture/authorization.md)。

## resources

**责任范围**：工作区文件读写/搜索/变更追踪、附件与图片规范化、预览文档与沙箱预览窗口、present 文件登记、资源 IPC 与投影。
**不拥有**：项目授权与 Blob 存储（storage/app）、任务执行（execution）。

关键文件：

- `workspace/workspace-tools.ts`、`workspace-fs.ts`、`workspace-search.ts`、`workspace-changes.ts`：受控路径解析、读写、搜索、轮次 Diff（临时）。
- `attachments/`：图片规范化、来源记录、请求缓存与执行路径。
- `preview/`：预览文档、HTML/CSP 安全包装、Office/表格预览 worker。
- `present-tool.ts`、`presented-files.ts`、`resource-service.ts`：present 登记与资源读取/打开授权。
- `resource-ipc.ts` / `runtime-resources-preload.ts`：适配器；内置运行环境状态仅经该桥供全局启动自检/按需修复 toast 使用，不放进常驻设置页（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。

端口：使用 `WorkspaceResources`、`ConversationResources`、`TaskApi`、`ProfileScopeResources`、`PluginRuntime` 等 facet；不引用组合对象。

不变量：

- 所有路径解析必须通过授权 grant 与 containment；符号链接替换/路径逃逸拒绝。
- HTML/PDF 预览在无 preload 沙箱窗口，CSP 严格；资源事实按 scope 清理。
- `present` 只登记已有可访问文件，预览/打开读取源文件当前内容；不保证质量/完成度。
- 图片附件授权随项目 fileAccess 变化重验。

测试入口：`resources.test.ts`、`resource-reader.test.ts`、`resource-ipc.test.ts`、`preview-window-policy.test.ts`、Renderer `html-preview.test.tsx` / `spreadsheet-preview.test.tsx` / `resources.test.tsx`。文档：[授权](../architecture/authorization.md)、[存储与恢复](../architecture/storage.md)。

## worktrees

**责任范围**：会话级 Git Worktree 的准备、创建、恢复、进入/离开与清理，以及项目只读 Git 选项探测。
**不拥有**：项目授权存储（storage/app）、通用 Git/CI 能力、云端 Worktree。

关键文件：`capabilities/worktrees/worktree-{operations,ipc,service,context,identity}.ts`；shared 契约 `packages/shared/src/sessions/worktree.ts`；Renderer `workbench/sessions/session-worktree.tsx` 与新会话页 `workbench/conversation/new-task.tsx`。

不变量：

- 新会话 Worktree 从项目自身检出创建，选项经只读 `ProcessHost` Git 探测取得且不扩大项目 grant，结果区分 `available` / `not-applicable` / `failed`：非 Git 文件夹、bare 仓库或仓库子目录为 `not-applicable`，仅以“原工作目录”继续且不展示 Worktree 入口、加载文案、Git 文案、告警或重试；无文件授权、文件夹授权失效/漂移、Git 不可用或读取失败等为 `failed`，隐藏 Worktree 入口并以中性 `role="status"` 非阻塞提示、原因与重试呈现，不阻止原文件夹创建，也不使用红色告警；失败重试期间保留提示与重试按钮并显示“正在重试…”，完成后焦点回到可用位置触发按钮或重试按钮；新会话页仅在模型可用时挂载 `WorktreeSelection`，进入按 scope/access 读取选项，仅在 `available` 后渲染紧凑位置/起点分支按钮与可搜索 Popover，默认原工作目录状态的位置选择器展示项目检出、当前分支与已有 Worktree 只读清单并保留数量，分支选择器可搜索、显示选中勾选并在空搜索时提供“使用主检出”行切回原目录，模式切换后焦点返回稳定的位置触发按钮且分支项值与特殊行隔离；选项不可用时已选 Worktree 草稿清为 `undefined`（避免空对象循环），可用前已有草稿时显示加载状态；自动名称使用 `形容词-名词` slug，冲突依次尝试 `-2` 到 `-10`，路径固定在仓库 `.agents/worktrees/<branch>` 并固定 `baseCommit`。
- 绑定必须通过真实 Git 目录、共同目录与授权路径核验；会话只能操作自身绑定。
- 普通移除仅在任务处于 `completed` / `cancelled` 终态、Worktree 干净且分支已合并时成功；存在本地文件、新提交或未合并提交时返回 `forceRequired`，必须再经更强的 `worktree-removal` trusted confirmation 才可强制移除并删除分支；两次确认前后都校验任务版本/尝试/阶段与完整绑定漂移，IPC 与 guarded 清理把已确认绑定快照交给 remove 在按会话身份（conversation id）串行的移除锁内再次比对（同会话不同 taskId 互斥，排队等待响应 abort）；所有移除路径统一校验 taskId 为会话最新任务、终态且空闲无待执行输入，历史 taskId 在直接 remove 拒绝/guarded 与后台维护记 blocked，后台维护在 `taskControl.maintain` 内执行且缺失时 fail closed；后台日程清理永不强删，并在会话既无 `worktree` 也无 `pendingWorktree` 时对账记 `removed`（仅 `pendingWorktree` 仍 `blocked`）；移除前与删除前通过轻量持久化绑定索引重验共享引用（不可读会话与损坏/null/数组/原始值 metadata 记录跳过不阻塞、旧记录按需回退读取单条旧记录并仅提取绑定字段（可能 clone 单条，不遍历深拷贝全部会话）、冲突提示限长）；失败恢复已提交分支 tip、现场与绑定并如实提示被丢弃的本地内容，恢复期间重验绑定且仅在 `git worktree add` 成功后标记 Worktree 产物，清理前校验目录身份/gitdir/HEAD/分支 tip 并再次查询共享绑定，恢复清理每个 Git 操作（含强删目录/删分支前）经 WorktreeContext 重验项目 `fileAccess`、文件夹授权与路径，授权撤销立即停止并保留产物，只清理本次新建且无并发创建/修改/引用/共享的产物（并发或共享产物保留并准确报告），`site` 未恢复时如实提示未恢复；单条超长 Git 列表项返回受控错误，宿主启动 abort 保持取消语义。Renderer 仅在任务阶段为 `completed` / `cancelled` 且 `ready` 时提供移除；新会话页在已选择 Worktree 且项目选项尚未就绪或仓库/起点未确认时禁止提交，但项目选项 `not-applicable`/`failed` 或 IPC 读取失败会清理该草稿并允许按原工作目录提交（不携带 `worktree`），使原工作目录会话始终可用。详见 [ADR-0039](../adr/0039-worktree-parity-with-opencode.md)。

测试入口：`worktree-remove.test.ts`、`task-worktree-policy.test.ts`、`schedule-worktree.test.ts`、Renderer `worktree-session.test.tsx` / `new-task.test.tsx` / `resource-workspace.test.tsx`。

## Renderer（apps/renderer）

**责任范围**：React 工作台与设置界面、查询缓存投影、显式交互 controller、桌面客户端访问、插件客户端运行时、可访问性与主题。
**不拥有**：权限判断、持久化、执行控制（全部在 main）。

### 结构

- `src/app/`：路由、布局、providers、错误边界、`query-client.ts`、`local-state.ts`。
- `src/settings/`：模型、MCP、Web、Native、Speech、Skill、执行设置与本地资源面板。本地资源面板仅直接展示“本地语音输入”入口，也不承载项目列表、项目详情或“打开项目文件夹”入口，本地语音输入从“本地资源”进入。设置页统一采用单列 `720px` 布局，多数列表或当前状态视图配合模态 Dialog 编辑配置，网页检索在页面内通过分组 Select 切换服务并展开字段；分类为系统权限、本地资源、执行与运行、模型、网页检索、MCP 服务、通用偏好；系统权限页仅展示 macOS 辅助功能/屏幕录制权限，不提供逐应用白名单 UI 或冗余只读排查区（见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)），首次读取失败时不保留空权限行或残留 `aria-busy` 状态，仅显示错误提示并可经顶部“刷新”重试；刷新以独立进行中标志禁用“刷新”并提供 `aria-busy` 加载反馈，不清空已缓存权限行，重试开始时清除旧错误并在成功后静默恢复；原生权限写操作失败经 toast 提示；Skill 根写入、语音操作（含取消准备失败经 `ipcErrorMessage` 脱敏）与模型选择失败经 toast 提示，读取/刷新/目录/预览错误与需要就地重试的说明保持 inline；通用偏好不再提供紧凑布局开关，对话流固定使用紧凑间距（见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)）。执行设置、Node 程序调用与本机触发接口归入“执行与运行”：不再提供常驻“运行环境”入口或页面，设置页也不再订阅应用 Runtime 的 `getStatus`/`onStatus`；内置运行环境自检仅经 `AppLayout` 全局非阻塞 toast 展示：启动轻量检测不显示检测/加载或成功 toast，`ready`/`unprepared`/`unsupported`/`cancelled` 与读取失败等静默结果保持完全静默；仅 `failed`/`preparing` 呈现持久 toast，`preparing` 展示进度与取消，`failed` 展示缺失项或故障原因并在可重试时仅提供“修复”、准备中允许取消、成功后静默消失，不可重试失败（`missing`/`integrity`/`incompatible`）仅提示“请重装应用”并可“稍后处理”，不再提供磁盘权限指引，同一故障关闭后不重复弹出，且不把应用 Runtime 或进程沙箱并入同一修复入口（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）；Node 程序调用使用紧凑的“调用模式” shadcn Select 与三种短标签（单次函数 / 会话 REPL / 脚本语句），仅在脚本语句模式显示“保留 Script JSON 状态”开关，不展示长说明、当前模式摘要或部署限额；右对齐的“保存”按钮常驻并在无修改时禁用，修改后启用，“重新读取设置”仅在非冲突的读取失败时出现在其左侧，普通瞬时保存失败不出现重新读取入口、直接重试保存；revision 冲突时自动重新读取最新设置并保留当前修改，冲突或重读进行中禁用字段，由 DraftConflict 提供载入最新内容或保留修改并采用最新版本；冲突后重读失败保留草稿与旧错误并隐藏通用重新读取入口，仅在用户明确选择“载入最新内容”且读取成功后才清空草稿，未取得最新版本前不放行 rebase 或保存，重试读取失败继续保留草稿与冲突；本机触发接口页采用极简布局：移除副标题、分节标题、常驻刷新与所有前提/轮换说明小字，仅保留紧凑的“状态 / 令牌”两行、启用开关、端口可输入建议组合框（shadcn Popover + Command，非 number 输入，Zod 校验 1024-65535 整数）和右对齐“轮换令牌 / 保存”（无修改时禁用），读取失败时显示错误与“重试”；一次性新令牌置顶为输入 + 复制 + 一句“仅显示一次，请立即复制保存。”；日程卡片“外部触发”折叠区可复制带 projectId/scheduleId、可选 input 示例与 `$TWILIGHT_TOKEN` 占位符的 curl 命令，未启用/未运行/读取失败/日程停用时显示简短状态与禁用按钮（见 [ADR-0036](../adr/0036-local-trigger-interface.md)）。执行设置主界面仅保留并列的沙箱权限与审批策略（切换沙箱不重置审批），不再显示“当前生效”摘要，仅对高风险项提示保存需系统原生确认；不展示网络白名单摘要或沙箱支持状态，Windows 客户端额外显示 Windows 沙箱组件设置区（仅安装/卸载入口与二次确认），不暴露可自定的沙箱内部配置或 `denyRead` 运行时开关；子代理并发/深度对齐 OpenCode 默认在内部固定（`maxDepth` 2、内部并发上限 64），设置页与摘要不再暴露这些控件或范围说明；详情页不再重复顶部说明，底部右对齐仅保留“保存”按钮，移除“恢复默认”按钮及重置逻辑，仍需显式保存，不再提供全局提问等待、待办并行或“高级选项”折叠区（见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)、[ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。插件工作区是顶级 `/plugins` 页面（侧栏「插件」快捷入口直达，旧 `/settings?tab=plugins` 地址兼容重定向），包含目录、插件详情、添加插件、内置能力与问题诊断视图；插件页展示的是 Agent Plugins/Codex 外部插件（Skills、MCP servers、兼容性与不支持项），内置能力入口保持独立；详见 [ADR-0030](../adr/0030-plugins-and-extensions.md)。
- 设置页的详情视图统一复用单列 `720px` 与通用 `settings-*` 详情骨架（层级 Breadcrumb、标题、分节、设置行、键值行、折叠详情与危险操作区），模型仅保留模型条目、压缩覆盖、目录状态与模型选择器等专用样式。详情页 Breadcrumb 由 `SettingsPage` 外壳统一渲染在工作区顶栏，只表达真实层级路径，父级可点击返回当前分类根视图，当前页使用 `BreadcrumbPage`；详情内容区不重复渲染 Breadcrumb，列表行与 `model-entry` 不使用 Breadcrumb，语音设置弹窗无返回导航时也不显示 Breadcrumb。模型服务页直接展示常用服务（OpenAI、Anthropic、DeepSeek、OpenRouter、自定义兼容接口）与已保存的额外自定义服务（不再包含默认模型行，模型选择位于会话输入框），两者分为独立 `settings-section` 分区并以通用上边距、顶部留白与分隔线区分；页面标题与服务行名称左侧对齐；未保存的常用服务行展示静态描述，已保存的常用服务行与额外已保存自定义服务行使用 `providerStatusSummary` 展示连接/目录状态并在行最右侧提供红色垃圾桶图标移除按钮；存在已保存自定义服务时，新增自定义入口显示为“添加自定义兼容接口”以区别同名已保存服务。点击服务行打开连接/编辑 Dialog（标题分别以“连接 …”/“编辑 …”区分），不再使用整页选择/详情导航，Breadcrumb 保持“本机设置 > 模型”分类根层级。官方服务 Dialog 主路径仅展示 API Key、连接/取消与已保存目录状态，不显示“高级选项”、手动模型入口、API Key 明文存储说明或底部移除服务小字，也不允许编辑 Base URL、API 协议、Provider ID 与接口名称；自定义兼容接口与已保存额外自定义服务直接展示接口名称、Base URL、API Key、API 协议（默认 OpenAI 兼容），接口名称默认取 Base URL 主机名（无法解析时为“自定义兼容接口”）且手动编辑后不再被覆盖，Base URL 与 Key（输入或编辑未改端点时复用已存 Key）都就绪后防抖自动获取模型列表，完整展示模型 ID 标签（无筛选输入框），获取前与请求中仅展示标签骨架并隐藏“即将/正在获取”文字，并保留“获取模型列表 / 重新获取 / 重试”（未就绪时禁用），编辑已保存服务修改 Base URL/API 协议且未输入新 Key 时不探测并提示需输入 Key（空白 Key 视为未填写，发送、保存及主进程均 trim）；模型区在“手动模型与覆盖”中列出已保存手动模型（名称与图片/推理/自定义压缩摘要），“手动添加模型”将主 Dialog 切换为编辑视图编辑模型 ID、显示名称、支持图片/推理、上下文窗口/最大输出与压缩覆盖，默认压缩为“使用默认策略（推荐）”且不显示数值字段，自定义模式直接分组展示触发阈值 %、互斥的保留比例/固定 tokens、摘要输出上限、摘要模型（列出已配置与当前草稿发现的模型，“沿用当前模型”清除目标，已保存但当前不可用的目标保留）及预算与重试（headroom、压缩次数、溢出恢复上限），不提供“更多选项/高级选项”折叠；编辑视图使用本地草稿，返回/取消不修改 provider 草稿、保存仅提交当前模型并返回主视图、移除模型位于底部危险区，Escape/关闭/遮罩先返回主视图并保留主表单，焦点返回触发行或添加按钮；接口无可用模型（发现失败/空列表且无手动模型）时禁用保存，仅保留精简失败原因或“接口未返回可用模型，请手动添加。”提示（获取中只展示骨架，不显示“正在获取”文案，也不重复显示保存阻塞提示），不再使用“高级选项”折叠壳、不重复 Base URL 且不显示 Provider ID 编辑框（由预设与 `uniqueProviderId` 自动生成并保持唯一），保存仍保留请求中隐藏的原有字段（如官方服务遗留手动模型）；保存成功 toast 按返回的 `hasKey` 区分“模型服务已连接/已保存”与“模型服务已保存，仍需填写 API Key”，含 Key 的服务保存后立即请求刷新并合并其模型目录；新会话在仅有已保存服务但目录仍为 idle 时自动读取目录，目录就绪即展示输入框与模型选择器；取消原生确认不显示错误 toast，模型发现失败只在模型列表区域内联展示，主进程模型 IPC 仅透传显式公开的模型错误（模型发现/校验精简原因、模型不可用、取消与白名单模型状态提示）并使用通用失败 fallback（不串用模型列表错误文案，压缩/上游/内部错误统一 fallback）。Dialog 操作区右对齐显示“取消 / 连接”（编辑为“取消 / 保存”）。Dialog 为模态，打开时背景不可交互；保存成功后关闭 Dialog 返回列表，取消、Escape 或关闭入口会清理会话草稿并回到列表（session draft 仅用于同一 scope 重挂载保留，不在模态 Dialog 打开时切换分类）；保存/删除 pending 时禁用字段、隐藏关闭按钮并忽略 Escape/遮罩关闭，删除确认框在 mutation 完成前保持打开并锁定操作；模型服务的 API Key 不再提供“仅本次会话使用”开关，也不在 Dialog 字段中显示明文存储说明，可直接保存到本机配置文件，Renderer 不依赖 `LocalSnapshot.protectedStorage` 且仅消费 `hasKey`（见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)）；项目设置由侧边栏项目行进入常驻模态 Dialog 外壳（Portal/遮罩/焦点返回），顶部保留项目名、单行路径与右下角 destructive「删除项目」按钮；内容区仅保留访问相关内容：权限卡片只提供「文件访问」开关，目录授权提供添加目录/撤销授权（已撤销行弱化且无操作），并展示项目级网络白名单摘要及受 main 原生确认保护的编辑入口（受限模式默认断网，项目内文件不能修改白名单，扩权需原生确认），不再使用「访问 / 内容」Tabs，也没有内容页签、导入快照菜单、文件快照清单或项目草稿编辑区（已由 [ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md) 移除）；不再使用“本机设置 > 本地资源 > 项目”旧详情路径，懒加载期间在 DialogContent 内展示可访问 loading 状态（`role="status"` 与骨架），删除成功关闭对话框并经 Sonner toast 提示，失败保留对话框与项目状态并经 toast 提示；本地资源页不再常驻“本机存储与恢复”区域或恢复按钮（仅显式 `StorageRecoveryError` 在 `AppLayout` 的 `storage-recovery` 持久错误 toast 提供一次性“重新加载本机数据”，见 [ADR-0004](../adr/0004-storage-journal-and-recovery.md)）；本地语音将配置保存合并入准备/校验主操作，详情页在状态读取完成前显示 `role="status"` 骨架；模型文件区直接展示模型名称（SenseVoice Small int8（中/英/日/韩/粤）+ Silero VAD），离线来源下“离线资源目录”旁以 lucide 问号图标按钮配合 shadcn Tooltip 说明目录至少需要的 `model.int8.onnx`、`tokens.txt`、`silero_vad.onnx` 三个普通文件；模型缓存跨 Profile 共享（见 [ADR-0038](../adr/0038-local-speech-model-cache.md)）；网页检索页直接展示整行布局（左侧“搜索服务”标签、右侧小型分组 Select，默认选中当前配置；分组为“默认 / 官方模型搜索 / 自备搜索接口 / 第三方搜索 API”）与异常 reason 提示（移除免费默认/已配置状态行与“默认搜索，无需 API Key”说明，不再使用模态 Dialog、常驻服务列表或模式摘要/副标题）；切换服务会重置未提交草稿并在下方动态展开字段（免费无字段；第三方仅 API Key；官方模型搜索为“搜索模型”、API Key 与“需使用支持 hosted web_search 的模型”提示（不展示 Base URL、不提供高级选项，辅助模型/Token/次数使用默认配置）；自定义 HTTP 为 URL（默认空值 + placeholder）、认证方式与 API Key，无高级选项，无认证时隐藏 Key；不再显示“仅本次会话使用”开关、API Key 引用字段、凭据存储说明或空折叠面板），API Key 字段 placeholder 为“留空保留已保存的 Key”/“输入 API Key”，凭据以明文保存在 `web-search.json` 且 Renderer 只消费 `hasKey`（见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)），操作区右对齐为仅已保存 Key 时显示的“撤销搜索凭据…”与默认 disabled 的“保存”按钮（撤销按钮紧邻保存左侧，无独立危险区、无“取消”按钮），服务选择或表单值相对已保存配置发生变化后启用，保存或撤销凭据结果经 Sonner toast 反馈，pending 时禁用选择器/字段/操作按钮；MCP 服务页直接展示已保存服务列表与状态/工具数/错误摘要，支持行内启用/停用与点击行打开模态添加/编辑 Dialog（新建/编辑共享同一 Dialog，取消、Escape、遮罩或关闭入口清理未提交草稿，保存成功关闭 Dialog 返回列表）；Dialog 内直接切换本地 stdio / 远程 Streamable HTTP（编辑固定传输方式），名称从命令或 URL 自动建议可编辑并保留唯一校验，新建默认启用且启用开关位于主表单；stdio 使用启动命令、按行启动参数、可选工作目录与 env 键值对行，远程支持无认证、Bearer Token（密码输入框内部映射 Authorization 秘密引用，编辑留空保留、可清除/替换）、自定义 Headers 键值对行与手动 OAuth（授权/已授权/清除授权、折叠 OAuth 配置、显式端点时自动关闭并禁用 discovery、重连；授权展示按已保存 revision/身份刷新，切换认证或删除重建后不沿用旧状态）；秘密值由行内值自动生成或复用内部 secretRef 并随保存 secrets map 提交，不再暴露秘密引用名称/秘密值/已保存引用/撤销所选秘密/仅本次会话使用六件套（默认 protected，主进程在受保护存储不可用时自动回退 memory），旧 secretRef 与 headers/env 仍可编辑保留；Dialog 顶部展示连接状态、工具数与失败摘要、重连，折叠“已发现工具”与共享资源，底部删除需确认；保留 DraftConflict 重载/采用最新版本、字段校验/读取失败内联、保存与操作结果经 Sonner toast 反馈、焦点返回与 pending 禁用（隐藏关闭并忽略 Escape/遮罩）；MCP 与插件的冲突/错误上移、状态去重、插件资源折叠（见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)）；内置运行环境失败仅经 `AppLayout` 全局非阻塞持久 toast 按需提示与修复/取消（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)），本机触发接口状态/表单精简、一次性令牌置顶与日程触发命令复制见 [ADR-0036](../adr/0036-local-trigger-interface.md)。详见 [ADR-0019](../adr/0019-settings-and-ui-simplification.md)；插件页布局、详情组织、独立入口与问题诊断收敛由 [ADR-0030](../adr/0030-plugins-and-extensions.md) 更新。
- 共享 UI 入口：`@workspace/ui/components/*` 中上游 shadcn/ui 组件保持官方 `new-york` 源码（仅 sidebar 为满足单文件 300 行门禁拆分为同目录模块并按官方源码同步，且骨架占位宽度固定为 `70%` 以满足 React 纯度门禁），不在组件内保留项目定制；项目自有纯展示原语 `code-block.tsx` 与 `trace.tsx` 位于同一入口，不依赖 Shiki，仅提供行号/复制/换行与状态化 Trace 展示语义；React Compiler 覆盖 renderer 源码与 `@workspace/ui/composites/*`、共享 hooks，非 shadcn 源码不保留手动 `memo`/`useMemo`/`useCallback`，组件/Hook 内不支持的 try/catch/finally 等异步边界经模块级 helper 隔离，构建与浏览器测试通过 `compilerLogger` 仅报告非 shadcn 源码的 `CompileError`，不记录 `CompileSkip` 跳过提示；`@workspace/ui/components/*` 上游源码不改，保持默认解构与上游手动优化，Vite 与 Vitest 的 Babel 排除规则均将其排除在编译范围外（同时兼容 POSIX 与 Windows 路径分隔符）。项目复合能力位于 `@workspace/ui/composites/*`：`select-control`（选项驱动 Select 封装）、`disclosure`（统一 Collapsible 折叠、`data-state`/`aria-expanded` 与 chevron）、`settings-breadcrumb`（详情页层级路径）、`sidebar`（折叠 offcanvas 的 inert 可访问性包装）、`tooltip-hint`（带独立 Provider 的图标/动作提示）与 `resizable`（透传类型）。模型选择器使用官方 `Command`（`cmdk`）实现分组过滤与键盘选择；设置页与配置表单中的折叠统一经 `Disclosure`/`Collapsible`，不再使用原生 `<details>`；列表行/服务行使用官方 `Item` 与 `Button` 组合。工作区需要用户处理的全局通知（Profile 读取失败、本机存储恢复、内置运行环境自检、退出前待处理输入、首页/资源布局错误与插件操作状态）、会话删除的 8 秒撤销/失败提示及用户主动操作的瞬时成功/失败反馈，统一经 `AppLayout` 挂载的单一 `AppToaster`（单一右上角 Sonner `<Toaster>`、`expand`、`visibleToasts={Number.MAX_SAFE_INTEGER}`、桌面与移动端顶部 56px offset 避开工作区工具栏、展开栈按已挂载 toast 高度测量并以视口上限限高滚动使全部 toast 不重叠且不裁切、`MutationObserver` 将 `data-visible=false`/`data-removed=true`/折叠非前景项设为 `inert`/`aria-hidden` 并把 toast 移出 tab 顺序、为自定义 `AppToast` 容器设置 `aria-live="off"` 避免重复播报、普通瞬时 toast 不阻断下方操作且持久操作按钮可命中）与 `app/app-toast.tsx`、`app/use-app-toasts.tsx`、`sonner` toast 展示，运行环境启动检测不显示检测/加载或成功 toast，静默结果不创建 toast，仅失败/准备中呈现持久错误/进度 toast（可重试失败仅提供“修复”）；共享 `AppToast` 按 `tone` 渲染与 Sonner 一致的前置语义图标（加载中旋转、失败错误图标），卡片对齐图标、文案与按钮，长文本保留换行并任意断词折行动态增高而不截断；操作按钮仅使用 shadcn `Button` 的 `secondary`/`ghost`（尺寸 `sm`，无链接下划线）；保留 `role="status"`/`role="alert"`、稳定 id、`duration: Infinity`、显式操作按钮与延迟删除 store 语义，瞬时成功/信息提示继续使用默认有限时长；字段校验、读取/加载失败、草稿冲突、只读/目录状态、审批安全上下文、阻塞原因与需要就地重试的目录/模型不可用说明保持 inline，同一错误不在 toast 与 inline 中重复展示；toast 与 inline 错误均需展示具体公开原因与动作上下文，通用 fallback 仅用于未分类内部错误，工作区加载兜底与会话打开失败 inline 必须展示具体错误文本与重试动作（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- `src/workbench/`：会话与对话、execution 面板、资源预览（表格预览使用 `@tanstack/react-virtual` 虚拟化滚动，保留合并单元格/冻结行列/键盘导航与可访问性）、Markdown、workspaces、sessions；新建或编辑任务/日程的网络白名单覆盖与绑定以及项目白名单修改时，界面只提交 main 校验并由 main 原生确认展示生效范围与差异，取消、漂移或受限模式不可用时不提交或提示 fail-closed；任务审批面板（`operation-approvals.tsx`）提供“继承项目白名单”（保存时发送 `clearNetworkAllowlist: true`）/“自定义白名单”编辑，项目设置提供项目网络白名单编辑，日程与事件触发器编辑器提供白名单选择/自定义（选项文案为“继承项目白名单”并提示“保存时快照当前项目白名单”，实际提交后持久化显式快照；事件触发器确认/运行文案与落盘一致）；日程创建/更新/重新确认后保存显式白名单快照，不随项目白名单后续放宽而扩大，界面不得把受限模式描述为可自由联网或暗示 MCP stdio/插件 hooks/Browser/Native 已受 shell 沙箱隔离；GitHub PR 面板初始加载展示骨架，已有视图在刷新或 PR 操作期间保持 `aria-busy` 并以 `role="status"` 播报忙碌状态。对话时间轴采用 OpenCode 式信息架构：中央单列限制在 `--conversation-width`（880px）且窄屏不横向溢出，Assistant 正文为主、用户输入为轻量气泡、过程摘要与工具详情逐级降噪，不再重复轮次标题/头像/作者装饰；顶部收敛为紧凑工具栏与按需通知/轮次导航 Popover，workflow/job/模型目录/compaction 告警就近展示，legacy 只读文案保留；右侧 ExecutionInspector/Review/Files/Terminal 继续承载高密度详情；composer 固定在底部，新会话与后续输入共享工具栏/附件/语音/排队/引导结构，模型与推理强度选择回工具条并复用 `useModelPicker`，仅在 `modelMode === 'real'` 的会话显示（只读或 Harness 下的 fake 会话不显示且不触发 `selectTaskModel`）；推理档位按当前模型解析结果动态显示 Pi 档位，“默认”为独立选项，目录刷新后失效档位会归一化为默认，自动化新建会话字段复用同一选项规则（见 [ADR-0041](../adr/0041-model-reasoning-capability-and-pi-levels.md)）。代码展示统一走 `code-block-view.tsx`：Markdown 继续保留 `react-markdown` + `remark-gfm` + `remark-math` 与 `safe-markdown.tsx` 安全管线（跳过原始 HTML、`urlTransform`、链接/图片/数学/表格行为不变），可见区域才懒高亮，流式文本不高亮、完成后按语言动态加载 Shiki（`code-highlighter.ts` 负责语言别名/大小边界，`shiki-runtime.ts` 动态入口承载 `createHighlighterCore`、`createCssVariablesTheme('twilight', '--shiki-')`、语法与请求缓存、失败清缓存，32KB 上限），未知语言/超长/加载失败完整保留纯源码并提供失败重试提示；复制仅取源码排除行号/diff 装饰并保留空行，换行按钮与行号保持可访问状态，Trace 仅用已有工具/计划/子代理/文件/错误/审批数据且默认折叠历史过程、展开时才读取工具明细；终端 ANSI 经 `ansi-text.tsx` 与 `ansi-parse.ts` 仅保留安全 SGR 颜色/粗体/暗色/斜体/下划线，剥离 OSC（含 OSC 8 超链接）、非 SGR CSI、其他 ESC（含 `ESC ( B`/`ESC # 8` 等 `0x20–0x2f` 中间字节序列与未终止序列）与 C0/DEL/C1 控制字符，保留换行与制表符；直接解析输入截断到 131072 字符且 SGR 参数最多处理 256 个，只渲染 React span 不注入 HTML/链接。主题变量位于 `apps/renderer/src/styles/base.css`（浅/深 `--shiki-*` 与 `--ansi-*`）。
- `src/automation/`：日程/Job/Workflow 面板与编辑器；`scheduled-page.tsx` 为 `/scheduled` 管理台（项目选择、活跃/已暂停/事件触发器/收件箱分区与新建入口），`scheduled-nav.tsx` 为带未读轮询角标的侧栏入口；编辑器提供快捷预设、未来 3 次预览、折叠高级选项与默认目标修正；`schedule-trigger.tsx` 为日程卡片“外部触发”复制命令区域（只读 `getAutomationApi` view，按 `running`/`boundPort` 生成命令，`Authorization: Bearer $TWILIGHT_TOKEN` 为占位符，未启用/未运行/读取失败时显示简短禁用态与反馈，见 [ADR-0036](../adr/0036-local-trigger-interface.md)）。见 [ADR-0031](../adr/0031-schedules-and-automation.md)。
- `src/plugins/`：插件管理面板、目录数据投影、目录/详情/添加/内置/问题诊断视图、workspace 状态 hooks 与插件客户端运行时；目录仅展示已安装、内置能力与需要处理的问题，不展示成功操作流水，插件详情不嵌入操作记录；问题诊断视图上方保留未解决问题与重试，并展示保留凭据摘要/清除操作与持久化的 Hook 诊断（合并次数、时间、截断的不可信失败输出），原始收据在默认折叠的“全部操作记录”诊断区按需展开；main 侧 receipts 继续用于幂等、恢复与重试，后续保留/压缩策略另行评审；Agent Plugins 记录展示兼容性与不支持项、interface 元数据与 MCP 连接状态，添加预览展示固定组件与运行边界，移除区提供显式 PLUGIN_DATA 清理勾选，不展示已移除的宿主入口或客户端入口。`plugin-manager.css` 提供中性的 `plugin-*` 布局样式并复用共享 `Button`/`Input`/`Switch`/`DropdownMenu`/`Disclosure`。内置能力详情的设置槽位仅在渲染器注册了设置 renderer 时展示，内置浏览器与 Skills 设置直接承载现有组件，外部 Agent Plugins 不挂载客户端设置槽位；`declarative-schema.ts` / `declarative-setting*.tsx` 按 schema 渲染简单对象设置表单，复杂/空 schema 回退 JSON，解析结果按 schema 对象缓存，并复用 revision 冲突与重新读取流程，保存成功、失败与非法 JSON 经 Sonner toast 反馈。插件操作失败反馈按语义分流：`inspect` 来源读取失败在添加/来源区域 inline 展示且不创建 toast，`list`/目录读取失败保持目录 inline 状态，其余写操作失败经 Sonner toast（`plugin-operation-error`）；插件 MCP secret/OAuth 写失败经 toast（`plugin-mcp-secret`/`plugin-mcp-oauth`）。
- `src/hooks/`、`src/styles/`：共享 hooks 与 token/全局样式；`base.css` 提供浅/深 `--shiki-*` 代码高亮与 `--ansi-*` 终端色变量，Renderer 不再依赖 `lowlight`/`hast-util-to-jsx-runtime`，Shiki 运行时与语法块按需分块加载，其独立分块在 bundle 报告中单列、设有 340 KiB 独立上限并受应用入口静态可达失败保护，不放宽应用总预算；决策与 ANSI 外部输出安全边界见 [ADR-0040](../adr/0040-shiki-on-demand-bundle-and-terminal-output-safety.md) 与 [测试策略与性能预算](../architecture/testing.md)。
- `test/browser/`：Vitest + Playwright Chromium 浏览器测试；`test/*.test.ts`：Node 单元测试。

### Renderer 状态与数据流

| 数据类型        | 归属                                                                                 | 刷新/生命周期                                                                |
| --------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| main 已提交状态 | TanStack Query 缓存（`app/query-client.ts` / `useLocalQuery`）                       | 仅由 `main` 提交后的 scope/notice 或显式失效驱动；禁止网络、焦点、重连启发式 |
| 纯 UI 临时状态  | feature 内 Zustand slice 或组件 state                                                | 组件卸载或 profile epoch 清理                                                |
| 复杂交互        | 显式 controller / reducer / state machine                                            | 例如 conversation history reader、拖拽/预览生命周期                          |
| 桌面桥访问      | `app/clients/{desktop-bridge,app,settings,sessions,resources,automation,plugins}.ts` | 组件不得直接引用 `window.harness`，只从自身领域客户端导入                    |

```mermaid
flowchart LR
  main[main committed state] -->|notice / snapshot| store[Zustand local view]
  store --> query[TanStack Query cache]
  query --> hooks[feature query hooks]
  hooks --> ui[React components]
  events[DOM events] --> controller[explicit controller]
  controller --> query
  controller --> ui
  ui --> client[typed desktop client]
  client -->|preload bridge| ipc[main IPC]
```

- query key 必须包含 domain + scopeId + generation（`localQueryKey`），避免跨 Profile/Runtime generation 串数据。
- 通知只提示刷新；读取后核对 sequence，期间变化则重新读取。
- 读取默认 `staleTime: Infinity`、`gcTime: 0`、无网络重试；取消只取消不再被观察的查询。
- 不把 Electron 事件或原始 `window.harness` 暴露到组件层。
- effect 仅绑定外部事件/DOM；禁止 effect 间互相读写状态的长链。当前已清零 `eslint-disable` 豁免；新增禁用注释会被 `pnpm check:comments` 拒绝。
- 复杂流程模板：对话历史 `conversation-history-controller.ts` + reader 模块；草稿/附件 `structured-drafts.ts`、`chat-attachment-state.ts` 作为状态模型，组件渲染事件结果；资源预览 `resource-preview.tsx` 容器 + `html-preview.tsx` / `spreadsheet-preview.tsx` 等展示子组件，通过预览窗口客户端访问能力。

### 状态规则与界面约束

- main 已提交状态只进 TanStack Query（key = domain + scopeId + generation），由 notice/显式失效刷新，禁止 focus/network/reconnect 启发式。
- 纯 UI 状态用 Zustand/组件 state；复杂流程用 controller/reducer（如 conversation history）。全局存储恢复状态由 `app/storage-recovery-state.ts` 持有，桥调用统一上报 `storage-recovery` 类别，仅在 `AppLayout` 的 `storage-recovery` 持久错误 toast 提供恢复按钮（见 [ADR-0004](../adr/0004-storage-journal-and-recovery.md)）；内置运行环境启动自检由挂载于 `AppLayout` 的 `RuntimeResourcesToast` 通过既有 `RuntimeResourcesBridge` 异步读取/订阅，只消费内置运行环境状态，与服务端/沙箱状态分离（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- 组件不直接访问 `window.harness`，统一经 `app/clients/` 按领域拆分的 typed desktop client（`desktop-bridge.ts` 为唯一桥访问核心）；`pnpm check:architecture` 以 AST 检查强制仅 `desktop-bridge.ts` 可访问 `window.harness`，且禁止 Renderer 运行时导入 `electron`/`node:*` 或跨 workspace 深层相对导入；`isTestHarness()` 仅读取 Harness preload 的 `testHarness.marker`。
- 输入框采用 OpenCode Desktop 式紧凑卡片：编辑器内边距为 `16/12/8/16`，底栏仅保留附件、模型/推理、规划/语音与发送/停止等图标或紧凑控件，不显示常驻说明、快捷键图例或重复的本机上下文标签，新会话与后续输入共享同一卡片结构；原生附件选择（回形针或 `/attach`）期间不显示占位但暴露 pending 状态并阻止发送，选择绑定发起时草稿身份，草稿被恢复、替换或清空后立即失效对应队列并解除 pending、丢弃晚到结果（账户切换清空全部队列与 pending），提交边界（`prepareSubmission` / `createNewTask`）同时拒绝 pending 提交而不只依赖按钮禁用；完成或取消后恢复，同步抛错也会清理队列并留下可重试的失败附件（点击重试可成功替换，取消重试保留原失败项）；点击表单空白才聚焦编辑器，Radix Popover/Dialog 等 Portal 内容内的点击不抢编辑器焦点；底栏在窄容器（卡片 ≤380px）压缩模型/推理等次要标签并保持模型标签与推理文本可读，更窄（卡片 ≤314px，如 320px 视口下约 280–288px 的卡片）换行为两行以保持操作可访问且不溢出不重叠；语音入口在空闲态提供键盘与 aria 可达的“语音设置”Dialog 入口，自动打开设置弹窗后关闭会恢复焦点到麦克风或编辑器，禁用态仅禁用语音输入与转写插入、语音设置入口仍可用，转写按草稿身份判断同一草稿（同一草稿继续编辑后仍自动插入，草稿替换/清空或会话切换则保留结果待显式插入），wake/转写失败会失效缓存状态使下次点击重新 `inspectSpeech` 或准备，取消捕获确认失败经 `ipcErrorMessage` 脱敏 toast 而不写入 inline 错误；加载骨架与真实卡片编辑器/底栏结构对齐且不渲染已移除的说明行或 caption 骨架；新会话没有模拟模式选择器：缺少可用模型（缺 API Key、目录未就绪/同步失败或无可用模型）时在新会话页展示连接引导面板（不渲染禁用输入框）并禁用创建；只要存在有 Key 且目录为 ready 并有可用模型的 provider，即使未选择默认模型也展示 composer 与搜索式模型 chip（模型选择器仅提供有 Key 且目录为 ready 的服务模型，目录未就绪/失败即使保留旧模型也按不可用处理，当前选择不在可用列表中时显示不可用并提示重新选择），未在输入框选择模型时创建会给出明确提示并阻止创建，选择后经 `setDefaultModel` 保存并正常创建；模型服务设置页只负责服务连接/编辑/删除/目录状态（不包含默认模型行），点击服务行打开模态连接/编辑 Dialog（标题区分“连接 …”/“编辑 …”，取消/Escape 清理草稿，官方服务主路径为 API Key 且无高级选项/手动模型入口/明文提示，自定义兼容接口直接展示接口名称/Base URL/API Key/API 协议并在 Base URL 与 API Key 都就绪后自动获取完整模型 ID 列表（无筛选框），已保存手动模型在“手动模型与覆盖”列出并可切换主 Dialog 到编辑视图（默认压缩策略不显示数值字段，自定义字段直接分组展示且无折叠），无可用模型时阻止保存并引导手动添加，Provider ID 自动生成且不显示编辑框）；自动化日程与触发器的新建会话目标仅把 `models.selection` 作为可选预填，选不到模型时显示明确提示并保持保存禁用；侧栏顶部在有项目时提供新会话，无项目时主命令为“打开文件夹”，并保留命令面板式搜索（按全部/会话/项目筛选标题与正文结果）、插件快捷入口与更多菜单，不再重复空项目列表；项目行在精细指针下只在悬停或键盘聚焦时显示项目内新建、按项目排序与“项目设置”入口，触屏保持可见，项目设置 Dialog 仅复用项目权限（文件访问）、目录授权与删除流程（成功删除后关闭对话框并经 toast 提示，失败保留对话框与项目状态并经 toast 提示，移动端打开时关闭侧栏抽屉），排序持久化见 [ADR-0005](../adr/0005-project-session-lifecycle.md)；旧 fake 任务在正式入口只读（禁用编辑/提交/Goal/日程/Fork/Job 取消），Harness 标记下保持测试可交互，且 Harness 中新会话/分支任务创建统一经窄 `testHarness.createFakeTask` 通道完成；旧草稿加载清理 mode。应用壳在本地快照与偏好就绪后输出 `data-app-ready="true"` 作为稳定可交互标记。项目入口以本地文件夹为准：无项目首页精简为品牌图标、标题“打开一个文件夹”与主按钮“选择文件夹…”（打开中禁用并显示“正在打开…”与旋转指示，打开失败经全局错误 toast 提示而不重复页面内联文案），无项目顶栏仅保留侧栏开关、标题“Twilight Harness”与刷新，无项目侧栏主命令为“打开文件夹”并保留搜索、插件、更多菜单与底部“本机设置”；首页、侧栏主命令与头部更多菜单共用“打开项目文件夹”流程，路径与授权仍由 main 产生并确认，见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。网页检索设置默认走 OpenCode keyless 免费搜索，填写自备搜索 API 后默认使用自备，自备不可用时自动降级免费搜索；设置页直接以默认选中当前配置的分组“搜索服务” Select 为入口，切换服务后在下方按类型展开字段（无会话开关、无 API Key 引用字段、无空高级选项）；支持 OpenAI/Anthropic 官方 hosted search、第三方搜索 API 和自定义 HTTP 服务，API Key 明文保存在 `web-search.json`，见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)。会话删除在侧边栏菜单确认后立即隐藏并提供 8 秒撤销，超时才由 main 执行物理删除与失败回滚，见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)。

测试入口：`pnpm --filter @workspace/renderer test:unit`、`pnpm --filter @workspace/renderer test:browser`、`pnpm --filter @workspace/renderer test:coverage`、`pnpm test:workbench`；对话流、代码块与 ANSI 相关用例见 `code-block.test.tsx`、`conversation-timeline.test.tsx`、`composer-layout.test.tsx`。

文档：[ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)。
