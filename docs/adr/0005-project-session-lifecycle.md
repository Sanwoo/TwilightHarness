# ADR-0005: 项目与会话生命周期

- 状态：已接受
- 日期：2026-12-21（2026-12-22、2026-12-27 修订）
- 合并来源：ADR-0015、ADR-0016、ADR-0018、ADR-0035
- 影响范围：`packages/shared/src/shell/local.ts`、`packages/shared/src/sessions/session-api.ts`、`packages/shared` 会话 DTO、`apps/desktop/src/shell/`、`apps/desktop/src/storage/project-state.ts`、`apps/desktop/src/storage/local-files.ts`、`apps/desktop/src/storage/ui-preferences.ts`、`apps/desktop/src/kernel/policy/*`、`apps/desktop/src/kernel/contracts/profile.ts`、`apps/desktop/src/app/project-removal.ts`、`apps/desktop/src/app/ipc/local-ipc.ts`、`apps/desktop/src/app/privileged-actions/execution.ts`、`apps/desktop/src/app/profile-confirmation.ts`、`apps/desktop/src/sessions/session-delete.ts`、`session-journal*.ts`、`task-checkpoint-api.ts`、`conversation-store*.ts`、`apps/desktop/src/automation/jobs/job-history.ts`、`apps/desktop/src/automation/schedules/schedule-service.ts`、`apps/desktop/src/execution/ptc/*`、`apps/desktop/src/platform/process/process-tools.ts`、`apps/desktop/src/sessions/session-manager.ts`、`apps/desktop/src/sessions/session-directory.ts`、Renderer 工作台/侧边栏/项目设置对话框/会话菜单/退出准备、测试与文档

## 背景

项目与会话的生命周期此前存在若干相互关联的缺口：

- 项目先输入名称创建空项目，再到“本机设置 → 本地资源与设置”单独选择授权目录。项目本身没有文件夹，工作目录只能回退到第一条目录授权；对以代码/文件为中心的桌面工作台来说，用户期望打开项目时直接选择本地文件夹，项目名称由文件夹派生，后续文件与会话自然归属该项目。
- 侧栏把排序入口放到每个项目行上，用户期望在项目 A 选择“最近更新”或“手动排序”只影响项目 A。原有 `SessionCatalog` 和 `SessionDirectory` 只有单个全局 `sort`，`manageSession` 的 `sort` 不带项目，`move` 还会把全局排序改成 `manual`；继续复用该字段会导致在一个项目切换排序时所有项目一起变化，形成错误承诺。
- 会话此前只有可恢复的归档状态，没有永久删除入口。OpenCode Desktop 通过“确认后立即本地隐藏、8 秒撤销 Toast、超时再发送物理删除”的方式兼顾误删防护和真正清理；其后端依赖 SQLite 事件投影与外键级联。Twilight 的会话由追加式 Journal、独立任务检查点、不可变 artifacts、偏好与自动化记录组成，必须自行实现等价的生命周期与崩溃恢复。
- 项目此前只能创建、打开或撤销目录授权，没有删除整个项目及其本地数据的生命周期。项目数据分散在 `projects.json`、会话目录/身份记录、追加式 Session Journal、任务检查点、Job/Workflow 历史、`schedules.json`、`schedule-history.json`、UiPreferences 和 `artifacts/<projectId>/` 中；会话删除已有墓碑与幂等补完机制（见本 ADR 的“会话永久删除与延迟撤销”），但项目删除需要协调更多存储与自动化活动，并且不能误删磁盘上的项目文件夹或其他项目的数据。Renderer 侧边栏项目设置对话框已有项目永久删除入口（`apps/renderer/test/browser/settings-project-delete.test.tsx` 覆盖删除入口请求、busy/禁用、取消/错误反馈、成功关闭对话框与 Sonner 提示、刷新列表与工作台回退；原生确认由 main `ProfileConfirmation` 负责，Renderer 不弹本地确认，测试以 mock `removeProject` 抛错模拟主进程取消/失败），本 ADR 约束其 main/后端契约。

项目删除必须同时满足：只有 main 原生确认后才能删除；确认必须展示当前精确计数；活动任务、排队输入、Job、Workflow、日程启动/投递、PTC 或进程存在时在破坏性操作前拒绝；确认期间项目、会话或日程变化时漂移拒绝；中途失败后保留可重试的项目行；清理顺序避免留下指向已删除项目的孤儿数据，包括 Session Journal 中没有 `projectId` 元数据的 actor/intent/fork:seed 条目和残留 UiPreferences。

## 决策

### 以本地文件夹作为项目入口

- **文件夹即项目入口。** 移除产品界面的“仅输入名称创建空项目”入口和对应桥方法；无项目首页的主按钮“选择文件夹…”、侧边栏无项目主命令“打开文件夹”与头部更多菜单都调用同一个 `openProjectFolder` 流程（无项目侧栏不再渲染重复空项目列表）；设置页已不再承载项目创建/关联入口，项目权限（仅文件访问）与目录管理由侧边栏项目设置 Dialog 承载（见 [ADR-0042](0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。取消文件夹选择器或原生确认窗口时返回 `cancelled` 结果，不改变快照、不显示错误条。
- **路径只由主进程产生。** `openProjectFolder` 的输入只有 scope、generation、expectedRevision；主进程通过 `dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory', 'promptToCreate', 'dontAddToRecent'] })` 选择目录，经 `resolveDirectoryGrant` 规范化并校验非根目录、非用户主目录、非符号链接与 `device / inode` 身份。Renderer 仍不能传入路径。
- **原生确认后才能提交。** 新建项目使用独立的 `projectFolderGrantConfirmation` 原生确认，展示派生名称、文件夹名与文件访问效果（创建项目并启用文件访问、编辑或创建仍按任务授权、可在项目设置撤销授权），不暴露完整路径、内部进程或架构术语。确认前和确认后都检查 revision 与目标身份；确认期间状态漂移时拒绝且不留下半写入项目。
- **一次原子提交创建项目与根授权。** 成功时在同一 `ProjectsState` 提交中创建项目、第一条普通目录授权与 `fileAccess: true`；权限仅保留 `fileAccess`（`modelSend`/`browserAccess` 已移除；开发阶段不保留旧数据兼容，旧字段由精确 schema 拒绝，见 [ADR-0042](0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。项目名使用规范文件夹的 `basename`，先校验 `LocalName` 限制（非空、≤160 字符、无控制字符/路径分隔符）。首条有效普通目录授权继续作为工作目录来源，不新增持久化字段。
- **同一文件夹复用已有项目。** 通过快照中只读展示的项目文件夹规范路径匹配已有项目：匹配时返回 `existing` 与已有项目 ID，不创建重复项目或重复授权；文件访问已启用时不重复确认，也不因重复打开而静默重新开启已关闭的 `fileAccess`。若文件访问关闭，在同一 `openProjectFolder` 流程内经原生 `directory-grant` 确认（展示文件夹名与将恢复可读的已有授权目录/文件，仅显示名称）后，校验项目权限与 revision 未漂移并用现有 `resources.permissions` 原子重新启用；取消返回 `cancelled` 且不改权限，确认期间状态变化拒绝且不留下半写入，不再返回转去项目设置重新启用的提示。
- **路径只做只读展示。** `LocalProject.folder` 暴露 `{ grantId, name, path }`（无有效普通授权时为 `null`），用于侧边栏提示、项目设置对话框展示与重复项目匹配；该路径从不作为请求输入或授权依据。
- **保留额外目录授权。** 项目根文件夹之外的“添加授权目录”继续使用现有 `chooseDirectory` 流程；新项目创建后项目文件夹为第一条授权，额外授权只追加，不替换项目根。
- **不做旧数据迁移。** 开发阶段不保留仅名称项目的关联流程；无文件夹的旧测试数据可直接清理，旧记录仍能按快照 `folder: null` 读取而不崩溃。

### 按项目保存会话排序

- `SessionCatalog` 包含必填字段 `projectSorts: Record<projectId, 'recent' | 'manual'>`；缺少该字段的旧目录会被精确 `SessionCatalogSchema` 拒绝，不再继承全局 `sort` 或兼容读取。
- `SessionDirectory` 返回同一必填 `projectSorts`。共享辅助函数 `sessionSortFor` 读取项目排序，项目无覆盖时继承目录默认 `sort`；`sortSessionsByProject` 按项目分组、分别排序后保持首次出现的项目顺序。目录投影只返回当前 Profile 仍存在的项目覆盖，写入排序或移动时也会清理已失效项目键。
- `manageSession` 的 `sort` 动作新增必填 `projectId`，只写该项目排序并校验项目可访问；`move` 完成手动调整后只把所属项目切换为 `manual`，保留全局 `sort` 作为无项目覆盖时的默认值。
- 共享 DTO 将 `projectSorts` 定为必填映射并新增 `SessionSort` 类型；真实目录与测试夹具均返回 `projectSorts` 映射，初始为 `{}`。

### 会话永久删除与延迟撤销

- **主进程拥有物理删除。** `SessionAction` 新增 `delete`，由 `manageSession` 进入串行主进程队列；Renderer 的确认 UI 仅发起请求，不直接操作本地数据。删除前校验 Profile scope、目录 revision、项目归属和静止条件：无启用日程、无活动 Job、无排队/执行中的轮次、任务为 `completed`/`cancelled` 且无未知工具副作用、子代理已结束。活动会话要求用户先停止处理，不自动中断或取消。
- **两阶段持久删除。** 先在会话目录写入 `deleting: true` 墓碑并从列表隐藏，同时在同一提交中持久化本次待清理的 artifact 候选（含嵌套 JSON blob 引用，且遇到已删日志时仍可幂等补完）；再关闭关联存储句柄（会话/任务/Job/Workflow）、移除 Journal 会话树与辅助日志（草稿/输入/intent/job/workflow）、任务检查点、日程绑定、阅读位置和资源布局偏好，最后按引用可达性删除不再被任何剩余会话或项目文件引用的候选 artifacts，并移除目录条目。启动/恢复激活 Profile 时 `reconcileSessionDeletions` 补完任何遗留墓碑，所有清理步骤幂等；墓碑提交后若清理失败可再次执行删除请求或重启恢复。
- **Fork 与子代理边界。** 同一会话树内的子代理会话日志随根会话一起删除；独立 Fork 会话拥有自己的 seed 与历史，视为独立会话保留，不因来源会话删除而消失。辅助日志归属匹配会排除其他独立会话目录，避免 Fork 继承的输入索引被误加入删除树。
- **Blob 清理保留共享引用。** 先扫描目标会话值及嵌套 JSON blob 中的 `BlobRef`，删除后扫描剩余 Journal 值与项目持久化 artifact id，仅删除目标独占的 artifact；共享 artifact 与项目文件 Blob 保留。路径以项目命名空间和 opaque id 校验，不删除目录外文件。
- **OpenCode-like 删除交互。** 会话管理菜单增加“删除会话”危险操作和确认框。确认后 Renderer 立即隐藏行并切换当前选中会话到相邻存活会话，显示 8 秒“撤销”Toast，期间不发送 IPC；撤销恢复列表且不产生副作用；超时后发送 `delete`。待删除项绑定确认时的 Profile scope，Profile 切换/清理会取消定时器并丢弃旧 scope 项；多个删除串行发送并采用上一次目录返回或刷新后的最新 revision。成功刷新工作台；失败或被拒绝时恢复被隐藏行、刷新主进程实际状态并显示错误，刷新失败不误报为删除失败。退出准备阶段会立即发送全部仍待处理（含 IPC 进行中）的删除并等待完成，避免退出时静默丢失确认。
- **不做旧备份追踪删除。** 本次只清理当前 Profile 的活跃数据；旧备份目录/历史测试数据可由开发环境直接清除，不逐个改写已存在备份。

### 项目永久删除生命周期

#### 确认、计数与 ProfileConfirmation

- `kernel/policy/shared.ts` 的 `TrustedConfirmationKind` 新增 `project-removal`；`kernel/policy/files.ts` 的 `projectRemovalConfirmation` 输入项目标识/名称、可选文件夹展示路径（明确不会删除）和精确 `sessionCount`、`scheduleTaskCount`、`eventTriggerCount`，展示转义后的“将删除 X 个会话、Y 个定时日程、Z 个事件触发器。”文案、不可逆影响清单（会话、子代理、任务/排队、Job/Workflow、日程/事件触发器、运行历史、artifacts、内部文件引用、偏好与目录授权引用）以及项目目录磁盘文件不受影响的警示。计数为 inspect 当前值，不作为逐条会话/日程 diff 展示。
- Shared 本地契约已有 `local:removeProject`（`ProjectCommitInput` → `LocalSnapshot`）。本机触发接口（原本地自动化 API）已按 [ADR-0036](0036-local-trigger-interface.md) 绑定只读 `getAutomationApi`（`controller.use`）与 guarded `saveAutomationApi`（`saveAutomationApiGuarded`）；项目删除入口确保 `removeProject` 唯一走 guarded `removeProjectGuarded(controller, input)`，无无确认旁路；Renderer 仅发起请求，不能代替原生确认。
- `removeProjectGuarded` 使用 `resources.confirmation`（`ProfileConfirmation` 通道，绑定 live main window 的 `profileConfirmation`）进行原生确认：通道未绑定、窗口不可用/销毁、Profile 挂起、scope 失效或 prompt 出错时 fail-closed（不可用直接拒绝并提示“主窗口原生确认不可用”），取消/Profile suspend 会立即 abort 在途确认；重复/伪造经 Renderer 的确认不能批准。实现保留 3 参数 legacy trusted 注入（`(controller, trusted, input)`）仅测试兼容，生产 IPC 走 2 参数 `removeProjectGuarded(controller, input)` 的 `ProfileConfirmation` 路径。
- `removeProjectGuarded` 的 `inspect` 校验 scope、项目存在、`expectedRevision === resources.revision()` 与完整静止预检，再返回确认请求和 canonical binding `{ revision, project snapshot, sessionCount, scheduleTaskCount, eventTriggerCount, scheduleDigest }`；`scheduleDigest` 对项目日程/事件触发器内容（record/target/policy/status/group/completedRuns/pendingLaunch 等）做 SHA-256，确保同计数的日程内容编辑或替换漂移拒绝。`sessionCount` 仅绑定 catalog+identity 去重后的会话数，同计数的会话替换/编辑不改变该计数，由 commit 重走完整静止预检与后续清理保护（确认不展示逐条会话 diff）；`scheduleDigest` 与 counts 变化返回“项目、会话或日程已变化，请刷新后重新确认”。`commit` 在串行队列内重走 `removeProjectData` 的 scope/revision/预检并执行清理。确认取消/不可用拒绝且不清理。

#### 静止预检与拒绝条件

`assertProjectRemovable` 在任何破坏性步骤前拒绝：

- 项目仍有非终态后台 Job；
- 项目任务不是 `completed`/`cancelled`、`hasUnknownPiEffects` 需要核验，或存在非终态子 Agent 任务；
- Session Journal outgoing 中仍有属于该项目的排队命令，或存在 `pending` 的 orphan 会话身份；
- Session（非墓碑含 orphan）仍有排队/执行中的 turn、活动 Job、活动/未知任务、未就绪 Worktree（忽略会话目标 active 日程，因为项目清理先移除全部项目日程）；
- 日程或 MCP 事件触发器仍有 `pendingLaunch`，或 schedule/event 投递在途；Schedule 服务缺失时 fallback 仍检查持久 `pendingLaunch`，投递在途需活动 runtime/service 才能判定；
- 项目 Journal 存在跨项目/宿主会话残留（会阻止安全完整清理，避免落入其他项目或 host catalog）；
- 项目已有活动 Workflow summary（按 catalog/identity 会话查询 `workflowHistory.summary(projectId, sessionId).active`）；
- `ptc.isActive(projectId)` 或 `processes.isActive(projectId)` 为真。

已归档、终态/静止会话、普通 active/inactive 日程（无 pendingLaunch/投递在途）与 tombstone 允许继续清理。预检失败不弹确认、不修改任何数据；确认后 commit 再次预检会发现期间新出现的活动 Job/PTC/process 等并拒绝且不清理。

#### 清理顺序、Journal 归属与幂等边界

`removeProjectData` 依次执行：

1. 取消项目级外部活动：`operationApprovals.cancel(undefined, 'cancelled', projectId)`、`processes.cancel(projectId)`、`ptc.invalidate({ projectId })`、`workspace.cancelSearches(projectId)`（预检已保证项目静止，这一步主要收口无持久副作用的内存状态）。
2. 移除项目全部日程、事件触发器与 schedule history：优先 `schedules.removeProject(projectId)`（拒绝 pendingLaunch/投递在途，按项目过滤后分别以一次 `schedules.json` commit 与一次 `schedule-history.json` commit 删除，两个独立 DurableStore 无跨 store 事务）；服务缺失时 fallback 以同样的按项目过滤分别提交 `scheduleStore` 与 `scheduleHistoryStore`。
3. 删除项目全部会话：`deleteProjectSessions` 循环完成 catalog 中该项目会话（含 tombstone），再幂等清理没有 catalog 条目的 orphan identity；复用 `finishSessionDelete` 清理任务检查点、Job/Workflow 会话句柄与 Journal 条目、日程绑定、阅读位置/资源布局偏好、未被剩余数据引用的 artifacts，并移除 catalog 条目及 `projectSorts[projectId]`。
4. 清理项目相关残留 UiPreferences：按 `projectId` 扫描 `reading`/`resources` 中仍属于该项目的行（包括会话已不存在/未出现在 catalog/identity 的残留），对每个 conversation 调用 `removeSessionPreferences` 移除，确保偏好不引用已删项目。
5. 清理项目任务检查点后执行完整 Journal 归属清理：按 session header `projectId`、journal 文件 project 目录、entry metadata 结构化 `projectId/task.projectId/input.projectId/job.source.projectId/source.projectId`、value 结构化归属、`draft:<projectId>:` key 与 intent `command.task_id` 关联识别项目拥有的 Journal session；对每个拥有 session 关闭 Job/Workflow/Conversation 句柄并调用 `journal.removeSessions` 删除整段日志，从而一并清除无 metadata projectId 的 `actor:`、`intent:`、`fork:seed`、`task:`、`job:`、`workflow:`、`input:`、`draft:` 等条目。清理循环直至无项目拥有 session；若其他项目或 `_host` 会话仍含该项目归属（如跨项目残留），抛出可重试错误并保留项目行，不删除 host catalog/其他项目数据。
6. `resources.removeProjectArtifacts(projectId)` 删除项目已知 files blob 并安全删除 `artifacts/<projectId>/`（校验 LocalId 形状、目录 containment、父目录非 symlink、目标非 symlink 后递归删除；同时清掉 orphan/partial 文件）。
7. 在最终移除 `projects.json` 行前再次执行完整 Journal 归属校验（任何 session header/project 目录/value/metadata 仍归属被删项目即失败）；确认无残留后 `resources.removeProject(input)` 移除项目行并递增该 store 的 revision 一次，返回最新 snapshot。

项目删除从不触碰磁盘上的项目文件夹，不删除其他项目的 artifacts/会话/日程/偏好，也不删除 profile-wide 图片对象（见下）。`projects.json` 项目行是最后提交，因此任一中间步骤失败都会保留项目，允许重新确认/重试；`deleteProjectSessions` 的 tombstone/orphan 清理、残留 preferences、Journal session 清理、`removeProjectArtifacts` 与 schedule 过滤均为幂等操作，重试从剩余状态继续（包括已清 schedule、已写 tombstone/部分会话删除、已删 artifacts 后的重试）。若最终移除项目行失败，项目仍在且可直接重试；若行已移除但响应丢失，再次请求会得到“项目不存在或已删除”。实现不尝试回滚已完成的清理步骤，文档与错误提示按 partial failure 语义处理。

#### 备份与图片附件边界

- 项目删除后，`schedule-history.json` 中该项目的历史、`schedules.json` 任务/触发器、Journal 中 Job/Workflow/任务/actor/conversation/draft/input/session 条目与项目 artifacts 均已移除；备份收集的 ownership 校验（history.projectId 属于当前项目集合、task/actor/chat/conversation/image 归属当前项目）不会因已删除项目失败（不会留下 actor ownership mismatch）。剩余项目、日程、历史与偏好可通过重新打开 Profile（close/reopen reload）加载；未进行 Electron 进程级重启冒烟宣称。
- 图片附件是 profile-wide 内容寻址存储（`attachments/v1/objects/<hash>` 与 `sources/`），对象可被多个项目引用且不按项目归属。项目删除不扫描/回收未被引用的图片对象与来源收据；它们不再被剩余项目/会话引用，也不会进入后续备份（备份仅收集仍被引用图片），但在磁盘上保留到未来独立的 profile 级垃圾回收能力。项目确认与文档不承诺删除这部分 profile-wide 去重数据；该残余是本决策明确的边界与风险，而不是遗漏的 session artifact。

## 替代方案与边界

- **保留名称创建后跳转设置页选目录**：两步入口分散，仍会创建没有工作目录的项目，拒绝。
- **Renderer 选择或提交路径、主进程直接信任**：突破现有路径授权边界，拒绝。
- **同一文件夹创建多个项目**：产生同名重复项目和重复授权，拒绝。
- **为项目新增持久化根路径字段**：与首条普通目录授权语义重复且需要格式迁移，在本阶段不采用；现有目录授权已保存根路径与身份。
- **继续只有一个全局 `sort`**：实现最小，但一个项目的手动排序会改掉所有项目，和入口位置不一致，放弃。
- **只在 renderer 保存本地偏好**：无需改主进程，但不同 Profile/窗口无法一致恢复，刷新后也会与服务端顺序冲突，放弃。
- **要求旧目录启动时批量回写**：会额外触发存储写入和并发复杂度；原可选字段 + 运行时回退方案已移除，当前要求 `projectSorts` 必填并拒绝缺失该字段的旧目录，新建目录初始为 `{}`。
- **只保留归档或软删除回收站**：不能释放 Journal/Blob 空间，且与 OpenCode 删除语义不同，拒绝。
- **删除时自动中断任务、取消 Job 和日程**：可能造成用户未预期的外部副作用，当前要求先停止处理，拒绝。
- **按项目目录整体删除 artifacts**：会误删其他会话和项目文件共享对象，拒绝。
- **直接删除文件后再移除目录条目且无墓碑**：崩溃会造成目录引用缺失或孤儿日志，拒绝。
- **Renderer 直接调用无确认删除或只隐藏项目行**：不能保证物理清理与原生真人确认；拒绝。
- **删除项目时自动停止任务/Job/日程/进程**：可能造成未预期的外部副作用或丢历史，要求用户先停止；拒绝。
- **先移除 `projects.json` 行再后台清理**：会使残留数据失去归属、无法重试/对账，且备份 ownership 立即失败；拒绝。
- **删除整个 artifacts 根或按路径删除项目文件夹**：会误删其他项目/用户磁盘文件；仅按项目 ID 安全删除私有 artifacts 子目录；拒绝。
- **为图片对象引入按项目引用计数/立即 GC**：需要跨全部会话/草稿/历史扫描和共享引用判定，超出本次项目删除范围；保持 profile-wide 内容寻址并在文档记录残余。
- **使用 main-window raw trusted 或仅 count binding**：raw trusted 不响应 Profile suspend/cancel 生命周期，counts-only binding 无法拒绝同计数日程内容替换；改用 ProfileConfirmation 与 scheduleDigest（保持 counts 展示与 commit 重检）。

## 后果

- 正向：
  - 首次打开、侧边栏新增一致，项目天然绑定本地文件夹；权限仍经主进程原生确认并可审计。
  - 侧栏项目级排序语义真实；新建目录初始 `projectSorts: {}`，缺少该字段的旧目录由精确 schema 拒绝。
  - 用户可以永久清理静止会话及其独占数据，误删有 8 秒窗口，活动任务与外部副作用受保护，崩溃后可恢复完成。
  - 项目可通过 main 原生确认永久清理全部项目-owned 本地数据（含 counts 展示、ProfileConfirmation fail-closed/suspend abort、Journal actor/intent/fork 清理与残留 preferences 清理）；活动工作、确认漂移与错误 revision 在破坏前被拒绝；清理顺序支持失败后重试，不会留下指向已删除项目的 schedule history/任务/会话/artifacts/Journal 归属，备份收集不因 ownership 失败。
- 成本：
  - `LocalProject` 快照增加只读 `folder` 字段，相关 fixture/浏览器测试同步更新；Electron 工作台测试需要 mock 系统文件夹选择器与确认窗口；目录确认文案以“打开并授权文件夹”和“重新启用文件访问”等用户操作语义表达。
  - 会话 catalog 新增可选持久字段，仍受 `SessionCatalogSchema` 校验；`sort` 动作的调用方必须提供 `projectId`。
  - 会话删除需协调多个持久存储与 Renderer 乐观状态；Journal 需要受控的会话树删除 API，任务检查点/Job/Workflow 历史需要关闭并摘除已删除会话句柄；新增 `removeSessionPreferences`、schedules `removeSession`、job/workflow history 清理与 artifact 删除能力，并持久化待清理 artifact 候选。
  - 清理跨 projects/schedules/history/journal/preferences/artifacts 多个 store，无跨 store 事务与自动回滚，部分失败会保留已完成清理；需要依赖幂等重试与项目行最后删除。图片对象/来源收据为 profile-wide 设计，未引用数据会残留在磁盘上直到未来 profile 级清理。Job registry 中已终态的内存记录不做专项摘除（持久 Job 历史随 Journal 清理）。同计数会话身份替换只由 commit 预检/清理处理，确认文案仅展示 counts 与项目名，不展示逐条会话列表。
- 不变量与代码锚点：
  - `openProjectFolder` 不接收路径；`project-folder.test.ts`、`local-files.test.ts`、`policy-confirmations.test.ts` 覆盖取消、原子创建、重复复用、重新启用、取消不改权限与确认期间漂移；`interaction-ownership.test.tsx`、`workbench-electron.ts` 覆盖界面入口与工作台流程。
  - 置顶会话仍排在项目内最前；默认 `recent` 按 `updatedAt` 降序；`manual` 按 `order` 升序并以 id 稳定排序；项目无覆盖时继承目录默认 `sort`。
  - `session-delete.test.ts` 覆盖级联清理、嵌套共享 artifact 保留、独立 Fork 保留、workflow 句柄关闭、活动任务拒绝与墓碑恢复；`session-delete.test.tsx` 覆盖隐藏、撤销、延迟发送、失败恢复、跨 scope 丢弃、多删除串行 revision 与退出等待在途删除；`session-manager.ts` 保持 `manageSession` 版本检查，`session-journal-delete.ts` 拒绝仍有写入句柄的日志。
  - `project-removal.ts` 预检/Journal 归属/清理顺序/最终校验、`privileged-actions/execution.ts` ProfileConfirmation/counts/scheduleDigest/binding/漂移、`local-ipc.ts` 唯一 `removeProject` 绑定、`kernel/policy/files.ts` 文案、`session-delete.ts` tombstone/孤儿幂等、`storage/project-state.ts` artifacts 路径 containment 与项目行移除、`ui-preferences.ts` 按会话/项目偏好移除、`schedule-service.ts` `projectActivity`/`removeProject`；`apps/desktop/test/project-removal.test.ts`、`policy-confirmations.test.ts`、`session-delete.test.ts`、`profile-confirmation.test.ts` 覆盖，Renderer 删除入口/请求与反馈由 `apps/renderer/test/browser/settings-project-delete.test.tsx` 覆盖（原生确认在 main `ProfileConfirmation`，Renderer 不弹本地确认，测试以 mock `removeProject` 抛错模拟主进程取消/失败）。
  - 会话管理/分支/删除与项目删除的已知权限、校验、冲突和确认漂移错误以明确中文 `LocalOperationError` 经任务/会话/本地 IPC 边界透传；Renderer 以 toast 或上下文 inline 显示具体原因并保留输入/对话框，通用 fallback 只覆盖未分类内部错误。

## 验证

- 项目入口：
  - `pnpm --filter @workspace/desktop test`（`project-folder.test.ts`、`local-files.test.ts`、`profile-storage.test.ts`）、`pnpm --filter @workspace/renderer test`、`pnpm test:workbench`、`pnpm lint`、`pnpm typecheck`、`pnpm build` 及相关质量门禁。
- 按项目排序：
  - `packages/shared/test/session-sort.test.ts`：单项目与按项目排序、无项目覆盖时继承目录默认。
  - `apps/desktop/test/session-sort.test.ts`：无覆盖时继承默认且缺失 `projectSorts` 被拒绝、项目 A 覆盖不影响 B、失效映射过滤与写入清理、手动移动只切所属项目、非法项目拒绝。
  - `apps/renderer/test/browser/workspace-sidebar.test.tsx`：项目行排序入口提交带 `projectId` 的 `sort` 动作，切换项目 A 排序后项目 B 仍保持自己的模式。
  - 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 与相关质量门禁。
- 会话删除：
  - `pnpm --filter @workspace/desktop test`、`pnpm --filter @workspace/renderer test`、`pnpm test:storage`、`pnpm test:workbench`、`pnpm check:architecture`、`pnpm check:patch-coverage`、`pnpm lint`、`pnpm typecheck`、`pnpm build`。
- 项目删除：
  - Desktop：`apps/desktop/test/project-removal.test.ts`（完整清理与隔离、磁盘项目文件夹保留、artifacts/项目行、tombstone/orphan/stale Journal session 与 orphan actor/intent/fork:seed 归属清理、残留 UiPreferences 清理、活动任务/排队/Job/Workflow/pendingLaunch/event trigger pending/投递/PTC/进程拒绝无副作用、Schedule service 缺失 fallback、ProfileConfirmation 不可用 fail-closed/取消/挂起 abort、commit 重检活动 Job/PTC/进程、counts 确认、scheduleDigest 同计数内容漂移、取消/不可用/漂移/revision mismatch、backup ownership/reload、中间失败重试幂等、artifacts id/symlink 拒绝、IPC removeProject 注册）、`policy-confirmations.test.ts`、`session-delete.test.ts`、`profile-storage.test.ts`、`project-folder.test.ts`、`profile-confirmation.test.ts`、`schedule-*.test.ts`。
  - Renderer：`apps/renderer/test/browser/settings-project-delete.test.tsx` 通过侧边栏项目设置对话框覆盖删除入口请求、busy/禁用、取消/错误反馈（以 mock `removeProject` 抛错模拟主进程取消/失败）、成功关闭对话框与 Sonner 提示、刷新列表与工作台回退（`workbench/project-settings*.{ts,tsx}`）；原生确认由 main `ProfileConfirmation` 负责，Renderer 不弹本地确认，settings 页面不新增后端权限逻辑。
  - 门禁：`pnpm --filter @workspace/desktop check-types`、`lint`、`test`、`build`、`pnpm check:architecture`、`node scripts/check-docs.mjs`、`git diff --check`；`pnpm test:storage` 可选。
  - 文档：[automation](../modules/automation-extensions.md)、[permission-matrix](../architecture/authorization.md)、[task-execution](../architecture/lifecycle.md)、[storage-recovery](../architecture/storage.md)、[storage-layout](../architecture/storage.md)、[testing](../architecture/testing.md)、[development](../runbooks/development.md)。
