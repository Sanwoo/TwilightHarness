# ADR-0021: CI 三平台全量测试先于安装包构建

- 状态：已接受；Ubuntu 补丁覆盖率步骤部分已被 [ADR-0026](0026-remove-patch-coverage-gate.md) 取代，PR 三平台冒烟范围已由 [ADR-0027](0027-trim-ci-and-nightly-jobs.md) 收窄
- 日期：2026-12-23
- 影响范围：`.github/workflows/delivery.yml`、`docs/architecture/testing.md`、`docs/runbooks/build-and-package.md`、`docs/runbooks/release-checklist.md`

## 背景

原交付流水线在 Ubuntu `checks` job 中集中运行静态门禁、覆盖率与测试，三平台 `packages` job 直接依赖 `checks`。功能测试只在 Ubuntu 执行，Windows 仅在打包阶段补跑 `windows-sandbox.test.ts`，因此 Windows ACL/受限 token/Job 行为与 macOS/Linux 平台差异只能在打包时或售后暴露；质量门禁与平台行为也耦合在同一 job，难以区分失败来源。打包是昂贵步骤，必须在所有平台测试通过后才能开始。

## 决策

- `.github/workflows/delivery.yml` 拆分为 `quality` → `test` → `package` 三个 job，后两者 `needs` 前序 job。
- `quality` 仅在 `ubuntu-24.04` 执行与平台无关的核心门禁：`lint`、`check:architecture`、`typecheck`、`build` 与 `check:bundle-budget`；仓库巡检与按路径触发的文档、脚本、依赖策略检查按 [ADR-0024](0024-ci-gate-layering.md) 分层，不将静态门禁重复到 macOS/Windows。
- `test` 在 `macos-15`、`windows-2022`、`ubuntu-24.04` 矩阵上安装 Playwright Chromium 后执行 `pnpm test`、`pnpm test:storage`、`pnpm test:workbench`；Linux 安装 Chromium 系统依赖、解除宿主 AppArmor user-namespace 限制，并使用 `xvfb-run -a` 运行存储与工作台冒烟，macOS/Windows 直接运行。矩阵 `fail-fast: false`，同时暴露三平台失败原因。
- 覆盖率门禁只在 Ubuntu 执行一次：`pnpm test:coverage` 同时完成测试与覆盖率收集，随后运行 `pnpm check:patch-coverage`（保留 `BASE_REF` 与 `fetch-depth: 0`）并上传 `coverage-reports` 产物；`bundle-report.json` 由 `quality` job 的 `pnpm build` 与 `pnpm check:bundle-budget` 生成后单独上传，`test` job 不再重复执行体积预算。
- `package` 依赖 `test`，仅在 `push` 到 `master` 或 `workflow_dispatch` 且三平台测试全部通过后运行；PR 跳过打包。三平台打包矩阵保留 CycloneDX SBOM、`pnpm package:installer`、`auditPackage` 与原有制品上传路径；Linux 使用 `xvfb-run -a`。
- `test` 在 Windows 上完整运行 `pnpm test`，`windows-sandbox.test.ts` 由测试套件自然执行并必须真实通过；移除 `package` job 中单独的 Windows 沙箱测试步骤，避免重复覆盖。
- 不引入签名、公证或发布流程改造；不新增无依据的 `continue-on-error`、平台跳过或门禁放宽。

## 替代方案

- **保持单 `checks` job 加打包阶段补测**：实现简单，但 Windows/macOS 平台行为暴露过晚，且质量与平台测试失败来源混杂，不采用。
- **三个平台重复静态门禁**：可获得完全对称的日志，但 macOS 10x、Windows 2x 计费分钟浪费在平台无关检查上，不采用。
- **`package` 与 `test` 并行或仅依赖 Ubuntu 测试**：缩短发布链路但违反“全量测试通过后再打包”门禁，不采用。

## 后果

- 正向：PR 即可发现 Windows ACL/沙箱与 macOS/Linux 平台回归；打包仅在测试全绿后触发；静态门禁快速反馈且不重复消耗多平台分钟。
- 成本：三平台完整功能测试增加 macOS/Windows CI 时长；测试矩阵 `fail-fast: false` 会同时运行三个平台。覆盖率和补丁覆盖率仍只在 Ubuntu 聚合，单项平台覆盖率缺口由三平台功能测试与既有 allowlist/补丁门禁约束。
- 迁移：分支保护 required checks 需同步为 `quality`、`test (os)`、`package (os)`；PR 上 `package` 按事件条件跳过，不视为缺失门禁。
- 回滚条件：仅当三平台矩阵因 runner 基础设施故障持续不可用且经确认非产品缺陷时，可调整 timeout、缓存或 runner 版本；不得通过移除平台测试、改为跳过或 `continue-on-error` 恢复打包。缩减矩阵或改变触发条件必须修订本 ADR。
- 不变量：三平台 `test` 全绿前 `package` 不得启动；`windows-sandbox.test.ts` 必须在 Windows `pnpm test` 中执行；覆盖率产物路径、SBOM、安装包与交付清单上传路径保持不变；`auditPackage` 不绕过。

## 验证

`.github/workflows/delivery.yml`、`pnpm lint`、`pnpm check:docs`、`pnpm test`、`pnpm test:storage`、`pnpm test:workbench`、`pnpm test:coverage`、`pnpm check:patch-coverage`、`pnpm check:bundle-budget`、`pnpm package:installer`、`docs/architecture/testing.md`、`docs/runbooks/build-and-package.md`、`docs/runbooks/release-checklist.md`。
