# ADR-0016: 会话永久删除与延迟撤销

- 状态：已接受
- 日期：2026-12-21
- 影响范围：`packages/shared/src/sessions/session-api.ts`、`apps/desktop/src/sessions/session-delete.ts`、`session-journal*.ts`、`task-checkpoint-api.ts`、`conversation-store*.ts`、`automation/jobs/job-history.ts`、`automation/schedules/schedule-service.ts`、`storage/ui-preferences.ts`、Renderer 会话菜单/侧边栏/退出准备、测试与文档

## 背景

会话此前只有可恢复的归档状态，没有永久删除入口。OpenCode Desktop 通过“确认后立即本地隐藏、8 秒撤销 Toast、超时再发送物理删除”的方式兼顾误删防护和真正清理；其后端依赖 SQLite 事件投影与外键级联。Twilight 的会话由追加式 Journal、独立任务检查点、不可变 artifacts、偏好与自动化记录组成，必须自行实现等价的生命周期与崩溃恢复。

## 决策

- **主进程拥有物理删除。** `SessionAction` 新增 `delete`，由 `manageSession` 进入串行主进程队列；Renderer 的确认 UI 仅发起请求，不直接操作本地数据。删除前校验 Profile scope、目录 revision、项目归属和静止条件：无启用日程、无活动 Job、无排队/执行中的轮次、任务为 `completed`/`cancelled` 且无未知工具副作用、子代理已结束。活动会话要求用户先停止处理，不自动中断或取消。
- **两阶段持久删除。** 先在会话目录写入 `deleting: true` 墓碑并从列表隐藏，同时在同一提交中持久化本次待清理的 artifact 候选（含嵌套 JSON blob 引用，且遇到已删日志时仍可幂等补完）；再关闭关联存储句柄（会话/任务/Job/Workflow）、移除 Journal 会话树与辅助日志（草稿/输入/intent/job/workflow）、任务检查点、日程绑定、阅读位置和资源布局偏好，最后按引用可达性删除不再被任何剩余会话或项目文件引用的候选 artifacts，并移除目录条目。启动/恢复激活 Profile 时 `reconcileSessionDeletions` 补完任何遗留墓碑，所有清理步骤幂等；墓碑提交后若清理失败可再次执行删除请求或重启恢复。
- **Fork 与子代理边界。** 同一会话树内的子代理会话日志随根会话一起删除；独立 Fork 会话拥有自己的 seed 与历史，视为独立会话保留，不因来源会话删除而消失。辅助日志归属匹配会排除其他独立会话目录，避免 Fork 继承的输入索引被误加入删除树。
- **Blob 清理保留共享引用。** 先扫描目标会话值及嵌套 JSON blob 中的 `BlobRef`，删除后扫描剩余 Journal 值与项目持久化 artifact id，仅删除目标独占的 artifact；共享 artifact 与项目文件 Blob 保留。路径以项目命名空间和 opaque id 校验，不删除目录外文件。
- **OpenCode-like 删除交互。** 会话管理菜单增加“删除会话”危险操作和确认框。确认后 Renderer 立即隐藏行并切换当前选中会话到相邻存活会话，显示 8 秒“撤销”Toast，期间不发送 IPC；撤销恢复列表且不产生副作用；超时后发送 `delete`。待删除项绑定确认时的 Profile scope，Profile 切换/清理会取消定时器并丢弃旧 scope 项；多个删除串行发送并采用上一次目录返回或刷新后的最新 revision。成功刷新工作台；失败或被拒绝时恢复被隐藏行、刷新主进程实际状态并显示错误，刷新失败不误报为删除失败。退出准备阶段会立即发送全部仍待处理（含 IPC 进行中）的删除并等待完成，避免退出时静默丢失确认。
- **不做旧备份追踪删除。** 本次只清理当前 Profile 的活跃数据；旧备份目录/历史测试数据可由开发环境直接清除，不逐个改写已存在备份。

## 替代方案

- 只保留归档或软删除回收站：不能释放 Journal/Blob 空间，且与 OpenCode 删除语义不同，拒绝。
- 删除时自动中断任务、取消 Job 和日程：可能造成用户未预期的外部副作用，当前要求先停止处理，拒绝。
- 按项目目录整体删除 artifacts：会误删其他会话和项目文件共享对象，拒绝。
- 直接删除文件后再移除目录条目且无墓碑：崩溃会造成目录引用缺失或孤儿日志，拒绝。

## 后果

- 正向：用户可以永久清理静止会话及其独占数据，误删有 8 秒窗口，活动任务与外部副作用受保护，崩溃后可恢复完成。
- 成本：会话删除需协调多个持久存储与 Renderer 乐观状态；Journal 需要受控的会话树删除 API，任务检查点/Job/Workflow 历史需要关闭并摘除已删除会话句柄；新增 `removeSessionPreferences`、schedules `removeSession`、job/workflow history 清理与 artifact 删除能力，并持久化待清理 artifact 候选。
- 不变量与锚点：`session-delete.test.ts` 覆盖级联清理、嵌套共享 artifact 保留、独立 Fork 保留、workflow 句柄关闭、活动任务拒绝与墓碑恢复；`session-delete.test.tsx` 覆盖隐藏、撤销、延迟发送、失败恢复、跨 scope 丢弃、多删除串行 revision 与退出等待在途删除；`session-manager.ts` 保持 `manageSession` 版本检查，`session-journal-delete.ts` 拒绝仍有写入句柄的日志。

## 验证

`pnpm --filter @workspace/desktop test`、`pnpm --filter @workspace/renderer test`、`pnpm test:storage`、`pnpm test:workbench`、`pnpm check:architecture`、`pnpm check:patch-coverage`、`pnpm lint`、`pnpm typecheck`、`pnpm build`。
