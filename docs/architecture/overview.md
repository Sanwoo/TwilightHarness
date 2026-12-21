# 架构总览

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

## 结构原则

- **单一组合根**：`apps/desktop/src/main.ts` 只调用 `bootstrapDesktop()`；`bootstrap.ts` 做启动编排，服务创建、依赖装配、IPC 注册和退出顺序位于 `app/`。测试 Harness 通过 `bootstrapDesktop(options)` 独立装配，不进入产品入口或安装包（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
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

详见各模块文档、[ADR-0001](../adr/0001-process-and-trust-boundaries.md) 与 [ADR-0011](../adr/0011-workspace-boundary-gate.md)。
