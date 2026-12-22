# 模块：sessions

**责任范围**：会话日志、对话持久化与投影、历史搜索/分页、任务检查点与输入执行、Agent Team 协调、fork。
**不拥有**：模型循环（execution）、UI 渲染（renderer）、项目存储（storage）。

## 端口

消费 `ConversationResources`、`WorkspaceResources`、`ModelChatResources`、`TaskApi`、`PluginRuntime` 等窄 facet；不引用 `ProfileResources`。

## 关键文件

- `session-journal.ts`：追加事实事件、尾帧恢复。
- `session-manager.ts`：会话目录投影、排序、新建与受版本约束的管理动作。
- `session-journal-delete.ts` / `session-delete.ts`：受控会话树日志删除、墓碑与跨 Journal/任务/偏好/artifact 的永久删除协调（见 [ADR-0016](../adr/0016-permanent-session-delete.md)）。
- `conversation-store.ts` / `conversation-history*.ts`：对话记录、索引扫描、游标分页与搜索。
- `task-checkpoints.ts`：任务持久检查点与 `TaskApi` 实现。
- `chat-service.ts`：聊天请求构建/校验。
- `inbox-execution.ts`：队列输入执行。
- `agent-team.ts`：团队任务与消息协调；其 `team-task-rules` 纯规则（`applyTeamTaskUpdate`、`required`、`teamTaskReady`、`writeScopes`、`TeamError`）经共享 tasks subpath 公开为团队任务规则契约，供共享规则测试与桌面消费方（当前消费 `TeamError` 等公共类型/错误）使用。
- `session-fork*.ts`：截点 fork 与身份边界。
- `*-ipc.ts` / `*-preload.ts`：IPC 适配器（可委托 app 授权动作）。

## 数据与不变量

- 日志是事实来源；索引可重建；未完成尾帧不污染已提交历史。
- 永久删除会话先写入隐藏墓碑，再清理 Journal/任务/偏好/独占 artifact 并移除目录条目；只允许静止会话，启动/恢复补完未完成删除；独立 Fork 会话保留，共享 artifact 不误删（见 [ADR-0016](../adr/0016-permanent-session-delete.md)）。
- 读取历史时重验 scope/generation、会话成员与授权。
- 会话排序按项目保存；旧目录缺少 `projectSorts` 时所有项目继承全局 `sort`，手动移动只切换所属项目为 `manual`（见 [ADR-0018](../adr/0018-per-project-session-sort.md)）。
- Fork 复制截点历史，不还原工作区文件；正式入口拒绝 fake 来源分支与旧 fake 会话继续执行，只有测试 Harness 传入 `allowFakeModel`。
- 旧 fake 任务、会话历史与 `ChatDocument.mode` 保持只读兼容，不删除存储字段、不迁移；产品保存与结构化输入不再写入 mode（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- 团队改派只更新记录，旧 worker 可继续运行；正式入口团队操作拒绝旧 fake 会话继续执行。

## 测试入口

`session-journal.test.ts`、`session-sort.test.ts`、`conversation-history.test.ts`、`session-history-search.test.ts`、`chat-submission.test.ts`、`inbox-execution.test.ts`、`session-delete.test.ts`。

文档：[历史分页](../architecture/history-pagination.md)。
