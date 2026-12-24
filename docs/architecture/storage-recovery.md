# 存储与恢复

## 目录布局

Profile 目录位于 `<userData>/profiles/<sha256(profileId)>/`，布局摘要：

```text
store-format                   业务格式标记（conversation-v2）
projects.json                  项目、目录授权、文件引用（DurableStore v2）
ui-preferences.json            本机界面偏好
execution-settings.json        执行设置
artifacts/<projectId>/         不可变内容 Blob 与 partial 文件
attachments/v1/objects/        规范化图片（按哈希寻址）
attachments/v1/sources/        图片来源记录
sessions-v2/                   会话日志、storage.json、可重建索引
cache/                         可重建缓存（请求图片、搜索输出等）
```

完整说明见 [reference/storage-layout.md](../reference/storage-layout.md)。

## 写入不变量

- 格式版本集中在 `storage/storage-format.ts`：`PROFILE_FORMAT`、`BACKUP_FORMAT`、`DURABLE_STORE_VERSION`。
- `storage/envelope.ts` 单点编解码；`durable-store.ts` 以临时文件 + 原子替换提交，revision 冲突返回 `RevisionConflict`。磁盘漂移检查比较领域校验/归一化后的已确认状态，旧 Profile 的已移除字段可在首次写入时清理（见 [ADR-0019](../adr/0019-settings-simplification.md)）。
- 任一业务文件写入失败触发 `onWriteFailure` 冻结存储：停止准入、标记 `recoveryRequired`，必须经 `recover()` 核对磁盘后才能继续。
- `sealing`、`closing`、`releaseStage` 使释放可重试：已关闭 store 不重复关闭；失败保留游标。
- scope/generation 变化后旧请求立即失效。

## 会话日志与索引

- `session-journal.ts` 追加事实事件与帧；未完成尾帧可恢复。
- journal 条目与可重建索引的 `session` location 固定使用 POSIX 分隔符；Windows 旧索引在打开时按 stale 重建。
- `conversation-history.ts` / `conversation-history-index.ts` 读日志、索引与游标；索引可重建，日志是事实来源。
- 同一条消息/历史分页的身份、继承与 fork 边界在读取时重验授权。

## 备份与恢复

- `local-backup.ts` 使用 `BACKUP_FORMAT = 5`，打包已提交状态及引用 Blob/图片，校验大小、哈希、归属与引用闭合。
- 备份不包含模型凭据、可重建缓存或外部授权目录原始文件。
- 恢复写入新的隔离目录并生成待审查标记；不自动激活目录授权或执行所有权。
- 旧 `conversation-v1` Profile 启动时整体归档为同级备份目录后重新初始化；未知格式或缺少 marker 的数据保留并报错。

## 故障注入与测试

- 损坏/部分写/磁盘失败通过 `DurableStore` 故障注入测试覆盖。
- Golden/格式测试位于 `storage`、`session-journal`、`conversation-history` 相关测试文件。
- 真实 Electron 持久化与重启冒烟：`pnpm test:storage`。

ADR：[ADR-0004](../adr/0004-storage-format-backup-and-recovery.md)、[ADR-0005](../adr/0005-session-journal-and-history-pagination.md)。
