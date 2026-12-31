# 错误、诊断与供应链策略

## 错误目录

错误分类由 `kernel/errors/domain-error.ts` 定义，`storage/local-error.ts` 保留兼容导出。

| 分类（domainCategory） | 类                        | 对 Renderer 的表现                                                              | 说明                                                                                                                            |
| ---------------------- | ------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `local-operation`      | `LocalOperationError`     | 保留消息（经 IPC 边界脱敏）                                                     | 明确可公开的本地操作失败；子类可使用自定义 `code` 字段（如 `GoalError`、`ImageAttachmentError`）                                |
| `operation-cancelled`  | `OperationCancelledError` | “操作已取消。”                                                                  | 用户拒绝/取消受信任确认；安全当作普通取消                                                                                       |
| `model-unavailable`    | `ModelUnavailableError`   | 保留消息                                                                        | 模型不可用，不泄露 provider 细节                                                                                                |
| `revision-conflict`    | `RevisionConflict`        | “Revision conflict; reload the snapshot”                                        | DurableStore 乐观并发冲突                                                                                                       |
| `storage-recovery`     | `StorageRecoveryError`    | 保留消息与安全名称 `StorageRecoveryError`（Renderer 识别为 `storage-recovery`） | 存储冻结或未确认；全局持久错误 toast 提供一次性“重新加载本机数据”，详见 [ADR-0004](../adr/0004-storage-journal-and-recovery.md) |
| `internal`             | 其他 Error                | 固定 fallback 文案                                                              | 未分类错误；路径、cause、堆栈只留 main 日志                                                                                     |

### IPC 边界映射

`platform/ipc/ipc-registration.ts`：

- 默认 `IpcErrorBoundary` 只透传 `LocalOperationError` 消息，其他错误统一返回：`本地操作未完成，请检查授权、文件格式、限额或磁盘后重试。`
- 对 `StorageRecoveryError`（`domainCategory='storage-recovery'`）仅在跨进程 IPC 传输层附加安全名称 `StorageRecoveryError`，供 Renderer `ipcErrorCode` 识别；不接受 Renderer 内未包装错误的 `error.name`，也不靠消息文案子串判断。
- 模型 IPC 使用通用 fallback `模型操作未完成，请刷新设置后重试。`，仅透传显式公开的模型错误（`ModelPublicError` 标记的模型发现/校验精简原因、模型不可用、取消确认“操作已取消。”与白名单模型状态提示）；压缩、上游与内部 `LocalOperationError` 及其他错误统一返回 fallback。
- `preserveCause` 仅用于 main 内部诊断，不跨进程暴露 cause。
- 调用来源、senderFrame、可信 URL 或参数个数不符 → 拒绝为 `Unauthorized local resource request`（不会进入领域）。

### 领域自定义错误

- `ToolExecutionError(code, message)`：工具执行稳定错误码，供工具结果与重试判断。
- `BrowserError` / `ForgeError` / `FilePreviewError` / `RuntimeResourceError` / `Win32Error` 由对应适配器转换为可公开消息后再跨越 IPC。
- `ScheduleInputError` / `TeamError` / `WorkflowError` / `ValidationError` 位于 `packages/shared`，由 DTO 校验/共享逻辑抛出。

### 插件兼容与安装错误

外部 Agent Plugins 操作在 main 产生可公开消息并以 `PluginReceipt.error.code`（如 `inspect-failed`、`install-failed`、`interrupted`）或结构化兼容性报告（`unsupported` / `ignored` / `conflict`）呈现；路径穿越、符号链接、硬链接、未知 schema 版本、包内容漂移与技能重名直接拒绝，不进入组件发现。插件 MCP 名称冲突（手动/插件）同时拒绝安装、启用或保存并列出冲突名称。具体契约见 [ADR-0030](../adr/0030-plugins-and-extensions.md)。

### 日志字段约定

main 日志记录 `domainCategory`、操作名与上下文；不记录凭据、密钥、完整外部路径或未脱敏用户文本。`domainErrorCode(error)` 返回稳定分类。

本地诊断与日志遵循更严格的固定字段白名单与 token 脱敏（非 `[a-zA-Z0-9._:-]` 的值一律 `redacted`）；诊断不替代上述 main 日志，诊断导出不包含会话正文和工具原始结果。

## 本地诊断

主进程维护一组有界、脱敏的本地诊断信息，用于排障与支持，不向 Renderer 暴露原始路径、配置或会话内容。

### 诊断快照字段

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

### 使用方式

- 应用菜单 → 维护项 → **查看诊断摘要…**：原生对话框展示版本、平台、状态、启动耗时、计数、OTLP 健康与最近错误数量。
- 应用菜单 → 维护项 → **导出诊断信息…**：选择保存位置，原子写入 JSON（`snapshot` + 最近 200 条有界日志），文件权限 `0600`（POSIX）。
- 导出失败只显示固定通用错误，不向 UI 回传原始异常或路径。
- 诊断写入失败不会影响应用主流程；IPC 错误语义不受诊断 observer 影响。

`domainCategory` 与 `code` 遵循本文错误目录中的稳定分类；未分类内部错误记为 `internal`。IPC 拒绝/失败仅计数与记录固定通道名，不记录参数载荷。错误目录中的敏感信息约束同样适用于诊断与日志。

验证：`apps/desktop/test/diagnostics.test.ts` 覆盖 token 脱敏、日志字段过滤、轮转上限、错误环形缓冲、bundle 导出与 OTLP 计数器。排查步骤见 [开发与故障排查 Runbook](../runbooks/development.md)。

ADR：[ADR-0009](../adr/0009-testing-ci-and-quality-gates.md)。

## 许可证策略

依赖许可证由 `pnpm check:licenses` 在本地与 CI 执行校验：读取 `pnpm licenses list --json`，按 `scripts/license-policy.json` 评估 SPDX 表达式（`OR` 分支任一可接受则通过对应分支，`AND` 需全部可接受）。

### 允许的许可证

宽松许可证可按常规使用：`0BSD`、`Apache-2.0`、`BlueOak-1.0.0`、`BSD-2-Clause`、`BSD-3-Clause`、`CC0-1.0`、`CC-BY-4.0`、`ISC`、`MIT`、`Python-2.0`、`Unlicense`、`WTFPL`。

弱 copyleft：`MPL-2.0` 允许用于 axe-core、lightningcss 等文件级 copyleft 组件；分发时保留许可证与源码获取方式，不修改其源码。

### 复核例外

`LGPL-3.0-or-later` 仅允许匹配 `^@img/sharp-libvips-` 的原生二进制包：随 sharp 安装包动态加载，不修改 LGPL 组件源码；发布时保留许可证与可替换说明。升级 sharp 或改变原生二进制安装方式时需复核该例外是否可移除。

### 处理新许可证

- 出现未列出的许可证或新的 copyleft 包时 `pnpm check:licenses` 失败并列出包名、版本与许可证。
- 评估是否替代依赖；确需保留时，先评审再在 `scripts/license-policy.json` 添加带 `packagePattern`、`reason`、`cleanup` 的最小范围例外，避免按整类许可证放行。策略脚本会校验字段非空与正则合法。
- 未知/缺失许可证一律视为不合规，不得静默忽略。
- 许可证变更记录在 PR 说明与必要的 ADR 更新中。
- OpenCode v2.6.6 websearch provider 实现按 MIT 许可证复制到 `apps/desktop/src/capabilities/web/opencode/` 并保留 `LICENSE`；不引入 Effect 作为依赖。
- 第三方底层库替换清单与供应链说明见 [ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)：`agent-desktop`（Apache-2.0，发布前复核上游 LICENSE 文件）、`@deepseek-ai/dsh-sandbox-windows-acl`（BSD-3-Clause）、`@js-temporal/polyfill`（ISC）、`croner`（MIT）、`@earendil-works/pi-codemode`/`quickjs-wasi`（MIT）、`@tanstack/react-virtual`（MIT）；打包通知见 `apps/desktop/src/platform/resources/THIRD-PARTY-NOTICES.md`。

相关文档：[ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)、[构建与发布](../runbooks/release.md)。

## 依赖漏洞审计策略

依赖漏洞由 `pnpm check:audit` 校验：脚本执行 `pnpm audit --prod --json`，对 JSON 结果做结构化判定，并读取 `scripts/audit-allowlist.json` 中的已复核例外。

### 阻塞规则

- 只阻塞 `high` 与 `critical` 级别漏洞；`low` / `moderate` 仅出现在 `pnpm audit` 报告中，不单独失败。
- 无法取得合法 `pnpm audit` JSON（命令失败、输出非 JSON、网络/registry 错误）时 fail-closed，退出码非零。
- 默认不允许漏洞通过；发现新的高危/严重漏洞时优先通过 pnpm override 升级补丁版本，或移除/替换依赖。

### 临时例外

`scripts/audit-allowlist.json` 为数组，每一项必须包含：

| 字段       | 约束                                                             |
| ---------- | ---------------------------------------------------------------- |
| `advisory` | GitHub Advisory ID（如 `GHSA-xxxx-xxxx-xxxx`）或数字 advisory ID |
| `package`  | 受影响包名，必须与 advisory 完全匹配                             |
| `reason`   | 非空原因说明                                                     |
| `reviewBy` | `YYYY-MM-DD` 复核截止日期（含当天），过期后例外失效并恢复阻塞    |

- 缺少字段、包名为空、日期格式非法或无效日历日期会直接判为配置错误并失败。
- 过期的例外不会静默生效：对应 advisory 会被重新列为 violation；即使该 advisory 当前未命中，过期条目也会作为阻塞失败，输出中提示 `reviewBy` 已过期。
- 当前未命中且仍在有效期内的 allowlist 条目会输出警告，提醒清理。
- 不允许在脚本外或 CI 中静默忽略漏洞；新增例外必须在 PR 中说明风险与修复计划。

### CI 使用

`.github/workflows/security.yml` 仅在每周定时与 `workflow_dispatch` 手动触发时执行 `pnpm check:audit`；`actions/dependency-review-action` 仅在 PR 检查新增/变更依赖；CodeQL 在非 PR 事件（push `master`、每周定时与手动触发）运行；gitleaks 在 PR、push `master`、定时与手动触发的全部事件运行。相关约束见 [ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)。

验证：`pnpm check:audit`、`pnpm test:scripts`。
