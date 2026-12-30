# 模块：storage

**责任范围**：Profile 持久化基础设施：DurableStore、envelope、原子 JSON、文件摘要、路径 containment、凭据存储、备份/恢复、runtime probe 存储、本地错误兼容导出。
**不拥有**：业务 schema（各领域/profile）、Electron 窗口与生命周期（app）。

## 关键文件

- `durable-store.ts`：revision 冲突、临时文件原子替换、onWriteFailure 冻结与恢复。
- `envelope.ts` / `storage-format.ts`：版本化编解码与格式登记。
- `atomic-json.ts` / `fs-sync.ts` / `file-digest.ts`：同步持久化与哈希。
- `local-files.ts`：Blob 导入限额、读取、目录授权目标与项目文件夹名校验。
- `local-backup.ts`：format 5 备份、校验与隔离恢复。
- `credential-storage.ts`：受保护存储探测与加解密接口；模型 Provider（`models.json`）与 Web 搜索（`web-search.json`）的明文 API Key 不走此接口，由各自服务直接保存在 Profile 本机配置文件中（见 [ADR-0038](../adr/0038-model-key-storage-without-session-toggle.md)、[ADR-0045](../adr/0045-web-search-plaintext-key-and-settings-simplification.md)）。
- `runtime-probe-checkpoints.ts` / `runtime-probe-store.ts`：Runtime probe 检查点存储（`shell-state.json`，仅用于自动化测试与内部排障，设置页不展示探针入口）。
- `profile-storage-schema.ts`、`project-state.ts`、`ui-preferences.ts`：Profile 业务 schema/状态辅助；项目打开文件夹时原子创建项目、首条目录授权与只读文件夹摘要（`folder`），同一规范文件夹复用已有项目，见 [ADR-0015](../adr/0015-folder-anchored-project-entry.md)。`local-files.ts` 的 `deleteBlob` 仅删除经项目命名空间校验的不可变 artifact；会话删除的墓碑与独占 Blob 清理见 [ADR-0016](../adr/0016-permanent-session-delete.md)。`web-search` 设置存储使用显式 `key: string|null` 明文保存搜索 API Key（`0600` 文件、不进入备份），兼容旧 DeepSeek Messages 配置并迁移到通用搜索 provider，旧 `encrypted` 密文归一化丢弃为 `key: null`，见 [ADR-0017](../adr/0017-open-web-search-and-custom-search-provider.md) 与 [ADR-0045](../adr/0045-web-search-plaintext-key-and-settings-simplification.md)。

## 不变量

- 写入失败冻结存储，必须显式 `recover()` 核对；释放失败保留游标、不重复 close。
- 备份校验大小/哈希/归属/引用闭合；恢复不自动激活目录授权或执行所有权。
- 不迁移未知格式；旧 `conversation-v1` 归档后重新初始化。旧 Profile 的已移除设置字段在打开时由领域校验归一化：执行设置删除 `maxParallelToolCalls`、`allowParallelInProgress` 与 `userQuestions`，忽略旧的最大活跃子代理/最大嵌套深度并固定回填为 `64` / `2`，界面偏好删除已退役的 `density`（紧凑布局固定为默认，不再可通过偏好切换），模型 Provider 删除 `listing`/`retryPolicy`/`modelsMaxAgeMs` 以及旧 `encrypted` 密文并将缺失的 `key` 置 `null`，Web 搜索删除旧 `encrypted` 密文并将缺失的 `key` 置 `null`；`DurableStore` 磁盘漂移校验与备份收集均比较归一化后的已确认状态，使首次确认写入安全落盘清理旧字段，见 [ADR-0019](../adr/0019-settings-simplification.md)、[ADR-0038](../adr/0038-model-key-storage-without-session-toggle.md)、[ADR-0041](../adr/0041-remove-compact-layout-toggle.md)、[ADR-0042](../adr/0042-execution-settings-model-simplification.md) 与 [ADR-0045](../adr/0045-web-search-plaintext-key-and-settings-simplification.md)。旧任务的 `mode` 与 `ChatDocument.mode` 仅兼容读取，不删除字段、不新增迁移；产品写路径剥离 mode（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- 打开/恢复时修复中断任务与清理问题/审批在正式装配中跳过旧 fake 任务与会话，避免修改只读历史（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- 路径 containment 检查覆盖符号链接/逃逸。

## 测试入口

`profile-storage.test.ts`、`conversation-history.test.ts`、`session-journal.test.ts`、`resource-reader.test.ts`、`pnpm test:storage`。

文档：[存储与恢复](../architecture/storage-recovery.md)、[存储布局](../reference/storage-layout.md)。
