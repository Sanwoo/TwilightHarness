# ADR-0012: 性能预算与本地诊断可观测性

- 状态：已接受；性能基线执行方式部分已被 [ADR-0027](0027-trim-ci-and-nightly-jobs.md) 取代
- 影响范围：`scripts/check-bundle-budget.mjs`、`scripts/perf/shared-logic.mjs`、`apps/desktop/scripts/performance.ts`、`apps/desktop/src/app/diagnostics*.ts`、`apps/desktop/src/app/diagnostics-menu.ts`、`apps/desktop/src/execution/runtime/otlp-exporter.ts`、`apps/desktop/src/platform/ipc/ipc-observer.ts`

## 背景

项目已有 OTLP 显式同意导出、任务指标投影、错误目录与排障手册，但缺少确定性的渲染产物预算、共享纯逻辑与 Electron 启动/内存基线，以及本地脱敏诊断快照与导出；导出器丢弃/失败与 IPC 拒绝等运行期信号没有统一汇点。

## 决策

- 渲染产物预算：`pnpm build` 后运行 `check:bundle-budget`，读取 Vite manifest 统计 JS/CSS gzip 总量、最大 chunk 与 markdown-vendor 分组；预算存于 `scripts/bundle-budget.json`，按实测基线加余量并在优化后收紧。报告写入 `apps/renderer/coverage/bundle-report.json` 并随 CI 产物上传。
- 共享逻辑微基准：`scripts/perf/shared-logic.mjs` 使用 Node 内置计时，覆盖 cron/daily occurrence、canonical JSON 与 snapshot JSON；基线存于 `scripts/benchmark-baseline.json`（含容差比例），Nightly 运行并在超限时失败，输出 `coverage/benchmark-shared.json`。
- Electron 性能冒烟：`apps/desktop/scripts/performance.ts` 离线启动真实生产构建，测量 harness ready、可交互启动、主进程/Renderer/总内存，输出 `apps/desktop/coverage/performance-report.json`；绝对上限暂定宽松并在 Nightly 运行，稳定后收紧。
- 本地诊断：
  - `app/diagnostics.ts` 维护启动标记、版本/平台、应用与 Runtime 状态、内存内计数、最近 50 条错误与导出器健康统计；`exportBundle` 原子写入脱敏 JSON。
  - `app/diagnostics-log.ts` 在 Profile userData `logs/` 下写入固定字段 JSONL，大小上限与轮转，只接受 allowlist 标量；任何包含路径分隔符、空白或非 token 字符的值替换为 `redacted`。
  - `platform/ipc/ipc-observer.ts` 提供可选 observer，`ipc-registration.ts` 在不影响错误语义前提下汇报 `rejected`/`failed` 计数；不传递载荷参数。
  - `app/diagnostics-menu.ts` 仅在 main 原生维护菜单提供“查看诊断摘要…”与“导出诊断信息…”，Renderer 不接收原始路径或未脱敏数据。
  - OTLP 导出器新增 `delivered/failed/dropped/pending` 计数并暴露 `piExporterStatistics()`；继续遵守显式同意、固定字段、HMAC 化身份、有界超时与不阻塞不变量。

## 后果

- 正向：性能回归可量化、可追溯；排障不再只依赖终端日志，诊断包可脱敏导出且不扩充 Renderer 权限。
- 成本：Nightly 运行性能与变异任务；新增诊断代码需保持有界、脱敏并补测试；诊断字段变更需同步 `docs/reference/diagnostics.md`。
- 不变量：诊断与日志不得包含凭据、会话正文、工具原始参数或未脱敏路径；OTLP 导出不得因诊断失败而阻塞执行；性能预算调整须在 PR 说明原因。

## 验证

`pnpm check:bundle-budget`、`pnpm test:perf:shared`、`pnpm test:perf:desktop`、`apps/desktop/test/diagnostics.test.ts`、`pnpm test:scripts`、`.github/workflows/nightly.yml`、`docs/architecture/performance.md`、`docs/reference/diagnostics.md`。
