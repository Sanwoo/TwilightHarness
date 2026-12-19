# ADR-0004: 存储格式、备份与恢复

- 状态：已接受
- 影响范围：`storage/`、`profile/directory.ts`、`app/recovery.ts`

## 背景

Profile 内包含项目、授权、草稿、附件与执行设置等互为引用的数据；半写、损坏或误删会破坏可恢复性。旧版本格式不能静默覆盖。

## 决策

- 格式版本集中登记在 `storage/storage-format.ts`：`PROFILE_FORMAT = conversation-v2`、`BACKUP_FORMAT = 5`、`DURABLE_STORE_VERSION = 1`。
- `storage/envelope.ts` 单点编解码；`DurableStore` 使用 revision 冲突检测、原子替换与 `onWriteFailure` 冻结。
- 写入失败触发冻结，需显式 `recover()` 核对磁盘并重新分配 scope/generation。
- 备份打包已提交状态与被引用 Blob/图片，验证大小、哈希、归属与引用闭合；恢复写入隔离目录并保留待审查标记，不自动激活权限。
- 不迁移未知历史格式；旧 `conversation-v1` 归档后重新初始化。

## 不做什么

不改变已发布格式语义；新格式仅加法迁移并保留旧读取能力；不包含模型凭据或可重建缓存。

## 后果

- 正向：磁盘状态可验证、可恢复、可审计。
- 成本：新字段需同步 schema、golden fixture 与备份校验。
- 不变量：写入失败后拒绝新操作；释放失败保留游标，已关闭 store 不重复关闭。

## 验证

`profile-storage.test.ts`、`conversation-history.test.ts`、`session-journal.test.ts`、`pnpm test:storage`。
