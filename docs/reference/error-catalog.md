# 错误目录

错误分类由 `kernel/errors/domain-error.ts` 定义，`storage/local-error.ts` 保留兼容导出。

| 分类（domainCategory） | 类                        | 对 Renderer 的表现                                                              | 说明                                                                                                                      |
| ---------------------- | ------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `local-operation`      | `LocalOperationError`     | 保留消息（经 IPC 边界脱敏）                                                     | 明确可公开的本地操作失败；子类可使用自定义 `code` 字段（如 `GoalError`、`ImageAttachmentError`）                          |
| `operation-cancelled`  | `OperationCancelledError` | “操作已取消。”                                                                  | 用户拒绝/取消受信任确认；安全当作普通取消                                                                                 |
| `model-unavailable`    | `ModelUnavailableError`   | 保留消息                                                                        | 模型不可用，不泄露 provider 细节                                                                                          |
| `revision-conflict`    | `RevisionConflict`        | “Revision conflict; reload the snapshot”                                        | DurableStore 乐观并发冲突                                                                                                 |
| `storage-recovery`     | `StorageRecoveryError`    | 保留消息与安全名称 `StorageRecoveryError`（Renderer 识别为 `storage-recovery`） | 存储冻结或未确认；全局错误横幅提供一次性“重新加载本机数据”，详见 [ADR-0040](../adr/0040-error-driven-storage-recovery.md) |
| `internal`             | 其他 Error                | 固定 fallback 文案                                                              | 未分类错误；路径、cause、堆栈只留 main 日志                                                                               |

## IPC 边界映射

`platform/ipc/ipc-registration.ts`：

- 默认 `IpcErrorBoundary` 只透传 `LocalOperationError` 消息，其他错误统一返回：`本地操作未完成，请检查授权、文件格式、限额或磁盘后重试。`
- 对 `StorageRecoveryError`（`domainCategory='storage-recovery'`）仅在跨进程 IPC 传输层附加安全名称 `StorageRecoveryError`，供 Renderer `ipcErrorCode` 识别；不接受 Renderer 内未包装错误的 `error.name`，也不靠消息文案子串判断。
- `preserveCause` 仅用于 main 内部诊断，不跨进程暴露 cause。
- 调用来源、senderFrame、可信 URL 或参数个数不符 → 拒绝为 `Unauthorized local resource request`（不会进入领域）。

## 领域自定义错误

- `ToolExecutionError(code, message)`：工具执行稳定错误码，供工具结果与重试判断。
- `BrowserError` / `ForgeError` / `FilePreviewError` / `RuntimeResourceError` / `Win32Error` 由对应适配器转换为可公开消息后再跨越 IPC。
- `ScheduleInputError` / `TeamError` / `WorkflowError` / `ValidationError` 位于 `packages/shared`，由 DTO 校验/共享逻辑抛出。

## 插件兼容与安装错误

外部 Agent Plugins 操作在 main 产生可公开消息并以 `PluginReceipt.error.code`（如 `inspect-failed`、`install-failed`、`interrupted`）或结构化兼容性报告（`unsupported` / `ignored` / `conflict`）呈现；路径穿越、符号链接、硬链接、未知 schema 版本、包内容漂移与技能重名直接拒绝，不进入组件发现。插件 MCP 名称冲突（手动/插件）同时拒绝安装、启用或保存并列出冲突名称。具体契约见 [ADR-0030](../adr/0030-agent-plugins-portable-runtime.md)。

## 日志字段约定

main 日志记录 `domainCategory`、操作名与上下文；不记录凭据、密钥、完整外部路径或未脱敏用户文本。`domainErrorCode(error)` 返回稳定分类。

本地诊断与日志遵循更严格的固定字段白名单与 token 脱敏（非 `[a-zA-Z0-9._:-]` 的值一律 `redacted`），字段与使用方式见 [诊断字段](./diagnostics.md)。诊断不替代上述 main 日志；诊断导出不包含会话正文和工具原始结果。
