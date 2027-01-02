# 架构总览与进程模型

TwilightHarness 使用**模块化单体 + Ports & Adapters**：不拆微服务，不拆多个桌面应用包；在一个 Electron 应用内建立明确的依赖方向、领域端口与生命周期所有权。

```mermaid
flowchart TB
  subgraph Renderer[apps/renderer]
    Shell[app shell / router]
    Features[settings / workbench / automation / plugins]
    Client[typed desktop client]
    Shell --> Features
    Features --> Client
  end

  subgraph Desktop[apps/desktop]
    Bootstrap[bootstrap.ts / main.ts / preload.ts: bootstrap only]
    App[app/: composition root, window, IPC, lifecycle, authorization]
    Kernel[kernel/: contracts, errors, policy]
    Domains[domains: sessions / execution / capabilities / automation / resources / extensions]
    Profile[profile/: lifecycle state machine, directory]
    Storage[storage/: durable stores, blobs, journal, backup]
    Platform[platform/: process, runtime, sandbox, network, IPC, window policy]
    Bootstrap --> App
    App --> Profile
    App --> Domains
    App --> Storage
    App --> Platform
    Domains --> Kernel
    Profile --> Kernel
    Storage --> Kernel
    Platform --> Kernel
  end

  Renderer -->|preload bridge / typed IPC| App
```

## 进程模型与信任边界

```mermaid
flowchart LR
  R[Renderer<br/>React UI] -->|window.harness 固定方法| P[Preload<br/>sandbox + contextIsolation]
  P -->|ipcRenderer.invoke| M[Main<br/>权限、存储、任务控制]
  M <-->|请求 / 确认 / 持久确认| U[Pi Runtime utility process]
  M --> FS[(Profile 目录)]
  M --> W[独立沙箱预览窗口<br/>无 preload / 无桥]
```

| 进程/上下文 | 职责                                                                            | 禁止                                                             |
| ----------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Renderer    | 渲染界面、持有查询缓存与临时 UI 状态、调用 typed desktop client                 | 直接访问 Node/Electron；访问 `window.harness` 以外的 IPC；自审批 |
| Preload     | 向主 frame 暴露固定 `DesktopBridge`；校验输入/输出 DTO                          | 暴露任意 channel 或 `ipcRenderer`；暴露审批决策接口              |
| Main        | 校验 sender、DTO、Profile scope/generation 与权限；持有存储、确认窗口、任务控制 | 信任 Renderer 自报的权限字段；泄露 backend 路径/凭据/cause       |
| Pi Runtime  | 模型与工具循环；通过受限协议请求 main 能力与持久确认                            | 直接写业务存储或绕过 guarded operation                           |
| 预览窗口    | 渲染不可信 HTML/PDF，无 preload                                                 | 进入带桥主文档或获得本地权限                                     |

- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。
- Shell/Node 进程经 `ProcessHost` 执行时由 `@anthropic-ai/sandbox-runtime`（`srt`）隔离：每个信任域（Profile/工作区 + 策略/白名单/读拒绝）拥有独立 Sandbox Session Host 子进程与出站代理，`ProcessWorker` 继续负责 PTY、取消、后台 Job 与进程树清理（fd 7 控制通道仅 macOS 已测，Linux 未启用/待后续真机方案，Windows 待真机验证）；宿主/代理崩溃时任务失败并清理关联进程，不自动降级。受限模式默认断网并内置敏感路径读拒绝，沙箱不可用或初始化失败时 fail-closed；只有显式 `danger-full-access` 可绕过，且仍受 main 原生确认与审批约束（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。
- 该 shell 沙箱仅覆盖 shell/Node 的 `ProcessHost` 路径；MCP stdio 进程、插件 hooks、Browser 与 Native 能力不在 shell 沙箱内。
- `ipc-registration.ts` 校验 `event.sender`、`senderFrame`、可信文档 URL 与参数个数；错误在边界脱敏，只有 `LocalOperationError` 文案可公开。
- `window.open`、主 frame 导航、子 frame 导航与 webview 附加默认拒绝；权限请求仅允许可信主文档音频。
- `src/preload.ts` 只在 `process.isMainFrame && process.sandboxed && process.contextIsolated` 时暴露固定 `DesktopBridge`；正式 preload 不包含 `testHarness`。独立 Harness preload 位于 `apps/desktop/test/harness/preload.ts`，由测试脚本构建到 `.harness/`，只增加固定窄测试通道与标记，不进入产品构建或安装包。
- 预览窗口由 main 创建并套用 `installPreviewWindowPolicy`，不加载 preload。

## 结构原则

- **单一组合根**：`apps/desktop/src/main.ts` 只调用 `bootstrapDesktop()`；`bootstrap.ts` 做启动编排，服务创建、依赖装配、IPC 注册和退出顺序位于 `app/`。测试 Harness 通过 `bootstrapDesktop(options)` 独立装配，不进入产品入口或安装包（见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)）。
- **端口与适配器**：领域模块不引用 `app/`；`app/profile-resources.ts` 是唯一组装完整 `ProfileResources` 的位置，其他模块只使用 `kernel/contracts/profile.ts` 中的窄 facet（如 `ConversationResources`、`ModelChatResources`）。
- **单向依赖**：`app → domains/storage/platform/profile`；`profile/storage/platform → kernel`；领域之间允许按业务调用，但禁止运行时循环。`kernel/contracts` 对领域只能 `import type`。
- **IPC 边界是适配器**：`*-ipc.ts`、`*-preload.ts` 负责通道注册与 DTO 校验，可以调用 `app/privileged-actions/`；非适配器领域文件禁止反向引用 `app/`。
- **生命周期显式化**：应用与 Profile 使用转移表状态机（`app/lifecycle/app-state-machine.ts`、`profile/profile-state-machine.ts`）；退出步骤由 `app/lifecycle/registry.ts` 按 order + dependencies 幂等执行。
- **全工作区边界门禁**：`pnpm check:architecture` 扫描 desktop、renderer、shared、ui 四个源码根；跨 workspace 只允许 `@workspace/*` 公开 subpath exports，Renderer 仅 `app/clients/desktop-bridge.ts` 可访问 `window.harness`，Renderer/Shared/UI 禁止 Node/Electron 运行时导入，并检测全仓运行时循环。

## 目录

```text
apps/desktop/src/
  main.ts                 # 进程入口：bootstrapDesktop()
  bootstrap.ts            # 启动、单实例、窗口与 Runtime 编排
  preload.ts              # 暴露固定 DesktopBridge（无测试桥）
  app/                    # 组合根、窗口、IPC、授权动作、退出与生命周期
  kernel/                 # contracts（端口类型）、errors、policy（纯确认策略）
  profile/                # Profile 目录与生命周期状态机
  sessions/ execution/ capabilities/ automation/ resources/ extensions/
  storage/                # DurableStore、envelope、journal、备份
  platform/               # Electron/Node/平台适配器与 IPC 注册基础设施
```

模块职责与端口见 [desktop-runtime](../modules/desktop-runtime.md)、[workbench](../modules/workbench.md)、[automation-extensions](../modules/automation-extensions.md)；决策见 [ADR-0001](../adr/0001-runtime-trust-and-platform.md)、[ADR-0009](../adr/0009-testing-ci-and-quality-gates.md) 与 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)。
