# 测试策略与质量门禁

## 分层

| 层                | 工具/入口                                                                        | 重点                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Desktop 单元/集成 | `pnpm --filter @workspace/desktop test`                                          | 状态机、权限策略、存储、日志、会话、任务运行时、诊断                                                                                |
| Renderer 单元     | `pnpm --filter @workspace/renderer test:unit`                                    | 状态模型、纯函数、controller                                                                                                        |
| Renderer 浏览器   | `pnpm --filter @workspace/renderer test:browser`（Vitest + Playwright Chromium） | 交互、可访问性、键盘/焦点、异步竞态                                                                                                 |
| Shared            | `pnpm --filter @workspace/shared test`                                           | DTO schema、周期日程、任务控制与属性测试                                                                                            |
| 真实存储冒烟      | `pnpm test:storage`                                                              | Electron 持久化、崩溃恢复、退出重启（Linux CI 用 `xvfb-run`，macOS/Windows 直接运行）                                               |
| 工作台冒烟        | `pnpm test:workbench`                                                            | 真实 Electron 场景：B01 主流程/隔离/重启、B02 权限取消、B03 窗口沙箱与导航拦截、B04 陈旧命令回绝、B05 正式入口无模型引导/无模拟界面 |
| 打包审计          | `pnpm package:installer` / `audit-package`                                       | 资源清单、哈希、原生依赖、冗余入口                                                                                                  |
| 架构/门禁         | `pnpm check:*`、`pnpm test:scripts`                                              | 依赖方向与全仓边界、循环、重复度、注释、文档、未使用导出、许可证、补丁覆盖率、bundle 预算                                           |

`apps/desktop/test/legacy-fake-readonly.test.ts` 覆盖正式打开/重连/唤醒/退出不修改旧 fake 任务、问题、审批与对话状态，以及 Job 取消（含 orphan 来源）守卫。工作台场景可用 `node apps/desktop/scripts/workbench.ts --scenario B02` 单独调试；默认无参数运行全部场景。脚本会先构建独立的 `apps/desktop/.harness` 测试入口；B01/B02/B04 等依赖 fake 流的场景启动 Harness 装配，B03/B05 与性能冒烟启动正式产品入口。Harness 与 `.harness/` 不进入 `dist`、安装包或 ASAR，详细边界见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。确定性单元测试继续通过内部控制器与测试夹具使用 fake 模型流（需显式 `allowFakeModel`）。PR 跑核心质量门禁、三平台功能场景与覆盖率/补丁覆盖率；文档、脚本与依赖清单检查按变更路径触发（`.github/workflows/docs-check.yml` 与 `.github/workflows/script-tests.yml`、`.github/workflows/dependency-policy.yml`），仓库健康巡检（未使用导出、注释、维护性、重复度）与性能/变异任务放在 Nightly（见 `.github/workflows/nightly.yml` 与 `docs/architecture/performance.md`），安全扫描定时任务见 `.github/workflows/security.yml`。

## CI 分层

`.github/workflows/delivery.yml` 按三段串联，见 [ADR-0021](../adr/0021-three-platform-ci-test-matrix.md) 与 [ADR-0024](../adr/0024-ci-gate-layering.md)：

- `quality`（仅 Ubuntu）：`lint`、`check:architecture`、`typecheck`、`build`、`check:bundle-budget`，并上传 `bundle-report.json`。
- `test`（`macos-15`、`windows-2022`、`ubuntu-24.04` 矩阵）：每个平台安装 Playwright Chromium 后执行 `pnpm test`、`pnpm test:storage`、`pnpm test:workbench`；Linux 的存储与工作台冒烟使用 `xvfb-run -a`，macOS/Windows 直接运行。`fail-fast: false` 同时暴露三平台失败原因。仅 Ubuntu 以 `pnpm test:coverage` 同时完成测试与覆盖率收集（不再重复执行 plain `pnpm test`），随后运行 `pnpm check:patch-coverage` 并上传覆盖率报告。
- `package`（三平台矩阵）：仅在 `push` 到 `master` 或 `workflow_dispatch` 且三平台 `test` 全部通过后运行，执行 SBOM、`pnpm package:installer`、`auditPackage` 与制品上传；PR 跳过。
- 按路径触发的仓库检查：`.github/workflows/docs-check.yml` 在 `docs/**`、`README.md`、`AGENTS.md` 变化时运行 `check:docs`；`.github/workflows/script-tests.yml` 在 `scripts/**` 变化时运行 `test:scripts`；`.github/workflows/dependency-policy.yml` 在依赖清单或 `pnpm-lock.yaml`/`pnpm-workspace.yaml` 变化时运行 `check:licenses` 与 `check:audit`。
- `security.yml`：PR 运行 `dependency-review` 与 `gitleaks`；CodeQL 与 `audit` 在 push `master`、每周定时与手动触发时运行，避免与交付/依赖工作流重复。`nightly.yml`：`hygiene` job 运行 `check:unused`、`check:comments`、`check:maintainability`、`check:duplication`；`performance` 运行 `test:perf:shared` 与 `test:perf:desktop`；`mutation` 运行 `test:mutation`。

Windows 沙箱测试由 `apps/desktop/test/windows-sandbox.test.ts` 在 `pnpm test` 中自然执行，不再依赖打包阶段的单独步骤。

## 覆盖率

`pnpm test:coverage` 通过 Turbo 聚合三个工作区并输出 LCOV：

- Desktop：`node --test --experimental-test-coverage`，初始门槛为行 73 / 分支 71 / 函数 65（以最近一次 `pnpm test:coverage` 报告为准，只升不降）。
- Shared：构建启用 `sourceMap`，覆盖率脚本使用 `--enable-source-maps` 映射回 `.ts`，初始门槛行 92 / 分支 86 / 函数 78。
- Renderer 单元：Node 内置覆盖率（含 `src/**/*.ts,tsx`），初始门槛行 67 / 分支 74 / 函数 44。
- Renderer 浏览器：Vitest v8 覆盖率，初始门槛行 72 / 分支 51 / 函数 59 / 语句 68。

**当前基线（最新门禁实测）**：Desktop 约 73.9% 行 / 72.2% 分支 / 66.0% 函数；Shared 约 93.0% / 87.2% / 79.5%；Renderer 浏览器约 73.1% / 51.5% / 60.0%；Renderer 单元约 69.6% / 76.3% / 46.0%。领域/关键不变量模块（权限策略、存储格式、任务状态机、日程 occurrence/cron、团队任务规则、诊断脱敏）目标为 ≥95% 行 / ≥90% 分支；每次迭代只升不降，安全判定与存储格式关键分支要求 100% 覆盖。

**补丁覆盖率**：`pnpm check:patch-coverage` 读取各工作区 LCOV 与 `git diff` 新增/修改行，要求生产源码可执行行 ≥90% 命中（`--threshold=` 可调）。仅 Electron/Renderer bootstrap 入口（`apps/desktop/src/main.ts`、`apps/desktop/src/bootstrap.ts`、`preload.ts`、`app/ipc/desktop-preload.ts`、`apps/renderer/src/main.tsx`）默认跳过；其他豁免写入 `scripts/coverage-allowlist.json`（必须包含非空 `reason` 与 `cleanup`），文件缺失视为 stale 失败，当前补丁未命中的豁免条目会输出清理提示。Electron IPC/preload 适配器只允许豁免无法在 Node 覆盖率中映射的接线行，业务逻辑应留在可单测的服务层；每个豁免必须登记清理条件。对于未出现在 LCOV 中的文件，使用 TypeScript AST 排除纯类型声明行（`interface` / `type` / 纯 `import type` / `export type` / `declare`），避免类型声明变更误报；包含运行时语句的文件仍按未覆盖计失败。`packages/ui` 尚无独立测试/覆盖率工作区，暂不纳入补丁覆盖率，待 UI 覆盖率落地后再启用。CI 通过 `BASE_REF` 与 `fetch-depth: 0` 比较 PR base 或上次推送。

## 属性测试与可访问性

使用 `fast-check`（devDependency，按目录声明）覆盖：

- `packages/shared/test/properties.test.ts`：canonical JSON 确定性/往返、DTO schema 往返与未知字段拒绝、周期日程 occurrence 网格与严格推进。
- `apps/desktop/test/properties.test.ts`：路径 containment 防逃逸、任务 version/attempt 陈旧写入拒绝、暂停转移幂等。
- `packages/shared/test/team-task-rules.test.ts`、`schedule-cron-reminders.test.ts`：团队任务状态矩阵、cron 规范化、时区/DST、提醒 framing。

Renderer 浏览器测试使用 `axe-core` 对主工作台导航壳执行 WCAG A/AA 自动检查（`test/browser/accessibility.test.tsx`），并对侧栏焦点陷阱、inert、键盘快捷键做浏览器断言。 Vitest 浏览器 provider 通过 `pnpm` patch 固定 `@vitest/browser-playwright@5.1.2` 的测试 iframe 查找：从当前 `iframe[data-vitest="true"]` 元素获取 `Frame`，避免上游竞态（vitest#11928）在复用测试页时命中上一文件已卸载的 frame；升级到包含修复的版本后删除 `patches/@vitest__browser-playwright@5.1.2.patch` 与 `patchedDependencies`。

## 变异测试

`pnpm test:mutation` 使用 StrykerJS（配置见 `stryker.config.json`），首批变异目标为任务状态转移、应用生命周期与应用策略共享模块；Nightly 运行并输出 `coverage/mutation/mutation.json`。门槛：关键模块变异分数 ≥80%；安全策略目标 ≥90%，稳定后纳入发布前检查。

## 确定性要求

- 测试默认不访问真实网络；live provider smoke 仅在显式凭据下手动/Nightly 运行。
- 使用 fake clock/可控调度器替代真实等待；浏览器测试经 `settleBrowserTest` 等显式 flush。
- TypeScript 严格选项统一在 `packages/typescript-config/base.json`（含 `exactOptionalPropertyTypes`），各包不得关闭或降级。
- 禁止新增 React `act(...)` 告警与构建 warning；Renderer 浏览器测试使用 headless Chromium，CI 需在运行覆盖率前安装 Chromium。
- 测试文件按生产模块或权限域定位；大测试拆为表驱动矩阵与共享 fixture builder。

## 门禁命令

根目录执行顺序：`pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm build`；PR `quality` 执行 `pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm build`、`pnpm check:bundle-budget`。三平台 `test` 矩阵执行 `pnpm test`、`pnpm test:storage`、`pnpm test:workbench`（Linux 冒烟使用 `xvfb-run -a`），Linux 以 `pnpm test:coverage` 替代 plain `pnpm test` 并执行 `pnpm check:patch-coverage`。按路径触发的 `docs-check` 在文档变化时执行 `check:docs`，`script-tests` 在脚本变化时执行 `test:scripts`，`dependency-policy` 在依赖清单/锁文件变化时执行 `check:licenses` 与 `check:audit`。Nightly 执行 `check:unused`、`check:comments`、`check:maintainability`、`check:duplication`、`test:perf`、`test:mutation`；安全 workflow 在 PR 执行依赖审查与 gitleaks，在 push master/定时/手动触发执行 `check:audit` 与 CodeQL；发布流水线在三平台 `test` 通过后执行 `pnpm package:installer`、平台打包审计与源码/锁文件 SBOM。

`pnpm check:docs` 校验必需文档、本地链接、本地锚点、`§x.y` 章节引用与 Mermaid 围栏；`pnpm check:comments` 校验模块头/公开 JSDoc/禁用注释/TODO 登记；`pnpm check:maintainability` 以文件 300 行、函数 60 行、近似复杂度 15 为门槛并登记可移除豁免（当前 0 文件 / 0 函数豁免）；`pnpm check:duplication` 预算 3%（当前 0 候选块）。

ADR：[ADR-0009](../adr/0009-testing-strategy-and-quality-gates.md)、[ADR-0011](../adr/0011-workspace-boundary-gate.md)、[ADR-0021](../adr/0021-three-platform-ci-test-matrix.md)、[ADR-0024](../adr/0024-ci-gate-layering.md)。
