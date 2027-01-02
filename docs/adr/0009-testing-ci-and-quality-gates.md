# ADR-0009: 测试策略、架构边界、性能与 CI 门禁

- 状态：已接受
- 合并来源：ADR-0009、ADR-0011、ADR-0012、ADR-0021、ADR-0024、ADR-0026、ADR-0027
- 影响范围：根 `package.json`、`turbo.json`、`scripts/`、`.github/workflows/`、测试目录、`apps/desktop/src/**`、`apps/renderer/src/**`、`packages/shared/src/**`、`packages/ui/src/**`、性能与诊断模块

## 背景

仓库已具备分层测试、真实 Electron 存储与工作台冒烟以及打包审计，但架构边界、性能预算、本地脱敏诊断与 CI 门禁曾分别依赖文档约定或分散脚本。另一方面，CI 同时承担正确性门禁与风格统计、重复执行和定时性能/变异任务，导致反馈成本高、失败来源混杂且告警难以维护。

本 ADR 以当前有效的门禁规则为准，合并测试策略、全工作区边界检查、性能与诊断以及 CI 分层调度；其中补丁覆盖率门禁与 Nightly 定时任务已按后续决策移除，PR 三平台冒烟范围已收窄，相关历史关系与兼容要求保留在对应小节。

## 决策

### 测试分层与覆盖率

- 保留分层测试结构：Desktop/Renderer 单元使用 Node test，Renderer 交互使用 Vitest Browser，存储与工作台使用真实 Electron 冒烟，打包阶段使用 `auditPackage` 等打包审计。
- 覆盖率由 `pnpm test:coverage` 聚合三个工作区：Desktop/Shared/Renderer 单元使用 Node 内置覆盖率，Renderer 浏览器使用 Vitest v8 覆盖率；阈值按实测基线锁定并只升不降。Shared 构建输出 source map 并使用 `--enable-source-maps`，确保 LCOV 映射回 `.ts` 源文件。
- 属性测试继续使用 `fast-check`；Renderer 浏览器测试使用 `axe-core` 与真实 Chromium；测试新增优先表驱动、真实实现与不变量，禁止复制实现逻辑或依赖 flaky 重跑。
- Renderer 浏览器测试 provider 以最小 pnpm patch 修正 `@vitest/browser-playwright@5.1.2` 的测试 iframe 查找竞态：从当前 `iframe[data-vitest="true"]` 元素获取 `Frame` 而非按 `page.frame("vitest-iframe")` 名称查找，规避上游 vitest#11928 在复用测试页面时命中上一文件已卸载 frame；仅在升级到包含修复的版本前保留，届时删除 `patches/@vitest__browser-playwright@5.1.2.patch` 与 `patchedDependencies`。
- Renderer 构建与浏览器测试启用同一 React Compiler Babel preset：应用源码（renderer 与 `packages/ui` 的非 shadcn 部分）按 Compiler 编译运行，`packages/ui/src/components/*` 在 Vite 与 Vitest 中均从 Babel 编译范围显式排除以保持 shadcn 上游原样（路径匹配同时兼容 POSIX 与 Windows 路径分隔符），Vitest 另将测试文件排除以保持 per-case fixture 闭包不被提升；`apps/renderer/vite.config.ts` 的 `compilerLogger` 仅记录非 shadcn 源码的 `CompileError`，不记录 `CompileSkip` 跳过提示。

### Electron 工作台冒烟与变异测试

- `apps/desktop/test/workbench-electron.ts` 提供命名场景注册表：`B01` 主流程/隔离/重启、`B02` 权限确认取消不改状态、`B03` 窗口沙箱与弹窗/导航拦截、`B04` 陈旧命令回执拒绝、`B05` 正式入口无模型引导与无模拟界面/拒绝创建。依赖 fake 模型流的场景由测试脚本先构建并启动独立 `.harness` 入口，正式场景启动产品入口。`pnpm test:workbench` 默认运行全部场景，可用 `--scenario <name>` 单独调试。详见 [ADR-0006](0006-execution-and-model-runtime.md)。
- 变异测试采用 StrykerJS（devDependency），配置在 `stryker.config.json`，首批覆盖任务状态转移、应用生命周期与应用策略共享模块；输出 JSON 报告，发布前要求关键模块变异分数达到约定阈值。该任务保留为本地/发布前手动检查，不再在 CI 中定时运行。

### 全工作区架构边界门禁

- `scripts/check-architecture.mjs` 是全仓规则引擎，覆盖 desktop、renderer、shared、ui 四个源码根；保留并继续执行 Desktop 原有分层、kernel type-only、`ProfileResources` 泄漏与循环规则。
- 通用规则：
  - 相对导入不得跨越所属 workspace 源码根；跨 workspace 必须走 `@workspace/*` 声明的公开 subpath exports，禁止 root barrel 与未声明 workspace 依赖。
  - 外部依赖必须声明在所属 workspace 的 `dependencies`（仅类型导入允许 `devDependencies` / 对应 `@types/*` 类型包）；`node:*` 与 `electron` 仅允许 Desktop。
  - Renderer 仅 `apps/renderer/src/app/clients/desktop-bridge.ts` 可访问 `window.harness`（TypeScript AST 检查属性/元素访问，不误伤注释与字符串）；`@/` 别名仅 Renderer 使用。
  - 所有四个源码根参与运行时依赖循环检测（type-only 导入忽略；解析相对路径、Renderer `@/` 别名与 workspace 公开 exports）。
- 门禁使用现有 TypeScript 依赖（零新增工具依赖），并配有独立 fixture 测试 `scripts/test/check-architecture.test.mjs`，覆盖合法通过、违规失败、注释/字符串不误报与循环检测。
- 不引入临时违规豁免；若未来必须豁免，仅接受登记原因、清理条件的 allowlist，并禁止过期条目。

### 性能预算、本地诊断与可观测性

- **渲染产物预算**：`pnpm build` 后运行 `check:bundle-budget`，读取 Vite manifest 统计 JS/CSS gzip 总量、最大 chunk 与 markdown-vendor 分组；预算存于 `scripts/bundle-budget.json`，按实测基线加余量并在优化后收紧。报告写入 `apps/renderer/coverage/bundle-report.json` 并随 CI 产物上传。
- **共享逻辑微基准**：`scripts/perf/shared-logic.mjs` 使用 Node 内置计时，覆盖 cron/daily occurrence、canonical JSON 与 snapshot JSON；基线存于 `scripts/benchmark-baseline.json`（含容差比例），超限时失败，输出 `coverage/benchmark-shared.json`。该检查保留为本地/发布前手动执行。
- **Electron 性能冒烟**：`apps/desktop/scripts/performance.ts` 离线启动真实生产构建，测量 harness ready、可交互启动、主进程/Renderer/总内存，输出 `apps/desktop/coverage/performance-report.json`；绝对上限暂定宽松，稳定后收紧。该检查保留为本地/发布前手动执行。
- **本地诊断**：
  - `app/diagnostics.ts` 维护启动标记、版本/平台、应用与 Runtime 状态、内存内计数、最近 50 条错误与导出器健康统计；`exportBundle` 原子写入脱敏 JSON。
  - `app/diagnostics-log.ts` 在 Profile userData `logs/` 下写入固定字段 JSONL，大小上限与轮转，只接受 allowlist 标量；任何包含路径分隔符、空白或非 token 字符的值替换为 `redacted`。
  - `platform/ipc/ipc-observer.ts` 提供可选 observer，`ipc-registration.ts` 在不影响错误语义前提下汇报 `rejected`/`failed` 计数；不传递载荷参数。
  - `app/diagnostics-menu.ts` 仅在 main 原生维护菜单提供“查看诊断摘要…”与“导出诊断信息…”，Renderer 不接收原始路径或未脱敏数据。
  - OTLP 导出器新增 `delivered/failed/dropped/pending` 计数并暴露 `piExporterStatistics()`；继续遵守显式同意、固定字段、HMAC 化身份、有界超时与不阻塞不变量。

### CI 流水线与三平台测试

- `.github/workflows/delivery.yml` 拆分为 `quality` → `test` → `package` 三个 job，后两者 `needs` 前序 job。
- `quality` 仅在 `ubuntu-24.04` 执行与平台无关的核心门禁：`lint`、`check:architecture`、`typecheck`、`build`、`check:bundle-budget`；`bundle-report.json` 由该 job 生成并上传，不在 `test` job 重复执行体积预算。静态门禁不重复到 macOS/Windows。
- `test` 矩阵为 `macos-15`、`windows-2022`、`ubuntu-24.04`，`fail-fast: false`，同时暴露三平台失败原因：
  - PR 上 `ubuntu-24.04` 运行 `pnpm test:coverage`（同时完成测试与覆盖率收集）、`pnpm test:storage`、`pnpm test:workbench`，保留完整 Linux 反馈与工作区覆盖率基线；Windows、macOS 只运行 `pnpm test`，保留平台特定单元/集成测试（沙箱真实验证当前仅 macOS `sandbox-runtime.test.ts`；CI 预处理与三平台打包审计已运行验证，Linux/Windows 真机隔离与 Windows 真机交互安装/状态/卸载尚未完成，见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）。
  - `push` 到 `master` 或 `workflow_dispatch` 时，三平台都追加 `test:storage` 与 `test:workbench`，全部通过后才触发三平台 `package` 与安装包构建。
  - 各平台先安装 Playwright Chromium；Linux test/package 安装 Chromium 系统依赖、`bubblewrap`/`socat`/`ripgrep` 并关闭宿主 `apparmor_restrict_unprivileged_userns`（用于 Chromium 与 user namespace 检查），并使用 `xvfb-run -a` 运行存储与工作台冒烟，macOS/Windows 直接运行；Windows 仅在 package job 运行 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })`（显式 `VENDORED_SRT_WIN_EXE`，用于打包后审计）并在安装后调用 `checkWindowsSandboxStatusAsync` 校验 `required`/`installed`/`versionMatches` 等价状态（步骤 `timeout-minutes: 10`），test job 不执行机器级 UAC 安装（当前 Windows 测试不依赖已安装沙盒）；打包 PTY 审计在 Windows 验证受限 PTY 拒绝、受限非 PTY srt-win 执行与显式 `danger-full-access` PTY，在 Linux 通过宿主 `/proc` 标记检查 PID 命名空间后代清理。上述 CI 预处理与三平台打包审计已在 `workflow_dispatch` 三平台 package job 实测通过。
  - Windows 完整运行 `pnpm test`；`windows-sandbox.test.ts` 仍保留并仅在该平台做状态类型探测。CI 仅在 package job 保留 Windows 安装准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`），并已在 CI windows-2022 package job 实测通过（`provisioned`/`credPresent`/`wfp=installed`/`seclogon=ok`）；`srt-win` 安装/状态（`credPresent`/`seclogon`/`loopback-mismatch`/非提权 `cannot-read`）/升级重装/卸载清理真机测试与真实隔离回归仍待补齐（应用内三个固定 IPC、执行设置入口与卸载二次确认已接入，安装/卸载异步非阻塞 main、串行互斥，退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证），UAC 取消保留已有状态，但仅在 macOS 经 typecheck/lint、单元与 browser mock 测试），`sandbox-runtime.test.ts` 仅在 macOS 运行（Linux/Windows 跳过；Linux 不注入 preserve-fds、fd 7 控制通道未启用/待后续真机方案）；后续补齐要求见 [ADR-0043](0043-sandbox-runtime-full-migration.md)；`srt-win` 0.0.84 受限子进程无 TTY 且不转发 stdin，受 Windows 限制 PTY 与非空 stdin 已 fail-closed（`PROCESS_UNSUPPORTED_MODE`），`package` job 不另设 Windows 沙箱测试步骤，只在打包前安装供打包后审计验证受限非 PTY 与显式 `danger-full-access` PTY。
  - Linux 覆盖率步骤仅保留 `pnpm test:coverage` 与 `coverage-reports` 产物上传，用于趋势观察；LCOV 只在 Ubuntu 聚合。
- `package` 依赖 `test`，仅在 `push` 到 `master` 或 `workflow_dispatch` 且三平台测试全部通过后运行；PR 跳过打包。三平台打包矩阵保留 CycloneDX SBOM、`pnpm package:installer`、`auditPackage` 与原有制品上传路径；Linux 使用 `xvfb-run -a`。
- 不引入签名、公证或发布流程改造；不新增无依据的 `continue-on-error`、平台跳过或门禁放宽。

### 按路径触发的仓库检查与安全扫描

- `.github/workflows/docs-check.yml` 仅在 `docs/**`、`README.md`、`AGENTS.md` 变化时以最小 Node 环境运行 `check:docs`；`.github/workflows/script-tests.yml` 仅在 `scripts/**` 变化时安装依赖并运行 `test:scripts`。使用 GitHub 原生 `paths:`，不引入额外 paths-filter action。
- `.github/workflows/dependency-policy.yml` 仅在 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`apps/*/package.json`、`packages/*/package.json` 变化时执行 `pnpm check:licenses`（含 `pnpm install --frozen-lockfile`）；不再在该 workflow 中运行 `check:audit`。
- `.github/workflows/security.yml`：`dependency-review` 与 `gitleaks` 继续覆盖 PR；gitleaks 使用仓库根 `.gitleaks.toml` 扩展默认规则并仅将公开摘要清单 `apps/desktop/scripts/srt-vendor-manifest.json` 加入路径 allowlist；`codeql` 仅在 push `master`、定时与手动触发时运行；`check:audit` 保留在每周定时与手动触发中，PR 漏洞增量由 `dependency-review-action` 负责，避免与 `dependency-policy.yml` 或 `delivery.yml` 重复。
- 不保留 `.github/workflows/nightly.yml`：`hygiene`（`check:unused`、`check:comments`、`check:maintainability`、`check:duplication`）、`performance` 与 `mutation` 不再定时运行，对应根命令、脚本、配置与基线文件保留为本地/发布前手动检查，文档明确标注为手动/发布前执行。维护性/重复度检查如需恢复为阻断门禁，应另行修订 ADR 并同步 allowlist 策略。

### 门禁历史与兼容说明

- 原 `check:patch-coverage` 门禁（对 PR/分支新增或修改的生产源码要求 90% 命中，并以 `scripts/coverage-allowlist.json` 豁免 Electron 接线等路径）已被移除：删除根脚本、`scripts/check-patch-coverage.mjs`、`scripts/test/check-patch-coverage.test.mjs` 与 allowlist，并从 Linux `test` 移除对应步骤与 `BASE_REF` 环境变量。不新增替代性的 diff 覆盖率脚本，也不为被删除的门禁建立新的豁免清单或例外机制。
- Nightly 的 `hygiene`、`performance`、`mutation` 与 PR 上 macOS/Windows 的 `test:storage`/`test:workbench` 属于历史调度，当前以“Linux PR 全量 + `master`/`workflow_dispatch` 三平台全量 + 手动检查”为准。

## 替代方案与边界

- **保持单 `checks` job 加打包阶段补测**：实现简单，但 Windows/macOS 平台行为暴露过晚，且质量与平台测试失败来源混杂，不采用。
- **三个平台重复静态门禁**：可获得完全对称的日志，但浪费 macOS/Windows 计费分钟在平台无关检查上，不采用。
- **`package` 与 `test` 并行或仅依赖 Ubuntu 测试**：缩短发布链路但违反“全量测试通过后再打包”门禁，不采用。
- **继续在每个 PR 运行全部静态与仓库巡检命令**：可获得密集的本地一致性反馈，但大部分风格巡检与当前改动无关，且重复执行审计/测试/体积预算，反馈收益低于流程成本，不采用。
- **全部删除自定义门禁脚本**：会失去仓库边界、许可证与安全策略的可执行约束，不采用。
- **把所有路径检查塞进一个大 workflow 并引入 paths-filter action**：减少文件数量但引入第三方动作和维护滤镜规则；采用 GitHub 原生 `paths:` 与小型独立 workflow，更简单可审计。
- **保留 90% 补丁覆盖率并维护 allowlist / 仅保留可测目录 / 降为告警**：Electron 接线豁免会长期膨胀，重构与格式变动易被误算，或仍保留维护面；均不采用，改为整体覆盖率基线加关键行为测试。
- **保留全部 Nightly 任务 / 将三平台冒烟全移入 Nightly / 删除手动脚本与基线**：共享 runner 噪声与 allowlist 维护成本高，Nightly 已删除，且删除脚本会失去发布前排查与基准能力；均不采用。
- **把打包改为仅 tag/手动触发**：可降低 master 构建成本，但会延迟打包链路持续验证；当前保留每次 master 推送的 `package` 验证，后续如调整需单独修订。

## 后果

- 正向：测试、架构边界、性能预算与诊断均有可执行、可复现的入口；PR 阻断命令聚焦正确性与交付风险，Linux 不重复跑测试，审计和体积预算各只执行一次；关键 Linux 冒烟、三平台单元测试、覆盖率基线、安全扫描与 `master` 三平台打包仍保留。
- 成本与风险：macOS/Windows 的 `test:storage`/`test:workbench` 回归要到 `master` 推送或手动触发才暴露，PR 阶段依赖 Linux 冒烟与平台单元测试；风格/维护性、性能与变异指标不再自动门禁，需要发布前按清单手动执行；PR 可能新增未被测试执行的分支，依赖 review 与关键模块针对性测试。`test` 需先安装 Chromium，覆盖率只在 Ubuntu 聚合。
- 迁移：分支保护 required checks 同步为 `quality`、`test (os)`、`package (os)`；PR 上 `package` 按事件条件跳过，不视为缺失门禁；`docs`（docs-check）、`script-tests` 与 `dependency-policy` 为按路径触发的条件检查，路径过滤规则变化时需同步维护 `paths` 列表。
- 回滚条件：三平台矩阵仅因 runner 基础设施故障持续不可用且经确认非产品缺陷时，可调整 timeout、缓存或 runner 版本；不得通过移除平台测试、跳过或 `continue-on-error` 恢复打包，缩减矩阵或改变触发条件必须修订本 ADR。若 Nightly 巡检发现持续回归且影响合并质量，经确认后可将特定检查恢复到 PR，但应保持去重后的触发方式并更新本 ADR。若需重新引入增量覆盖率，应先评估可采集覆盖率的工作区范围与豁免成本，并以新 ADR 记录方案与清理条件，不恢复为静默 allowlist。
- 不变量：门禁必须在本地与 CI 使用同一命令与配置；三平台 `test` 全绿前 `package` 不得启动；门禁与发布结论不得将未执行的平台验证表述为已通过：当前三平台 `test` 可运行策略/单元回归，真实隔离仅 macOS `sandbox-runtime.test.ts`（Linux/Windows 跳过；Linux 未启用 fd 7 控制通道），`windows-sandbox.test.ts` 仅 Windows 状态类型探测；应用内 Windows 安装/卸载入口、卸载二次确认与固定 IPC 已接入但仅在 macOS 经静态/单元/browser mock 测试；CI 已配置 Linux 沙箱系统包并仅在 Windows package job 保留安装准备步骤，三平台 package job 与 Windows install/status、打包审计已验证通过；补齐 Linux/Windows 真机隔离、Windows 真机交互安装/状态/升级重装/卸载清理测试前，不得宣称三平台真实隔离矩阵通过（见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）；覆盖率产物路径、SBOM、安装包与交付清单上传路径保持不变，`auditPackage` 不绕过；`check:licenses` 仅覆盖 npm 依赖元数据；发布 SBOM 在扫描源码/锁文件后由 `apps/desktop/scripts/srt-vendor-sbom.ts` 并入固定清单中的 `srt` vendor 文件哈希与内嵌组件；`quality` 的核心命令、三平台 `test` 全部通过后才开始 `package`、PR 的 gitleaks/dependency-review 与定时 CodeQL/audit 不变；权限策略、存储格式、IPC 边界、生命周期与原生确认不因删除补丁覆盖率门禁而放宽，重要模块仍须有断言的行为测试，禁止为覆盖率数字写无断言测试。覆盖率阈值、性能预算与代价评估调整必须在 PR 记录原因。
- 诊断与日志不得包含凭据、会话正文、工具原始参数或未脱敏路径；OTLP 导出不得因诊断失败而阻塞执行；诊断字段变更需同步 `docs/reference/policies-and-diagnostics.md`。

## 验证

- 命令：`pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm build`、`pnpm check:bundle-budget`、`pnpm check:docs`、`pnpm check:licenses`、`pnpm check:audit`、`pnpm test:scripts`、`pnpm test`、`pnpm test:coverage`、`pnpm test:storage`、`pnpm test:workbench`、`pnpm test:perf:shared`、`pnpm test:perf:desktop`、`pnpm test:mutation`、`pnpm package:installer`；手动/发布前检查运行 `check:unused`、`check:comments`、`check:maintainability`、`check:duplication`、`test:perf`、`test:mutation`。
- 文件与工作流：`.github/workflows/{delivery,security,docs-check,script-tests,dependency-policy}.yml`（确认 `nightly.yml` 已删除）、`scripts/test/check-architecture.test.mjs`、`apps/desktop/test/workbench-electron.ts`、`apps/desktop/test/diagnostics.test.ts`、`.harness` 独立入口、`docs/architecture/testing.md`、`docs/reference/policies-and-diagnostics.md`、`docs/runbooks/{development,release}.md`、[ADR-0006](0006-execution-and-model-runtime.md)。
- CI 上以 `workflow_dispatch` 手动触发各 workflow 验证路径过滤与 job 依赖。
