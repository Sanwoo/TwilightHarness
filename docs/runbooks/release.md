# 构建、打包与发布

## 前提

- Node.js `>=24.22.0`（CI 24.22.1）、pnpm `10.33.2`。
- 已执行 `pnpm install --frozen-lockfile`；Renderer 浏览器测试与打包需 Playwright Chromium。
- macOS 打包不再需要 Swift/Xcode；agent-desktop 与 xa11y 原生依赖随 node_modules 打包（见 [ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)）。Linux 无显示器需 `xvfb-run`。
- Shell/Node 受限执行的真实隔离依赖：Linux 需系统 `bwrap`（建议 ≥0.5）、`socat`、`ripgrep` 与可用 user namespace（检测 Ubuntu AppArmor 限制）；Windows 需 `srt-win` 组件（机器级 `srt-sandbox` 账户/WFP/ACL，`skipProfileGrant: true`），安装/卸载可通过 设置 → 执行设置 的 Windows 沙箱组件入口（仅 Windows UA 挂载；经 `harness:process:windows-sandbox-*` 三个无输入固定 IPC，输出 `{ required, installed, versionMatches, message }`；安装/卸载异步非阻塞 main、串行互斥，退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证）；首次安装触发 UAC，UAC 取消保留已有状态，结果按返回状态提示；未安装/版本不匹配显示“安装 Windows 沙箱组件”，就绪显示“卸载 Windows 沙箱组件”并在卸载前二次确认，升级后版本不匹配可重装）。状态检测覆盖 `provisioned`/`credPresent`、版本、WFP（含非提权 `cannot-read` 与 `loopback-mismatch`）与 `seclogon`，`support()` 非 ready 时 `available=false`，探测失败只返回固定脱敏中文状态。上述 Windows 入口仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试；Windows 真机 UAC、`checkWindowsSandboxStatusAsync`（尤其非提权 `cannot-read`）与卸载流程尚未验证，Linux/Windows 真机隔离测试仍待补齐。`.github/workflows/delivery.yml` 的 Linux test/package job 已配置安装 `bubblewrap`/`socat`/`ripgrep` 并保留 AppArmor userns sysctl，并仅在 Windows package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })`（显式 `VENDORED_SRT_WIN_EXE`）准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`；test job 不执行机器级 UAC 安装），但尚未在真实三平台运行验证（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。受限模式在 `srt` 或前置条件缺失时 fail-closed。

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
2. 按平台/架构裁剪原生依赖、浏览器与主运行时 payload，并写入 `primary-runtime.sha256`；`THIRD-PARTY-NOTICES.md` 已移除 DSH 并加入 `@anthropic-ai/sandbox-runtime`（锁定 `0.0.84`）、其 vendor 二进制（`srt-win.exe`、`apply-seccomp`、JVM agent 等）与传递依赖；`SRT-VENDOR-NOTICES.md`（由 `srt-vendor-notices.ts` 从固定清单生成）枚举内嵌/构建组件、版权归属、许可证全文与 glibc LGPL 源码/重新链接说明；完整 `@anthropic-ai/sandbox-runtime` 包通过 `electron-builder.json` 的 `asarUnpack` 解包，由 `package.ts` 注入 `onNodeModuleFile` hook（`apps/desktop/scripts/electron-builder-hooks.ts`）避免 electron-builder 在非 Windows 目标剔除 `srt-win.exe`，并由 `extraResources` 还原会被 electron-builder 清理字段的 `package.json` 原文以匹配固定摘要，由 `auditPackage` 按源码清单 `apps/desktop/scripts/srt-vendor-manifest.json` 校验 lockfile tarball integrity、完整包文件集合与固定 SHA-256（安装/暂存树精确、打包树无额外文件且运行时文件齐全）、vendor 存在性与可执行位（仅 POSIX 下 `apply-seccomp` 检查 `X_OK`，其余 `F_OK`；不列入 `execution-manifest`）。
3. 调用 electron-builder 生成安装包/目录。
4. **强制运行 `auditPackage`**：验证必需文件、资源哈希、图标一致、retired 入口不存在、冗余 worker 不存在、原生依赖版本、unpacked 文件与完整的 `@anthropic-ai/sandbox-runtime` 包（按 `apps/desktop/scripts/srt-vendor-manifest.json` 校验 lockfile tarball integrity、完整包文件与 vendor 固定 SHA-256；安装/暂存树精确一致，打包树拒绝额外文件并确保 `package.json`/`LICENSE`/运行时 JS/vendor 文件齐全；仅 POSIX 下 `apply-seccomp` 检查 `X_OK`，其余 `F_OK`），递归检查嵌套 `node_modules/**/package.json`（含嵌套多版本副本）的直接父包声明及父包在 `pnpm-lock.yaml` snapshot 中的解析版本，并将去重后的 `name@version` 列入交付清单，并确认旧 `@deepseek-ai/dsh-sandbox-windows-acl` 包与旧 `dist/sandbox-windows-acl.cjs` 已移除；packaged 审计子进程使用最小显式环境（含 Windows `ProgramData`/`LOCALAPPDATA`/`APPDATA`/`USERPROFILE`/`TEMP`/`TMP`/`windir`/`COMSPEC`/`PATHEXT`）而非整体继承宿主 env。
5. 在 installer 模式下写入交付清单（`recordInstaller`）。

当前交付为未签名安装包；签名与公证不在本流水线范围。

## 平台与 CI

- `delivery.yml` 按 `quality` → `test` → `package` 串联：`quality` 仅在 Ubuntu 执行静态门禁、`pnpm build` 与 `check:bundle-budget`；`test` 与 `package` 均为 `macos-15`、`windows-2022`、`ubuntu-24.04` 矩阵。
- `test` 在每个平台安装 Playwright Chromium 后执行测试：PR 上 Linux 跑 `pnpm test:coverage`、`pnpm test:storage`、`pnpm test:workbench`，macOS/Windows 只跑 `pnpm test`；push 到 `master` 或 `workflow_dispatch` 时三平台都追加 `test:storage` 与 `test:workbench`。Linux 安装 Chromium 系统依赖、`bubblewrap`/`socat`/`ripgrep` 并关闭宿主 `apparmor_restrict_unprivileged_userns`、Linux 冒烟使用 `xvfb-run -a`；Windows 仅 package job 在打包前执行 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })`（显式 `VENDORED_SRT_WIN_EXE`，用于 packaged pty 审计）并在安装后调用 `checkWindowsSandboxStatusAsync` 校验 `required`/`installed`/`versionMatches` 等价状态（步骤 `timeout-minutes: 10`），test job 不执行机器级 UAC 安装，macOS/Windows 直接运行。上述 CI 预处理尚未在真实三平台运行验证。真实验证现状为 `sandbox-runtime.test.ts` 仅 macOS 运行（覆盖 workspace-write/read-only 写隔离、`denyRead`、默认断网阻断 loopback、fd 7），Linux 未启用 fd 7 控制通道（不注入 preserve-fds），`windows-sandbox.test.ts` 仅 Windows 状态类型探测，Windows 设置入口仅由 `windows-sandbox-settings.test.tsx` browser mock 在 macOS 覆盖；Linux/Windows 真机隔离、Windows 真机 UAC 安装/状态/卸载测试与 CI 预处理运行验证仍待补齐（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md) 与 [测试策略](../architecture/testing.md)）。
- 覆盖率（`pnpm test:coverage`）仅在 Ubuntu 执行并上传 LCOV 与 `bundle-report.json`；三平台功能测试覆盖平台行为。
- `package` 仅在三平台 `test` 全部通过且事件为 `push` 到 `master` 或 `workflow_dispatch` 时运行，PR 跳过打包。打包前安装 Chromium，Windows package job 先完成 Windows 沙箱安装准备与安装后状态校验（`VENDORED_SRT_WIN_EXE`、`checkWindowsSandboxStatusAsync`，步骤 `timeout-minutes: 10`；packaged pty 审计需要），Linux 以 `xvfb-run -a pnpm package:installer` 打包，macOS/Windows 直接运行；保留 SBOM、`auditPackage` 与制品上传。
- 打包元数据由 `packaging-platforms.ts` / `packaged-dependencies.ts` 单表驱动；新增目标需同步审计与清单。

## 约束

- 不在打包脚本或审计中手写平台 if/else。
- 受信任技能与 `.gitattributes` 文本按 LF 保持字节稳定；图标变更需同步审计断言。
- 主运行时版本/哈希由 `platform/primary-runtime/runtime-definition.ts` 与供应链清单固定。
- `@anthropic-ai/sandbox-runtime` 锁定精确版本 `0.0.84`，升级前须在目标平台做真实隔离回归并记录结果（当前仅 macOS 自动化隔离覆盖，Linux/Windows 真机回归与 Windows 真机 UAC 安装/状态/升级重装/卸载测试尚待补齐；应用内安装/卸载入口仅经 macOS 静态/单元/browser mock 测试）；`srt-win.exe`、`apply-seccomp`、JVM agent 等 vendor 二进制通过 `electron-builder.json` `asarUnpack` 解包并由 `audit-package.ts` 校验版本、存在性（仅 POSIX 下 `apply-seccomp` 检查 `X_OK`，其余 vendor 文件仅 `F_OK`）及打包副本与已安装 `node_modules` 副本的 SHA-256 一致（固定 SHA-256 来自源码清单 apps/desktop/scripts/srt-vendor-manifest.json，并校验 lockfile tarball integrity），不进入 `execution-manifest`；`THIRD-PARTY-NOTICES.md` 已移除 DSH 并引用 `SRT-VENDOR-NOTICES.md`（内嵌/构建组件、版权归属、许可证全文与 glibc LGPL 源码/重新链接说明）；`pnpm check:licenses` 覆盖 npm 依赖元数据，`LGPL-2.1-or-later` 静态链接例外登记于 `scripts/license-policy.json`；发布 SBOM 由 `srt-vendor-sbom.ts` 扩展并 `--check` 校验（runtime/build scope）；升级 `srt` 时须同步更新 `apps/desktop/scripts/srt-vendor-manifest.json`（版本、tarball integrity、完整包文件与 vendor 固定 SHA-256、组件清单）并运行 `node apps/desktop/scripts/srt-vendor-notices.ts --write` 重新生成 `SRT-VENDOR-NOTICES.md`，`srt-vendor.test.ts` 与 `auditPackage` 会拦截漂移；旧 Windows ACL runner 与旧 `dist/sandbox-windows-acl.cjs` 不得出现在交付物中。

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
- [ ] `pnpm check:unused`（已通过）
- [ ] `pnpm check:architecture`
- [ ] `pnpm check:comments`
- [ ] `pnpm check:docs`
- [ ] `pnpm check:licenses`（覆盖 npm 依赖元数据；vendor 内嵌组件另由固定清单与 `srt-vendor.test.ts`/`auditPackage` 校验）
- [ ] `pnpm check:audit`（需要网络访问 pnpm registry/advisory；策略见 [错误、诊断与供应链策略](../reference/policies-and-diagnostics.md)）
- [ ] `pnpm check:maintainability`（已通过；当前登记 43 个文件和 201 个函数基线豁免，新增代码不应新增豁免）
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
- [ ] PR 上三平台 `test` 矩阵通过（Linux 含 `test:coverage`/`test:storage`/`test:workbench`，macOS/Windows 跑 `pnpm test`）；`master` push 或 `workflow_dispatch` 下，三平台 `test` 矩阵（`pnpm test`、`pnpm test:storage`、`pnpm test:workbench`）全部通过后才触发三平台 `package` 矩阵并全部成功；Linux 冒烟使用 `xvfb-run -a`；Ubuntu 工作区覆盖率基线通过且报告已上传。**当前已知缺口**：Linux/Windows 真实沙箱隔离回归与 Windows 真机安装/状态/升级重装/卸载测试仍待完成；`delivery.yml` 已配置 Linux 沙箱系统包（`bubblewrap`/`socat`/`ripgrep`），并仅在 Windows package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })`（显式 `VENDORED_SRT_WIN_EXE`）准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`；test job 不执行机器级 UAC 安装），但尚未在真实三平台运行验证；当前仅在 macOS `sandbox-runtime.test.ts` 执行真实隔离断言（fd 7 仅 macOS 已测，Linux 未启用控制通道），Windows `windows-sandbox.test.ts` 仅状态类型探测，Windows 设置入口仅经 macOS typecheck/lint、单元与 `windows-sandbox-settings.test.tsx` browser mock 测试（含卸载二次确认）。补齐并验证前不得宣称三平台真实隔离矩阵通过。
- [ ] 三平台 `sbom-*.cdx.json`（CycloneDX SBOM，扫描源码与锁文件，覆盖 npm 依赖元数据）已生成并随制品上传/归档；已由 `srt-vendor-sbom.ts` 合并 `srt` vendor 文件哈希与组件并经 `--check` 校验（runtime `required`/`embeddedIn`、build `excluded`/`buildInputFor`）；`SRT-VENDOR-NOTICES.md` 与 `THIRD-PARTY-NOTICES.md` 已打包；完整 `@anthropic-ai/sandbox-runtime` 包经 `electron-builder.json` `asarUnpack` 解包并由 `auditPackage` 按固定清单 `apps/desktop/scripts/srt-vendor-manifest.json` 校验 lockfile tarball integrity、完整包文件集合/固定 SHA-256、vendor 存在性与可执行位（仅 POSIX 下 `apply-seccomp` 检查 `X_OK`，其余 `F_OK`；不在 `execution-manifest`），旧 Windows ACL runner 打包项与旧 `dist/sandbox-windows-acl.cjs` 不存在。
- [ ] `pnpm check:licenses` 通过（仅 npm 依赖元数据）；新增许可证例外已评审并在 `scripts/license-policy.json` 登记 `reason` 与 `cleanup`；`@anthropic-ai/sandbox-runtime` 精确锁定 `0.0.84` 并完成升级回归（若升级）。
- [ ] `actions/dependency-review-action` 在 PR 通过（`pnpm-workspace.yaml` 的 `@anthropic-ai/sandbox-runtime>zod` override 保持 `4.6.7` 或更高已修复版本）；gitleaks 在 PR 与 push master、定时/手动任务通过（`.gitleaks.toml` 仅 allowlist 公开摘要清单 `apps/desktop/scripts/srt-vendor-manifest.json`）；`pnpm check:audit` 仅在定时/手动任务通过；CodeQL 在 push master、定时/手动任务通过；所有 audit allowlist 条目均包含 `advisory/package/reason/reviewBy` 且未过期。
- [ ] 发布前手动运行 `pnpm test:perf` 与 `pnpm test:mutation` 达标（关键模块变异分数 ≥80%，安全策略目标 ≥90%）；阈值调整已在 PR 记录原因。
- [ ] 依赖更新 PR 已处理且 Actions 仍固定 commit SHA（当前唯一默认使用 Dependabot；切到 Renovate 前先移除 `.github/dependabot.yml`）。
- [ ] 交付清单与安装包为当前 commit 产物；未签名说明已记录。
- [ ] 无新增 `eslint-disable`、`@ts-ignore`、`any`、未登记 TODO/FIXME。
- [ ] 无 React `act(...)` 告警、构建 warning 或 flaky 重跑。
- [ ] 按 [开发与故障排查 Runbook](development.md) 走通本地链路确认（Runtime 已就绪；普通界面无离线/本地探针入口）→ 模型引导 → 权限确认 → 历史分页 → 崩溃恢复 → 退出重启；内部 probe IPC/store 仅用于自动化测试与内部排障（`runtime-probe-store.test.ts` 与 IPC/契约测试）；确认正式界面无模拟文案/选择器且 `.harness` 未进入安装包。

### 失败处理

- 打包审计失败：按错误定位打包清单/资源哈希/平台目标，不绕过审计。
- 门禁变慢：优先使用 Turbo 缓存与按变更筛选；慢速 E2E/打包矩阵留在 master/发布或手动触发，不能静默移除。

相关 ADR：[ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)、[ADR-0009](../adr/0009-testing-ci-and-quality-gates.md)、[ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)。
