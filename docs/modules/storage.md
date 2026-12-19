# 模块：storage

**责任范围**：Profile 持久化基础设施：DurableStore、envelope、原子 JSON、文件摘要、路径 containment、凭据存储、备份/恢复、runtime probe 存储、本地错误兼容导出。
**不拥有**：业务 schema（各领域/profile）、Electron 窗口与生命周期（app）。

## 关键文件

- `durable-store.ts`：revision 冲突、临时文件原子替换、onWriteFailure 冻结与恢复。
- `envelope.ts` / `storage-format.ts`：版本化编解码与格式登记。
- `atomic-json.ts` / `fs-sync.ts` / `file-digest.ts`：同步持久化与哈希。
- `local-files.ts`：Blob 导入限额、读取、目录授权目标。
- `local-backup.ts`：format 5 备份、校验与隔离恢复。
- `credential-storage.ts`：受保护存储探测与加解密接口。
- `runtime-probe-checkpoints.ts` / `runtime-probe-store.ts`：探针检查点。
- `profile-storage-schema.ts`、`project-state.ts`、`ui-preferences.ts`：Profile 业务 schema/状态辅助。

## 不变量

- 写入失败冻结存储，必须显式 `recover()` 核对；释放失败保留游标、不重复 close。
- 备份校验大小/哈希/归属/引用闭合；恢复不自动激活目录授权或执行所有权。
- 不迁移未知格式；旧 `conversation-v1` 归档后重新初始化。
- 路径 containment 检查覆盖符号链接/逃逸。

## 测试入口

`profile-storage.test.ts`、`conversation-history.test.ts`、`session-journal.test.ts`、`resource-reader.test.ts`、`pnpm test:storage`。

文档：[存储与恢复](../architecture/storage-recovery.md)、[存储布局](../reference/storage-layout.md)。
