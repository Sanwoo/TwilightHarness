# 构建与打包 Runbook

## 前提

- Node.js `>=24.22.0`（CI 24.22.1）、pnpm `10.33.2`。
- 已执行 `pnpm install --frozen-lockfile`；Renderer 浏览器测试与打包需 Playwright Chromium。
- macOS 打包不再需要 Swift/Xcode；agent-desktop 与 xa11y 原生依赖随 node_modules 打包（见 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)）。Linux 无显示器需 `xvfb-run`。

## 构建

```bash
pnpm --filter @workspace/shared build
pnpm --filter @workspace/desktop build
pnpm --filter @workspace/renderer build
# 或根目录
pnpm build
```

Desktop 构建会编译 worker、原生辅助程序与 preload；preload 以 esbuild 打包为 CJS 并启用 `minify` 与 `keepNames`（保留函数/类名）；Renderer 生成带 manifest 的静态产物；打包脚本消费 Renderer dist，不引用其源码。独立测试 Harness（`apps/desktop/test/harness/` → `.harness/`）由 `pnpm test:workbench` 等测试脚本按需构建，`auditPackage` 会断言其不进入安装包或 `dist`；见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。

## 打包与审计

```bash
pnpm package:installer
```

`apps/desktop/scripts/package.ts` 会：

1. 清理并生成 `.desktop-stage` 生产依赖部署。
2. 按平台/架构裁剪原生依赖、浏览器与主运行时 payload，并写入 `primary-runtime.sha256`。
3. 调用 electron-builder 生成安装包/目录。
4. **强制运行 `auditPackage`**：验证必需文件、资源哈希、图标一致、retired 入口不存在、冗余 worker 不存在、原生依赖版本与 unpacked 文件。
5. 在 installer 模式下写入交付清单（`recordInstaller`）。

当前交付为未签名安装包；签名与公证不在本流水线范围。

## 平台与 CI

- `delivery.yml` 按 `quality` → `test` → `package` 串联：`quality` 仅在 Ubuntu 执行静态门禁、`pnpm build` 与 `check:bundle-budget`；`test` 与 `package` 均为 `macos-15`、`windows-2022`、`ubuntu-24.04` 矩阵。
- `test` 在每个平台安装 Playwright Chromium 后执行测试：PR 上 Linux 跑 `pnpm test:coverage`、`pnpm test:storage`、`pnpm test:workbench`，macOS/Windows 只跑 `pnpm test`；push 到 `master` 或 `workflow_dispatch` 时三平台都追加 `test:storage` 与 `test:workbench`。Linux 额外安装 Chromium 系统依赖并解除宿主 AppArmor 限制，Linux 冒烟使用 `xvfb-run -a`，macOS/Windows 直接运行。Windows 全量测试自然覆盖 `windows-sandbox.test.ts`，不再依赖打包阶段的单独步骤。
- 覆盖率（`pnpm test:coverage`）仅在 Ubuntu 执行并上传 LCOV 与 `bundle-report.json`；三平台功能测试覆盖平台行为。
- `package` 仅在三平台 `test` 全部通过且事件为 `push` 到 `master` 或 `workflow_dispatch` 时运行，PR 跳过打包。打包前安装 Chromium，Linux 以 `xvfb-run -a pnpm package:installer` 打包，macOS/Windows 直接运行；保留 SBOM、`auditPackage` 与制品上传。
- 打包元数据由 `packaging-platforms.ts` / `packaged-dependencies.ts` 单表驱动；新增目标需同步审计与清单。

## 约束

- 不在打包脚本或审计中手写平台 if/else。
- 受信任技能与 `.gitattributes` 文本按 LF 保持字节稳定；图标变更需同步审计断言。
- 主运行时版本/哈希由 `platform/primary-runtime/runtime-definition.ts` 与供应链清单固定。

相关 ADR：[ADR-0010](../adr/0010-packaging-runtime-supply-chain.md)、[ADR-0021](../adr/0021-three-platform-ci-test-matrix.md)。
