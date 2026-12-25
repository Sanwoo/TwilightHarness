# ADR-0024: CI 门禁分层与按路径触发

- 状态：已接受；`check:patch-coverage`、Nightly 巡检与依赖重复审计部分已被 [ADR-0026](0026-remove-patch-coverage-gate.md) 与 [ADR-0027](0027-trim-ci-and-nightly-jobs.md) 取代
- 日期：2026-12-24
- 影响范围：`.github/workflows/delivery.yml`、`.github/workflows/security.yml`、`.github/workflows/nightly.yml`、`.github/workflows/docs-check.yml` 与 `.github/workflows/script-tests.yml`、`.github/workflows/dependency-policy.yml`、`docs/architecture/testing.md`、`AGENTS.md`；细化 [ADR-0021](0021-three-platform-ci-test-matrix.md) 的 `quality` 门禁与安全触发范围。

## 背景

ADR-0021 将交付流水线拆为 `quality` → `test` → `package` 后，三平台功能测试得到保障，但 PR 的 `quality` 同时串联 13 条以上静态与仓库巡检命令，其中若干属于风格/维护性约束（未使用导出、注释登记、文件与函数行数、重复代码比例），并且存在重复执行：

- `delivery.yml` 的 `quality` 与 `security.yml` 的 `audit` 都在 PR/推送时执行 `pnpm check:audit`。
- Linux `test` 先运行 `pnpm test` 又运行 `pnpm test:coverage`，同一测试集执行两次。
- `quality` 与 Linux `test` 各运行一次 `pnpm check:bundle-budget`。
- 文档、许可证与门禁脚本自测与大多数产品改动无关，却在每个 PR 上重复安装和执行。

这些检查并非都不必要，但把风格统计与依赖巡检放在每个 PR 的阻断路径上，会让 PR 反馈集中在流程形式而非正确性，并增加 allowlist 与重复执行成本。

## 决策

- **PR 阻断门禁收敛到正确性与交付风险**：`delivery.yml` 的 `quality` 只执行 `lint`、`check:architecture`、`typecheck`、`build`、`check:bundle-budget`；构建产生的 `bundle-report.json` 由该 job 上传，不再在 Linux `test` 中重复生成。
- **测试只执行一次**：Linux `test` 使用 `pnpm test:coverage` 同时完成测试与覆盖率收集，随后执行 `check:patch-coverage`；macOS/Windows 继续执行 `pnpm test`。三平台 `test:storage`、`test:workbench`（Linux 使用 `xvfb-run -a`）与 `package` 触发条件保持不变。
- **按变更路径触发仓库检查**：
  - `.github/workflows/docs-check.yml` 仅在 `docs/**`、`README.md`、`AGENTS.md` 变化时运行 `check:docs`（最小 Node 环境直接执行脚本）；`.github/workflows/script-tests.yml` 仅在 `scripts/**` 变化时安装依赖并运行 `test:scripts`。使用 GitHub 原生 `paths:`，不引入额外 paths-filter action。
  - `.github/workflows/dependency-policy.yml` 仅在 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`apps/*/package.json`、`packages/*/package.json` 变化时运行 `pnpm check:licenses` 与 `pnpm check:audit`（含 `pnpm install --frozen-lockfile`）。
- **安全 workflow 去重**：`security.yml` 的 `dependency-review` 与 `gitleaks` 继续覆盖 PR；`codeql` 仅在 push `master`、定时与手动触发时运行；`audit` 仅在定时与手动触发时运行，避免与 `delivery.yml` 或 `dependency-policy.yml` 重复。
- **仓库健康巡检移到 Nightly**：`nightly.yml` 新增 `hygiene` job，执行 `check:unused`、`check:comments`、`check:maintainability`、`check:duplication`。这些检查不再阻断产品 PR，但保留周期性趋势与告警信号；维护性/重复度检查如需恢复为阻断门禁，应另行修订 ADR 并同步 allowlist 策略。
- **不变量**：`check:architecture`、`check:patch-coverage`、`check:bundle-budget` 仍在 PR 阻断；三平台 `test`、`test:storage`、`test:workbench` 与 `package` 的依赖/触发条件不变；不新增 `continue-on-error`、跳过平台测试或降低安全扫描范围。

## 替代方案

- **继续在每个 PR 运行全部 14 条 `quality` 命令**：可获得最密集的本地一致性反馈，但大部分风格巡检与当前改动无关，且重复执行审计/测试/体积预算，反馈收益低于流程成本，不采用。
- **全部删除自定义门禁脚本**：会失去仓库边界、补丁覆盖率、许可证与安全策略的可执行约束，不采用。
- **把所有路径检查塞进一个大 workflow 并引入 paths-filter action**：减少文件数量但引入第三方动作和维护滤镜规则；采用 GitHub 原生 `paths:` 与小型独立 workflow，更简单可审计。

## 后果

- 正向：PR 阻断命令明显减少，Linux 不再重复跑两遍测试，审计和体积预算各只执行一次；文档/脚本/依赖清单变更仍有对应门禁；维护性巡检保留在 Nightly 告警。
- 成本与风险：风格/维护性退化可能延迟到 Nightly 才被发现；文档与依赖 workflow 仅在匹配路径触发，required checks 需按实际 job 名称配置（`quality`、`test (os)`、`package (os)`；`docs`（docs-check）、`script-tests` 与 `dependency-policy` 为按路径触发的条件检查）。路径过滤规则变化时需同步维护 `paths` 列表。
- 回滚条件：若 Nightly 巡检发现持续回归且影响合并质量，经确认后可把特定检查恢复到 PR，但应保持去重后的触发方式并更新本 ADR。

## 验证

`.github/workflows/{delivery,security,nightly,docs-check,script-tests,dependency-policy}.yml`、`pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm build`、`pnpm check:bundle-budget`、`pnpm check:docs`、`pnpm check:licenses`、`pnpm check:audit`、`pnpm test:scripts`、`docs/architecture/testing.md`、`AGENTS.md`。CI 上以 `workflow_dispatch` 手动触发各 workflow 验证路径过滤与 job 依赖。
