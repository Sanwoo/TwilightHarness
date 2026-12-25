# ADR-0027: 精简 CI 定时任务与 PR 三平台矩阵

- 状态：已接受
- 日期：2026-12-25
- 影响范围：`.github/workflows/delivery.yml`、`.github/workflows/dependency-policy.yml`、`.github/workflows/nightly.yml`（删除）、`AGENTS.md`、`README.md`、`docs/architecture/{testing,performance}.md`、`docs/runbooks/{build-and-package,development,release-checklist,troubleshooting}.md`；部分取代 [ADR-0009](0009-testing-strategy-and-quality-gates.md)、[ADR-0010](0010-packaging-runtime-supply-chain.md)、[ADR-0012](0012-performance-budgets-and-diagnostics.md)、[ADR-0021](0021-three-platform-ci-test-matrix.md) 与 [ADR-0024](0024-ci-gate-layering.md) 中的 CI 调度约定。

## 背景

当前 CI 在正确性门禁之外保留了多类风格、统计与重复验证任务：

- Nightly `hygiene` 执行 `check:unused`、`check:comments`、`check:maintainability`、`check:duplication`，主要衡量文档格式、文件/函数规模与重复率，维护 allowlist/阈值成本较高，抓到的真实运行事故有限。
- Nightly `performance` 在共享 runner 上测 Electron 启动/内存与共享微基准，硬件与负载噪声大，失败难以稳定复现。
- Nightly `mutation` 运行 45 分钟 Stryker；没有稳定的结果评审与修复闭环时，产物容易被忽略。
- PR 的三平台 `test` 矩阵让 macOS/Windows 也运行完整 `test:storage` 与 `test:workbench`，和 Linux 重复验证大部分相同业务逻辑；`dependency-policy.yml` 在 PR 上同时运行 `check:audit`，与 `dependency-review-action` 的 PR 漏洞增量检查及 `security.yml` 的定时审计重复。
- 每次 push 到 `master` 构建三平台安装包仍保留：它直接验证打包、SBOM 与 `auditPackage`，是交付链路的核心验证。

## 决策

- **删除 `.github/workflows/nightly.yml`**：不再在 CI 中定时运行 `hygiene`、`performance` 与 `mutation`。相关根命令保留为本地/发布前手动检查，不删除脚本、配置与基线文件。
- **收窄 PR 三平台矩阵**：
  - PR 上 `ubuntu-24.04` 运行 `pnpm test:coverage`、`pnpm test:storage`、`pnpm test:workbench`，保留完整 Linux 反馈与工作区覆盖率基线；
  - PR 上 `macos-15` / `windows-2022` 只运行 `pnpm test`，保留平台特定单元/集成测试（含 Windows 沙箱测试）；
  - `push` 到 `master` 或 `workflow_dispatch` 时，三平台都追加 `test:storage` 与 `test:workbench`，全量矩阵通过后才触发三平台 `package` 与安装包构建（保留既有 `package` 触发方式）。
- **依赖审计去重**：`dependency-policy.yml` 在依赖清单/锁文件变化时只执行 `pnpm check:licenses`；PR 漏洞增量由 `security.yml` 的 `dependency-review-action` 负责，`pnpm check:audit` 保留在 `security.yml` 的每周定时与手动触发中。
- **不变量**：`quality` job 的 lint、typecheck、build、`check:architecture`、`check:bundle-budget` 不变；三平台 `test` 全部通过后才开始 `package` 不变；PR 的 gitleaks、dependency-review 与定时 CodeQL/audit 不变；`pnpm test:coverage` 的工作区整体覆盖率阈值不变。

## 替代方案

- **保留全部 Nightly 任务**：可得到周期性风格/性能趋势，但共享 runner 噪声与 allowlist 维护成本高于可行动价值，不采用。
- **同时删除手动脚本、allowlist 与性能基线**：会失去发布前排查与基准能力；保留脚本作为手动命令可避免 CI 常驻成本，同时保留按需使用价值，不采用删除方案。
- **将三平台冒烟全部移到 Nightly**：Nightly workflow 已删除，且 Linux PR 应立即验证 Electron 冒烟；采用“Linux PR 全量 + master/workflow_dispatch 三平台全量”的折中方案，不采用全部移到定时。
- **把打包也改为仅 tag/手动触发**：可降低 master 构建成本，但会延迟打包链路持续验证；按当前决策保留每次 master 推送的 `package` 验证，后续如有成本需要再单独修订。

## 后果

- 正向：PR 的 macOS/Windows 运行时间显著下降；不再维护持续失败的 Nightly 统计/性能/变异告警；依赖漏洞审计不再在 PR 重复执行；关键 Linux 冒烟、三平台单元测试、覆盖率基线、安全扫描与 master 三平台打包仍然保留。
- 成本与风险：macOS/Windows 的 `test:storage`/`test:workbench` 回归要到 master 推送或手动触发才暴露，PR 阶段覆盖依赖 Linux 冒烟与平台单元测试；风格/维护性、性能与变异指标不再自动门禁，需要发布前按清单手动执行。
- 不变量：未签名安装包仍由 `package` job 在三平台生成并审计；`security.yml` 的 PR 安全检查与 push master/定时/手动触发的 CodeQL、audit 不受影响；手动命令与基线文件保留在仓库中，文档明确标注为手动/发布前执行。

## 验证

`.github/workflows/{delivery,dependency-policy,security}.yml`（并确认 `nightly.yml` 已删除）、`pnpm lint`、`pnpm check:docs`、`pnpm test:scripts`、`pnpm test`、`pnpm test:coverage`、`pnpm build`、`docs/architecture/{testing,performance}.md`、`docs/runbooks/{build-and-package,development,release-checklist,troubleshooting}.md`、`AGENTS.md`、`README.md`。
