# ADR-0005: 会话日志与历史分页

- 状态：已接受
- 影响范围：`sessions/session-journal.ts`、`sessions/conversation-history*.ts`、`apps/renderer/src/workbench/conversation/`

## 背景

历史可能很长，需要锚点定位、分页、搜索与 fork 截点；索引可重建，且正文淘汰不能丢用户草稿或已确认命令。

## 决策

- `session-journal.ts` 追加事实事件，支持尾帧恢复，是唯一事实来源。
- journal 条目与可重建索引的 `session` location 固定为相对 root 的 POSIX 分隔路径；Windows 旧反斜杠索引视为 stale 并从日志重建。
- `conversation-history-index.ts` 维护可重建索引；`conversation-history.ts` 负责游标、分页、范围与搜索。
- 游标携带 scope 与顺序语义；陈旧或越界游标返回拒绝/resync，不静默跳页。
- fork 复制截点历史并保留身份与继承边界，读取时重验成员与授权。
- Renderer 使用显式 history controller 管理首页/尾页/锚点窗口，React 仅做绑定；阅读锚点与资源布局独立持久化。

## 后果

- 正向：索引损坏可重建；历史读取可分页且不重放副作用。
- 成本：新增事件类型需兼容索引扫描与游标语义。
- 不变量：日志事件不可变；未完成尾帧不能污染已提交历史。

## 验证

`session-journal.test.ts`、`conversation-history.test.ts`、`session-history-search.test.ts`、`session-journal-format.ts`、Renderer `conversation-history-controller.test.ts` / `conversation-history-reader.test.ts`。
