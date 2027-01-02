# 模块：桌面运行时（app / kernel / platform / profile / storage）

## app（组合根）

**责任范围**：启动编排（`main.ts`）、窗口/IPC 注册、应用与 Profile 生命周期、退出流程、可信确认实现、授权动作组装与 Profile 服务装配。
**不拥有**：业务规则（在 `kernel/policy` 与领域模块）、持久化格式细节（`storage`）、平台适配（`platform`）。

### 公开边界与端口

- `main.ts` / `bootstrap.ts`：`main.ts` 只调用 `bootstrapDesktop()`；`bootstrap.ts` 负责启动编排与组合根 `allowFakeModel` / preload / 测试 IPC 接缝，默认将 Profile 资源的 `executionPolicy.allowFakeModel` 设为 `false`（fail-closed），正式默认不启用 fake。
- `preload.ts` / `app/ipc/desktop-preload.ts`：正式 preload 经 `createDesktopBridge()` 暴露固定桥（无 `testHarness`）；测试 Harness preload 位于 `apps/desktop/test/harness/`，经测试脚本构建到 `.harness/`。preload 经 esbuild 压缩并保留名称，见 `apps/desktop/scripts/build-preload.ts`。
- `app/profile-controller.ts`：Profile 生命周期实现，实现 `kernel/contracts/controller.ts` 的 `ProfileController`。
- `app/profile-resources.ts`：唯一组装完整 `ProfileResources` 的地方；领域只接收窄 facet。
- `app/lifecycle/registry.ts`：跨域退出顺序与依赖。
- `app/guarded-operation.ts`：泛型 guarded operation 管线。
- `app/diagnostics.ts` / `diagnostics-log.ts` / `diagnostics-menu.ts`：有界脱敏诊断快照、JSONL 日志轮转与原生查看/导出入口；`platform/ipc/ipc-observer.ts` 只汇报 IPC 拒绝/失败计数。字段与使用方式见 [诊断、错误与策略参考](../reference/policies-and-diagnostics.md)。
- 领域 `*-ipc.ts` 适配器可调用 `app/privileged-actions/`；非适配器禁止导入 `app/`。

### 依赖方向

`app → domains / storage / platform / profile / kernel`；不得被非适配器领域反向导入。`kernel/contracts` 对领域只允许 `import type`。

### 拥有的数据/生命周期

App 状态机、窗口引用、ProfileController、主服务（插件宿主、Runtime resolver、process host、native、speech、storage）、Profile 生命周期状态机。

### 核心不变量与失败模式

- 启动失败逆序清理已创建资源；退出失败保留游标可重试/取消/强制 finalize。退出失败同时记录脱敏 `quit_failure` 诊断事件。
- 单实例锁与 host profile 解析发生在 ready 前；测试 userData 必须在临时目录前缀下。
- `--background`/`--hidden` 在存在托盘或 macOS Dock 恢复入口时以无窗口方式进入 ready；托盘创建失败在非 macOS 回退创建可见窗口，macOS 保留 Dock fallback；托盘/Dock/`second-instance` 经 `restoreWindow` 创建或显示窗口。托盘菜单提供可选“登录时启动（后台）”。有启用日程且无可用窗口时退出确认 fail-closed（取消退出），不为了弹窗新建窗口；详见 [ADR-0031](../adr/0031-schedules-and-automation.md)。
- 诊断只记录固定 token 字段与计数；任何路径/凭据/自由文本被替换为 `redacted`；诊断或日志写入失败绝不阻塞启动、IPC 或退出。
- 启动首屏不等待内置运行环境自检；`AppLayout` 异步挂载全局运行环境 toast，启动自检不显示检测/加载或成功 toast，`ready`/`unprepared`/`unsupported`/`cancelled` 与读取失败等静默结果不创建 toast，仅内置运行环境真正失败/准备中时呈现全局持久错误/进度提示；可重试失败仅提供“修复”（执行阶段失败文案提示检查磁盘空间或权限后重试），不可重试失败由主进程诊断消息给出“请重装应用”指引并提供“稍后处理”，准备中允许取消；迟到读取/操作响应受状态代际保护，不覆盖更新的推送状态（含 `preparing` 进度与 rejected 响应）；不把应用 Runtime 或进程沙箱状态混入同一修复入口（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- IPC 只绑定可信窗口与文档，重复 dispose 幂等；Harness IPC disposer 与普通窗口 IPC 同一生命周期释放。
- 正式装配拒绝 `agent.mode === 'fake'` 且 Profile 资源未显式开启 `executionPolicy.allowFakeModel` 的 fake 运行（继续、分支与自动化执行在 main 侧拒绝），不再保留旧 fake 任务只读模式，Profile 打开/恢复时的中断修复、问题与审批清理以及退出清理不再跳过 fake 任务与会话；仅独立测试 Harness 与测试夹具在组合根显式开启该策略。详见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)。

### 测试与扩展

`lifecycle-registry.test.ts`、`guarded-operation.test.ts`、`ipc-boundary-guards.test.ts`、`ipc-confirmation.test.ts`、`profile-state-machine.test.ts`、`lifecycle` 状态机测试。
新增授权动作放 `kernel/policy` 纯策略 + `app/privileged-actions` 组装，并同步权限矩阵与确认测试。

文档：[架构总览与进程模型](../architecture/overview.md)、[授权与权限矩阵](../architecture/authorization.md)、[生命周期](../architecture/lifecycle.md)。

## kernel（契约、错误与授权策略）

**责任范围**：纯类型端口 `contracts/profile.ts`、`contracts/controller.ts`；结构化领域错误 `errors/domain-error.ts`；不可信文本转义与确认请求构造的纯策略 `policy/`。
**不拥有**：Electron 窗口、存储实现、领域服务实例。

- `kernel/contracts/profile.ts`：`ProfileScopeResources`、`ProjectResources`、`WorkspaceResources`、`ConversationResources`、`ModelChatResources`、`ExecutionResources`、`CapabilityResources`、`ProfileScopePort`、`TaskApi`、`PluginRuntime`、`LocalIdentity`；组合视图命名为 `ProfileResourceSet`，由 app 别名为 `ProfileResources`。
- `kernel/contracts/controller.ts`：`ProfileController` 与 `TransientResources` 端口。
- `kernel/errors/domain-error.ts`：`LocalOperationError`、`OperationCancelledError`、`ModelUnavailableError`、`RevisionConflict`、`StorageRecoveryError`、`domainErrorCode`。
- `kernel/policy/index.ts`：确认策略与 `TrustedConfirmation` 类型。

依赖规则：

- `kernel/policy`、`kernel/errors` 不依赖领域或 `app/`。
- `kernel/contracts` 引用领域类型必须 `import type`，且不可在运行时依赖领域实现（见 `scripts/check-architecture.mjs`）。

不变量：

- `TrustedConfirmation` 只由 main 实现，Renderer 没有决策入口。
- 不可信文本进入确认前转义控制字符、换行与双向控制符。
- 领域错误公共消息从 `LocalOperationError` 派生；`domainCategory` 用于日志与错误目录（见 [诊断、错误与策略参考](../reference/policies-and-diagnostics.md)）。

测试与扩展：`guarded-operation.test.ts`（泛型资源管线）、`domain-error` 相关测试；新增确认种类需更新 `TrustedConfirmationKind`、对应策略函数、权限矩阵与测试。

## platform

**责任范围**：Electron/Node 平台适配器：主运行时解析与 payload 验证、进程宿主与 worker、基于 `@anthropic-ai/sandbox-runtime` 的多平台进程沙箱与 Sandbox Session Host、网络出站代理、IPC 注册/预加载校验基础设施、可信窗口策略、打包资源声明。
**不拥有**：业务授权策略（kernel/policy/app）、领域规则。

关键文件：

- `ipc/ipc-registration.ts`：sender/URL/参数校验、错误脱敏与 handler dispose。
- `ipc/preload-invoke.ts`：preload 侧 DTO 校验与固定方法映射；正式 preload 与独立测试 Harness preload 共用该基础设施，Harness 仅通过固定窄通道追加 `testHarness`（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- `electron/window-policy.ts`：可信文档匹配、权限/请求/导航/预览窗口策略。
- `resources/packaged-resources.ts`：worker/static/module 资源清单。
- `primary-runtime/`：目标平台/架构定义、运行时解析器、payload 哈希验证；`status()` 轻量校验清单锚点/兼容性/清单结构与入口存在性，`resolve()`/`prepare()` 保留全量逐字节 SHA-256 与发布前烟测/复核，轻量检查、完整 inspection 与准备 job 单飞并协调取消；内置源缺失/完整性/不兼容失败不可重试并引导重装，已安装 payload 或准备阶段 profile 目录/staging 复制校验等本地失败可重试，悬空/循环符号链接、符号链接目标嵌套 `ENOTDIR`、符号链接 manifest 以及源根目录被普通文件替换等场景转为受控 `missing`/`integrity` 文案且不泄漏路径（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- `process/`：ProcessHost、process-tools、worker、平台 PTY 适配。
- `sandbox/`：`@anthropic-ai/sandbox-runtime` 适配、Sandbox Session Host 与 macOS Seatbelt / Linux `bwrap` / Windows `srt-win` 后端策略；旧自写 runner 与 DSH ACL 依赖已移除。
- `network/`：宿主出站代理环境与安装；受限进程的域名白名单过滤由每个 Sandbox Session Host 持有的独立 `srt` 代理与 main 下发配置构成。

### 进程沙箱（sandbox-runtime）

- **统一实现与版本。** 进程沙箱全面使用 `@anthropic-ai/sandbox-runtime`（`srt`），锁定 `0.0.84`（Apache-2.0，研究预览），不保留旧 macOS Seatbelt / Linux `bwrap`+Landlock / Windows DSH ACL 自写 runner、自动回退或 `@deepseek-ai/dsh-sandbox-windows-acl` 依赖。`srt` 不可用、初始化失败或平台前置条件缺失时受限模式 fail-closed，只有显式 `danger-full-access` 可绕过且仍受 main 原生确认与审批约束（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。
- **架构与生命周期。** 每个信任域（Profile/工作区 + 生效策略/网络白名单/读拒绝）使用独立 Sandbox Session Host 子进程，持有独立 `srt` 配置与代理并返回包装后的 argv；wrap 请求同时携带 main 构造的非路径受控环境覆盖，Windows 宿主在 srt-win argv 的 `--` 前追加 `--env` 传入子进程。原因在于 `srt` 的 `SandboxManager` 是进程级单例且 Windows 不支持 per-exec `allowRead`/`allowWrite`。POSIX 下宿主以独立进程组启动，失败/销毁时杀掉该进程组；每条命令结束释放时请求宿主调用 `srt` 的 `cleanupAfterCommand()`（清理 Linux 挂载点）。`ProcessWorker` 继续负责 PTY、取消、后台 Job 与进程树清理；fd 7 JSON RPC 控制通道在 macOS 已测，Linux 不注入 preserve-fds（bubblewrap 无此选项，控制通道未启用/待后续真机方案），Windows 的额外句柄转发待真机验证；宿主或代理崩溃时任务失败并清理关联进程，不降级。策略只由 main 可信状态构造，不读取 `~/.srt-settings.json` 或项目内配置，不以逐命令网络列表作为隔离边界。
- **隔离语义。** 受限模式默认断网，域名白名单由 main 持有并按 `srt` 校验规则归一化（拒绝单标签主机（仅 `localhost` 例外）、`*.com`、未加方括号 IPv6、前导零端口；支持带方括号 IPv6 与 IPv4-mapped IPv6）：项目级白名单可被任务/会话显式列表替换（而非追加），任务/会话支持 `clearNetworkAllowlist: true` 恢复继承项目白名单；扩权（含清除后项目列表更大）需 main 原生确认。委派子会话动态继承父会话当前有效白名单，父收紧/清除时级联更新；项目/任务白名单或审批策略变更、workflow 运行期间白名单变更取消受影响的受管进程与 workflow 进程。日程（单项目/group 副本）与 MCP 事件触发器在创建/更新/重新确认时始终持久化显式 `networkAllowlist` 快照（含 `[]`；创建或提交新目标按当时项目白名单快照，group 创建按各副本项目当前白名单；不改变目标的更新/重新确认保留已有显式快照与空数组；group 更新显式列表覆盖全部副本、未显式列表保留各副本现有快照；group 各副本可不同且一致性忽略该字段），旧数据缺失白名单会被精确 schema 拒绝，需清理本地数据或从已验证备份恢复，不回退当前项目白名单，项目后续放宽不自动扩权；事件触发器确认/运行文案与落盘快照一致。所有受限 `ProcessHost` 启动统一注入内置 `denyRead`（路径以 `srt` `literal` 形式传入避免 glob 误解），拒绝 Profile 目录/明文密钥配置、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube`、云凭据、`.npmrc`/`.git-credentials`/`.netrc`、浏览器配置目录等；Profile 内的内置运行时 `runtime/<digest>` 子树通过 `allowRead` 精确放行以保持 `node`/`python` 可用，无运行时开关，仅 `danger-full-access` 可绕过。Windows 安装固定 `skipProfileGrant: true`，无用户 Profile 读基线，因此 `read-only` 额外将 `workspaceRoot` 与 `additionalWritableRoots` 以 `allowRead` 授予 `srt-sandbox`。`read-only` 零写并显式封堵 `srt` 默认可写例外。`workspace-write` 仅工作区、额外授权可写根与每次执行临时目录；macOS/Linux（POSIX）将 `TMPDIR`/`TMP`/`TEMP` 指向每进程私有临时目录，并将 `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`XDG_CACHE_HOME` 与缓存目录重定向到该私有目录并纳入可写范围（POSIX 会话级 `allowWrite` 不含共享 session 根，私有 temp 通过 customConfig/包装收窄）；Windows `srt-win` 保留共享 session 临时根，受限子进程从 `srt-sandbox` 账户 profile 起环境，仅接收 `--env` 覆盖：`HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`/`TEMP`/`TMP`/`TMPDIR`/`XDG_CACHE_HOME`/`PNPM_HOME`/npm 缓存目录等路径变量不转发，受限子进程的 `HOME`/`TEMP`/`APPDATA` 使用 `srt-sandbox` 账户自身 profile/temp（同机共享，不是每进程私有 HOME/TEMP）；`LANG`/`LC_ALL`/`TERM`（PTY）及 Python/npm 控制开关等非路径受控变量通过 `--env` 传入。受限模式校验 `cwd`/工作区/额外可写根为存在物理目录（realpath 一致），`danger-full-access` 跳过该根路径校验。Linux 沙箱有独立 loopback（不能访问宿主服务），macOS/Windows 默认禁止 loopback（Windows 不启用 `allow-loopback`，macOS 不启用 `allowLocalBinding`）。
- **范围边界。** 仅 shell/Node 的 `ProcessHost` 执行路径受该沙箱约束；MCP stdio 进程、插件 hooks、Browser 与 Native 能力不在 shell 沙箱内，不得宣传为全应用进程隔离。
- **平台后端。** macOS 使用 Seatbelt（沙箱内允许 PTY 所需配置），真实隔离测试已覆盖（`sandbox-runtime.test.ts`）；Linux 依赖系统 `bwrap`（建议 ≥0.5）、`socat`、`ripgrep` 与可用 user namespace，`support()` 检查可执行文件并运行 `bwrap` functional probe（检测 Ubuntu AppArmor/userns 限制），缺失/不可用 fail-closed，不保留 Landlock 回退；Linux 不注入 `--preserve-fds`（bwrap 无此选项），fd 7 JSON RPC 控制通道未启用/待后续真机方案，命令结束调用 `cleanupAfterCommand()`；Linux 真机隔离测试仍待补齐；`.github/workflows/delivery.yml` 的 Linux test/package job 已配置安装 `bubblewrap`/`socat`/`ripgrep` 与 AppArmor userns sysctl，并已在 CI Ubuntu test/package job 实测通过（打包审计通过宿主 `/proc` 标记验证 PID 命名空间后代清理）。Windows 使用 `srt-win` 后端（不使用 MXC），`support()` 调用 `checkWindowsSandboxStatusAsync` 检测 `provisioned`/`credPresent`、版本匹配、WFP（含非提权 `cannot-read` 与 `loopback-mismatch`）与 `seclogon` 状态，任一非 ready 时 `available=false`，探测失败返回固定脱敏中文状态且不回显原始错误文本；`sandbox.ts` 提供 `getWindowsSandboxSetupStatus()`、`installWindowsSandbox()` 与 `uninstallWindowsSandbox()`（`skipProfileGrant: true`、`allowLoopback: false`），安装/卸载异步非阻塞 main、串行互斥；退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证）；UAC 取消保留已有状态，结果按返回状态提示；共享契约 `packages/shared/src/capabilities/process.ts` 提供无输入 `getWindowsSandboxSetup`/`installWindowsSandbox`/`uninstallWindowsSandbox`（channel `harness:process:windows-sandbox-*`，输出 `{ required, installed, versionMatches, message }`），`main-window.ts` 已注册三个固定 IPC handler，Renderer 执行设置在 Windows UA 下挂载 `windows-sandbox-setup.tsx`：显示状态，未安装/版本不匹配显示“安装 Windows 沙箱组件”，就绪显示“卸载 Windows 沙箱组件”并在卸载前二次确认，处理 busy/`aria-busy`/toast；升级后版本不匹配可通过同一入口重装。上述入口仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试；Windows 真机 UAC、`checkWindowsSandboxStatusAsync`（尤其非提权 `cannot-read`、`seclogon`、`loopback-mismatch`、`credPresent`）与卸载流程尚未验证。`.github/workflows/delivery.yml` 仅在 Windows package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })`（显式 `VENDORED_SRT_WIN_EXE`）准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`），用于打包后的审计；test job 不执行机器级 UAC 安装（当前 Windows 测试不依赖已安装沙盒），CI Windows package job 已实测安装/状态校验与打包审计通过（受限 PTY/stdin 拒绝、受限非 PTY srt-win 读取与显式 `danger-full-access` PTY），Windows 真机隔离与交互安装/升级/卸载测试仍待补齐。Windows 受限子进程 HOME/TEMP/APPDATA 使用 `srt-sandbox` 账户自身 profile/temp（同机共享，不是每进程私有）；非路径受控环境变量经 srt-win `--env` 覆盖传入，`read-only` 授权工作区根通过 `allowRead` 授予读访问。`srt-win` 0.0.84 受限子进程无控制台/TTY 且不转发 stdin，Windows 受限模式在启动前以 `PROCESS_UNSUPPORTED_MODE` 拒绝 PTY 与非空 stdin，仅显式 `danger-full-access` 可用交互 PTY；非 PTY 命令的 stdout/stderr 正常。Windows enforcement 为 partial，alpha 限制还包括沙箱内 Schannel 客户端（PowerShell `Invoke-WebRequest`、.NET、`winget`、Schannel Git）不可用，fd 7 额外句柄转发需真机验证（`srt-win` 可能不转发额外句柄或遮蔽环境）。
- **打包。** `@anthropic-ai/sandbox-runtime` 整包通过 `electron-builder.json` 的 `asarUnpack` 解包，由 `audit-package.ts` 按固定清单 `apps/desktop/scripts/srt-vendor-manifest.json` 校验完整包文件集合与固定 SHA-256（安装/暂存树精确、打包树无额外文件且运行时文件齐全）、lockfile tarball integrity、vendor 存在性与可执行位（仅 POSIX 下 `apply-seccomp` 检查 `X_OK`，其余仅 `F_OK`），并递归检查嵌套 `node_modules/**/package.json`（含嵌套多版本副本）的直接父包声明、父包在 `pnpm-lock.yaml` snapshot 中的解析版本与去重交付清单（不加入 `execution-manifest` 的 unpacked 清单）；`THIRD-PARTY-NOTICES.md` 已移除 DSH 并加入 `srt` 0.0.84、vendor 二进制与传递依赖；`pnpm check:licenses` 覆盖 npm 依赖元数据；`srt-vendor-manifest.json` 固定完整包文件/vendor SHA-256、tarball integrity（由审计校验），内嵌/构建组件、版权归属、许可证全文及 glibc LGPL 源码/重新链接说明随 `SRT-VENDOR-NOTICES.md` 打包；发布 SBOM 由 `srt-vendor-sbom.ts` 扩展并区分 runtime/build scope、`--check` 校验；旧 Windows ACL runner 打包项与旧 `dist/sandbox-windows-acl.cjs` 移除。

依赖规则：`platform` 不得引用 `app/`；`kernel` 契约对领域只允许 type-only 引用。平台条件留在适配器，不在领域散落。

不变量：

- IPC 注册校验 sender、senderFrame、可信文档 URL、参数个数；错误只透传 `LocalOperationError` 消息。
- 打包资源哈希/供应链固定；Windows `srt-win` 与 ConPTY 差异由适配器处理，沙箱前提缺失或初始化失败时受限执行 fail-closed，不自动降级；Windows 状态非 ready 时 `support().available=false`，状态探测失败仅返回固定脱敏中文；跨平台 fd 7 仅 macOS 已测，Linux 未启用控制通道/待后续真机方案，Windows `srt-win` 额外句柄转发仍待真机验证；workspace-write 的私有临时目录与 HOME/缓存重定向仅 macOS/Linux 成立，Windows 使用共享 session 根与 `srt-sandbox` 账户 profile/temp，非路径受控环境变量经 `--env` 传入，`read-only` 授权工作区根通过 `allowRead` 授予读访问；Windows 受限模式拒绝 PTY 与非空 stdin（srt-win 无控制台/TTY 且不转发 stdin），仅显式 `danger-full-access` 可用交互 PTY。
- 内置运行环境轻量状态校验不读取 payload 字节；真正使用或准备运行环境前仍完成全量哈希校验并保留首次使用自动准备语义；诊断文案受控且不暴露路径、命令或子进程输出（见 [ADR-0007](../adr/0007-renderer-runtime-resources-and-notifications.md)）。
- 文件路径 canonical 身份统一使用 native realpath 长路径。
- Windows 控制子进程的 fd 7 管道使用 overlapped 模式。
- 出站代理仅接受 HTTP(S) 代理；无效或不受支持的代理环境变量安全回退为直连或由显式协议代理覆盖，并按变量名/原因写入主进程诊断（不输出原始 URL），Runtime 进程不重复告警。
- 出站代理 finalizer 在退出时释放。

测试入口：`packaging-target.test.ts`、`preview-window-policy.test.ts`、`ipc-boundary-guards.test.ts`、`broker-boundaries.test.ts`、`ptc-result-transfer.test.ts`、`sandbox-policy.test.ts`、`network-policy.test.ts`；`sandbox-policy.test.ts` 覆盖 Windows `read-only` 授权根读放行、受限模式 PTY/非空 stdin 拒绝与 srt-win `--env` 覆盖插入；真实隔离仅 `sandbox-runtime.test.ts`（目前仅 macOS，Linux/Windows 跳过）；`windows-sandbox.test.ts` 仍存在且仅在 Windows 做状态类型探测；Renderer `windows-sandbox-settings.test.tsx` 以 mock 覆盖非 Windows 不挂载、Windows UA 下状态与安装/卸载（含卸载二次确认）busy/`aria-busy`/toast。Linux/Windows 真机隔离与 Windows 交互安装/状态（尤其非提权 `cannot-read`、`loopback-mismatch`）/卸载测试仍待验证；`.github/workflows/delivery.yml` 的 Linux 沙箱系统包与 Windows package job 安装准备步骤及三平台打包审计已在 CI 运行验证通过（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。

相关：[架构总览与进程模型](../architecture/overview.md)、[平台适配 ADR](../adr/0001-runtime-trust-and-platform.md)、[sandbox-runtime 迁移 ADR](../adr/0043-sandbox-runtime-full-migration.md)。

## profile

**责任范围**：Profile 目录定位与格式初始化（`directory.ts`）、Profile 生命周期状态机（`profile-state-machine.ts`）。
**不拥有**：Electron 窗口、Profile 服务创建（`app/profile-controller.ts`）与领域业务。

- `directory.ts`：`hostProfile(argv)`、`localDirectory(userData, identity)`、`initializeProfile`、`LocalIdentity`。
- `profile-state-machine.ts`：`transitionProfileLifecycle` 纯函数与单实例状态机 harness。

数据与不变量：

- Profile 名称来自 host 参数，不允许 Renderer 指定目录；目录名为 SHA-256。
- 空目录初始化写入 `store-format`（`wx`、`0600`）；已有非 `conversation-v2` 格式或非空目录缺少格式标记时保留原文件并直接报错（不归档、不覆盖），需清理该 Profile 数据或从已验证备份恢复。
- 状态机相位与正交字段统一管理；非法转移抛错，不静默修正。

测试入口：`apps/desktop/test/profile-state-machine.test.ts`、`profile-storage.test.ts`、`test/fixtures/inbox.ts`。

文档：[生命周期](../architecture/lifecycle.md)、[存储与恢复](../architecture/storage.md)。

## storage

**责任范围**：Profile 持久化基础设施：DurableStore、envelope、原子 JSON、文件摘要、路径 containment、凭据存储、备份/恢复、runtime probe 存储、本地错误兼容导出。
**不拥有**：业务 schema（各领域/profile）、Electron 窗口与生命周期（app）。

关键文件：

- `durable-store.ts`：revision 冲突、临时文件原子替换、onWriteFailure 冻结与恢复。
- `envelope.ts` / `storage-format.ts`：版本化编解码与格式登记。
- `atomic-json.ts` / `fs-sync.ts` / `file-digest.ts`：同步持久化与哈希。
- `local-files.ts`：Blob 导入限额、读取、目录授权目标与项目文件夹名校验。
- `local-backup.ts`：format 5 备份、校验与隔离恢复。
- `credential-storage.ts`：受保护存储探测与加解密接口；模型 Provider（`models.json`）与 Web 搜索（`web-search.json`）的明文 API Key 不走此接口，由各自服务直接保存在 Profile 本机配置文件中（见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)）。
- `runtime-probe-checkpoints.ts` / `runtime-probe-store.ts`：Runtime probe 检查点存储（`shell-state.json`，仅用于自动化测试与内部排障，设置页不展示探针入口）。
- `profile-storage-schema.ts`、`project-state.ts`、`ui-preferences.ts`：Profile 业务 schema/状态辅助；项目打开文件夹时原子创建项目、首条目录授权与只读文件夹摘要（`folder`），同一规范文件夹复用已有项目。`local-files.ts` 的 `deleteBlob` 仅删除经项目命名空间校验的不可变 artifact；会话删除的墓碑与独占 Blob 清理见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。`web-search` 设置存储使用显式 `key: string|null` 明文保存搜索 API Key（`0600` 文件、不进入备份），并按精确 `StateSchema` 校验；旧 DeepSeek Messages 配置与旧 `encrypted` 不会被迁移或归一化，不兼容数据会被拒绝，需清理本地数据或从已验证备份恢复，见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)、[ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)。

不变量：

- 写入失败冻结存储，必须显式 `recover()` 核对；释放失败保留游标、不重复 close。
- 备份校验大小/哈希/归属/引用闭合；恢复不自动激活目录授权或执行所有权。
- 不迁移未知格式；非 `conversation-v2` 格式与缺少格式标记的已有目录直接报错并保留原文件，需清理 Profile 数据或从已验证备份恢复。Profile 各 store 打开与备份收集均使用精确当前 schema 校验，不提供旧字段忽略或归一化：执行设置拒绝已移除的 `maxParallelToolCalls`、`allowParallelInProgress`、`userQuestions`、`maxActiveSubagents`、`maxDepth`（子代理限额改由 shared 固定部署常量提供），界面偏好拒绝已退役的 `density`（紧凑布局固定为默认），模型 Provider 拒绝 `listing`/`retryPolicy`/`modelsMaxAgeMs` 以及旧 `encrypted` 或缺失 `key`，Web 搜索拒绝旧 `encrypted` 与旧 `LegacyWebSearchConfig`；不兼容数据需清理本地数据或从已验证备份恢复，见 [ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)、[ADR-0019](../adr/0019-settings-and-ui-simplification.md)、[ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md)。任务/草稿的旧 `mode: 'fake' | 'real'` 不再兼容读取：`ChatDocument`/`ChatPrepareInput` 删除 `mode` 字段，旧草稿携带该字段会被精确 schema 拒绝；产品写路径不再剥离 mode（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- 打开/恢复时修复中断任务与清理问题/审批不再排除 fake 任务与会话；正式入口统一拒绝 `agent.mode === 'fake'` 且 Profile 资源未显式开启 `executionPolicy.allowFakeModel` 的运行，不再保留旧 fake 只读历史（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- 路径 containment 检查覆盖符号链接/逃逸。

测试入口：`profile-storage.test.ts`、`conversation-history.test.ts`、`session-journal.test.ts`、`resource-reader.test.ts`、`pnpm test:storage`。

文档：[存储与恢复](../architecture/storage.md)。
