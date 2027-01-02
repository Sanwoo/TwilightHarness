# ADR-0039: Worktree 体验对齐 OpenCode

- 状态：已接受
- 日期：2026-12-31
- 影响范围：`packages/shared/src/sessions/worktree.ts`、`apps/desktop/src/capabilities/worktrees/*`、`apps/desktop/src/kernel/policy/{shared,files}.ts`、`apps/desktop/src/app/ipc/local-ipc.ts`、`apps/renderer/src/workbench/sessions/session-worktree.tsx`、`apps/renderer/src/workbench/conversation/new-task.tsx`、测试与文档

## 背景

Twilight 原有新会话 Worktree 表单要求用户手填仓库路径、起点与 Worktree 名称，会话工作区面板只能创建/恢复/进入/离开，不能移除；命名固定为 `dsh-...`。OpenCode `v2.7.0` Desktop 的流程是：从项目自身检出创建 Worktree、工作区在“原目录 / 新 Git worktree”之间切换、从可搜索的分支列表选择起点、Worktree 名称由系统自动生成并在冲突时追加序号、移除时先请求普通确认并在存在本地改动或未合并提交时要求二次强制确认。

本决定仅对齐 OpenCode 的本地 Worktree 行为与 UX，不引入云端、全局数据目录或新的授权模型。当前 shell/Node `ProcessHost` 沙箱已统一迁移为 [ADR-0043](0043-sandbox-runtime-full-migration.md) 的 `@anthropic-ai/sandbox-runtime`（受限模式默认断网、内置敏感读拒绝，`srt`/平台前置条件不可用或初始化失败时 fail-closed，不降级）；Worktree 只读 Git 探测与 Git 操作仍经 `ProcessHost` 的既有授权与取消/失败分类，不新增 grant 或绕过沙箱。

## 决策

### Shared 契约与 IPC

- `WorktreeInput.action` 新增 `remove`；新增精确 DTO `ProjectWorktreeOptions { status, reason, repository, currentBranch, branches, worktrees }`（`status` 为 `available` / `not-applicable` / `failed`）与只读 IPC `worktreeOptions`（`harness:worktree:options`），继续经 `assertSessionScope` 校验 Profile scope/generation 与项目归属；`worktreeOptions` 与延迟的 `inspect`/维护工作都在 controller 锁外执行阻塞 I/O，返回前重新校验 scope，避免长时间占用 Profile 锁。
- `sessionWorktree` 的 `remove` 动作要求任务处于 `completed`/`cancelled` 终态且会话存在 Worktree 绑定，否则拒绝；不新增独立可绕过项目范围的通用删除通道。仅移除与强制移除经 `resources.confirmation`（无可用确认表面时 fail closed）；项目选项 IPC 为只读查询，只做 scope/项目归属与授权校验，不使用原生确认。确认前绑定任务 `version`/`attempt`/`phase` 与完整 Worktree 记录，每次确认后及 `maintain` 入学/执行前重检该绑定与 scope，漂移或非终态拒绝；移除完成后不再调用 `admit()`。
- `TrustedConfirmationKind` 新增 `worktree-removal`；确认文案区分普通移除与强制移除，仅显示工作区名称与分支，强制移除说明未提交文件将丢失且不可恢复、未合并分支将被删除。

### 项目选项与自动命名

- `projectWorktreeOptions` 通过 `ProcessHost` 的只读 Node 沙箱进程（当前为 `sandbox-runtime`，见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）调用宿主 Git，读取仓库根目录、当前分支、按提交时间排序的本地分支以及 `git worktree list --porcelain -z` 的非主检出清单；要求项目存在、启用 `fileAccess`、存在活动文件夹授权且 `git rev-parse --show-toplevel` 的真实路径等于项目文件夹（Windows 规范化分隔符与大小写比较），并在 Git 读取前后核对授权根与项目权限未漂移，不扩大任何 grant。选项明确区分三态：项目文件夹为仓库根且读取成功返回 `status: 'available'`（空分支/Worktree 清单仍是可用，不与非仓库混淆）；未启用 `fileAccess`、无活动文件夹授权、授权撤销或读取前后漂移、宿主 Git 不可用、Git 读取失败或输出异常返回 `status: 'failed'` 与诊断原因；非 Git 文件夹返回 `status: 'not-applicable'` 与“此文件夹不是 Git 仓库，仅使用原工作目录。”，bare 仓库（`rev-parse` 报 `must be run in a work tree`）返回 `status: 'not-applicable'` 与“此文件夹不是 Git 工作树，仅使用原工作目录。”，仓库子目录（`rev-parse --show-toplevel` 成功但真实仓库根不同于项目文件夹）返回 `status: 'not-applicable'` 与“Git Worktree 仅支持以仓库根目录打开的项目。”；`rev-parse` 退出码 128 仅在受控 C locale stderr 明确为 not a git repository 或 must be run in a work tree 时归类 `not-applicable`，dubious ownership、权限等其他 128 错误仍归 `failed`，不产生诱导用户改开目录的提示。Git 进程失败优先透出真实 stderr（`worktree-context` 同样在通用退出文案前优先真实 stderr，缺失时按错误码归类为受控中文提示）；`spawnSync` `maxBuffer` 覆盖 schema 上限（500 分支 × 1024、100 Worktree × 32768 的最坏 UTF-8 字节），列表输出在 ProcessHost stdout 上限内分页读取并保持 schema 数量上限，不再把合法大列表误判为不可用；单条超长项（超过 96 KiB 安全上限）返回受控错误而不生成超大 JSON 页或触发 ProcessHost stdout 截断；`ProcessHost.start/startNode` 在 runtime/sandbox 解析阶段因 abort 失败时保留取消语义（`signal.throwIfAborted()`/`AbortError` 不被改写成“执行宿主不可用”），其他宿主失败仍按原分类；会话 Worktree Git 调用采用相同的 16 MiB `maxBuffer` 与按字节分页回传，写入命令不返回冗余 stdout，避免 64 KiB 缓冲区或单页 JSON 超过 ProcessHost 输出上限。
- 新会话新建 Worktree 时仓库固定取项目自身检出；起点分支初始为当前分支（游离 HEAD 时回退到首个本地分支或 `HEAD`），分支列表可搜索，搜索为空时首行提供“使用主检出”切回原工作目录；用户不再手填仓库或 Worktree 名称，`CreateWorktree.name` 仍可被日程/Agent 调用显式传入。
- 未显式提供名称时使用 `形容词-名词` 随机 slug；目录或分支冲突时按 OpenCode 规则依次尝试 `-2` 到 `-10`（超过则失败）。保留 Twilight 既有约束：Worktree 放在仓库内 `.agents/worktrees/<branch>`，创建同名新分支并固定 `baseCommit`，绑定到会话并校验真实 Git 身份。

### 两步移除与恢复

- 渲染器会话工作区面板新增“移除 Worktree”按钮。主进程先请求普通 `worktree-removal` 原生确认；取消时只读取并返回当前视图。
- `removeWorktree` 默认拒绝脏工作区（未提交、未跟踪、被忽略文件）、HEAD 偏离 `baseCommit` 或分支未合并，返回 `{ removed: false, forceRequired: true, reason }`；此时 IPC 在任务维护锁内返回待确认信息，再请求更强的强制确认，取消仍保留现场与绑定。普通移除成功只删除干净 Worktree 与已合并分支。移除前（确认前、每次确认后及维护回调入队执行前）重验当前项目 `permissions.fileAccess`、任务文件许可与完整绑定；`guardWorktreeContext` 同样按当前项目权限拒绝。remove 支持可选预期绑定快照并在按会话身份（conversation id）串行的移除锁内比对，IPC 与 guarded 日程清理传入已确认快照，后台维护不传预期快照保持原调用不变；guarded 清理缺少 `taskControl` 时 fail closed 并记录 blocked。移除前通过会话存储的轻量只读绑定索引检查持久化 `worktree` 引用（metadata 仅保存路径/仓库/分支摘要，`worktreeBindings` 只读取当前 journal metadata 中的绑定字段，不再回退读取无 metadata 的旧会话记录；metadata 为 null/数组/原始值等畸形记录被跳过而不阻断读取或移除）：除当前会话外仍有会话引用同一路径或同仓库同一分支（fork 会复制绑定）时拒绝普通与强制移除并只提示冲突会话数量，不输出超长 ID；仅 `pendingWorktree` 的未完成绑定与已不存在/无绑定的会话不计入。长耗时只读 Git 预检后、恢复会话 cwd、`worktree remove` 与删除分支前均再次重验共享绑定。
- 仅用户二次确认后以 `force: true` 执行 `git worktree remove --force` 与 `git branch -D`；删除分支前核对分支 tip 未在移除期间移动。任一步失败继续用失败前捕获的 `branchTip` 恢复已提交的分支 tip、Worktree 现场与会话绑定；若目录仍在且原本无强制本地改动，会按记录的 filter 覆盖重置 `HEAD` 并校验工作树干净后才报告现场已恢复；强制移除且原本存在本地改动时，即使目录在失败后仍存在也不声称已恢复，而是保守提示目录保留但工作树未经核验、未提交、未跟踪或被忽略文件可能已丢失。恢复前、重建步骤间及异步重建完成后都重新校验会话绑定，若绑定已被清除或改变则不再恢复会话，并只清理本次新建且未被其他会话共享的 Worktree 目录/分支；仅在 `git worktree add` 真正成功后才标记 Worktree 产物，强删前校验路径仍为本次创建的 Worktree 身份（目录身份、gitdir/commondir/HEAD/分支与分支 tip）并重新查询共享绑定，发现并发外部创建、路径/分支被修改或共享时保留现场并准确报告并发/共享/失败原因；恢复清理的每个 Git 操作（包括强删重建目录、删除重建分支前）都使用受控 WorktreeContext 重验当前项目 `fileAccess`、活动文件夹授权与路径授权，撤销立即停止并保留产物，不绕过 guard；`site` 为 `none` 且可能丢失本地内容时不再声称已提交内容可恢复。后台日程清理与自动维护只调用不带 `force` 的移除，不会走强制删除；guarded 日程清理在确认与漂移重检后释放 Profile 控制器锁，把长耗时移除放入 `taskControl.maintain` 的 workspace flight（阻止任务恢复运行窗口），完成后重新校验 scope。
- 同一会话（conversation id）的 Worktree 移除（用户 IPC、guarded 清理、后台日程清理、直接 `remove`）共用按会话身份键控的串行移除锁，同一会话的不同 taskId 也互斥；等待锁响应 abort signal，中止的排队者尽早失败且不影响持有者或后续等待者；每次在锁内重新读取会话与绑定，避免并发删除与恢复交错。所有移除（后台/guarded/IPC/直接）统一校验 taskId 所属会话：taskId 必须是会话 `latestTaskId`，任务处于 `completed`/`cancelled` 且空闲无待执行输入（`control.in_flight`、未完成 `agent.execution`、`pendingInputs` 或会话 `waiting`/`claimed`/`processing` turn 均拒绝），历史 taskId 在直接 remove 返回未移除原因、在 guarded 与后台维护记录 `blocked` 且不触碰文件。后台维护在 `taskControl.maintain(..., 'workspace')` 内执行移除并复检状态，缺失 `taskControl` 时 fail closed 记录 `blocked`。日程清理对历史记录的 Worktree 绑定做对账：任务/会话缺失仍记 `blocked`；会话既无 `worktree` 也无 `pendingWorktree` 时直接记 `removed` 并跳过 Git 与确认；仅存在 `pendingWorktree` 的未完成创建继续 `blocked` 且不触碰文件；`remove` 因并发清理返回未移除但当前会话双绑定均已消失时同样按已清理对账。guarded `cleanupScheduleWorktree` 使用同一对账规则并把缺失绑定记为 `reconciled` 模式提交 `removed`，且确认前拒绝已撤销的项目 `fileAccess`。
- `WorktreeRemoval` 增加可选 `forceRequired` 供上层区分“需二次确认”与一般失败。`maintain` 的 `workspace` 维护仍要求任务空闲且无待执行输入。

### Renderer

- 新会话页改为紧凑位置按钮与起点分支按钮（28px Ghost 按钮 + Popover/Command，不再使用全宽 Select）：进入页面即按 scope/access 读取项目 Git 选项，仅在 `status: 'available'` 后渲染位置/起点分支入口；默认“原工作目录”状态的位置选择器展示项目检出、当前分支与已有 Worktree（basename 与完整路径只读清单，保留数量含 0 个），并可在“原工作目录 / 新 Git worktree”间切换；位置触发按钮保持稳定 DOM 并在模式切换后恢复焦点，触发按钮通过隐藏标签与可见值组合可访问名称以保留当前选择；选择 Worktree 后起点分支按钮显示“从 <branch>”，可搜索分支并显示选中勾选（空搜索时含“使用主检出”行切回原工作目录并将焦点返回位置按钮），分支项值带命名空间避免与特殊行冲突；同时保留自动命名说明。`not-applicable`（非 Git 文件夹或仓库子目录）不渲染任何 Worktree 位置入口、加载文案、Git 文案、告警或重试，初始读取不闪现“正在读取项目 Git 信息…”，composer、模型与创建保持正常且默认使用原工作目录；`failed`（含 IPC 读取拒绝）隐藏 Worktree 入口，仅以 `role="status"` 中性非阻塞提示“Git Worktree 暂不可用，仍可在原文件夹中新建会话。”、原因与“重试”，不使用红色 `role="alert"`，原文件夹创建始终可用；点击重试期间保留提示与重试按钮并显示“正在重试…”，完成后焦点回到可用位置触发按钮或重试按钮；已选 Worktree 草稿在选项变为 `not-applicable`/`failed` 时清回 `undefined`（不写回空 repository/from 对象）以避免循环，读取中若已有 Worktree 草稿则显示加载状态等待选项；按 scope/access 键重新挂载选项与 Picker 状态，忽略过期响应，切换项目时清除过期 repository/from 并仅保留下一个仓库仍存在的已选分支（否则回退当前分支、首个本地分支或 `HEAD`），搜索与 Picker 在不可用、关闭或重新挂载时清理；草稿仍按会话隔离，提交按钮与 `createNewTask` 仅在确实选择 Worktree 草稿时要求项目选项可用且仓库与起点非空，选项不可用清理草稿后按原工作目录提交且不携带 `worktree`。
- 会话工作区面板保留刷新、核验、进入/离开与恢复缺失检出，并仅在任务处于 `completed`/`cancelled` 终态且 Worktree `ready` 时显示移除按钮；操作进行中禁用按钮，取消/失败保留现场与视图，成功切换回原目录；面板读取失败时清除旧视图，刷新成功/失败会清除旧操作错误，避免继续展示过期操作按钮或错误，按 scope 隔离响应且忽略过期返回。确认与错误由既有原生确认和面板状态展示。

## 替代方案与边界

- 直接复用 OpenCode 的全局数据目录与 detached worktree：会绕开 Twilight 的项目 grant、`.agents/worktrees` 容器边界与会话分支/`baseCommit` 绑定语义，未采用。
- 保留手填仓库与名称表单：与项目自身检出脱节且容易输错路径/分支，已移除。
- 在渲染器本地弹确认后直接强制删除：绕过主进程受信任确认与任务维护锁，未采用；强制删除必须由主进程二次 trusted confirmation 驱动。
- 后台日程清理使用强制移除：可能丢弃无人确认的本地改动，明确禁止。
- 项目 `commands.start` 创建后置脚本与已有 Worktree 循环切换：Twilight 尚无项目级命令配置面，且现有会话级 Worktree 绑定不维护跨会话 managed 清单；本期未实现，后续如增加项目命令配置或 Worktree 全局清单再单独评审。

## 后果与风险

- 正向：新会话 Worktree 无需手填路径/名称，分支可选择可搜索，命名与冲突处理对齐 OpenCode；会话面板可直接安全移除并在需要丢弃本地改动时强制二次确认；项目 Git 探测只读且不扩大授权。
- 成本与风险：`projectWorktreeOptions` 每次启用 Worktree 时启动只读 Git 进程；宿主 Git 不可用、授权撤销/漂移或其他读取失败以中性非阻塞提示与重试呈现且不阻止原文件夹创建，非 Git 或仓库子目录项目静默回退原工作目录；强制移除仍可能丢弃用户明确确认的未提交文件与未合并提交；`CreateWorktree` 兼容字段与 schedule/Agent 行为保持不变。
- 不变量：Worktree 路径始终位于仓库 `.agents/worktrees` 且通过 Git 身份/授权核验；自动清理绝不强制；普通移除仅在干净且分支已合并时成功；强制移除必须经过两次独立 trusted confirmation，确认前后及维护执行前任务版本/尝试/阶段/绑定、scope 与当前项目 `fileAccess` 漂移均拒绝；Worktree 被其他会话绑定引用时拒绝普通与强制移除；同一会话移除按会话身份串行执行（排队等待可中止）、后台/guarded/IPC/直接移除均校验最新任务与空闲输入且恢复清理前重验授权/路径，不为已成功移除的 Worktree 重建孤儿现场；移除完成不再 admission；失败仅报告实际恢复结果，强制失败如实报告不可恢复的本地内容；日程清理缺失双绑定记录直接对账为 `removed`；IPC 均校验 scope/generation 与项目归属；项目选项探测不写入仓库且在进程 stdout 上限内分页。

## 验证

- Desktop：`apps/desktop/test/worktree-remove.test.ts`（普通/强制移除、脏文件/未跟踪/未合并/新提交保护、项目 `fileAccess` 撤销（guard、直接移除、IPC 确认前/确认期间/强制确认期间/维护执行前）、fork/共享绑定拒绝与 pending-only 忽略、并发移除串行化与恢复前绑定重验、普通/强制失败恢复（含 tracked 文件被部分删除后的真实恢复、目录仍存在强制失败保留与准确提示、恢复期间绑定消失/被并发共享时清理或保留本次新建产物、恢复 add 失败时并发外部 Worktree 保留、恢复产物被并发替换身份变化保留、强删前重新查询共享绑定保留路径与分支）、无 metadata 的旧记录不再回退读取、损坏 metadata（含数组）跳过、identities 剥离内部 worktree 摘要、预期绑定快照在移除锁内比对、Git 启动 abort 保持取消语义与宿主失败分类、`worktreeProcessFailure` 直接分类、单条超长 Git 项与宿主截断输出受控错误、共享绑定轻量只读检查（不可读会话不阻塞、仅 pending 忽略、冲突文案限长）、长耗时预检后共享绑定重验、分支长度/非法名与 `-2..-10` 冲突枚举、项目选项三态分类（可用仓库根、非仓库、bare 仓库、仓库子目录、权限撤销/漂移、缺失项目、`rev-parse` 128 的 dubious ownership 失败、真实 Git stderr 透出）与大分支列表分页、延迟选项读取释放 controller 锁与返回后 scope 重检、延迟 `inspect`/维护动作释放 controller 锁与返回后 scope 重检、两步 IPC 确认与取消/缺失或未挂载确认表面/非终态/维护阶段漂移/绑定变化拒绝）；`schedule-worktree.test.ts`（缺失双绑定对账 `removed`、仅 `pendingWorktree` 保持 `blocked`、guarded 清理无确认对账、guarded 与后台维护对历史 T1 记录而 T2 running/waiting/待执行输入/终态均 blocked 且不调用移除、待执行输入阻断、guarded 与后台维护缺少 taskControl fail closed、guarded 向锁定移除传递已确认绑定快照、项目权限撤销拒绝、并发清理后绑定消失按已清理对账、长耗时移除不持 Profile 锁且在任务 maintenance flight 内执行）；既有 `task-worktree-policy.test.ts`、`schedule-tools.test.ts`、`schedule-host.test.ts`、`session-delete.test.ts` 回归。
- Renderer：`apps/renderer/test/browser/worktree-session.test.tsx`（可用前不渲染入口与加载、`not-applicable` 零 Worktree/Git 文案、失败中性提示与重试、草稿不可用时清为 `undefined` 且无循环、零库存、分支回退/保留与搜索、scope/access 变化及回切重置与过期响应、移除仅终态+ready、忙碌/取消/失败/成功、刷新清旧错误、读取失败清旧视图、过期移除响应忽略）、`new-task.test.tsx`（Git 根选项可用后选择并等待提交所选分支、IPC 失败/`failed` 中性提示重试与原目录创建不带 `worktree`、非 Git 与仓库子目录零 Worktree 文案且原目录创建正常、持久草稿在不可用时清除、项目检出派生、搜索选择、草稿按会话隔离）、`resource-workspace.test.tsx`（仅可见会话读取 Worktree）、`schedules-new-session.test.tsx`。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`；文档检查 `pnpm check:docs`。
- 关联文档：[工作台](../modules/workbench.md)、[授权](../architecture/authorization.md)、[ADR-0031](0031-schedules-and-automation.md)。
