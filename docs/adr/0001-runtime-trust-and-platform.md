# ADR-0001: 运行时、信任边界、授权与平台基础设施

- 状态：已接受
- 合并来源：ADR-0001、ADR-0002、ADR-0003、ADR-0008
- 影响范围：`main.ts`、`preload.ts`、`platform/`、`platform/ipc/`、`kernel/policy/`、`app/privileged-actions/`、`app/guarded-operation.ts`、`profile/`、`app/profile-controller.ts`、`app/lifecycle/`、所有 IPC 领域、`storage/`、`capabilities/native/`、`capabilities/browser/`

## 背景

- Renderer 渲染不可信内容（模型输出、HTML/PDF、插件界面）；权限、存储与确认必须留在 main，不能交给 Renderer 或 Pi Runtime 直接执行。
- 提权、不可逆外部效果与权限配置修改必须由用户明确确认；确认期间状态可能变化，Renderer 自报字段不可信。
- Profile 打开、挂起、恢复、退出重试与 Runtime 重建竞争同一批存储与任务资源；分散布尔值（`phase`、`connection`、`quitting`、`retiringRuntime`、`taskCloseStarted`）容易产生非法中间态与陈旧异步结果。
- Windows ConPTY、macOS/Linux 进程、打包资源与 Electron API 差异需要隔离；同时领域 IPC 需要统一的注册与错误边界，但不能让领域依赖组合根。

## 决策

### 进程模型与信任边界

- 保持 Electron main / preload / sandboxed renderer / Pi Runtime utility process 的现有模型。
- Preload 仅暴露固定 `DesktopBridge` 方法与 DTO 校验；不暴露任意 channel 或 `ipcRenderer`。
- IPC 边界（`platform/ipc/ipc-registration.ts`）校验 sender、senderFrame、可信 URL、参数个数并脱敏错误。
- 不可信预览使用无 preload 的独立沙箱窗口；`window.open`、导航与 webview 附加默认拒绝。
- 领域不引用 `app/`；仅 `*-ipc.ts` / `*-preload.ts` 适配器可调用 `app/privileged-actions/`。

### Main 持有的可信确认与 Guarded Operation

- 确认请求由 main 从当前状态构造并显示在原生窗口；Renderer 只能发起请求，不能批准。
- 确认策略为纯函数，位于 `kernel/policy/`；按领域拆分确认请求构造与判定。
- Profile 状态变更统一使用泛型 `guardedProfileOperation<Resources, Binding, Result>`：队列内 inspect → 队列外确认 → 队列内重新 inspect 比对 canonical binding 与 request 出现状态 → commit。
- 无队列操作使用 `requireConfirmation`。
- 不可信文案转义控制字符、换行与双向控制符；取消统一为 `OperationCancelledError`。
- 领域 IPC 通过 `app/privileged-actions/` 调用受保护动作，不自行拼接确认。

### Profile Scope / Generation 与生命周期

- 每个 Profile scope 分配 `scopeId` 与 `generation`；所有读取和提交在边界核对，不匹配立即拒绝。
- Profile 生命周期由 `profile/profile-state-machine.ts` 的显式转移表驱动；正交字段（connection、quitting、retiringRuntime、taskCloseStarted）纳入同一状态对象。
- 应用生命周期由 `app/lifecycle/app-state-machine.ts` 驱动。
- 退出/释放由 `app/lifecycle/registry.ts` 按 order + dependencies 幂等执行；失败保留游标，可重试、可取消、可强制 finalize。
- 启动失败按逆序清理已创建资源；已释放存储不得重复关闭。
- 挂起/恢复与恢复重建保留现有存储与确认语义；未知外部效果不自动重放。

### 平台适配器、IPC 基础设施与沙箱

- 平台差异留在 `platform/` 与对应适配器；worker 资源通过 `platform/resources/packaged-resources.ts` 单点声明。
- IPC 注册与 preload 校验基础设施位于 `platform/ipc/`；可信文档/窗口策略位于 `platform/electron/window-policy.ts`。
- IPC 错误边界只透传显式公开的 `LocalOperationError` 中文指引；任务/会话/聊天等定制边界不得用泛化 fallback 覆盖可公开的权限、校验、冲突或确认漂移原因（如所选模型尚未配置 Key、会话删除/归档/分支前置条件），未知内部错误仍返回各领域 fallback 且不暴露路径或 cause。
- 领域 IPC 文件（`*-ipc.ts`）作为适配器可调用 `app/privileged-actions/`；其余领域文件禁止引用 `app/`。
- 打包平台元数据由 `packaging-platforms.ts` / `packaged-dependencies.ts` 单表驱动；审计脚本验证打包内容。
- 进程沙箱当前统一由 `@anthropic-ai/sandbox-runtime`（`srt`）承担（见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）：每个信任域拥有独立 Sandbox Session Host，仅覆盖 shell/Node `ProcessHost` 执行路径；受限模式默认断网并内置敏感读拒绝，不可用或初始化失败时 fail-closed，只有显式 `danger-full-access` 可绕过且仍须 main 原生确认与审批。原自写 macOS Seatbelt / Linux `bwrap`+Landlock / Windows DSH ACL runner 与 `@deepseek-ai/dsh-sandbox-windows-acl` 依赖已移除。
- Windows `srt-win`：`windows-sandbox.test.ts`（仅 Windows 运行）仍只做状态类型探测；`support()` 通过 `checkWindowsSandboxStatusAsync` 检测 `provisioned`/`credPresent`、安装/版本匹配、WFP（含非提权 `cannot-read` 与 `loopback-mismatch`）与 `seclogon`，状态非 ready 时 `available=false`，探测失败仅返回固定脱敏中文状态；`sandbox.ts` 提供 `getWindowsSandboxSetupStatus()`/`installWindowsSandbox()`/`uninstallWindowsSandbox()`（`skipProfileGrant: true`、`allowLoopback: false`；安装/卸载异步非阻塞 main、串行互斥，退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证），UAC 取消保留已有状态，结果按返回状态提示），共享契约 `packages/shared/src/capabilities/process.ts` 提供无输入 `getWindowsSandboxSetup`/`installWindowsSandbox`/`uninstallWindowsSandbox`（channel `harness:process:windows-sandbox-*`，输出 `{ required, installed, versionMatches, message }`），`main-window.ts` 已注册三个固定 IPC handler，Renderer 执行设置在 Windows UA 下挂载 `windows-sandbox-setup.tsx` 提供状态显示与安装/卸载入口（卸载前二次确认）。上述入口仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试；Windows 真机 UAC、`checkWindowsSandboxStatusAsync`（尤其非提权 `cannot-read`、`seclogon`、`loopback-mismatch`、`credPresent`）与卸载流程尚未验证，Windows 真机隔离与 `.github/workflows/delivery.yml` 预处理步骤运行验证也尚未完成（Linux test/package 已配置沙箱系统包，Windows 仅在 package job 保留安装准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`），且 test job 不执行机器级 UAC 安装，但尚未在真实三平台运行）；`srt-win` 可能不转发额外句柄或遮蔽环境，需真机验证；Windows 受限子进程 HOME/TEMP/APPDATA 使用 `srt-sandbox` 账户自身 profile/temp 而非每进程私有目录（见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）。
- 文件系统 canonical path 统一使用 `realpathSync.native()`（与 `fs/promises.realpath` 返回的长路径一致），授权、workspace containment 与插件/技能路径比较不得混用 Windows 8.3 短路径。
- Windows 子进程的 fd 7 控制管道使用 `'overlapped'` stdio，避免 `net.Socket` 在同步全双工管道上读写死锁；跨平台 fd 7 仅 macOS 已测试，Linux 不注入 preserve-fds（bubblewrap 无该选项）且 fd 7 控制通道未启用/待后续真机方案，Windows `srt-win` 是否转发额外句柄/环境需真机验证。

## 替代方案与边界

- 不重写 Electron 进程模型，不引入微服务，不将信任决策下放到 Renderer。
- 不弱化确认链路、不删除任何 `TrustedConfirmationKind`、不允许新的 `eslint-disable` / `@ts-ignore` 绕过边界检查。
- 平台条件不散落业务代码；新增跨平台能力需放在 `platform/` 并提供 fake 单测。

## 后果

- 正向：所有本地权限有单一 main 侧可信判断点；漂移与自提权风险有统一失败模式；不存在未登记的 phase 赋值，非法转移直接抛错；领域逻辑可测试且不绑定 Electron 入口。
- 成本：跨进程调用需通过 schema 与 sender 校验，Renderer 端不能使用 Node API；每个写操作需要 inspect/commit 拆分，且 inspect 必须只读当前 main 状态；新增状态事件时需同步转移表与测试。
- 不变量：
  - 未确认提权在 main 侧拒绝；错误文案只暴露 `LocalOperationError` 消息。
  - `recover()` 必须核对磁盘后才解开冻结；`lost` Runtime 只能显式恢复。
  - `pnpm check:architecture` 拦截图层违规；`platform/` 不反向依赖 `app/`。

## 验证

- 门禁：`pnpm check:architecture`、Platform check。
- IPC 与信任边界：`ipc-boundary-guards.test.ts`、`ipc-contracts.test.ts`。
- 确认与 Guarded Operation：`guarded-operation.test.ts`、`ipc-confirmation.test.ts`、`capability-authorization.test.ts`、`execution-guards.test.ts`、`model-and-settings-guards.test.ts`。
- 生命周期：`profile-state-machine.test.ts`、`lifecycle-registry.test.ts`、`profile-storage.test.ts`、`guarded-operation.test.ts`。
- 平台与打包：`packaging-target.test.ts`、`ptc-result-transfer.test.ts`、`audit-package.ts`、`sandbox-policy.test.ts`、`network-policy.test.ts` 与 macOS `sandbox-runtime.test.ts` 真实隔离回归；`windows-sandbox.test.ts` 仍存在且仅在 Windows 做状态类型探测；Linux/Windows 真机隔离、Windows 真机安装/状态/卸载验证（入口与 IPC、卸载二次确认已接入但仅在 macOS 经静态/单元/browser mock 测试）及 CI 预处理步骤的真实三平台运行尚待完成（见 [ADR-0043](0043-sandbox-runtime-full-migration.md)）。
