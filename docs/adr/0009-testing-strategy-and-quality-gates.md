# ADR-0009: 测试策略与质量门禁

- 状态：已接受；补丁覆盖率门禁、Nightly 任务与 PR 三平台冒烟范围部分已被 [ADR-0026](0026-remove-patch-coverage-gate.md) 与 [ADR-0027](0027-trim-ci-and-nightly-jobs.md) 取代
- 影响范围：全仓库脚本、CI、测试目录

## 背景

测试数量与真实路径覆盖已较完整，但覆盖率只在 Desktop 生效且下限低于领域目标；新增代码缺少补丁覆盖率约束；Electron 冒烟场景单一；变异测试尚未落地；机械搬迁与语义修改若只依赖全量平均值容易退化。

## 决策

- 保留 Node test（Desktop/Renderer 单元）、Vitest Browser（Renderer 交互）、真实 Electron 存储与工作台冒烟、打包审计的分层结构。
- 根脚本暴露统一门禁：`lint`、`typecheck`、`test`、`build`、`check:unused`、`check:architecture`、`check:comments`、`check:docs`、`check:licenses`、`check:maintainability`、`check:duplication`、`check:patch-coverage`、`check:bundle-budget`、`test:scripts`、`test:coverage`、`test:perf`、`test:mutation`；CI 按成本分层（PR 跑 Ubuntu `quality` 核心静态门禁与三平台 `test` 全量功能测试，按路径触发的仓库检查见 [ADR-0024](0024-ci-gate-layering.md)，Nightly 跑仓库健康巡检、性能与变异，发布流水线在三平台 `test` 全部通过后跑 `package` 打包、SBOM 与制品上传；见 [ADR-0021](0021-three-platform-ci-test-matrix.md)）。
- 覆盖率由 `test:coverage` 聚合三个工作区：Desktop/Shared/Renderer 单元使用 Node 内置覆盖率，Renderer 浏览器使用 Vitest v8 覆盖率；阈值按实测基线锁定并只升不降。Shared 构建输出 source map 并使用 `--enable-source-maps`，确保 LCOV 映射回 `.ts` 源文件。
- 引入 `check:patch-coverage`：对 PR/分支新增或修改的生产源码可执行行要求 ≥90% 命中；仅 bootstrap 入口（`apps/desktop/src/main.ts`、`apps/desktop/src/bootstrap.ts`、`preload.ts`、`app/ipc/desktop-preload.ts`、renderer `main.tsx`）与登记在 `scripts/coverage-allowlist.json` 的豁免不计入。豁免必须包含非空 `reason` 与 `cleanup`，文件缺失视为过期失败，未命中的条目在输出中提示清理。`packages/ui` 目前没有独立测试/覆盖率工作区，暂不纳入补丁覆盖率；待 UI 覆盖率落地后再加入并同步文档。
- Renderer 浏览器测试 provider 以最小 pnpm patch 修正 `@vitest/browser-playwright@5.1.2` 的测试 iframe 查找竞态：从当前 `iframe[data-vitest="true"]` 元素获取 `Frame` 而非按 `page.frame("vitest-iframe")` 名称查找，规避上游 vitest#11928 在复用测试页面时命中上一文件已卸载 frame；仅在升级到包含修复的版本前保留，届时删除 `patches/@vitest__browser-playwright@5.1.2.patch` 与 `patchedDependencies`。
- Renderer 构建与浏览器测试启用同一 React Compiler Babel preset：应用源码（renderer 与 `packages/ui` 的非 shadcn 部分）按 Compiler 编译运行，`packages/ui/src/components/*` 在 Vite 与 Vitest 中均从 Babel 编译范围显式排除以保持 shadcn 上游原样（路径匹配同时兼容 POSIX 与 Windows 路径分隔符），Vitest 另将测试文件排除以保持 per-case fixture 闭包不被提升；`apps/renderer/vite.config.ts` 的 `compilerLogger` 仅记录非 shadcn 源码的 `CompileError`，不记录 `CompileSkip` 跳过提示。
- `apps/desktop/test/workbench-electron.ts` 提供命名场景注册表：`B01` 主流程/隔离/重启、`B02` 权限确认取消不改状态、`B03` 窗口沙箱与弹窗/导航拦截、`B04` 陈旧命令回执拒绝、`B05` 正式入口无模型引导与无模拟界面/拒绝创建；依赖 fake 模型流的场景由测试脚本先构建并启动独立 `.harness` 入口，正式场景启动产品入口。`pnpm test:workbench` 默认运行全部场景，可用 `--scenario <name>` 单独调试。详见 [ADR-0014](0014-formal-model-only-and-test-harness.md)。
- 变异测试采用 StrykerJS（devDependency），配置在 `stryker.config.json`，首批覆盖任务状态转移、应用生命周期与应用策略共享模块；Nightly 运行并输出 JSON 报告，发布前要求关键模块变异分数达到约定阈值。
- 属性测试继续使用 `fast-check`；Renderer 浏览器测试使用 `axe-core` 与真实 Chromium；测试新增优先表驱动、真实实现与不变量，禁止复制实现逻辑或依赖 flaky 重跑。

## 后果

- 正向：质量要求可执行、可复现，不依赖口头约定；新增代码覆盖率与关键模块变异可量化。
- 成本：新增代码需满足覆盖率、注释/文档/架构检查；CI 三平台 `test` 需先安装 Chromium 再跑功能测试，覆盖率只在 Ubuntu 聚合；Nightly 增加性能与变异计算时间。
- 不变量：门禁必须在本地与 CI 使用同一命令与配置；覆盖率阈值、代价评估与性能预算调整必须在 PR 中记录原因。

## 验证

`pnpm test:coverage`、`pnpm check:patch-coverage`、`pnpm test:scripts`、`pnpm test:workbench`、`pnpm test:mutation`、`.github/workflows/delivery.yml`、`.github/workflows/nightly.yml`、`docs/architecture/testing.md`、`docs/adr/0014-formal-model-only-and-test-harness.md`、`docs/adr/0021-three-platform-ci-test-matrix.md`。
