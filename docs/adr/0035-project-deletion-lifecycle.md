# ADR-0035: 项目永久删除生命周期

- 状态：已接受
- 日期：2026-12-27
- 影响范围：`apps/desktop/src/app/project-removal.ts`、`apps/desktop/src/app/privileged-actions/execution.ts`、`apps/desktop/src/app/ipc/local-ipc.ts`、`apps/desktop/src/app/profile-confirmation.ts`、`apps/desktop/src/kernel/policy/*`、`apps/desktop/src/kernel/contracts/profile.ts`、`apps/desktop/src/storage/project-state.ts`、`apps/desktop/src/storage/ui-preferences.ts`、`apps/desktop/src/sessions/session-delete.ts`、`apps/desktop/src/automation/schedules/schedule-service.ts`、`apps/desktop/src/execution/ptc/*`、`apps/desktop/src/platform/process/process-tools.ts`、`apps/renderer/src/workbench/project-settings*.{ts,tsx}`、`apps/renderer/test/browser/settings-project-delete.test.tsx`、测试与文档

## 背景

项目此前只能创建、打开或撤销目录授权，没有删除整个项目及其本地数据的生命周期。项目数据分散在 `projects.json`、会话目录/身份记录、追加式 Session Journal、任务检查点、Job/Workflow 历史、`schedules.json`、`schedule-history.json`、UiPreferences 和 `artifacts/<projectId>/` 中；会话删除已有墓碑与幂等补完机制（[ADR-0016](0016-permanent-session-delete.md)），但项目删除需要协调更多存储与自动化活动，并且不能误删磁盘上的项目文件夹或其他项目的数据。Renderer 侧边栏项目设置对话框已有项目永久删除入口（`apps/renderer/test/browser/settings-project-delete.test.tsx` 覆盖删除请求、busy/禁用、范围说明、取消/错误反馈、成功关闭对话框与 Sonner 提示、刷新列表与工作台回退；原生确认由 main `ProfileConfirmation` 负责，Renderer 不弹本地确认，测试以 mock `removeProject` 抛错模拟主进程取消/失败），本 ADR 约束其 main/后端契约。

必须同时满足：只有 main 原生确认后才能删除；确认必须展示当前精确计数；活动任务、排队输入、Job、Workflow、日程启动/投递、PTC 或进程存在时在破坏性操作前拒绝；确认期间项目、会话或日程变化时漂移拒绝；中途失败后保留可重试的项目行；清理顺序避免留下指向已删除项目的孤儿数据，包括 Session Journal 中没有 `projectId` 元数据的 actor/intent/fork:seed 条目和残留 UiPreferences。

## 决策

### 确认、计数与 ProfileConfirmation

- `kernel/policy/shared.ts` 的 `TrustedConfirmationKind` 新增 `project-removal`；`kernel/policy/files.ts` 的 `projectRemovalConfirmation` 输入项目标识/名称、可选文件夹展示路径（明确不会删除）和精确 `sessionCount`、`scheduleTaskCount`、`eventTriggerCount`，展示转义后的“将删除 X 个会话、Y 个定时日程、Z 个事件触发器。”文案、不可逆影响清单（会话、子代理、任务/排队、Job/Workflow、日程/事件触发器、运行历史、artifacts、草稿、偏好与目录授权引用）以及项目目录磁盘文件不受影响的警示。计数为 inspect 当前值，不作为逐条会话/日程 diff 展示。
- Shared 本地契约已有 `local:removeProject`（`ProjectCommitInput` → `LocalSnapshot`）。本机触发接口（原本地自动化 API）已按 ADR-0036/0046 绑定只读 `getAutomationApi`（`controller.use`）与 guarded `saveAutomationApi`（`saveAutomationApiGuarded`）；项目删除入口确保 `removeProject` 唯一走 guarded `removeProjectGuarded(controller, input)`，无无确认旁路；Renderer 仅发起请求，不能代替原生确认。
- `removeProjectGuarded` 使用 `resources.confirmation`（`ProfileConfirmation` 通道，绑定 live main window 的 `profileConfirmation`）进行原生确认：通道未绑定、窗口不可用/销毁、Profile 挂起、scope 失效或 prompt 出错时 fail-closed（不可用直接拒绝并提示“主窗口原生确认不可用”），取消/Profile suspend 会立即 abort 在途确认；重复/伪造经 Renderer 的确认不能批准。实现保留 3 参数 legacy trusted 注入（`(controller, trusted, input)`）仅测试兼容，生产 IPC 走 2 参数 `removeProjectGuarded(controller, input)` 的 `ProfileConfirmation` 路径。
- `removeProjectGuarded` 的 `inspect` 校验 scope、项目存在、`expectedRevision === resources.revision()` 与完整静止预检，再返回确认请求和 canonical binding `{ revision, project snapshot, sessionCount, scheduleTaskCount, eventTriggerCount, scheduleDigest }`；`scheduleDigest` 对项目日程/事件触发器内容（record/target/policy/status/group/completedRuns/pendingLaunch 等）做 SHA-256，确保同计数的日程内容编辑或替换漂移拒绝。`sessionCount` 仅绑定 catalog+identity 去重后的会话数，同计数的会话替换/编辑不改变该计数，由 commit 重走完整静止预检与后续清理保护（确认不展示逐条会话 diff）；`scheduleDigest` 与 counts 变化返回“项目、会话或日程已变化，请刷新后重新确认”。`commit` 在串行队列内重走 `removeProjectData` 的 scope/revision/预检并执行清理。确认取消/不可用拒绝且不清理。

### 静止预检与拒绝条件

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

### 清理顺序、Journal 归属与幂等边界

`removeProjectData` 依次执行：

1. 取消项目级外部活动：`operationApprovals.cancel(undefined, 'cancelled', projectId)`、`processes.cancel(projectId)`、`ptc.invalidate({ projectId })`、`workspace.cancelSearches(projectId)`（预检已保证项目静止，这一步主要收口无持久副作用的内存状态）。
2. 移除项目全部日程、事件触发器与 schedule history：优先 `schedules.removeProject(projectId)`（拒绝 pendingLaunch/投递在途，按项目过滤后分别以一次 `schedules.json` commit 与一次 `schedule-history.json` commit 删除，两个独立 DurableStore 无跨 store 事务）；服务缺失时 fallback 以同样的按项目过滤分别提交 `scheduleStore` 与 `scheduleHistoryStore`。
3. 删除项目全部会话：`deleteProjectSessions` 循环完成 catalog 中该项目会话（含 tombstone），再幂等清理没有 catalog 条目的 orphan identity；复用 `finishSessionDelete` 清理任务检查点、Job/Workflow 会话句柄与 Journal 条目、日程绑定、阅读位置/资源布局偏好、未被剩余数据引用的 artifacts，并移除 catalog 条目及 `projectSorts[projectId]`。
4. 清理项目相关残留 UiPreferences：按 `projectId` 扫描 `reading`/`resources` 中仍属于该项目的行（包括会话已不存在/未出现在 catalog/identity 的残留），对每个 conversation 调用 `removeSessionPreferences` 移除，确保偏好不引用已删项目。
5. 清理项目任务检查点后执行完整 Journal 归属清理：按 session header `projectId`、journal 文件 project 目录、entry metadata 结构化 `projectId/task.projectId/input.projectId/job.source.projectId/source.projectId`、value 结构化归属、`draft:<projectId>:` key 与 intent `command.task_id` 关联识别项目拥有的 Journal session；对每个拥有 session 关闭 Job/Workflow/Conversation 句柄并调用 `journal.removeSessions` 删除整段日志，从而一并清除无 metadata projectId 的 `actor:`、`intent:`、`fork:seed`、`task:`、`job:`、`workflow:`、`input:`、`draft:` 等条目。清理循环直至无项目拥有 session；若其他项目或 `_host` 会话仍含该项目归属（如跨项目残留），抛出可重试错误并保留项目行，不删除 host catalog/其他项目数据。
6. `resources.removeProjectArtifacts(projectId)` 删除项目已知 draft/files blob 并安全删除 `artifacts/<projectId>/`（校验 LocalId 形状、目录 containment、父目录非 symlink、目标非 symlink 后递归删除；同时清掉 orphan/partial 文件）。
7. 在最终移除 `projects.json` 行前再次执行完整 Journal 归属校验（任何 session header/project 目录/value/metadata 仍归属被删项目即失败）；确认无残留后 `resources.removeProject(input)` 移除项目行并递增该 store 的 revision 一次，返回最新 snapshot。

项目删除从不触碰磁盘上的项目文件夹，不删除其他项目的 artifacts/会话/日程/偏好，也不删除 profile-wide 图片对象（见下）。`projects.json` 项目行是最后提交，因此任一中间步骤失败都会保留项目，允许重新确认/重试；`deleteProjectSessions` 的 tombstone/orphan 清理、残留 preferences、Journal session 清理、`removeProjectArtifacts` 与 schedule 过滤均为幂等操作，重试从剩余状态继续（包括已清 schedule、已写 tombstone/部分会话删除、已删 artifacts 后的重试）。若最终移除项目行失败，项目仍在且可直接重试；若行已移除但响应丢失，再次请求会得到“项目不存在或已删除”。实现不尝试回滚已完成的清理步骤，文档与错误提示按 partial failure 语义处理。

### 备份与图片附件边界

- 项目删除后，`schedule-history.json` 中该项目的历史、`schedules.json` 任务/触发器、Journal 中 Job/Workflow/任务/actor/conversation/draft/input/session 条目与项目 artifacts 均已移除；备份收集的 ownership 校验（history.projectId 属于当前项目集合、task/actor/chat/conversation/image 归属当前项目）不会因已删除项目失败（不会留下 actor ownership mismatch）。剩余项目、日程、历史与偏好可通过重新打开 Profile（close/reopen reload）加载；未进行 Electron 进程级重启冒烟宣称。
- 图片附件是 profile-wide 内容寻址存储（`attachments/v1/objects/<hash>` 与 `sources/`），对象可被多个项目引用且不按项目归属。项目删除不扫描/回收未被引用的图片对象与来源收据；它们不再被剩余项目/会话引用，也不会进入后续备份（备份仅收集仍被引用图片），但在磁盘上保留到未来独立的 profile 级垃圾回收能力。项目确认与文档不承诺删除这部分 profile-wide 去重数据；该残余是本决策明确的边界与风险，而不是遗漏的 session artifact。

## 替代方案

- Renderer 直接调用无确认删除或只隐藏项目行：不能保证物理清理与原生真人确认；拒绝。
- 删除时自动停止任务/Job/日程/进程：可能造成未预期的外部副作用或丢历史，要求用户先停止；拒绝。
- 先移除 `projects.json` 行再后台清理：会使残留数据失去归属、无法重试/对账，且备份 ownership 立即失败；拒绝。
- 删除整个 artifacts 根或按路径删除项目文件夹：会误删其他项目/用户磁盘文件；仅按项目 ID 安全删除私有 artifacts 子目录；拒绝。
- 为图片对象引入按项目引用计数/立即 GC：需要跨全部会话/草稿/历史扫描和共享引用判定，超出本次项目删除范围；保持 profile-wide 内容寻址并在文档记录残余。
- 使用 main-window raw trusted 或仅 count binding：raw trusted 不响应 Profile suspend/cancel 生命周期，counts-only binding 无法拒绝同计数日程内容替换；改用 ProfileConfirmation 与 scheduleDigest（保持 counts 展示与 commit 重检）。

## 后果与风险

- 正向：项目可通过 main 原生确认永久清理全部项目-owned 本地数据（含 counts 展示、ProfileConfirmation fail-closed/suspend abort、Journal actor/intent/fork 清理与残留 preferences 清理）；活动工作、确认漂移与错误 revision 在破坏前被拒绝；清理顺序支持失败后重试，不会留下指向已删除项目的 schedule history/任务/会话/artifacts/Journal 归属，备份收集不因 ownership 失败。
- 成本与风险：清理跨 projects/schedules/history/journal/preferences/artifacts 多个 store，无跨 store 事务与自动回滚，部分失败会保留已完成清理；需要依赖幂等重试与项目行最后删除。图片对象/来源收据为 profile-wide 设计，未引用数据会残留在磁盘上直到未来 profile 级清理。Job registry 中已终态的内存记录不做专项摘除（持久 Job 历史随 Journal 清理）。同计数会话身份替换只由 commit 预检/清理处理，确认文案仅展示 counts 与项目名，不展示逐条会话列表。
- 不变量与代码锚点：`project-removal.ts` 预检/Journal 归属/清理顺序/最终校验、`privileged-actions/execution.ts` ProfileConfirmation/counts/scheduleDigest/binding/漂移、`local-ipc.ts` 唯一 `removeProject` 绑定、`kernel/policy/files.ts` 文案、`session-delete.ts` tombstone/孤儿幂等、`storage/project-state.ts` artifacts 路径 containment 与项目行移除、`ui-preferences.ts` 按会话/项目偏好移除、`schedule-service.ts` `projectActivity`/`removeProject`；`apps/desktop/test/project-removal.test.ts`、`policy-confirmations.test.ts`、`session-delete.test.ts`、`profile-confirmation.test.ts` 覆盖，Renderer 删除入口/请求与反馈由 `apps/renderer/test/browser/settings-project-delete.test.tsx` 覆盖（原生确认在 main `ProfileConfirmation`，Renderer 不弹本地确认，测试以 mock `removeProject` 抛错模拟主进程取消/失败）。

## 验证

- Desktop：`apps/desktop/test/project-removal.test.ts`（完整清理与隔离、磁盘项目文件夹保留、artifacts/项目行、tombstone/orphan/stale Journal session 与 orphan actor/intent/fork:seed 归属清理、残留 UiPreferences 清理、活动任务/排队/Job/Workflow/pendingLaunch/event trigger pending/投递/PTC/进程拒绝无副作用、Schedule service 缺失 fallback、ProfileConfirmation 不可用 fail-closed/取消/挂起 abort、commit 重检活动 Job/PTC/进程、counts 确认、scheduleDigest 同计数内容漂移、取消/不可用/漂移/revision mismatch、backup ownership/reload、中间失败重试幂等、artifacts id/symlink 拒绝、IPC removeProject 注册）、`policy-confirmations.test.ts`、`session-delete.test.ts`、`profile-storage.test.ts`、`project-folder.test.ts`、`profile-confirmation.test.ts`、`schedule-*.test.ts`。
- Renderer：`apps/renderer/test/browser/settings-project-delete.test.tsx` 通过侧边栏项目设置对话框覆盖删除入口请求、busy/禁用、范围说明、取消/错误反馈（以 mock `removeProject` 抛错模拟主进程取消/失败）、成功关闭对话框与 Sonner 提示、刷新列表与工作台回退（`workbench/project-settings*.{ts,tsx}`）；原生确认由 main `ProfileConfirmation` 负责，Renderer 不弹本地确认，settings 页面不新增后端权限逻辑。
- 门禁：`pnpm --filter @workspace/desktop check-types`、`lint`、`test`、`build`、`pnpm check:architecture`、`node scripts/check-docs.mjs`、`git diff --check`；`pnpm test:storage` 可选。
- 文档：[automation](../modules/automation.md)、[permission-matrix](../reference/permission-matrix.md)、[task-execution](../architecture/task-execution.md)、[storage-recovery](../architecture/storage-recovery.md)、[storage-layout](../reference/storage-layout.md)、[testing](../architecture/testing.md)、[development](../runbooks/development.md)。
