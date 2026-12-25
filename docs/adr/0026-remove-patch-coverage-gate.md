# ADR-0026: 移除补丁覆盖率门禁

- 状态：已接受
- 日期：2026-12-25
- 影响范围：`.github/workflows/delivery.yml`、`package.json`、`turbo.json`、`scripts/check-patch-coverage.mjs`、`scripts/coverage-allowlist.json`、`scripts/test/check-patch-coverage.test.mjs`、`docs/architecture/testing.md`、`AGENTS.md`、`README.md` 与运行手册；部分取代 [ADR-0009](0009-testing-strategy-and-quality-gates.md)、[ADR-0021](0021-three-platform-ci-test-matrix.md) 与 [ADR-0024](0024-ci-gate-layering.md) 中的补丁覆盖率要求。

## 背景

[ADR-0009](0009-testing-strategy-and-quality-gates.md) 引入 `check:patch-coverage`，对 PR 新增或修改的生产源码行要求 90% 命中，并用 `scripts/coverage-allowlist.json` 豁免无法被 Node LCOV 采集的 Electron IPC/preload、worker 子进程等接线。该门禁在实际运行中带来持续成本：

- Electron 接线、子进程与启动入口无法在 Node 覆盖率中映射，大量改动会逼迫维护者反复登记 allowlist，而不是改进行为测试。
- 大规模重构、拆函数或格式化会改变 diff 行号，但这些行可能没有新增运行时路径，patch coverage 会把无关改动计为未覆盖。
- 覆盖率只衡量“是否执行到”，无法证明断言有效；把注意力放在 diff 行比例上容易诱导刷行测试或维护豁免清单，而不是验证关键行为。
- 仓库已经通过各工作区整体覆盖率基线、三平台 `test`、`test:storage`、`test:workbench` 与真实 Electron 冒烟保障主要行为，额外的 diff 行硬门禁收益低于维护成本。

## 决策

- 删除 `check:patch-coverage` 根脚本、`scripts/check-patch-coverage.mjs`、`scripts/test/check-patch-coverage.test.mjs` 与 `scripts/coverage-allowlist.json`，并从 `.github/workflows/delivery.yml` 的 Linux `test` job 移除该步骤与 `BASE_REF` 环境变量。
- 保留 `pnpm test:coverage` 作为 Linux 上的完整测试与覆盖率收集命令，继续执行 Desktop、Shared、Renderer 单元与浏览器测试的工作区整体行/分支/函数阈值，并保留 LCOV 与 `bundle-report.json` 产物上传用于趋势观察。
- 保留三平台 `test`、`test:storage`、`test:workbench`、`pnpm check:architecture`、lint、typecheck、build 与 bundle 预算等质量门禁；不以覆盖率替代关键行为测试、边界测试或人工审查。
- 不新增替代性的 diff 覆盖率脚本，不为被删除的门禁建立新的豁免清单或例外机制。

## 替代方案

- **保留 90% 补丁覆盖率并维护 allowlist**：提供增量防退化信号，但在 Electron 为主的仓库里豁免清单会长期膨胀，且容易把重构与格式变动误算成未测试逻辑，不采用。
- **仅对可测目录保留 patch coverage**：需要持续维护路径清单与例外规则，仍会在 CI 中制造与行为风险不匹配的失败，且与删除 allowlist 的目标冲突，不采用。
- **将阈值降到 0% 或设为告警**：等价于删除阻断但不必要地保留脚本与维护面，不如直接移除门禁并保留整体覆盖率基线。

## 后果

- 正向：CI 与脚本维护面减少，PR 不再因不可测接线或大范围重构维护 allowlist；测试关注点回到真实行为与关键路径。
- 成本与风险：PR 可能出现未被测试执行的新增分支，需要依靠 review、代码审查要点、关键模块测试与三平台功能测试来发现；整体覆盖率基线仍可防止全仓明显退化，但不能替代对关键不变量（权限、存储格式、任务状态机等）的针对性测试。
- 不变量：权限策略、存储格式、IPC 边界、生命周期与原生确认不因删除覆盖率门禁而放宽；重要模块仍须补充有断言的行为测试，禁止为了覆盖率数字写无断言测试。
- 回滚条件：若未来需要重新引入增量覆盖率，应先评估可采集覆盖率的工作区范围与豁免成本，并以新 ADR 记录方案与清理条件，不恢复为静默 allowlist。

## 验证

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm test:coverage`、`pnpm test:scripts`、`pnpm check:architecture`、`pnpm check:docs`、`pnpm build`、`pnpm check:bundle-budget`；`.github/workflows/delivery.yml`、`package.json`、`turbo.json`、`docs/architecture/testing.md`、`docs/runbooks/{build-and-package,release-checklist,troubleshooting}.md`。
