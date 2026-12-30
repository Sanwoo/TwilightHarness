# 性能预算

性能治理采用“确定性预算进 PR、统计型基线与变异测试作为本地/发布前手动检查”的分层方式，避免共享 CI runner 抖动阻塞日常提交；原 Nightly 任务已由 [ADR-0027](../adr/0027-trim-ci-and-nightly-jobs.md) 移除。

## 渲染产物预算（PR）

`pnpm build` 后执行 `pnpm check:bundle-budget`。脚本读取 `apps/renderer/dist/.vite/manifest.json` 与对应资产，使用 Node 内置 `gzip` 统计 JS/CSS 的 gzip 大小，并与 `scripts/bundle-budget.json` 比较：

| 指标                      | 当前预算 |
| ------------------------- | -------- |
| 总 JS/CSS gzip            | 1010 KiB |
| 最大单 chunk gzip         | 140 KiB  |
| markdown-vendor 分组 gzip | 50 KiB   |

报告写入 `apps/renderer/coverage/bundle-report.json` 并随 CI 产物上传。预算来自当前基线加安全余量；优化或新增依赖后按下文规则收紧。2026-12-30 将非 shadcn 渲染器源码与共享复合组件纳入 React Compiler 覆盖并移除手动 `memo`/`useMemo`/`useCallback` 后，编译器自动生成的缓存代码使总 gzip 实测为 1000.5 KiB，因此总预算由 980 KiB 上调至 1010 KiB。

## 共享逻辑微基准（手动/发布前）

`pnpm test:perf:shared` 运行 `scripts/perf/shared-logic.mjs`，使用 Node 内置 `performance.now()`，每个场景预热 2 次、采样 5 次取中位数，不依赖额外基准框架。场景：

- `schedule-cron-200`：200 次 cron occurrence 解析（时区与 DST 语义）。
- `schedule-daily-dst-500`：500 次跨 DST 的每日 occurrence。
- `canonical-json-2000-turns-x50` / `snapshot-json-2000-turns-x50`：2000 条会话历史的确定性序列化/快照校验（大历史数据形状代理指标）。

基线为版本 2 的按平台映射（`baselines["<platform>-<arch>"]`），每项记录 `nodeVersion`、`environment`、`recordedAt` 与场景结果，默认容差比例 `toleranceRatio: 2.5`；只有存在当前平台基线时才进行回归比较，首次在某平台运行且无基线时只生成报告并提示在该平台记录基线，避免跨平台 CPU 差异误报。超限即失败。当前已登记 `darwin-arm64`（本机）与 `linux-x64`（标准 `node:24.22.1-bookworm` linux/amd64 容器采样）基线；若运行环境 CPU 存在漂移，可在目标机器执行 `node scripts/perf/shared-logic.mjs --environment=<env> --update-baseline` 更新对应平台基线（保留其他平台条目）并在 PR 说明硬件与原因。报告写入 `coverage/benchmark-shared.json`，包含平台、Node 版本、环境、是否参与比较与结果。

## Electron 启动与内存冒烟（手动/发布前）

`pnpm test:perf:desktop` 运行 `apps/desktop/scripts/performance.ts`：离线启动正式生产入口（真实 main/preload/renderer；不装配测试 Harness，也不存在模拟模式选择器），测量：

- 进程启动到 `window.harness` 可用（`startupToHarnessMs`）；
- 到应用壳稳定可交互标记 `[data-app-ready="true"]` 可见（`startupToInteractiveMs`），并断言页面不存在“模拟模式”按钮；
- Electron `app.getAppMetrics()` 的主进程/单个 Renderer/总工作集内存。

初始绝对上限写在脚本内（启动 15s/20s，主进程 512MB，Renderer 1024MB，总 1536MB），用于拦截极端退化；报告写入 `apps/desktop/coverage/performance-report.json`，由本地/发布前手动运行生成并按需归档。稳定 1–2 个迭代后再按中位数与相对基线收紧。

## 大历史与 IPC

大历史会话的渲染/分页延迟由现有 Renderer 浏览器交互测试与 B01 工作台场景覆盖回归；纯逻辑历史序列化由共享微基准量化。后续若补充合成大 Profile 的真实 Electron 分页基准，应沿用同一 JSON 报告与容差规则。

## 调整规则

- 预算调整必须在 PR 中记录测量环境、当前值与原因；只为真实性能改进或依赖变更导致的合理变化上调。
- 性能失败先区分绝对预算超限与相对基线容差超限；禁止以重跑掩盖持续退化。
- 不得通过关闭预算检查、跳过手动性能检查或忽略性能报告来“修复”失败。

ADR：[ADR-0012](../adr/0012-performance-budgets-and-diagnostics.md)。
