# TwilightHarness

TwilightHarness 是一个以本机 Profile 为数据与权限边界的 Electron AI 工作台。用户在项目中管理文件和会话，使用 Pi 驱动模型与工具循环；项目、草稿、附件和执行记录保存在本机。

接手时先跑通**离线探针 → 模型引导 → 自动检查**，再按要修改的功能阅读代码。正式版任务只使用真实模型，需要在应用内配置接口与 Key；fake 模型替身仅存在于开发与测试 Harness。桌面应用无需 PostgreSQL、Mailpit 或邮箱登录。

## 阅读导航

- [首次运行与验收](#首次运行与验收)：准备环境，确认应用可用。
- [项目结构与进程分工](#项目结构与进程分工)：理解代码放在哪里、由谁执行。
- [沿一次任务读代码](#沿一次任务读代码)：从发送输入追踪到执行和界面更新。
- [按改动查找入口](#按改动查找入口)：定位实现和相关测试。
- [数据、权限与恢复](#数据权限与恢复)：理解不能破坏的约束。
- [开发命令与验证](#开发命令与验证)：日常检查、打包和提交约定。
- [常见问题](#常见问题)：处理首次接手时容易遇到的问题。

## 首次运行与验收

### 1. 准备环境

在仓库根目录执行命令。版本以 [package.json](../../package.json) 为准：

| 工具                | 要求                           | 用途                                                   |
| ------------------- | ------------------------------ | ------------------------------------------------------ |
| Node.js             | `>=24.22.0`；CI 使用 `24.22.1` | 运行应用、构建脚本和直接执行的 TypeScript 测试         |
| pnpm                | `10.33.2`                      | 工作区依赖与脚本管理                                   |
| macOS 原生依赖      | 可安装 npm 原生包的环境        | agent-desktop/xa11y 随依赖安装；无 Swift 编译步骤      |
| Playwright Chromium | 使用下面的安装命令             | Renderer 浏览器测试；应用内浏览器与打包也需要 Chromium |

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm --filter @workspace/renderer exec playwright install chromium
pnpm dev
```

依赖安装完成后，Electron 二进制会在首次运行 Electron 时按需下载；Chromium 也需单独下载，首次准备需要网络。Linux 的系统依赖与无显示器环境配置参考 [交付工作流](../../.github/workflows/delivery.yml)。

`pnpm dev` 同时启动 Renderer 的 Vite 和 Desktop 开发脚本。Desktop 等待 `http://127.0.0.1:5173/` 就绪，构建共享包和桌面资源后启动 Electron。看到工作台窗口才表示桌面链路已启动；单独打开 Vite 地址只能预览界面。

### 2. 不配置 Key，确认本地链路与模型引导

1. 应用不再自动弹出通用欢迎对话框；先进入“本机设置 → 执行与运行 → 运行环境”，确认 Runtime 显示“已就绪”。
2. 点击“运行离线探针”，等待“本地探针完成次数”增加。这验证 Runtime 与 main 的检查点保存链路。
3. 点击“打开文件夹”选择一个本地文件夹，确认原生“创建项目并授权文件夹”提示；在新会话中确认项目名取自文件夹名，未配置模型时显示“配置模型后开始任务”引导卡片与“配置模型”入口，不渲染禁用的任务输入框；主进程也不接受无模型的创建请求。再次选择同一文件夹应复用已有项目。
4. 页面不存在模拟模式文案或选择器。旧 fake 任务只作为只读历史保留，不能继续、重试或 fork；加载旧草稿会清理历史 mode 字段。

fake 模型替身仅由独立测试 Harness（`apps/desktop/test/harness/`）装配到 `apps/desktop/.harness/`，由 `pnpm test:workbench` 等测试脚本单独构建和启动，不进入 `dist` 或安装包。确定性单元测试继续在内部控制器显式开启 `allowFakeModel` 验证 fake 流。相关实现见 [pi-model.ts](../../apps/desktop/src/execution/models/pi-model.ts) 与 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)，回归测试见 [pi-agent-runtime.test.ts](../../apps/desktop/test/pi-agent-runtime.test.ts) 与工作台场景 B01–B05。

### 3. 按需连接真实模型

进入“本机设置 → 模型”，从常用服务预设开始（也可自定义兼容接口），填写 API Key（自定义接口在连接区填写 Base URL/协议，身份与端点高级字段在“高级选项”），模型目录自动同步也可手动刷新；模型 ID/容量与压缩覆盖收进模型条目高级选项。保存并选择模型。配置可用模型后即可在新会话创建任务；提交时由主进程原生确认窗口确认本次模型发送。

模型配置由桌面服务管理，不通过服务端 `.env` 配置。受保护存储不可用时，设置页支持仅在内存中保存 Key。

### 4. 理解开发数据的生命周期

每次启动 `pnpm dev` 都会创建独立的临时 `TwilightHarness-dev-*` userData。同一次开发进程中的 Electron 重启复用它；退出开发进程时清理，下次启动需要重新配置模型和项目。不要用它验证跨开发进程的数据保留。

Renderer 修改由 Vite 更新；Desktop 或 shared 等被监听输入修改后，桌面脚本重新构建并重启 Electron，构建失败时保留正在运行的实例。入口是 [dev.ts](../../apps/desktop/scripts/dev.ts) 和 [dev-builder.ts](../../apps/desktop/scripts/dev-builder.ts)。

## 项目结构与进程分工

| 路径 / package name                                    | 职责                                                                                                | 先读这里                                                                                                                                                                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop` / `@workspace/desktop`                  | Electron main/bootstrap、preload、执行控制、持久化、工具与安装包；测试 Harness 位于 `test/harness/` | [main.ts](../../apps/desktop/src/main.ts) → [bootstrap.ts](../../apps/desktop/src/bootstrap.ts)                                                                                                                   |
| `apps/renderer` / `@workspace/renderer`                | React 工作台、设置、会话与资源预览                                                                  | [main.tsx](../../apps/renderer/src/main.tsx) → [router.tsx](../../apps/renderer/src/app/router.tsx) → [routes.tsx](../../apps/renderer/src/app/routes.tsx) → [layout.tsx](../../apps/renderer/src/app/layout.tsx) |
| `packages/shared` / `@workspace/shared`                | 跨进程协议、TypeBox schema、类型及公共逻辑                                                          | [领域入口](../../packages/shared/src/tasks/index.ts)、[导出配置](../../packages/shared/package.json)                                                                                                              |
| `packages/ui` / `@workspace/ui`                        | 共享 UI 组件、样式与 hooks                                                                          | [组件目录](../../packages/ui/src/components)、[导出配置](../../packages/ui/package.json)                                                                                                                          |
| `packages/eslint-config`、`packages/typescript-config` | 共享检查配置                                                                                        | 各目录内的 README 与配置文件                                                                                                                                                                                      |
| `turbo/generators`、`scripts`                          | 应用生成器与仓库级脚本                                                                              | [根脚本](../../package.json)                                                                                                                                                                                      |

应用之间不直接引用源码。公共逻辑进入 `packages/shared`，共享 UI 进入 `packages/ui`，并通过公开包入口导入，例如 `@workspace/shared/tasks`、`@workspace/ui/components/button`。Desktop 打包消费 Renderer 的构建产物。

```mermaid
flowchart LR
  R[Renderer：React 界面] -->|window.harness| P[preload：固定类型桥]
  P -->|IPC| M[main：权限、任务控制与服务]
  M <-->|请求与持久确认| U[Pi Runtime：模型与工具循环]
  M --> S[本地配置、会话日志与内容对象]
  M --> H[进程、浏览器、原生等执行宿主]
```

- **main** 是应用的组装与授权中心，持有 Profile、模型凭据、存储和服务生命周期。窗口重建后，这些服务继续存在；显式退出时才停止执行并排空写入。
- **preload** 将固定方法暴露为 `window.harness`；正式 preload 不暴露测试桥，只有独立 Harness preload 带 `testHarness` 标记。窗口启用 `contextIsolation`、`sandbox`，关闭 `nodeIntegration`；Renderer 通过桥提交操作和读取状态。
- **Pi Runtime** 是独立的 Electron utility process，使用 Pi 驱动模型与工具循环。工具代理向 main 请求执行，main 核验并保存相应事实后确认。
- **执行宿主** 管理实际进程、取消与清理，浏览器和原生操作另有会话与许可检查。

代码中的几个常用概念：

| 名称                               | 阅读时如何理解                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------- |
| Profile                            | 宿主启动时选择的本机配置与数据空间，默认 `default`；切换需退出后用 `--profile=<名称>` 启动    |
| Project                            | Profile 内的项目，组织文件、目录授权与会话                                                    |
| Session / Conversation             | 会话身份与历史、输入队列；不要假定会话 ID 始终等于当前任务 ID                                 |
| Task / Turn                        | 可控制的任务状态与一轮执行；会话的后续输入由控制器领取并推进                                  |
| `scopeId` / `generation`           | 当前打开资源的作用域标识，防止恢复前的请求或异步结果进入新作用域                              |
| `revision` / `version` / `attempt` | 分别用于状态提交、任务版本和执行尝试的核验；具体比较规则见所属协议                            |
| Pi Runtime / Primary Runtime       | 前者运行 Agent 循环；后者是工具使用的固定运行资源，准备入口为 `runtime:prepare`，不要混为一谈 |
| PTC / Job / Workflow               | 分别对应脚本工具调用、后台作业和工作流执行；实现位于 Desktop 同名目录                         |

## 沿一次任务读代码

初次阅读只跟踪“创建任务 → 追加输入 → 执行 → 展示结果”，再深入子代理、浏览器等具体能力。

1. **准备输入并提交。** [new-task.tsx](../../apps/renderer/src/workbench/conversation/new-task.tsx) 通过 `createLocalTask` 创建任务；后续输入与停止等操作从 [use-task-submission.ts](../../apps/renderer/src/workbench/execution/use-task-submission.ts) 进入 `sendTaskCommand`。[task-submission.ts](../../apps/renderer/src/workbench/execution/task-submission.ts) 保留未确认命令的身份，避免重试重复提交，并决定是否可以清空当前输入。
2. **跨越 IPC 边界。** 方法与 schema 定义在 [shared/tasks/task-control.ts](../../packages/shared/src/tasks/task-control.ts)，经 [preload.ts](../../apps/desktop/src/preload.ts) 暴露。[task-ipc.ts](../../apps/desktop/src/execution/control/task-ipc.ts) 使用 [ipc-registration.ts](../../apps/desktop/src/platform/ipc/ipc-registration.ts) 核验调用窗口、frame、来源与参数，并核验当前资源作用域。
3. **受理命令并唤醒执行。** [task-controller.ts](../../apps/desktop/src/execution/control/task-controller.ts) 校验版本与执行条件，保存回执并协调输入领取、取消及恢复。[profile-controller.ts](../../apps/desktop/src/app/profile-controller.ts) 负责组装任务控制器及其执行服务。
4. **驱动模型与工具。** [pi-scheduler.ts](../../apps/desktop/src/execution/agent/pi-scheduler.ts) 协调主代理和子代理激活；[pi-broker.ts](../../apps/desktop/src/execution/agent/pi-broker.ts) 在 main 内处理执行请求。[runtime-process-host.ts](../../apps/desktop/src/execution/runtime/runtime-process-host.ts) 连接私有 Runtime，[pi-agent-runtime.ts](../../apps/desktop/src/execution/runtime/pi-agent-runtime.ts) 将请求接入 Pi Agent。
5. **保存事实。** [conversation-store.ts](../../apps/desktop/src/sessions/conversation-store.ts) 管理会话与提交记录，[session-task-store.ts](../../apps/desktop/src/sessions/session-task-store.ts) 管理任务状态，两者都通过 [session-journal.ts](../../apps/desktop/src/sessions/session-journal.ts) 持久化。项目和偏好等配置使用 [durable-store.ts](../../apps/desktop/src/storage/durable-store.ts)。
6. **读取并更新界面。** [session-observer.ts](../../apps/renderer/src/workbench/sessions/session-observer.ts) 订阅通知，[local-state.ts](../../apps/renderer/src/app/local-state.ts) 和 [workbench-state.ts](../../apps/renderer/src/workbench/workbench-state.ts) 读取已保存状态；[use-task-stream.ts](../../apps/renderer/src/workbench/execution/use-task-stream.ts) 衔接流式预览与已提交正文。

**“命令已受理”“执行已完成”和“流式预览”是不同状态。** IPC 返回 `applied` 不表示工具已完成；流式文字也不能替代已提交的历史记录。收到通知后按当前作用域重新读取状态。

## 按改动查找入口

| 想改什么                   | 实现入口                                                                                                                                                                                                                                                                                | 相关测试                                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 工作台布局、页面与导航     | Renderer 的 `app/`、`workbench/`、`workbench/conversation/`                                                                                                                                                                                                                             | [浏览器交互测试](../../apps/renderer/test/browser)                                                                                                                                                           |
| 输入、重试、停止与任务状态 | Renderer 的 `workbench/execution/`；Desktop 的 `execution/control/`；shared 的 `tasks/`                                                                                                                                                                                                 | [task-submission](../../apps/renderer/test/task-submission.test.ts)、[broker-boundaries](../../apps/desktop/test/broker-boundaries.test.ts)、[task-control](../../packages/shared/test/task-control.test.ts) |
| 新增或修改桌面桥方法       | shared 对应领域的 `methods`；Desktop 的领域 IPC 与 preload 适配                                                                                                                                                                                                                         | [ipc-contracts](../../apps/desktop/test/ipc-contracts.test.ts)                                                                                                                                               |
| 工具能力、审批与执行       | [内置插件](../../apps/desktop/src/extensions/builtin/general.ts)、[工具注册表](../../apps/desktop/src/execution/tools/tool-registry.ts)、[能力准入](../../apps/desktop/src/execution/agent/pi-capabilities.ts)、[工具执行](../../apps/desktop/src/execution/tools/pi-tool-execution.ts) | [broker-boundaries](../../apps/desktop/test/broker-boundaries.test.ts)                                                                                                                                       |
| 模型接口、目录与请求重试   | Desktop 的 `execution/models/`；Renderer 的 `settings/model-settings.tsx`                                                                                                                                                                                                               | [pi-agent-runtime](../../apps/desktop/test/pi-agent-runtime.test.ts)、[profile-storage](../../apps/desktop/test/profile-storage.test.ts)                                                                     |
| 会话历史、Fork、备份与恢复 | Desktop 的 `sessions/`、`storage/`                                                                                                                                                                                                                                                      | [session-journal](../../apps/desktop/test/session-journal.test.ts)、[profile-storage](../../apps/desktop/test/profile-storage.test.ts)、`pnpm test:storage`                                                  |
| 文件授权、附件与预览       | Desktop 的 `resources/`；Renderer 的 `workbench/resources/`                                                                                                                                                                                                                             | [resources](../../apps/desktop/test/resources.test.ts)、[资源预览](../../apps/renderer/test/browser/resources.test.tsx)                                                                                      |
| 构建资源与安装包           | [构建顺序](../../apps/desktop/scripts/build-steps.ts)、[资源清单](../../apps/desktop/src/platform/resources/packaged-resources.ts)、[打包脚本](../../apps/desktop/scripts/package.ts)                                                                                                   | [包内容审计](../../apps/desktop/scripts/audit-package.ts)                                                                                                                                                    |

新增 IPC 方法时先改 shared 契约，再接 main 的处理器和 preload 桥，最后接界面与对应测试。新增工具还需检查注册、能力准入、实际授权和结果投影；仅增加模型可见的工具声明不足以完成接入。

## 数据、权限与恢复

### 本地数据在哪里

业务目录由 [profile.ts](../../apps/desktop/src/profile/directory.ts) 计算，位于 Electron userData 下；Profile 名称经 SHA-256 转成目录名。

```text
<userData>/profiles/<Profile 名称的 SHA-256>/
  store-format                  业务存储格式标记
  projects.json                 项目、目录授权与文件引用
  ui-preferences.json           本机界面偏好
  execution-settings.json       执行设置
  artifacts/<projectId>/        不可变内容 Blob
  attachments/v1/objects/       按哈希寻址的规范化图片
  attachments/v1/sources/       图片上传来源记录
  sessions-v2/                  会话日志与可重建索引
  cache/                        可重建缓存
```

这里只列主要业务数据。模型凭据、插件与运行资源由各自服务管理；Profile 内的所有文件并不都属于备份范围。空目录在首次启动时初始化；`conversation-v1` 是已废弃格式，启动时会将该 Profile 目录重命名为同级的备份目录并重新初始化；其他未知格式或缺少格式标记的已有数据会保留原文件并提示路径。当前不提供其他历史格式迁移，旧备份需使用兼容版本读取或恢复。

### 修改时必须保留的约束

- **按实际操作授权。** IPC 校验调用来源和参数；领域服务再核验当前 Profile、项目授权、任务与资源身份。文件读取、模型发送、浏览器和原生操作各自检查所需许可。
- **Renderer 不能自审批或自提权。** `window.harness` 不提供审批决策或原生同意决策方法；操作审批（展示完整命令与参数）、`permissionPreset: danger-full-access`、`approvalPolicy: never`、扩大项目授权（展示目标项目）、原生应用同意和系统权限请求、打开外部链接/系统应用文件、真实模型任务发送及模型端点切换、Forge 远端 PR 操作、外部插件安装/更新/启用、MCP 服务器启用/已启用配置修改与密钥变更、内置 PTC/浏览器能力设置及新增技能根目录，都由 main 持有的系统原生确认窗口完成；Renderer 只能请求或降低权限，不能凭自证字段授权。用户取消或拒绝确认时不会授予权限或提交受保护变更，取消会返回明确的已取消结果。未经确认的提权在 main 侧拒绝。
- **提权操作走统一守卫管线。** 需要确认或提交前重检的 Profile 操作使用 [guarded-operation.ts](../../apps/desktop/src/app/guarded-operation.ts) 的 `guardedProfileOperation`：在队列内读取 main 状态、在队列外确认、再在队列内复核 binding 与请求出现状态后提交；无队列操作使用 `requireConfirmation`。领域只提供 `inspect` 与 `commit`，不要手写确认/取消/漂移比较。
- **IPC 错误边界统一。** [ipc-registration.ts](../../apps/desktop/src/platform/ipc/ipc-registration.ts) 统一校验来源、参数个数与 DTO，并在领域 action 外层脱敏；领域注册通过 `IpcErrorBoundary` 提供 `fallback` 与可公开的错误映射，避免各 handler 重复 `try/catch` 或把路径与 backend cause 带过 IPC。
- **平台差异留在适配器。** Windows ConPTY 的 PID 异步、延迟写入、`TERM`、行尾和 worker 线程退出由 [pty-adapter.ts](../../apps/desktop/src/platform/process/pty-adapter.ts) 及 process-worker 的退出路径统一处理；跨平台行为用 fake terminal 单测覆盖。
- **磁盘格式单点登记。** Profile、备份和 DurableStore 的格式版本登记在 [storage-format.ts](../../apps/desktop/src/storage/storage-format.ts)，envelope 编解码由 [envelope.ts](../../apps/desktop/src/storage/envelope.ts) 统一；只有 storage/migration 边界解析旧格式。
- **打包元数据单表驱动。** unpacked 目录名、AppImage 架构名、安装包文件名和资源路径由 [packaging-target.ts](../../apps/desktop/scripts/packaging-platforms.ts) 的 `packagingPlatforms` 提供；打包脚本与审计不得再手写平台条件。
- **受信任资源不随平台换行漂移。** `.gitattributes` 固定文本文件以 LF 检出，受信任技能等按字节计算 SHA-256 的资源在 Windows 上也必须保持稳定。
- **不可信内容不进入带桥文档。** preload 只向主 frame 暴露固定桥；HTML/PDF 预览由 main 打开独立、无 preload 的沙箱窗口；外部插件客户端代码不会导入主工作台文档，子 frame 导航和 `window.open` 保持禁用。
- **正式版只执行真实模型，旧 fake 数据只读兼容。** 正式入口拒绝 fake 运行、旧 fake 任务继续/重试/分支与相关日程/团队执行；保留旧任务与 `ChatDocument.mode` 兼容读取但不迁移、不删除任务字段。Harness 仅在测试装配中开启 fake 执行；入口见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。
- **以持久确认作为成功依据。** 配置存储在提交队列内核验 revision，写入确认后才发布新状态。会话日志记录事实，索引可重建；存储冻结后需要显式核对恢复。
- **未确认提交保留原身份。** IPC 失败时 main 可能已保存命令；重试复用原始命令，回执只能清空与原提交一致的输入，避免丢掉用户后来编辑的内容。
- **重建状态不重放副作用。** 冷恢复不自动重新点击浏览器、执行工具或恢复登录状态；未知外部效果需要核验。Fork 复制截点历史，不还原工作区文件。
- **长时间等待不占全局提交队列。** 对话框与外部进程返回后仍核验作用域和权限；会话维护由 TaskController 协调。Workflow 复用成员完成 Promise，修改类 RPC 串行执行，只读结果等待使用有界独立请求。

### 执行与交付的行为边界

- **停止范围。** 普通 Stop 取消当前会话执行，已受理的普通子代理、后台 Job 和后台 Workflow 可继续；前台 Workflow 随当前执行取消。应用退出另行清理运行资源。入口见 [task-transition.ts](../../apps/desktop/src/execution/control/task-transition.ts)、[workflow-host.ts](../../apps/desktop/src/automation/workflows/workflow-host.ts)。
- **定时投递。** Schedule 依赖应用 Host 运行，应用退出后停止调度。投递回执表示输入已持久受理；实际执行结果需另行读取。会话提交与日程回执分开写入，崩溃窗口可能重复投递。入口见 [schedule-runtime.ts](../../apps/desktop/src/automation/schedules/schedule-runtime.ts)。
- **团队任务改派。** 改派只更新任务记录，旧 worker 可继续运行，新 owner 需要显式启动或通过消息协调。入口见 [agent-team.ts](../../apps/desktop/src/sessions/agent-team.ts)。
- **文件交付。** `present` 登记已有、可访问的文件路径，预览和打开读取源文件当前内容；源文件改写或删除会影响后续访问。文件质量和业务目标完成情况需要另外验证。入口见 [present-tool.ts](../../apps/desktop/src/resources/present-tool.ts)、[resource-service.ts](../../apps/desktop/src/resources/resource-service.ts)。

### 备份和恢复包含什么

[local-backup.ts](../../apps/desktop/src/storage/local-backup.ts) 使用 format 5，复制已提交状态及其引用的 Blob、图片对象和必要来源记录，并校验大小、哈希、归属与引用闭合。草稿与已发送输入中的图片也纳入；缺失或损坏的图片会使校验失败。

备份不包含模型凭据、可重建图片缓存或授权目录中的全部原始文件。恢复只写入新的隔离目录并生成待审查标记，不自动激活目录授权或执行所有权，也不迁移旧格式。

轮次工作区 Diff 是当前 Host/Session 的临时比较数据，dispose 或重启后显示不可用；工具自身的持久文件 Diff 仍通过工具历史读取。

### 界面缓存与资源读取

Renderer 的状态是 main 数据的投影。状态归属遵循一条固定规则：main 已提交状态进入 TanStack Query 缓存并由 scope / notice 刷新（[query-client.ts](../../apps/renderer/src/app/query-client.ts)），纯界面临时状态使用 Zustand 或组件内 state，复杂交互流程由显式状态模型与纯函数辅助管理；桌面桥访问统一经 [desktop-bridge.ts](../../apps/renderer/src/app/clients/desktop-bridge.ts) 及按领域拆分的 typed clients；不要为本地 IPC 引入网络或焦点启发式刷新。资源标签布局和轻量阅读状态独立于正文；最近会话与资源正文有保留上限，隐藏页面暂停读取，被淘汰的正文重新打开时再次授权加载。子代理草稿和待确认命令不随正文卸载丢弃。

Jobs 与 Workflow 通过作用域通知更新摘要，只在活动面板展开且可见时持续读取进度。Job 结果消费、清理及持久确认后，最近输出可短期保留；淘汰后仍保留历史元数据，并标记输出已释放。

设置页、数学渲染和语法高亮按需加载。Markdown 不执行任意 HTML，图片与文件引用继续经过 Host 授权。语音状态展示读取快照，资源准备与执行准入检查实际资源。

## 开发命令与验证

### 常用命令

以下均在仓库根目录执行，实际定义见 [package.json](../../package.json) 和 [turbo.json](../../turbo.json)。

| 命令                                                                                    | 用途                                                             |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `pnpm dev`                                                                              | 完整桌面开发环境                                                 |
| `pnpm --filter @workspace/shared build`，再执行 `pnpm --filter @workspace/renderer dev` | 只运行 Renderer；桌面功能需要 preload 桥                         |
| `pnpm --filter @workspace/desktop runtime:prepare`                                      | 准备工具使用的 Primary Runtime；可能下载固定资源                 |
| `pnpm test:storage`                                                                     | 使用隔离 Electron Profile 验证真实持久化与重启                   |
| `pnpm test:workbench`                                                                   | Electron 工作台交互检查（脚本先构建独立 `.harness`；含 B01–B05） |
| `pnpm test:live`                                                                        | 可选真实 Provider 冒烟（需 `PI_LIVE=1` 及目标地址、模型、Key）   |
| `pnpm check:unused`                                                                     | Knip 未使用代码检查，本地/发布前按需执行                         |

### 开发中先检查受影响部分

例如修改 Desktop 的 IPC，先运行相关工作区检查与测试：

```bash
pnpm --filter @workspace/desktop lint
pnpm --filter @workspace/desktop check-types
pnpm --filter @workspace/desktop exec node --test test/ipc-contracts.test.ts
```

工作区通过导出入口消费 shared 的 `dist`，直接执行测试前若协议有改动，先运行 `pnpm --filter @workspace/shared build`。修改共享包后还需验证使用它的应用。

真实 Provider 冒烟需显式设置 `PI_LIVE=1`、`PI_LIVE_BASE_URL`、`PI_LIVE_MODEL`、`PI_LIVE_API_KEY`；可选 `PI_LIVE_API`（`openai-completions` / `openai-responses` / `anthropic-messages`，默认 `openai-completions`）与 `PI_LIVE_PROVIDER`。未设置时脚本会输出跳过提示并正常退出。

### 交付前从根目录依次执行

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

`pnpm test` 包含 Desktop、shared 的核心 Node 测试，以及 Renderer 的提交、权限与 Chromium 核心交互测试；真实 Electron 存储与工作台检查是独立命令。需要绕过 Turbo 缓存实际重跑时，为相应命令设置 `TURBO_FORCE=true`。

提交前检查最终 Diff。`.husky/pre-commit` 对暂存文件运行 `lint-staged`，可能自动修复 ESLint 与格式；`.husky/commit-msg` 使用 commitlint。提交信息遵循 Conventional Commits，例如 `docs: improve developer onboarding`，具体规则见根 `package.json`。Hook 不替代完整检查；协作规范见 [AGENTS.md](../../AGENTS.md)。

维护时让 README 承担启动步骤、架构与查找入口，让代码注释说明设计意图、权限与持久化约束，以及容易误解的行为。公开 API 按需写清输入、输出与失败契约，避免逐行翻译代码。修改启动命令、执行链路或存储格式时，在同一改动中更新对应文档与注释。

### 构建与打包

```bash
pnpm package:installer  # 当前平台安装包
pnpm exec turbo run package --filter=@workspace/desktop  # 当前平台目录包，并审计包内容
```

Desktop 产物位于根目录 `release/`。打包需要对应平台的 Electron、Chromium、固定运行资源及原生工具链，资源缺失时可能需要网络；脚本使用 `--publish never` 禁止自动发布。跨平台交付流程见 [.github/workflows/delivery.yml](../../.github/workflows/delivery.yml)。

不要直接编辑 `dist/`、`.harness/`、`release/`、`.desktop-stage/` 或 `.runtime/`。原生 CUA helper 由 `agent-desktop` 适配，不再生成 Swift 协议文件；构建资源的来源与目标文件名统一定义在 `packaged-resources.ts` 与 [ADR-0020](../adr/0020-third-party-harness-substitutes.md)。

## 常见问题

| 现象                                           | 先检查什么                                                                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 浏览器能打开界面，但项目、设置或执行功能不可用 | Vite 页面没有 Electron 的 `window.harness`；通过 `pnpm dev` 启动并使用桌面窗口                                                     |
| Vite 提示 5173 被占用，或 Desktop 等待后退出   | 端口固定且启用 `strictPort`，先停止占用进程；桌面脚本等待 Vite 最长约 30 秒                                                        |
| Electron 缺失或安装不完整                      | 执行 `pnpm --filter @workspace/desktop exec install-electron`，检查下载网络与代理；Electron 二进制会在首次运行 Electron 时按需下载 |
| macOS 原生 CUA helper 缺失或权限被拒           | 检查 `agent-desktop` / `xa11y` 依赖与 macOS 辅助功能/屏幕录制授权；查看 `nativeHelperSupport` 状态                                 |
| `pnpm test` 提示缺少 Chromium                  | 执行 `pnpm --filter @workspace/renderer exec playwright install chromium`；Linux 额外系统依赖参考 CI                               |
| Desktop 更新后仍是旧界面或旧行为               | 查看开发终端是否构建失败；失败时会保留旧 Electron 实例，修复错误后保存以触发重建                                                   |
| 退出开发后 Key、项目与会话消失                 | 开发 Profile 是退出即清理的临时目录；跨重启持久化验证使用 `pnpm test:storage`                                                      |
| 真实模型无法发送或任务创建禁用                 | 先在“本机设置 → 模型”配置并选择可用模型（含 Key 与目录模型）；检查项目权限与主进程原生确认窗口                                     |
| 工具运行提示 Primary Runtime 不可用            | 在“本机设置 → 执行与运行 → 运行环境”检查准备状态；开发时可运行 `pnpm --filter @workspace/desktop runtime:prepare`                  |
| 操作提示版本变化、作用域过期或保存未确认       | 刷新并读取已保存状态；保留原输入，按错误信息核验权限或存储，重试未确认命令时保留其身份                                             |
| 关闭窗口后应用仍运行                           | 关闭通常隐藏到托盘或 Dock；从应用菜单选择“退出”才结束 Runtime                                                                      |
