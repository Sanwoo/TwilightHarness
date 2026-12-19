# 依赖漏洞审计策略

依赖漏洞由 `pnpm check:audit` 校验：脚本执行 `pnpm audit --prod --json`，对 JSON 结果做结构化判定，并读取 `scripts/audit-allowlist.json` 中的已复核例外。

## 阻塞规则

- 只阻塞 `high` 与 `critical` 级别漏洞；`low` / `moderate` 仅出现在 `pnpm audit` 报告中，不单独失败。
- 无法取得合法 `pnpm audit` JSON（命令失败、输出非 JSON、网络/registry 错误）时 fail-closed，退出码非零。
- 默认不允许漏洞通过；发现新的高危/严重漏洞时优先通过 pnpm override 升级补丁版本，或移除/替换依赖。

## 临时例外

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

## CI 使用

`.github/workflows/security.yml` 在 PR、`master` 推送与每周定时任务执行 `pnpm check:audit`；PR 同时执行 `actions/dependency-review-action` 检查新增/变更依赖。相关约束见 [ADR-0010](../adr/0010-packaging-runtime-supply-chain.md)。

验证：`pnpm check:audit`、`pnpm test:scripts`。
