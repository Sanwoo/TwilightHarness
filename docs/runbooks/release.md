# 构建、打包与发布

## 前提

- Node.js `>=24.22.0`（CI 24.22.1）、pnpm `10.33.2`。
- 已执行 `pnpm install --frozen-lockfile`；Renderer 浏览器测试与打包需 Playwright Chromium。
- macOS 打包不再需要 Swift/Xcode；agent-desktop 与 xa11y 原生依赖随 node_modules 打包（见 [ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)）。Linux 无显示器需 `xvfb-run`。

## 构建

```bash
pnpm --filter @workspace/shared build
pnpm --filter @workspace/desktop build
pnpm --filter @workspace/renderer build
# 或根目录
pnpm build
```

Desktop 构建会编译 worker、原生辅助程序与 preload；preload 以 esbuild 打包为 CJS 并启用 `minify` 与 `keepNames`（保留函数/类名）；Renderer 生成带 manifest 的静态产物；打包脚本消费 Renderer dist，不引用其源码。独立测试 Harness（`apps/desktop/test/harness/` → `.harness/`）由 `pnpm test:workbench` 等测试脚本按需构建，`auditPackage` 会断言其不进入安装包或 `dist`；见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)。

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

## 发布检查清单

### 变更前

- [ ] 涉及信任边界、存储格式、IPC、生命周期、测试策略或打包的变更已新增/更新 ADR。
- [ ] 术语与模块文档（`docs/modules/`、`docs/reference/`）同步。
- [ ] 权限矩阵或错误目录受影响条目已更新。

### 本地门禁

- [ ] `pnpm lint`
- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `pnpm build`
- [ ] `pnpm check:unused`
- [ ] `pnpm check:architecture`
- [ ] `pnpm check:comments`
- [ ] `pnpm check:docs`
- [ ] `pnpm check:licenses`
- [ ] `pnpm check:audit`（需要网络访问 pnpm registry/advisory；策略见 [错误、诊断与供应链策略](../reference/policies-and-diagnostics.md)）
- [ ] `pnpm check:maintainability`
- [ ] `pnpm check:duplication`
- [ ] `pnpm test:scripts`
- [ ] `pnpm test:coverage`
- [ ] `pnpm check:bundle-budget`（先 `pnpm build`）
- [ ] `pnpm test:storage`
- [ ] `pnpm test:workbench`（默认运行 B01–B05；可用 `--scenario` 单独调试）
- [ ] `pnpm test:perf`（发布前/手动，先 `pnpm build`）
- [ ] `pnpm test:mutation`（发布前/手动，先构建 shared）

### 发布前

- [ ] CI `quality` 通过；PR 上三平台 `test` 矩阵通过且 `package` 按事件条件跳过。
- [ ] `pnpm package:installer` 通过并运行 `auditPackage`。
- [ ] PR 上三平台 `test` 矩阵通过（Linux 含 `test:coverage`/`test:storage`/`test:workbench`，macOS/Windows 跑 `pnpm test`）；`master` push 或 `workflow_dispatch` 下，三平台 `test` 矩阵（`pnpm test`、`pnpm test:storage`、`pnpm test:workbench`）全部通过后才触发三平台 `package` 矩阵并全部成功；Windows 沙箱测试在 `pnpm test` 中实际通过（非 skip）；Linux 冒烟使用 `xvfb-run -a`；Ubuntu 工作区覆盖率基线通过且报告已上传。
- [ ] 三平台 `sbom-*.cdx.json`（CycloneDX SBOM，扫描源码与锁文件）已生成并随制品上传/归档。
- [ ] `pnpm check:licenses` 通过；新增许可证例外已评审并在 `scripts/license-policy.json` 登记 `reason` 与 `cleanup`。
- [ ] `actions/dependency-review-action` 在 PR 通过；gitleaks 在 PR 与 push master、定时/手动任务通过；`pnpm check:audit` 仅在定时/手动任务通过；CodeQL 在 push master、定时/手动任务通过；所有 audit allowlist 条目均包含 `advisory/package/reason/reviewBy` 且未过期。
- [ ] 发布前手动运行 `pnpm test:perf` 与 `pnpm test:mutation` 达标（关键模块变异分数 ≥80%，安全策略目标 ≥90%）；阈值调整已在 PR 记录原因。
- [ ] 依赖更新 PR 已处理且 Actions 仍固定 commit SHA（当前唯一默认使用 Dependabot；切到 Renovate 前先移除 `.github/dependabot.yml`）。
- [ ] 交付清单与安装包为当前 commit 产物；未签名说明已记录。
- [ ] 无新增 `eslint-disable`、`@ts-ignore`、`any`、未登记 TODO/FIXME。
- [ ] 无 React `act(...)` 告警、构建 warning 或 flaky 重跑。
- [ ] 按 [开发与故障排查 Runbook](development.md) 走通本地链路确认（Runtime 已就绪；普通界面无离线/本地探针入口）→ 模型引导 → 权限确认 → 历史分页 → 崩溃恢复 → 退出重启；内部 probe IPC/store 仅用于自动化测试与内部排障（`runtime-probe-store.test.ts` 与 IPC/契约测试）；确认正式界面无模拟文案/选择器且 `.harness` 未进入安装包。

### 失败处理

- 打包审计失败：按错误定位打包清单/资源哈希/平台目标，不绕过审计。
- 门禁变慢：优先使用 Turbo 缓存与按变更筛选；慢速 E2E/打包矩阵留在 master/发布或手动触发，不能静默移除。

相关 ADR：[ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)、[ADR-0009](../adr/0009-testing-ci-and-quality-gates.md)。
