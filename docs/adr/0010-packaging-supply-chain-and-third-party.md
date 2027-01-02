# ADR-0010: 打包、供应链与第三方底层库

- 状态：已接受；合并自原 ADR-0010、ADR-0013、ADR-0020。历史修订：原 ADR-0010 的 PR 漏洞审计去重方式已由原 ADR-0027（现 [ADR-0009](0009-testing-ci-and-quality-gates.md)）取代，本 ADR 记录当前有效规则；原 ADR-0013 的自写 Gregorian 日程实现已被原 ADR-0020 的 `@js-temporal/polyfill` + `croner` 方案取代，但其 TypeBox 校验编译缓存与历史索引/日程时区有界缓存等决策继续有效；原 ADR-0020 中应用身份授权与会话允许/拒绝/撤销、逐应用同意部分已由原 ADR-0039（现 [ADR-0017](0017-capabilities-credentials-and-permissions.md)）取代。
- 合并来源：ADR-0010、ADR-0013、ADR-0020
- 当前有效修订：原 Windows ACL 沙箱方案（含 `@deepseek-ai/dsh-sandbox-windows-acl` 与自写 runner）已由 [ADR-0043](0043-sandbox-runtime-full-migration.md) 全面替换为 `@anthropic-ai/sandbox-runtime` 0.0.84；下列 Windows ACL 段落与相关依赖/打包条目保留为历史记录，当前以 ADR-0043 为准。
- 日期：2026-12-23
- 影响范围：`apps/desktop/scripts/`、`platform/primary-runtime/`、`.github/workflows/`、`scripts/license-policy.json`、`docs/reference/policies-and-diagnostics.md`、`packages/shared/src/schedules/*`、`packages/shared/src/common/validation.ts`、`apps/desktop/src/sessions/conversation-history*.ts`、`apps/desktop/src/capabilities/native/*`、`apps/desktop/src/platform/sandbox/*`、`apps/desktop/src/execution/ptc/*`、`apps/renderer/src/workbench/resources/spreadsheet-*`、打包与许可证清单

## 背景

安装包必须只包含受信任入口与匹配平台/架构的原生资源；主运行时、浏览器、原生依赖与受信任技能按字节校验，不能在平台上漂移。供应链风险还包括依赖漏洞、许可证、Actions 引用漂移与缺少可追溯的 SBOM。

Twilight 在 CUA（macOS Swift 原生 helper）、Windows ACL 沙箱、日程 Temporal-like/cron、PTC（Node VM worker/REPL/await transform）与表格滚动窗口上维护了较多自写底层实现。本次将这些机制替换为已验证的第三方库，同时保留 Twilight 的权限、审批、DTO、Profile/DurableStore、IPC 与打包边界。原 ADR-0013 曾针对 Schedule 与 DTO 校验热点尝试本地 Gregorian 实现与校验编译缓存；其中日程底层后由原 ADR-0020 改回 `@js-temporal/polyfill` + `croner` 薄适配，编译缓存与有界缓存继续保留。

## 决策

### 打包与产物完整性

- 平台/架构元数据集中在 `packaging-platforms.ts` 与 `packaged-dependencies.ts`；打包与审计共用。
- `package.ts` 在打包后必须运行 `auditPackage(root)`；发布 CI 以安装包/审计产物为必需项。
- 主运行时按 manifest 固定版本与 SHA-256，ASAR 内保存外部 payload 哈希清单。
- 受信任技能按字节计算摘要，`.gitattributes` 固定 LF 检出；打包审计验证 public 图标与 renderer 图标一致。
- 移除的旧入口（retired service）不得出现在产物；冗余 worker 入口禁止打包；独立测试 Harness（`.harness/` 或 `dist/` 下的 `test-harness` 入口）不得进入安装包或 ASAR（见 [ADR-0006](0006-execution-and-model-runtime.md)）。
- 发布工作流覆盖 macOS / Windows / Linux 矩阵，并在发布产物中附带 CycloneDX SBOM（根目录 `sbom-*.cdx.json`）；打包 job 仅在三平台完整测试矩阵全部通过后运行（PR 事件跳过，见 [ADR-0009](0009-testing-ci-and-quality-gates.md)），打包前安装所需 Playwright 浏览器并保留 `auditPackage` 审计。
- 不引入签名证书自动发现；发布为未签名交付物，签名策略另行立项。
- preload 由 `build-preload.ts` 以 esbuild 打包为单文件 CJS，并开启 `minify` 与 `keepNames`：压缩桥接样板体积，同时保留函数/类名以避免依赖名称反射的行为变化；产物仍受 `audit-package` 的 `preload.cjs` 存在性校验约束。

### 供应链安全门禁与依赖更新

- **许可证**：`scripts/check-licenses.mjs` 读取 `pnpm licenses list --json` 并按 `scripts/license-policy.json` 校验；宽松许可证允许，弱 copyleft 需登记策略，LGPL 原生二进制等仅允许明确包模式的复核例外，未知许可证或未复核 copyleft 直接失败。`pnpm check:licenses` 仅覆盖 npm 依赖元数据；`audit-package.ts` 按源码清单 `apps/desktop/scripts/srt-vendor-manifest.json` 校验 lockfile tarball integrity、整个 `@anthropic-ai/sandbox-runtime` 包的完整文件摘要（安装/暂存树要求集合与摘要精确一致，打包树拒绝额外文件并确保 `package.json`、`LICENSE`、全部运行时 `dist/**/*.js` 与 5 个 vendor 文件齐全）以及 POSIX 可执行位；vendor 内嵌组件、版权归属与许可证全文由 `apps/desktop/scripts/srt-vendor-notices.ts` 从固定清单生成到打包资源 `SRT-VENDOR-NOTICES.md`（`THIRD-PARTY-NOTICES.md` 仅引用该文件，不复制固定事实），发布 SBOM 由 `apps/desktop/scripts/srt-vendor-sbom.ts` 扩展。`apply-seccomp` 静态链接 glibc 的 `LGPL-2.1-or-later` 例外与 `blessing`、`Unicode-3.0` 已登记在 `scripts/license-policy.json`，由 `srt-vendor.test.ts` 校验 manifest 许可证 token 均被策略允许或覆盖。策略文档见 `docs/reference/policies-and-diagnostics.md`。`dependency-policy.yml` 在依赖清单/锁文件变化时只执行 `pnpm check:licenses`。
- **PR 依赖审查**：`actions/dependency-review-action` 拦截新增高危/严重漏洞与不合规许可证，负责 PR 漏洞增量。
- **依赖覆盖**：`pnpm-workspace.yaml` 的 `overrides` 将 `@anthropic-ai/sandbox-runtime>zod` 固定为已修复 `GHSA-mrhx-c7xc-m3w5` 的 `zod` `4.6.7`（上游声明 `^3.25.0`，其代码导入兼容子路径 `zod/v3`）；升级 `srt` 或确认上游已声明修复版本前不得移除该覆盖。
- **漏洞审计**：`pnpm check:audit`（包装 `pnpm audit --prod --json`）阻塞 `high`/`critical` 级别，保留在 `security.yml` 的每周定时与手动触发中；豁免必须登记在 `scripts/audit-allowlist.json`，包含 `advisory`、`package`、`reason`、`reviewBy`（YYYY-MM-DD），过期或缺失字段视为失败，未使用条目提示清理；策略见 `docs/reference/policies-and-diagnostics.md`。原 ADR-0010 曾让 PR 与 Nightly 同时运行 `pnpm check:audit`，该 PR 去重方式已由原 ADR-0027 取代为当前规则。
- **SAST**：公开仓库或启用 GHAS 时使用 CodeQL（`security-extended`）；否则以 Semgrep OSS 或等价开源规则集替代，并保证本地可复现。
- **密钥扫描**：`gitleaks/gitleaks-action` 对提交范围扫描，配合 GitHub Secret Scanning / Push Protection 仓库设置；仓库根 `.gitleaks.toml` 扩展默认规则并仅将公开摘要清单 `apps/desktop/scripts/srt-vendor-manifest.json` 加入路径 allowlist（避免 `generic-api-key` 将公开文件路径误报为密钥），其余路径保持默认规则。
- **SBOM**：发布矩阵在安装依赖与打包前扫描源码树与 `pnpm-lock.yaml`（不扫描 `node_modules`/安装包产物），由 `anchore/sbom-action` 生成 CycloneDX JSON 根文件 `sbom-*.cdx.json`，随安装包制品上传，与现有 `supply-lock.json`/哈希审计并存而非替代。该 SBOM 与 `pnpm check:licenses` 覆盖 npm 依赖元数据；`srt` vendor 文件固定哈希与内嵌组件由 `apps/desktop/scripts/srt-vendor-sbom.ts` 合并进 `sbom-*.cdx.json`，runtime 组件标记 `scope=required` 与 `embeddedIn`，构建期 crate 标记 `scope=excluded` 与 `buildInputFor`，随后由 `srt-vendor-sbom.ts --check` 验证扩展完整；`audit-package.ts` 用源码固定清单 `apps/desktop/scripts/srt-vendor-manifest.json` 校验版本、完整包文件固定 SHA-256、lockfile tarball integrity 与安装/暂存/打包副本一致性；内嵌组件、版权归属与许可证全文随 `SRT-VENDOR-NOTICES.md` 打包。
- **Actions 引用与自动依赖更新**：所有第三方 GitHub Actions 固定到完整 commit SHA；`.github/dependabot.yml` 维护 Actions 与依赖升级（不自动合并 major 升级），且为默认且唯一启用的配置。如管理员安装 Renovate App 并决定切换，必须先移除 Dependabot 配置，二者不得同时启用。

### 第三方底层库替换

#### CUA

- 使用 `agent-desktop` 的 macOS 原生 CLI，由受 `ProcessHost` 管理的 Node helper 进程通过既有 JSONL 协议调用；保留 `NativeService` 的窗口/快照（60s TTL）校验、截图坐标换算、`dispatched/verified` 回执与未知效果停止逻辑。
- 应用身份授权、会话允许/拒绝/撤销与逐应用同意部分已被原 ADR-0039（现 [ADR-0017](0017-capabilities-credentials-and-permissions.md)）取代：Native 控制仅依赖 macOS 辅助功能与屏幕录制系统权限；`NativeIdentity.id` 继续使用 Swift 规则：优先 `sha256("macos:bundle-id:"+bundleId)`，否则 `sha256("macos:executable-path:"+realpath)`。
- `agent-desktop` 的 ref 由 helper 映射到 Twilight elementIndex 和 snapshotId；窗口 ID 在 `w-<number>` 与数值 DTO 之间映射。
- 截图经 PNG 尺寸解析与窗口点 bounds 适配到既有 capture DTO。缺少窗口级图层输入的通用元素操作通过最后一次观察的 focused/editable ref 和窗口坐标转换实现；需要焦点的命令显式使用 `--headed`。
- PoC 在本机 macOS 实测了用法、权限查询、应用选择/启动、窗口列表、快照/元素与日志输出；屏幕录制未授权的拒绝路径也保持 `PERMISSION_DENIED`。
- 缺少的带按键/修饰键拖拽与 `holdMs` 按住点击由 `@crowecawcaw/xa11y` 的 `InputSim.drag` / `moveTo+keyDown+mouseDown+mouseUp+keyUp` 补底层（取消时先平衡释放按键/鼠标再报告取消）；旧 Swift `CuaNative` 与 `build-native.ts` 删除后保留 agent-desktop + xa11y 的纯适配，不保留 Swift helper。

#### Windows ACL 沙箱（历史记录，当前由 ADR-0043 取代）

**当前有效规则**：Windows 进程沙箱改用 `@anthropic-ai/sandbox-runtime`（`srt`）的 `srt-win` 后端（不使用 MXC）；`support()` 通过 `checkWindowsSandboxStatusAsync` 检测 `provisioned`/`credPresent`、安装/版本匹配、WFP（含非提权 `cannot-read` 与 `loopback-mismatch`）与 `seclogon`，状态非 ready 时 `available=false`，探测失败返回固定脱敏中文状态且不回显原始错误文本。`sandbox.ts` 提供 `getWindowsSandboxSetupStatus()`、`installWindowsSandbox()` 与 `uninstallWindowsSandbox()`（`skipProfileGrant: true`、`allowLoopback: false`；安装/卸载异步非阻塞 main、串行互斥，退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证），UAC 取消保留已有状态，结果按返回状态提示）；共享契约 `packages/shared/src/capabilities/process.ts` 提供无输入 `getWindowsSandboxSetup`/`installWindowsSandbox`/`uninstallWindowsSandbox`（channel `harness:process:windows-sandbox-*`，输出 `{ required, installed, versionMatches, message }`），`main-window.ts` 已注册三个固定 IPC handler，Renderer 执行设置在 Windows UA 下挂载 `windows-sandbox-setup.tsx` 显示状态并提供安装/卸载入口（未安装/版本不匹配显示“安装 Windows 沙箱组件”，就绪显示“卸载 Windows 沙箱组件”并在卸载前二次确认），升级后版本不匹配可通过同一入口重装；Windows 受限子进程 HOME/TEMP/APPDATA 使用 `srt-sandbox` 账户自身 profile/temp 而非每进程私有目录；`srt-win` 0.0.84 受限子进程无控制台/TTY 且不转发 stdin，受限 PTY 与非空 stdin 以 `PROCESS_UNSUPPORTED_MODE` fail-closed 拒绝，仅显式 `danger-full-access` 可用交互 PTY。上述入口仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试；Windows 交互式 UAC、`checkWindowsSandboxStatusAsync`（尤其非提权 `cannot-read`、`loopback-mismatch`）与卸载流程尚未验证，CI windows-2022 package job 已实测 `installWindowsSandboxAsync`/`checkWindowsSandboxStatusAsync` 通过（`provisioned`/`credPresent`/`wfp=installed`/`seclogon=ok`）。`.github/workflows/delivery.yml` 的 Linux test/package job 已配置安装 `bubblewrap`/`socat`/`ripgrep` 并保留 AppArmor userns sysctl；Windows 仅在 package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })`（显式 `VENDORED_SRT_WIN_EXE`）准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`；test job 不执行机器级 UAC 安装，当前 Windows 测试不依赖已安装沙盒），上述 CI 预处理与三平台打包审计已运行验证；Linux/Windows 真机隔离与 Windows 交互安装/升级/清理测试仍待补齐。旧 `@deepseek-ai/dsh-sandbox-windows-acl` 依赖、自写 runner 与打包项已移除。三平台沙箱目标、网络白名单、敏感读拒绝与当前验证状态见 [ADR-0043](0043-sandbox-runtime-full-migration.md)。以下原决策仅保留为历史说明：

- 使用 `@deepseek-ai/dsh-sandbox-windows-acl` 的 `AclSandbox` / `AclWriteGrant` / `workspaceWriteSid` 程序化 API，经新的薄 runner 适配 `sandbox.ts` 的 `ConfinedProcess` 与 `ProcessHost` 契约。
- workspace-write 保留私有 temp 目录（`dsh-*`）、TMP/TEMP 重写、workspace ACE 常驻复用、temp ACE 退出撤销；read-only 零 grant；兼容包的 `--write-sid` seam-managed 参数形状。
- 控制 FD 7 在受限 Node 子进程上通过 runner 内的命名管道桥接（`TWILIGHT_PROCESS_CONTROL_PIPE`），stdout/stderr 继承与 Job Object 清理由包的 kill-on-close job 与既有 supervisor scope 负责。旧 `platform/sandbox/windows/**` 全部删除。
- Windows 行为等价条件：真机测试必须覆盖 read-only/workspace-write、私有 temp、ACL 复用/撤销、取消与退出 127、stdio/控制通道、Job 清理；本机非 Windows 环境无法执行这些测试，交付前须在 Windows 真机/CI 验证。

#### 日程与时间

- 原 ADR-0013 曾以 `schedule-zone.ts`、`schedule-instant.ts`、`schedule-fields.ts` 实现自写 proleptic Gregorian 算术、RFC 9557 解析与 Intl-backed 时区转换并移除 `@js-temporal/polyfill`；该日程底层方案已被原 ADR-0020 取代，以下为当前有效规则。
- PoC 发现 `temporal-polyfill` 与现有 DTO 错误契约（RFC 9557/属性 coercion/calendar 拒绝的精确 RangeError 文案）不兼容，因此选用 `@js-temporal/polyfill`（ISC）替换本地 Temporal-like 实现；保留 `schedule-zone/fields/instant/calendar` 的薄适配签名、四位数年份范围、calendar 白名单与错误消息。
- 仅支持 `iso8601`/`gregory` 日历；其他已识别日历 fail-closed 抛出 `Unsupported calendar`，避免静默按 Gregorian 解释非 ISO 年份。
- cron 使用 `croner` 的 `CronPattern` 解析与字段展开，保留 Twilight/DSH 的 canonical 文本、5 字段限制、星期/日期 OR 语义、400 年搜索范围与错误消息；PoC 发现 croner/cron-parser 对 DST gap 采用前移而非 DSH 的跳过本地不存在的时刻，因此 next/previous occurrence 仍按 Temporal 时区解析与既有日程算法计算。
- **DTO 校验编译缓存（原 ADR-0013 保留决策）**：`packages/shared/src/common/validation.ts` 的 `parseDto` 缓存 TypeBox `Compile` 实例，并重写 `additionalProperties: false` 为 `{not:{}}` 以对齐 `Value.Check` 的原型继承语义；缓存用 schema 签名/指纹检测原地修改，布尔 schema 与非序列化 schema 回退 `Value.Check`。大 DTO 校验约 5x（TaskState）至 50x（消息数组）提升。
- **有界缓存（原 ADR-0013 保留决策）**：历史索引与日程时区增加有界缓存，并在条目原地重排/替换时失效或重建。

#### PTC

- 全量改用 `@earendil-works/pi-codemode`（QuickJS WASM，MIT）与 `quickjs-wasi`（MIT）。沿用现有受管 Node PTC 环境进程和 JSONL 控制协议；每次求值在 worker thread QuickJS VM 中执行，工具 RPC、审批、取消、结果分块、输出/消息预算继续走既有 host 策略链。
- 支持 `function-body`、`repl`/`script` 的顶层语句与最终表达式适配、TypeScript 类型剥离、`inspect(...values)`/`text`/console 日志、`tools.*` JSON 参数/结果。
- 持久状态语义变更为同步 JSON `store(key, value)` / `load(key)`，单值上限 `MAX_STORE_VALUE_CHARS`（256 KiB），总量上限 `MAX_STORE_TOTAL_CHARS`（1 MiB）；按环境进程保存，`per-call` 每次新 VM、`persistent-in-memory` 与 `vm-script` 且 `scriptPersistence: true` 共享 JSON 状态。**不再承诺跨调用保留 live JS 变量、函数、闭包或计时器**；失败求值不提交 store 写入，超时/输出超限/取消/权限变化清空状态。模型指令、设置文案与文档同步更新。旧的 `ptc-script-await*`、Node VM/REPL worker 实现删除。PTC 设置输入按精确 `PtcUserSettingsSchema` 校验，拒绝旧完整设置对象；worker `parseWorkerLimits` 仅接受 JSON limits，不再接受旧数字字节参数。

#### 表格预览

- `@tanstack/react-virtual`（MIT）替换自写滚动窗口计算与滚动监听；使用其核心 `Virtualizer` 与观察器（避免 React Compiler 对 `useVirtualizer` 的 incompatible-library 规则），保留自写合并单元格、冻结行列、样式、公式栏、键盘/焦点导航与可访问性。

#### 不替换项

- Skill frontmatter 继续使用 `yaml`；Workflow schema 校验保留当前受限子集；Office 转换继续使用 `@deepseek-ai/libreoffice-kit` supply-lock；`pi-agent-core`、`pi-ai`、`playwright-core`、MCP client、`sharp` 继续保留；Profile/DurableStore/Trusted Confirmation/插件宿主与现有 IPC DTO 不动。

### 第三方许可证与打包清单

- `agent-desktop` 1.4.1：npm 元数据与包 README 标注 Apache-2.0；仓库 LICENSE 文件在离线环境未能直接取回，正式发布前须核对上游仓库实际 LICENSE 并随包保留全文（与 npm 元数据不一致时停止发布）。
- 以下第三方依赖锁定精确版本并纳入 `pnpm-workspace.yaml` catalog 与 lockfile：

| 依赖                                   | 版本       | 许可证                                       | 用途/备注                                         |
| -------------------------------------- | ---------- | -------------------------------------------- | ------------------------------------------------- |
| `agent-desktop`                        | 1.4.1      | Apache-2.0（npm 元数据，待核对上游 LICENSE） | macOS CUA 原生 CLI                                |
| `@crowecawcaw/xa11y`                   | 0.17.0     | MIT                                          | 拖拽/按住点击输入底层                             |
| `@anthropic-ai/sandbox-runtime`        | 0.0.84     | Apache-2.0                                   | 三平台进程沙箱（研究预览；当前有效，见 ADR-0043） |
| `@deepseek-ai/dsh-sandbox-windows-acl` | 0.0.1-rc.1 | BSD-3-Clause                                 | 历史：Windows ACL 沙箱，已随 ADR-0043 移除        |
| `@js-temporal/polyfill`                | 0.5.1      | ISC                                          | 日程时区/时间计算                                 |
| `croner`                               | 11.2.0     | MIT                                          | cron 模式解析与字段展开                           |
| `@earendil-works/pi-codemode`          | 1.11.0     | MIT                                          | PTC QuickJS WASM                                  |
| `quickjs-wasi`                         | —          | MIT                                          | PTC QuickJS WASM 运行时                           |
| `@tanstack/react-virtual`              | 3.15.4     | MIT                                          | 表格虚拟化                                        |

- `quickjs.wasm`、codemode worker 与 agent-desktop helper 进入 `execution-manifest` 的 unpacked 清单；`@anthropic-ai/sandbox-runtime` 包通过 `electron-builder.json` 的 `asarUnpack` 解包，由 `package.ts` 注入 `onNodeModuleFile` hook（`apps/desktop/scripts/electron-builder-hooks.ts`）强制保留非 Windows 目标下会被 electron-builder 从 `node_modules` 剔除的 `srt-win.exe`，并由 `extraResources` 将会被 electron-builder 清理字段的 `package.json` 还原为上游原文以保持固定摘要，随后由 `audit-package.ts` 按固定清单 `apps/desktop/scripts/srt-vendor-manifest.json` 校验完整包文件集合与 SHA-256（安装/暂存树精确一致，打包树拒绝额外文件且运行时文件齐全）、lockfile tarball integrity 与 vendor 存在性/可执行位（仅 POSIX 下 `apply-seccomp` 检查 `X_OK`，其余 vendor 文件仅 `F_OK`；**不列入** `execution-manifest` 的 `executionUnpackedFiles`）；`audit-package.ts` 递归检查嵌套 `node_modules/**/package.json`（含嵌套多版本副本）的直接父包声明及父包在 `pnpm-lock.yaml` snapshot 中的解析版本，并将去重后的 `name@version` 列入交付清单；`THIRD-PARTY-NOTICES.md` 已移除 DSH 并加入 `srt` 0.0.84、vendor 二进制与传递依赖（`zod`/`commander`/`node-forge`/`@pondwader/socks5-server`）；`pnpm check:licenses` 覆盖 npm 依赖元数据；发布 SBOM 由 `srt-vendor-sbom.ts` 扩展 vendor 文件哈希与内嵌组件（runtime `required`/`embeddedIn`、build `excluded`/`buildInputFor`）并由 `--check` 验证；`THIRD-PARTY-NOTICES.md` 引用打包的 `SRT-VENDOR-NOTICES.md`（内嵌/构建组件、版权归属与许可证全文，由 `srt-vendor-notices.ts` 从固定清单生成，并含 glibc LGPL 源码/重链接说明）；`audit-package.ts` 断言旧 `@deepseek-ai/dsh-sandbox-windows-acl` 包与旧 worker `dist/sandbox-windows-acl.cjs` 不得打包；原 `dsh-sandbox-windows-acl` unpack 规则随 [ADR-0043](0043-sandbox-runtime-full-migration.md) 移除（历史记录保留）。`check:unused` 与 `check:maintainability` 均已通过（maintainability 登记 43 个文件和 201 个函数基线豁免）。
- 第三方库对象仅在 main/helper 进程内部使用，不传递给 Renderer 或 LLM。

## 回退与删除条件

- 每个模块独立适配层保留原有公共 DTO/API；如第三方行为与真实平台测试不兼容，可在对应 adapter 边界回退到原实现，不改变上层调用方。
- 旧 CUA Swift 源码、`build-native.ts` 与 Swift manifest/sha256 预期的删除条件：macOS 真机通过权限、应用发现/启动、观察、点击、截图（授权后）、取消与 helper 退出清理回归。
- 旧 Windows ACL 源码的删除条件（历史）：Windows 真机通过上述等价条件与打包审计；非 Windows 本地测试仅验证接口与打包映射。**当前修订**：旧 ACL 源码、依赖与打包项已由 [ADR-0043](0043-sandbox-runtime-full-migration.md) 迁移删除，不再保留回退路径。
- PTC 持久化语义变更不可静默回退到 live 变量承诺；如回退 Node worker，必须同步恢复指令/设置/测试并更新本 ADR。
- 旧自写日程实现与表格窗口计算已删除；若 polyfill/croner 或 react-virtual 在后续 bundle/性能预算回归中不可接受，按本 ADR 记录替代选型后再移除当前实现。

## 替代方案与边界

- 不引入 DSH/Cordis 插件体系，也不把第三方库对象交给模型或 Renderer；保留 Twilight 的权限、审批、DTO、Profile/DurableStore、IPC 与打包边界。
- `temporal-polyfill` 因与既有 DTO 错误契约（RFC 9557 解析、属性 coercion、calendar 拒绝的精确 RangeError 文案）不兼容而被否决，改用 `@js-temporal/polyfill`。
- `croner`/`cron-parser` 的 DST gap 语义为前移而非跳过本地不存在时刻，故仅采用 `croner` 的解析与字段展开，next/previous occurrence 仍由 Temporal 与既有日程算法计算。
- 原 ADR-0013 曾以性能不达标否决保留 `@js-temporal/polyfill`，并以范围过大否决完整日历换算；原 ADR-0020 基于精确错误契约与 DST 语义重新选型为 `@js-temporal/polyfill` + `croner`，仍只保留 ISO 日历白名单并对其他日历显式拒绝。
- 不引入签名证书自动发现；发布为未签名交付物，签名策略另行立项。
- 不替换的底层库与边界见“不替换项”；第三方适配不得改变上层公共 DTO/API。

## 后果

- 正向：打包漂移在发布前失败；供应链可追溯，许可证与漏洞问题在 PR/定时任务中可见；CUA、Windows ACL 沙箱、PTC 与表格虚拟化收敛到已验证的第三方库与薄适配层，减少自写底层维护；TypeBox 校验编译缓存与历史索引/日程时区有界缓存继续提供大 DTO 校验与历史读取性能收益。
- 成本与风险：新增原生依赖需同步打包配置、审计清单、许可证策略与平台矩阵；安全 workflow 可能因上游 advisory 噪声失败，需人工复核豁免与基线；第三方库引入额外许可证与 unpack 清单维护义务，Windows ACL 等价行为须依赖 Windows 真机/CI 验证；日程底层改回 polyfill + croner 后，仍需通过差分测试锁定错误契约、日历白名单与 DST 语义，新增日历类型需显式实现或拒绝。**当前修订**：`@anthropic-ai/sandbox-runtime` `0.0.84` 为研究预览，Windows 后端为 alpha（enforcement partial、Schannel 客户端限制；应用内已提供最小执行设置状态/安装/卸载入口与三个固定 IPC，升级后版本不匹配可重装，卸载前二次确认，状态检测覆盖 `credPresent`/`seclogon`/`loopback-mismatch`，但仅在 macOS 经 typecheck/lint、单元与 browser mock 测试，Windows 真机 UAC、`checkWindowsSandboxStatusAsync`（尤其非提权 `cannot-read`）与卸载流程尚未验证），`@anthropic-ai/sandbox-runtime` 整包由 `asarUnpack` 解包并由 `audit-package.ts` 按固定清单校验完整文件摘要、lockfile tarball integrity 与 vendor 存在性/可执行位（仅 POSIX `apply-seccomp` 检查 `X_OK`，其余仅 `F_OK`），列入 `THIRD-PARTY-NOTICES.md` 引用的 `SRT-VENDOR-NOTICES.md`；`pnpm check:licenses` 覆盖 npm 依赖元数据，vendor 的 `LGPL-2.1-or-later` 静态链接例外与 `blessing`/`Unicode-3.0` 已登记策略并由测试覆盖；发布 SBOM 已由 `srt-vendor-sbom.ts` 扩展并校验 scope/embeddedIn/buildInputFor；升级前需目标平台真实隔离回归（当前仅 macOS 自动化隔离，Linux/Windows 真机回归待补；CI 已配置 Linux test/package 沙箱系统包并仅在 Windows package job 保留安装准备步骤，三平台 package job 与 Windows install/status、打包审计已运行验证）；详见 [ADR-0043](0043-sandbox-runtime-full-migration.md)。
- 不变量：生产产物必须存在 `dist/main.js`、`preload.cjs`、runtime 锁与供应链清单；不得泄漏 retired 服务；未经复核不得使用新的 copyleft 依赖或未固定 SHA 的 Action；无效输入、范围/时区错误消息、DST gap/overlap 解析与字段 coercion 错误保持旧语义；历史租约与日志格式不变；PTC 持久状态受单值/总量上限约束且不承诺保留 live JS 变量；第三方库对象不得暴露给 Renderer 或 LLM。

## 验证

- `pnpm package:installer`、`pnpm check:audit`、`pnpm check:licenses`、`apps/desktop/scripts/build-preload.ts`、`apps/desktop/scripts/audit-package.ts`、`.github/workflows/{delivery,security,dependency-policy}.yml`、`scripts/audit-allowlist.json`、`docs/reference/policies-and-diagnostics.md`、[ADR-0009](0009-testing-ci-and-quality-gates.md)。
- 日程与校验缓存：`packages/shared/test/schedule-temporal-parity.test.ts`、`packages/shared/test/schedule-form.test.ts`、`packages/shared/test/schedule-occurrences.test.ts`、`packages/shared/test/common-json-validation.test.ts`、`apps/desktop/test/conversation-history.test.ts`、`apps/desktop/test/session-journal.test.ts`、`pnpm test:perf:shared`。
- 第三方适配：`packages/shared/test/schedule-*.test.ts`、`apps/desktop/test/native-service.test.ts`、`apps/desktop/test/windows-sandbox.test.ts`（仍保留且仅在 Windows 做 `srt-win` 状态类型探测；Linux/Windows 真机隔离与 Windows 真机安装/状态/清理回归待验证，见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）、`apps/desktop/test/sandbox-policy.test.ts`、`apps/desktop/test/network-policy.test.ts`、`apps/desktop/test/sandbox-runtime.test.ts`（仅 macOS 真实隔离）、`apps/renderer/test/browser/windows-sandbox-settings.test.tsx`（mock 客户端覆盖 Windows 设置入口挂载、卸载二次确认与安装/卸载 busy/`aria-busy`/状态/toast）、`apps/renderer/test/browser/project-settings-network.test.tsx`、`apps/renderer/test/browser/schedule-network-allowlist.test.tsx`、`ptc-result-transfer.test.ts`、`ptc-codemode.test.ts`、`apps/renderer/test/browser/spreadsheet-preview.test.tsx`、`native-settings.test.tsx`、`settings-*.test.tsx`。
- 发布前核对 `agent-desktop` 上游实际 LICENSE 并保留全文；`THIRD-PARTY-NOTICES.md`、`electron-builder.json` 的 `asarUnpack` 规则与 `audit-package.ts` 的 `srt` vendor 校验（版本、存在性；仅 POSIX 下 `apply-seccomp` 检查 `X_OK`，其余仅 `F_OK`；打包副本对已安装 `node_modules` 副本的 SHA-256 一致，固定 SHA-256 来自源码清单 apps/desktop/scripts/srt-vendor-manifest.json，并校验 lockfile tarball integrity）一致（`srt` vendor 不列入 `execution-manifest`）；`check:licenses` 覆盖 npm 依赖元数据；`SRT-VENDOR-NOTICES.md` 由固定清单生成并与打包副本校验一致，`THIRD-PARTY-NOTICES.md` 仅引用该文件而不复制固定事实；`audit-package.ts` 对完整 srt 包文件清单校验安装/暂存树精确一致与打包树无额外文件；发布 SBOM 由 `srt-vendor-sbom.ts` 合并 vendor 文件哈希与组件，并经 `--check` 校验。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:unused`、`pnpm check:architecture`、`pnpm check:comments`、`pnpm check:docs`、`pnpm check:maintainability`（43 文件/201 函数基线豁免）、`pnpm check:duplication`、`pnpm check:licenses`、`pnpm check:audit`、`pnpm test:scripts`、`pnpm test:coverage`、`pnpm check:bundle-budget`。
