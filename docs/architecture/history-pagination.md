# 历史扫描、索引与分页

## 职责划分

- `sessions/session-journal.ts`：会话事实日志、帧追加与恢复，是唯一事实来源。
- `sessions/conversation-history-index.ts`：从日志扫描并维护可重建索引（消息位置、顺序、元数据）；`locator` 指向行起始 blob，前缀/游标缓存有界并在条目重排或替换时失效。
- `sessions/conversation-history.ts`：读取内容、游标分页、范围查询、搜索与概览。

## 读取流程

```mermaid
sequenceDiagram
  participant UI as conversation-history-controller
  participant IPC as chat IPC
  participant H as conversation-history
  participant J as session-journal
  UI->>IPC: readHistory({scope, conversationId, anchor, cursor})
  IPC->>H: authorize scope + conversation membership
  H->>J: scan/replay indexed prefix
  J-->>H: events
  H-->>UI: {items, nextCursor, revision}
  UI->>UI: controller 合并首页/尾页与锚点窗口
```

## 不变量

- 游标携带范围与顺序语义；载体更新时拒绝陈旧游标或返回 `resyncRequired`。
- 索引损坏或版本不符时可丢弃重建，不改变日志事实。
- fork 复制截点历史但保留原身份边界；权限在读取时重验。
- 历史正文与布局分离：布局与阅读锚点独立持久化，正文有保留上限，淘汰后重新读取。

## Renderer 控制器

`apps/renderer/src/workbench/conversation/conversation-history-controller.ts` 以显式状态模型管理首页、尾页、锚点窗口与加载合并，React 组件只负责绑定与事件；单测见 `apps/renderer/test/conversation-history-controller.test.ts`，Reader 实现见 `conversation-history-reader.ts`。

ADR：[ADR-0005](../adr/0005-session-journal-and-history-pagination.md)。
