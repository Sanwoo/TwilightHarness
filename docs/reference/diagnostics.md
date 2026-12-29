# 本地诊断

主进程维护一组有界、脱敏的本地诊断信息，用于排障与支持，不向 Renderer 暴露原始路径、配置或会话内容。

## 诊断快照字段

`DiagnosticSnapshot`（`apps/desktop/src/app/diagnostics.ts`）：

| 字段            | 内容                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `schemaVersion` | 固定 `1`，结构变更时递增                                                                               |
| `versions`      | 应用版本与 Electron/Node/Chrome 版本                                                                   |
| `platform`      | `platform` / `arch` / OS release                                                                       |
| `state`         | 应用 phase、Runtime phase、Profile ready、活动日程数量                                                 |
| `startup`       | 启动标记耗时（ms）：`module-loaded`、`app-ready`、`profile-ready`、`window-ready` / `background-ready` |
| `counters`      | 内存内计数：`ipcRejected`、`ipcFailed`、`recordedErrors` 及其他显式增量                                |
| `exporter`      | OTLP 导出器 `enabled/pending/delivered/failed/dropped`（不含端点或凭据）                               |
| `recentErrors`  | 最近 50 条脱敏错误行：时间、`domainCategory`、`code`、`operation`                                      |

诊断日志写入当前 Profile userData 下的 `logs/`（默认单文件 1MB、保留 3 个轮转文件），仅允许 `domainCategory`、`operation`、`code`、`status`、`phase`、`durationMs`、`count` 字段。所有字符串值经 token 校验：包含路径分隔符、空白或其他非 `[a-zA-Z0-9._:-]` 字符时替换为 `redacted`；任意消息、载荷、凭据、URL 或路径不会写入诊断日志。

## 使用方式

- 应用菜单 → 维护项 → **查看诊断摘要…**：原生对话框展示版本、平台、状态、启动耗时、计数、OTLP 健康与最近错误数量。
- 应用菜单 → 维护项 → **导出诊断信息…**：选择保存位置，原子写入 JSON（`snapshot` + 最近 200 条有界日志），文件权限 `0600`（POSIX）。
- 导出失败只显示固定通用错误，不向 UI 回传原始异常或路径。
- 诊断写入失败不会影响应用主流程；IPC 错误语义不受诊断 observer 影响。

## 与错误目录的关系

`domainCategory` 与 `code` 遵循 `docs/reference/error-catalog.md` 的稳定分类；未分类内部错误记为 `internal`。IPC 拒绝/失败仅计数与记录固定通道名，不记录参数载荷。错误目录中的敏感信息约束同样适用于诊断与日志。

## 验证与排障

- 单元测试：`apps/desktop/test/diagnostics.test.ts` 覆盖 token 脱敏、日志字段过滤、轮转上限、错误环形缓冲、bundle 导出与 OTLP 计数器。
- 排障步骤见 `docs/runbooks/troubleshooting.md`。

ADR：[ADR-0012](../adr/0012-performance-budgets-and-diagnostics.md)。
