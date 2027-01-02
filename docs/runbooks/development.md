# TwilightHarness

TwilightHarness 是一个以本机 Profile 为数据与权限边界的 Electron AI 工作台。用户在项目中管理文件和会话，使用 Pi 驱动模型与工具循环；项目、会话草稿、附件和执行记录保存在本机。

接手时先跑通**本地链路检查 → 模型引导 → 自动检查**，再按要修改的功能阅读代码。正式版任务只使用真实模型，需要在应用内配置接口与 Key；fake 模型替身仅存在于开发与测试 Harness。桌面应用无需 PostgreSQL、Mailpit 或邮箱登录。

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

| 工具                | 要求                                                                       | 用途                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js             | `>=24.22.0`；CI 使用 `24.22.1`                                             | 运行应用、构建脚本和直接执行的 TypeScript 测试                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| pnpm                | `10.33.2`                                                                  | 工作区依赖与脚本管理                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| macOS 原生依赖      | 可安装 npm 原生包的环境                                                    | agent-desktop/xa11y 随依赖安装；无 Swift 编译步骤                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Playwright Chromium | 使用下面的安装命令                                                         | Renderer 浏览器测试；应用内浏览器与打包也需要 Chromium                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Linux 沙箱依赖      | `bwrap`（建议 ≥0.5）、`socat`、`ripgrep`、可用 user namespace              | Shell/Node 受限执行；缺失或被 AppArmor 限制时 fail-closed；CI test/package job 已配置安装 `bubblewrap`/`socat`/`ripgrep` 并保留 AppArmor userns sysctl，但尚未在真实三平台运行验证                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Windows 沙箱        | 设置 → 执行设置中的 Windows 沙箱组件入口（仅 Windows UA 挂载；安装经 UAC） | 后端 `checkWindowsSandboxStatusAsync` 检测 `provisioned`/`credPresent`、版本、WFP（含非提权 `cannot-read` 与 `loopback-mismatch`）及 `seclogon`；`support()` 非 ready 时 `available=false`，探测失败固定脱敏中文；共享契约三个固定 IPC 与 Renderer 入口已接入（安装/卸载异步非阻塞 main、串行互斥，退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证），UAC 取消保留已有状态，结果按返回状态提示，卸载前二次确认）；安装创建机器级 `srt-sandbox` 账户/WFP/ACL，升级后版本不匹配可重装；仅在 macOS 经 typecheck/lint、单元与 browser mock 测试，Windows 真机 UAC、状态与卸载流程尚未验证 |

```bash
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm --filter @workspace/renderer exec playwright install chromium
pnpm dev
```

依赖安装完成后，Electron 二进制会在首次运行 Electron 时按需下载；Chromium 也需单独下载，首次准备需要网络。Linux 的系统依赖与无显示器环境配置参考 [交付工作流](../../.github/workflows/delivery.yml)。

#### 进程沙箱前提与边界

Shell/Node 的 `ProcessHost` 执行由 `@anthropic-ai/sandbox-runtime`（`srt`，锁定 `0.0.84`）隔离，完整决策见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)：

- macOS 使用 Seatbelt（沙箱内允许 PTY 所需配置）；POSIX 下 Sandbox Session Host 以独立进程组启动并在失败/销毁时杀进程组，每条命令结束后调用 `srt` 的 `cleanupAfterCommand()`（清理 Linux 挂载点）。Linux 依赖系统 `bwrap`（建议 ≥0.5）、`socat`、`ripgrep` 与可用 user namespace，`support()` 会运行 `bwrap` functional probe 并检测 Ubuntu AppArmor 等限制，缺失/不可用或 `srt` 初始化失败时受限模式 fail-closed，不保留 Landlock 回退；Linux 不注入 preserve-fds（bwrap 无该选项），fd 7 JSON RPC 控制通道未启用/待后续真机方案。Windows 使用 `srt-win` 后端（不使用 MXC），`support()` 通过 `checkWindowsSandboxStatusAsync` 检测 `provisioned`/`credPresent`、安装/版本匹配、WFP（含非提权 `cannot-read` 与 `loopback-mismatch`）与 `seclogon`，状态非 ready 时 `available=false`，探测失败只返回固定脱敏中文状态；`sandbox.ts` 提供 `getWindowsSandboxSetupStatus()`、`installWindowsSandbox()` 与 `uninstallWindowsSandbox()`（`skipProfileGrant: true`、`allowLoopback: false`），安装/卸载异步非阻塞 main、串行互斥，退出状态拒绝发起新的安装/卸载调用，退出流程等待在途操作最多 5 秒，超时后取消并尽力终止 helper 进程树（已提权 UAC 子进程的终止行为待在 Windows 真机验证），UAC 取消保留已有状态，结果按返回状态提示；共享契约 `packages/shared/src/capabilities/process.ts` 提供无输入 `getWindowsSandboxSetup`/`installWindowsSandbox`/`uninstallWindowsSandbox`（channel `harness:process:windows-sandbox-*`，输出 `{ required, installed, versionMatches, message }`），`main-window.ts` 已注册三个固定 IPC handler，Renderer 执行设置在 Windows UA 下挂载 `windows-sandbox-setup.tsx`：显示状态，未安装/版本不匹配显示“安装 Windows 沙箱组件”，就绪显示“卸载 Windows 沙箱组件”并在卸载前二次确认，处理 busy/`aria-busy`/toast（安装创建机器级 `srt-sandbox` 账户、WFP 出站过滤、ACL，`skipProfileGrant: true` 避免暴露用户 Profile 工具目录凭据，升级后版本不匹配可通过同一入口重装）。上述入口仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试；Windows 真机 UAC、状态（含 `credPresent`/`seclogon`/`loopback-mismatch`/非提权 `cannot-read`）与卸载流程尚未验证。Windows 受限子进程 HOME/TEMP/APPDATA 使用 `srt-sandbox` 账户自身 profile/temp（同机共享，不是每进程私有）。
- 受限模式默认断网，域名白名单由 main 持有、不可由项目内文件修改，条目按 `srt` 校验规则归一化（拒绝单标签主机（仅 `localhost` 例外）、`*.com`、未加方括号 IPv6、前导零端口；支持带方括号 IPv6 与 IPv4-mapped IPv6）；项目级白名单配合任务显式列表替换覆盖，任务/会话支持 `clearNetworkAllowlist: true` 恢复继承项目白名单，扩权（含清除后项目列表更大）需 main 原生确认。委派子会话动态继承父会话有效白名单，父收紧/清除时级联更新；项目/任务白名单或审批策略变更与 workflow 运行期间白名单变更取消受影响的受管进程与 workflow 进程。日程（含 group 副本）与 MCP 事件触发器在创建/更新/重新确认时始终持久化显式白名单快照（含 `[]`；创建或提交新目标按当时项目白名单快照，group 创建按各副本项目当前白名单；不改变目标的更新/重新确认保留显式空数组；group 更新显式列表覆盖全部副本、未显式列表保留各副本现有快照，group 副本可不同且一致性忽略该字段），之后项目放宽不自动扩大；旧开发期日程/命令/事件触发器缺失白名单运行时按空列表（默认断网）处理且更新/重新确认归一化为 `[]`，不回退当前项目白名单；事件触发器确认/运行文案与落盘快照一致。所有受限启动统一注入内置 `denyRead`（路径以 `srt` `literal` 形式传入避免 glob 误解），拒绝 Profile 目录/明文密钥配置、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube`、云凭据、`.npmrc`/`.git-credentials`/`.netrc`、浏览器配置目录等，无运行时开关；`read-only` 零写（含封堵 `srt` 默认可写例外），`workspace-write` 仅工作区、额外授权可写根与每次执行临时目录（macOS/Linux 将 `TMPDIR`/`TMP`/`TEMP`、`HOME`/`APPDATA`/缓存目录重定向到每进程私有临时目录并纳入可写范围，POSIX 会话级 `allowWrite` 不含共享 session 根；Windows 保留共享 session 根并使用 `srt-sandbox` 账户自身 profile/temp）。
- 只有显式 `danger-full-access` 可绕过沙箱与网络限制，且仍须 main 原生确认与审批；受限模式不可用时不自动降级。受限模式要求 `cwd`/工作区/额外可写根为存在物理目录（realpath 一致），`danger-full-access` 跳过该根路径校验。
- loopback 语义：Linux 沙箱有独立 loopback（不能访问宿主服务），macOS 与 Windows 默认禁止 loopback（Windows 不启用 `allow-loopback`，macOS 不启用 `allowLocalBinding`）。
- 覆盖范围仅限 shell/Node 的 `ProcessHost` 路径；MCP stdio 进程、插件 hooks、Browser 与 Native 能力不在 shell 沙箱内。
- Windows alpha 限制：沙箱内无法使用 Schannel 客户端（如 PowerShell `Invoke-WebRequest`、.NET、`winget`、使用 Schannel 的 Git）；Git Bash、ConPTY、PTY 与 fd 7 需真机验证（Windows `srt-win` 可能不转发额外句柄或遮蔽环境）；Windows enforcement 为 partial。Linux 的嵌套 user namespace、Chromium/Electron、Podman 等也有已知限制。
- 真实验证现状：`sandbox-runtime.test.ts` 仅在 macOS 运行（真实隔离写/读/断网和 fd 7）；Linux/Windows 真机隔离与 Windows 真机安装/状态/卸载测试仍待补齐；`.github/workflows/delivery.yml` 已配置 Linux `bubblewrap`/`socat`/`ripgrep` 安装、AppArmor userns sysctl，并仅在 Windows package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })`（显式 `VENDORED_SRT_WIN_EXE`）准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`），test job 不执行机器级 UAC 安装，但尚未在真实三平台运行验证；`windows-sandbox.test.ts` 仍存在且仅在 Windows 做状态类型探测，Windows 设置入口有 `windows-sandbox-settings.test.tsx` browser mock 覆盖（仅在 macOS 通过 typecheck/lint、单元与 browser mock 测试）。`sandbox-policy.test.ts`、`network-policy.test.ts` 等跨平台单元测试已覆盖策略/归一化/确认/委派/工作流白名单行为，但不替代真机验证（详见 [测试策略](../architecture/testing.md)）。

`pnpm dev` 同时启动 Renderer 的 Vite 和 Desktop 开发脚本。Desktop 等待 `http://127.0.0.1:5173/` 就绪，构建共享包和桌面资源后启动 Electron。看到工作台窗口才表示桌面链路已启动；单独打开 Vite 地址只能预览界面。

### 2. 不配置 Key，确认本地链路与模型引导

1. 应用不再自动弹出通用欢迎对话框；启动后窗口先可用，内置运行环境在后台异步完成轻量自检，自检不显示检测加载或成功 toast，健康或首次未准备等静默结果保持完全静默；仅真正失败或准备中时显示全局持久错误/进度 toast，可在可重试失败时点击“修复”或在准备中取消；执行阶段可重试失败提示检查磁盘空间或权限后重试，不可重试失败由主进程诊断消息提示“请重装应用”并可“稍后处理”。
2. 普通界面不提供离线/本地探针入口；内部 Runtime probe IPC（`channels.probe` → `state.runtime!.probe()`）与 `shell-state.json` 检查点存储仅用于自动化测试与内部排障。开发排查可运行 `pnpm --filter @workspace/desktop exec node --test test/runtime-probe-store.test.ts` 及相关 IPC/契约测试。
3. 点击“打开文件夹”选择一个本地文件夹，确认原生“打开并授权文件夹”提示（确认按钮“打开并授权”，展示完整路径、代理可读范围、编辑/创建仍需任务授权及可在项目设置撤销）；在新会话中确认项目名取自文件夹名，未配置可用模型时显示“配置模型后开始任务”引导卡片与“配置模型”入口，不渲染禁用的任务输入框；若已配置有 Key 且目录中有可用模型的服务，即使未选默认模型也显示输入框与模型选择器；主进程也不接受无模型的创建请求。再次选择同一文件夹应复用已有项目且不重复确认；若已有项目关闭了文件访问，再次选择该文件夹应出现“重新启用文件访问”原生确认，取消后权限保持关闭。
4. 页面不存在模拟模式文案或选择器。旧 fake 任务只作为只读历史保留，不能继续、重试或 fork；加载旧草稿会清理历史 mode 字段。

fake 模型替身仅由独立测试 Harness（`apps/desktop/test/harness/`）装配到 `apps/desktop/.harness/`，由 `pnpm test:workbench` 等测试脚本单独构建和启动，不进入 `dist` 或安装包。确定性单元测试继续在内部控制器显式开启 `allowFakeModel` 验证 fake 流。相关实现见 [pi-model.ts](../../apps/desktop/src/execution/models/pi-model.ts) 与 [ADR-0006](../adr/0006-execution-and-model-runtime.md)，回归测试见 [pi-agent-runtime.test.ts](../../apps/desktop/test/pi-agent-runtime.test.ts) 与工作台场景 B01–B05。

### 3. 按需连接真实模型

进入“本机设置 → 模型”，模型页只负责服务连接/编辑/删除/目录状态：直接列出常用服务（OpenAI、Anthropic、DeepSeek、OpenRouter、自定义兼容接口）与已保存自定义服务（页面标题与服务行名称左侧对齐，已保存服务行最右侧提供红色垃圾桶图标按钮经确认后移除，Dialog 表单底部不再显示移除服务文字），点击服务行打开模态连接/编辑 Dialog（标题区分“连接 …”/“编辑 …”，打开时背景不可交互；存在已保存自定义服务时新增入口显示为“添加自定义兼容接口”）：官方服务主路径仅填写 API Key，不显示“高级选项”、手动模型入口或明文提示，也不允许编辑 Base URL、API 协议、Provider ID 与接口名称；自定义兼容接口/额外自定义服务直接展示接口名称、Base URL、API Key、API 协议（默认 OpenAI 兼容），接口名称默认取 Base URL 主机名且手动编辑后不覆盖，并在 Base URL 与 Key（输入或编辑未改端点时复用已存 Key）都就绪后自动请求模型列表，以完整模型 ID 列表展示（无筛选输入框；获取前与请求中仅展示标签骨架并隐藏“即将/正在获取”文字；仍保留显式“获取模型列表/重新获取/重试”入口，未就绪时禁用；编辑已保存服务修改 Base URL/API 协议且未输入新 Key 时不探测并提示需输入 Key；空白 Key 视为未填写，发送、保存与主进程均 trim）；已保存手动模型在“手动模型与覆盖”列出，“手动添加模型”将主 Dialog 切换为编辑视图编辑模型 ID、显示名称、支持图片/推理、容量与压缩覆盖（默认策略不显示数值字段，自定义模式直接分组展示所有字段且无“更多选项/高级选项”折叠），无可用模型时禁用保存，仅保留精简失败原因或“接口未返回可用模型，请手动添加。”提示（获取中只展示骨架，不重复显示保存阻塞提示），不再使用“高级选项”折叠壳，Provider ID 由系统自动生成且不显示编辑框；操作区右对齐显示“取消 / 连接”（编辑为“取消 / 保存”）。已保存服务的目录状态在服务行与 Dialog 内展示并可手动刷新；保存成功后关闭 Dialog（成功提示按保存结果 `hasKey` 区分“已连接/已保存”与“已保存，仍需填写 API Key”，含 Key 的服务保存后立即刷新模型目录），新会话在目录尚未读取时会自动拉取目录并在就绪后显示输入框与模型选择器，取消原生确认不显示错误 toast、模型发现失败只在模型列表区域展示，取消/Escape/关闭会清理草稿，保存或删除 pending 时禁用关闭。网页检索页直接展示整行“搜索服务”标签 + 右侧小型分组 Select（默认选中当前配置，分组为“默认 / 官方模型搜索 / 自备搜索接口 / 第三方搜索 API”），按所选服务在下方动态展开字段并重置草稿：免费搜索无配置字段且不显示额外说明，第三方仅 API Key，官方模型搜索（OpenAI / Anthropic）为“搜索模型”、API Key 与“需使用支持 hosted web_search 的模型”提示（不展示 Base URL、不提供高级选项，辅助模型/Token/次数使用默认配置），自定义 HTTP 为 URL（默认空值 + placeholder）/认证/API Key（无高级选项，无认证时隐藏 Key）；不再提供“仅本次会话使用”开关、API Key 引用字段或凭据存储说明，也不再渲染空高级选项面板；操作区右对齐为仅已保存 Key 时显示的“撤销搜索凭据…”与默认禁用的“保存”按钮（无独立危险区、无“取消”按钮），服务选择或表单值相对已保存配置变化后启用，保存/撤销凭据结果经 Sonner toast 反馈，保存 pending 时禁用控件；不再使用模态 Dialog、状态行或服务目录列表。模型页不含“默认模型”行；配置有 Key 且模型目录可用后，新会话输入框直接显示模型选择器，可在输入框中选模型并创建任务（未选择时会提示并阻止创建）；提交时由主进程原生确认窗口确认本次模型发送。

模型配置与 API Key 由桌面服务保存到 Profile 目录的 `models.json`，网页检索配置与 API Key 保存在 Profile 目录的 `web-search.json`；API Key 均以明文保存在本机（文件权限 `0600`、Profile 目录 `0700`），界面不额外展示明文提示也不依赖系统安全存储，Renderer 只消费 `hasKey`，`models.json` 与 `web-search.json` 不进入备份。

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
- **执行宿主** 管理实际进程、取消与清理，浏览器和原生操作另有会话与权限检查。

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

新增 IPC 方法时先改 shared 契约，再接 main 的处理器和 preload 桥，最后接界面与对应测试。手动 MCP OAuth 的 `getMcpOAuthStatus`/`authorizeMcpOAuth`/`clearMcpOAuth` 只接受 scope+serverName，main 按已保存手动 server 配置做 `mcp-oauth` 原生确认、解析端点展示与状态/配置绑定身份重验，授权/清除与保存操作经统一串行队列、贯穿 AbortSignal 并在关闭/漂移时中止；令牌经 MCP settings store 绑定 `serverName+URL+OAuth 配置摘要` 写入受保护存储（不可用时仅在当前 Profile 内存），删除/URL/OAuth 配置变化/切离 OAuth 或传输变化清除 `oauth_*` refs，手动保存自动清理无引用旧 secretRefs（保留共享/插件/OAuth 自有 refs；guarded 保存把隐式清理 refs 纳入原生确认与漂移绑定，显式 secrets 不重复确认；改名迁移读旧 OAuth 密文失败拒绝保存并保留 refs）；不向 Renderer 回传令牌或秘密，后端 keychain/storage/openExternal 错误统一脱敏。新增工具还需检查注册、能力准入、实际授权和结果投影；仅增加模型可见的工具声明不足以完成接入。

## 数据、权限与恢复

### 本地数据在哪里

业务目录由 [profile.ts](../../apps/desktop/src/profile/directory.ts) 计算，位于 Electron userData 下；Profile 名称经 SHA-256 转成目录名。

```text
<userData>/profiles/<Profile 名称的 SHA-256>/
  store-format                  业务存储格式标记
  projects.json                 项目、目录授权与文件引用
  ui-preferences.json           本机界面偏好
  execution-settings.json       执行设置
  models.json                   模型 Provider 配置与明文 API Key（DurableStore v1；不进入备份）
  web-search.json               网页检索配置与明文 API Key（DurableStore v1；不进入备份）
  speech.json                   本地语音来源、识别语言与离线目录配置（DurableStore v1；不进入备份）
  schedules.json                日程、目标、MCP 事件触发器、运行摘要与启动意图（DurableStore v1，旧 sessionId 兼容归一化）
  automation-api.json           本机触发接口设置、tokenHint 与 OS 加密 token 密文（DurableStore v1；不进入备份）
  mcp-settings.json             MCP 手动/插件配置、秘密引用密文与 OAuth 令牌/客户端/端点元数据（DurableStore v1；密文仅在 OS 受保护存储可用时落盘，手动 OAuth 按 serverName 且绑定 URL+OAuth 配置身份、插件 OAuth 按 pluginId+serverName 隔离；删除或身份变化自动清理 refs）
  schedule-history.json         独立运行历史/收件箱与 worktree 清理状态（DurableStore v1，最新 5000 条且 ≤12 MiB 字节预算）
  artifacts/<projectId>/        不可变内容 Blob
  attachments/v1/objects/       按哈希寻址的规范化图片
  attachments/v1/sources/       图片上传来源记录
  sessions-v2/                  会话日志与可重建索引
  cache/                        可重建缓存
```

这里只列主要业务数据。模型配置与明文 API Key、插件与运行资源由各自服务管理；Profile 内的所有文件并不都属于备份范围。空目录在首次启动时初始化；`conversation-v1` 是已废弃格式，启动时会将该 Profile 目录重命名为同级的备份目录并重新初始化；其他未知格式或缺少格式标记的已有数据会保留原文件并提示路径。当前不提供其他历史格式迁移，旧备份需使用兼容版本读取或恢复。

### 修改时必须保留的约束

- **按实际操作授权。** IPC 校验调用来源和参数；领域服务再核验当前 Profile、项目授权、任务与资源身份。文件读取依托项目 `fileAccess` 与目录授权；模型发送校验模型配置/凭据、路由一致与原生确认；浏览器遵循内置 `general` 插件与全局 `browserEnabled` 设置及文件操作所需的 `fileAccess` 检查；原生控制依赖 macOS 辅助功能与屏幕录制系统权限（无逐应用白名单，见 [ADR-0017](../adr/0017-capabilities-credentials-and-permissions.md) 与 [ADR-0042](../adr/0042-remove-project-permission-gates-drafts-and-snapshot-inventory.md)）。
- **Shell/Node 沙箱与网络白名单。** shell/Node `ProcessHost` 由 `@anthropic-ai/sandbox-runtime` 隔离（仅此路径，MCP stdio、插件 hooks、Browser/Native 不在 shell 沙箱内）；受限模式默认断网并统一注入内置敏感路径 `denyRead`（literal 路径），`read-only` 零写；`workspace-write` 在 macOS/Linux（POSIX）仅工作区/额外授权写根/每进程私有临时目录（HOME/APPDATA/缓存重定向至私有目录，会话级 allowWrite 不含共享 session 根），Windows 保留共享 session 根并使用 `srt-sandbox` 账户自身 profile/temp（不是每进程私有 HOME/TEMP）。网络白名单由 main 持有并按 `srt` 规则归一化（支持带方括号 IPv6 与 IPv4-mapped IPv6）：项目级白名单 + 任务显式列表替换覆盖 + 任务/会话 `clearNetworkAllowlist: true` 恢复继承；委派子会话动态继承父白名单并在父收紧/清除时级联更新，白名单变更取消受影响进程与 workflow 进程；日程（含 group 副本）与事件触发器创建/更新/重新确认时持久化显式白名单快照（含 `[]`，创建或提交新目标按当时项目白名单快照，group 创建按各副本项目当前白名单，group 更新显式列表覆盖全部副本、未显式列表保留各副本现有快照，group 副本可不同且一致性忽略该字段），旧目标缺失白名单更新/重新确认归一化为 `[]` 不回退项目白名单；扩权需 main 原生确认，项目后续放宽不自动扩大已有无人值守任务，事件触发器确认/运行文案与落盘一致。`srt` 或平台前置条件不可用/初始化失败时 fail-closed，只有显式 `danger-full-access` 可绕过且仍须 main 原生确认与审批（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)）。
- **Renderer 不能自审批或自提权。** `window.harness` 不提供审批决策方法；操作审批（展示完整命令与参数）、`permissionPreset: danger-full-access`、`approvalPolicy: never`、扩大项目授权（展示目标项目）、native 系统权限请求、打开外部链接/系统应用文件、真实模型任务发送及模型端点切换、Forge 远端 PR 操作、外部插件安装/更新/启用、MCP 服务器启用/已启用配置修改与密钥变更、手动 MCP OAuth 登录授权/清除授权、内置 PTC/浏览器能力设置及新增技能根目录，都由 main 持有的系统原生确认窗口完成；Renderer 只能请求或降低权限，不能凭自证字段授权。用户取消或拒绝确认时不会授予权限或提交受保护变更，取消会返回明确的已取消结果。未经确认的提权在 main 侧拒绝。
- **提权操作走统一守卫管线。** 需要确认或提交前重检的 Profile 操作使用 [guarded-operation.ts](../../apps/desktop/src/app/guarded-operation.ts) 的 `guardedProfileOperation`：在队列内读取 main 状态、在队列外确认、再在队列内复核 binding 与请求出现状态后提交；无队列操作使用 `requireConfirmation`。领域只提供 `inspect` 与 `commit`，不要手写确认/取消/漂移比较。
- **IPC 错误边界统一。** [ipc-registration.ts](../../apps/desktop/src/platform/ipc/ipc-registration.ts) 统一校验来源、参数个数与 DTO，并在领域 action 外层脱敏；领域注册通过 `IpcErrorBoundary` 提供 `fallback` 与可公开的错误映射，避免各 handler 重复 `try/catch` 或把路径与 backend cause 带过 IPC。
- **平台差异留在适配器。** Windows ConPTY 的 PID 异步、延迟写入、`TERM`、行尾和 worker 线程退出由 [pty-adapter.ts](../../apps/desktop/src/platform/process/pty-adapter.ts) 及 process-worker 的退出路径统一处理；跨平台行为用 fake terminal 单测覆盖。
- **磁盘格式单点登记。** Profile、备份和 DurableStore 的格式版本登记在 [storage-format.ts](../../apps/desktop/src/storage/storage-format.ts)，envelope 编解码由 [envelope.ts](../../apps/desktop/src/storage/envelope.ts) 统一；只有 storage/migration 边界解析旧格式。
- **打包元数据单表驱动。** unpacked 目录名、AppImage 架构名、安装包文件名和资源路径由 [packaging-target.ts](../../apps/desktop/scripts/packaging-platforms.ts) 的 `packagingPlatforms` 提供；打包脚本与审计不得再手写平台条件。
- **受信任资源不随平台换行漂移。** `.gitattributes` 固定文本文件以 LF 检出，受信任技能等按字节计算 SHA-256 的资源在 Windows 上也必须保持稳定。
- **不可信内容不进入带桥文档。** preload 只向主 frame 暴露固定桥；HTML/PDF 预览由 main 打开独立、无 preload 的沙箱窗口；外部插件客户端代码不会导入主工作台文档，子 frame 导航和 `window.open` 保持禁用。
- **正式版只执行真实模型，旧 fake 数据只读兼容。** 正式入口拒绝 fake 运行、旧 fake 任务继续/重试/分支与相关日程/团队执行（包括 session 日程恢复与 Agent 工具）；保留旧任务与 `ChatDocument.mode` 兼容读取但不迁移、不删除任务字段。Harness 仅在测试装配中开启 fake 执行；入口见 [ADR-0006](../adr/0006-execution-and-model-runtime.md)。
- **以持久确认作为成功依据。** 配置存储在提交队列内核验 revision，写入确认后才发布新状态。会话日志记录事实，索引可重建；存储冻结后在全局持久错误 toast 点击“重新加载本机数据”显式重载（见 [ADR-0004](../adr/0004-storage-journal-and-recovery.md)）。
- **未确认提交保留原身份。** IPC 失败时 main 可能已保存命令；重试复用原始命令，回执只能清空与原提交一致的输入，避免丢掉用户后来编辑的内容。
- **重建状态不重放副作用。** 冷恢复不自动重新点击浏览器、执行工具或恢复登录状态；未知外部效果需要核验。Fork 复制截点历史，不还原工作区文件。
- **长时间等待不占全局提交队列。** 对话框与外部进程返回后仍核验作用域和权限；会话维护由 TaskController 协调。Workflow 复用成员完成 Promise，修改类 RPC 串行执行，只读结果等待使用有界独立请求。

### 执行与交付的行为边界

- **停止范围。** 普通 Stop 取消当前会话执行，已受理的普通子代理、后台 Job 和后台 Workflow 可继续；前台 Workflow 随当前执行取消。应用退出另行清理运行资源。入口见 [task-transition.ts](../../apps/desktop/src/execution/control/task-transition.ts)、[workflow-host.ts](../../apps/desktop/src/automation/workflows/workflow-host.ts)。
- **项目永久删除。** 项目删除必须经 main 原生确认（`project-removal`；生产路径使用 `resources.confirmation`/ProfileConfirmation，不可用/挂起 fail-closed，取消或 suspend abort 在途确认），展示转义后的项目名/ID、可选文件夹展示路径、精确“将删除 X 个会话、Y 个定时日程、Z 个事件触发器”counts、不可逆影响清单与“磁盘项目目录不受影响”警示；`removeProjectGuarded` inspect/commit 校验 scope、项目存在、`expectedRevision` 与静止预检（活动 Job、非终态/未知副作用任务与子 Agent、排队输入/pending orphan、活动 Workflow/PTC/进程、日程/事件 pendingLaunch 与投递在途，Schedule 服务缺失 fallback 仅校验持久 pending、跨项目 Journal 残留），binding 绑定 revision/project snapshot/counts 与 `scheduleDigest`（同计数日程内容编辑漂移拒绝；同计数会话替换由 commit 预检保护），确认期间活动状态出现或漂移拒绝且无确认路径。清理顺序为取消项目级外部活动→schedules/事件触发器/历史（两 store 各一次按项目提交）→会话（含完成 tombstone 与 orphan 身份）→残留 UiPreferences 按 projectId 清理→剩余任务与按真实归属清理 stale Journal（含 actor/intent/fork:seed）并最终校验→`artifacts/<projectId>/`→最后移除 `projects.json` 行；中间失败保留项目可重试，tombstone/orphan/preferences/Journal/artifacts 幂等且无跨 store 回滚；不删除磁盘项目文件夹、其他项目数据或 profile-wide 内容寻址图片对象（未引用图片对象可能残留磁盘，但不再被引用且不进入后续备份）。入口见 [project-removal.ts](../../apps/desktop/src/app/project-removal.ts)、[execution.ts](../../apps/desktop/src/app/privileged-actions/execution.ts)，设计见 [ADR-0005](../adr/0005-project-session-lifecycle.md)。
- **定时投递、历史与事件触发。** Schedule 依赖应用 Host 运行，应用退出后停止调度。Session 目标投递回执表示输入已持久受理，提交与回执分开写入，崩溃窗口可能重复投递；session 定时批量投递在短临界区完成全部 schedules 回执/advance 并把 run 摘要写到 `task.runs`，再写 history；失败投递记录 failed 可重试（followup 已受理后 flush/确认失败重试可能重复，但 failed run/history 不静默），history 失败 catch/report 不阻塞剩余行。投递期间仅 title/prompt 编辑仍推进本次 occurrence/消耗一次性并保留新内容，回执 prompt 用实际发送快照；时序/状态变化仍 skipped。new-session 目标先在 `schedules.json` 单 store 中写入 `pendingLaunch`（timer/manual/mcp-event/api）并推进/停用日程，再在串行队列外创建独立会话并回填最近 `runs` 摘要与独立 `schedule-history.json`（按 runId 幂等、最新 5000 条且 12 MiB 字节预算、unread/markAll、启动对账回填、同 runId 保留 read/archive/worktree 清理元数据；备份校验 projectId 归属）。启动中断恢复不重试不补跑，incomplete task 记 failed 不误记 launched；pendingLaunch 阻止 update/delete/pause 与事件触发器 update/delete；投递在途 session schedule 拒绝 delete、session 事件 trigger 拒绝 update/delete。立即运行在本次实际运行成功/失败或该次重叠 skipped 后消耗一次性（含失败/重叠；并发 session 预约重叠的第二次请求仅记 skipped、不单独改变一次性状态，首次 suspend 取消时可能保持 active），周期不改计划；暂停/恢复支持任意周期性 session/new-session/command/script；policy 支持确定性 jitter（scheduledAt 基线/实际 startedAt）、expiresAt 过期 skipped expired、maxRuns（仅 timer 成功受理计数，达到后该次执行但 inactive）、new-session overlap parallel（命令/脚本/事件保持串行且命令/脚本拒绝 parallel）、仅 timer 自动 new-session preflight 与 session resolve/followup/flush 的安全指数退避重试（retryState dueAt 驱动、耗尽周期推进/一次性停用、过期优先；手动失败不写 retryState/不漂移 scheduledAt/不自动重试且完成后 requestDrive arm timer；pendingLaunch 不会被并发 timer/manual/api 覆盖（runNow 初始已有 pendingLaunch 直接拒绝「仍有启动中的运行」不写 skipped；仅并发竞态在后续事务发现 pending 时写 skipped「日程重叠」且不清 pending；session 目标并发 runNow 通过 runtime per-schedule 预约互斥，第二次并发写 skipped「日程重叠」且不重复 followup）；最终 claim/commit 复检 expiresAt/maxRuns 写 skipped；group 单副本 update/pause/reconfirm/delete 拒绝并提示组 API）；固定命令/受监督 Node 脚本（项目级 command/script target）需 fileAccess + ProcessHost；command cwd 经 workspace 授权/默认项目根，script 固定项目默认工作目录且无 cwd/Worktree/deliveries，分别经 runScheduledCommand 与 runScheduledScript（ProcessHost.startNode）在沙箱内执行（permissionPreset read-only/workspace-write、timeoutSeconds 1-300 秒与 ProcessHost 300000ms 一致、输出≤8000、abort 取消；host guard 周期轮询重验 revision/fileAccess/workspace.processPolicy cwd+policy 与 launch canonical 一致，失败取消记授权检查失败），command/script policy 仅 jitter/expiresAt/maxRuns（拒绝 overlap/retry），intent-first pendingLaunch 后写 history（`executionKind` command/script 与 command 有界结果），失败/超时/取消/授权失败/预检失败/启动中断均不自动重试，启动恢复对 command/script pending 记启动中断不 inspect/不重跑；group/Agent 工具/session wrapper 拒绝 command/script，事件触发器支持 command/script 固定动作（payload 不注入、结果历史 executionKind、预检/启动/授权失败停用、非零/超时/取消 active、重叠 skip 保留 pending）；周期 Worktree 每次新 run 独立会话，默认 7 天后后台仅安全清理干净工作区并记录 blocked 原因；cleanup IPC 限定项目/history/task 归属，缺失任务/会话记录 blocked 无需确认，会话既无 worktree 也无 pendingWorktree 绑定则对账记录 removed。MCP 事件触发器仅在 Profile active 监听 notifications，要求 enabled server，支持 clearFilter、session/new-session/command/script 目标与仅 expiresAt/maxRuns 的 policy（completedRuns 初始 0、自动动作受理 +1、过期/超限一次 skipped 后 inactive；{} 清空策略确认展示清空 diff），外部 payload 对 session/new-session 以不可信 framing 按字符预算（session 32 KiB char/8000 分片；new-session 总 prompt ≤8000）追加、限流并在失败时停用；suspend/dispose abort 并分离旧 drive/event 标记，悬挂旧 followup/preflight 不阻塞关闭且不阻塞 resume 后新事件；外部 session followup 取消后放弃 commit，in-flight new-session create 须收束后才允许 Profile freeze/seal，取消后保留 pendingLaunch 由恢复对账。Agent 日程工具写操作走原生确认并拒绝 fake/group 目标分叉。入口见 [schedule-runtime.ts](../../apps/desktop/src/automation/schedules/schedule-runtime.ts)、[schedule-maintenance.ts](../../apps/desktop/src/automation/schedules/schedule-maintenance.ts)，设计见 [ADR-0031](../adr/0031-schedules-and-automation.md)。
- **本机触发接口。** 设置页配置 `enabled`/`port`（1024-65535）并保存后，main 仅在当前 Profile 活动时监听 `127.0.0.1`；所有请求需 `Authorization: Bearer <token>`（scheme 大小写不敏感、SHA-256 摘要 `timingSafeEqual` 常量时间比较，畸形/多 token/空白 401），拒绝带 `Origin` 的浏览器请求、无 CORS 头，限流 30 次/分钟/token（同设置保存不重置窗口，仅 token 轮换/真正变化或新监听清计数）；空 Content-Type（缺失或仅空白）允许、非空非 JSON 415，body≤16 KiB，10s 超时先返回脱敏 408 JSON（`connection: close`）再关闭连接，请求读取中 suspend/close 关闭连接。仅保留 `POST /v1/projects/:projectId/schedules/:scheduleId/run` 与 `GET /v1/health`；原 `/schedules` 管理端点已移除并返回 404，`manageSchedules` 旧字段读取剥离、确认写入清理。`/run` 可空 body/`{}`/空 input，或精确 `{"input":"纯文本"}`（≤4000 字符）作为本次不可信上下文附加到 session followup/new-session prompt（不持久化、不改配置、不授予权限/审批，new-session 总长≤8000）；command/script 非空 input 返回 400 固定错误，空请求仍可触发；运行记 `source='api'`，并发 session 目标经 runtime per-schedule 预约互斥（第二次 skipped「日程重叠」不重复 followup；归档/已删除/不可用会话与 `ScheduleInputError('subagent_session')` 409 `schedule_unavailable`，其他 `ScheduleInputError` 400，初始 pendingLaunch/启动中的运行 409 `schedule_busy`，停用 409 `schedule_inactive`，未知项目/日程 404）。启用/端口/轮换（含停用态轮换）/缺 token 经 `automation-api` 原生确认（停用+轮换按原启用状态区分“停用并轮换令牌”/“轮换令牌并保持停用”）与 guarded 漂移/预绑定端口失败回滚；token 首次/轮换仅在成功响应中一次性返回（`rotateToken` 替换新 token 并清旧 token/旧密文/旧 hint，停用清除 token/密文/hint 并停止监听），OS 受保护存储可用时加密写入 `automation-api.json`，否则仅当前 Profile 内存且重启不启动；新建 Profile/备份恢复默认停用且无 token，重新打开已有受保护 Profile（reload）保留配置/密文并可恢复监听。Profile activate/suspend/resume/close/quit 与 storage seal/reconcile/release 启停监听；设置与 token 不进入本地备份/verify。日程卡片“外部触发”折叠区在接口运行中时提供带 projectId/scheduleId、可选 `input` 示例与 `$TWILIGHT_TOKEN` 占位符的 curl 命令复制，不显示明文 token。`--background`/`--hidden` 启动在托盘或 Dock 可用时不建窗口，托盘失败非 macOS 回退可见窗口，无窗口退出确认有启用日程时 fail-closed。入口见 [automation-api.ts](../../apps/desktop/src/automation/api/automation-api.ts)、[execution.ts](../../apps/desktop/src/app/privileged-actions/execution.ts)，设计见 [ADR-0036](../adr/0036-local-trigger-interface.md)。
- **团队任务改派。** 改派只更新任务记录，旧 worker 可继续运行，新 owner 需要显式启动或通过消息协调。入口见 [agent-team.ts](../../apps/desktop/src/sessions/agent-team.ts)。
- **文件交付。** `present` 登记已有、可访问的文件路径，预览和打开读取源文件当前内容；源文件改写或删除会影响后续访问。文件质量和业务目标完成情况需要另外验证。入口见 [present-tool.ts](../../apps/desktop/src/resources/present-tool.ts)、[resource-service.ts](../../apps/desktop/src/resources/resource-service.ts)。

### 备份和恢复包含什么

[local-backup.ts](../../apps/desktop/src/storage/local-backup.ts) 使用 format 5，复制已提交状态及其引用的 Blob、图片对象和必要来源记录，并校验大小、哈希、归属与引用闭合。聊天草稿与已发送输入中的图片也纳入；缺失或损坏的图片会使校验失败。项目永久删除会移除该项目日程/历史/会话/任务/artifacts 与项目行（项目行最后提交以支持失败重试），因此后续备份只收集剩余项目与仍被引用图片，不因已删除项目的 history/image ownership 失败。不删除磁盘项目文件夹或 profile-wide 图片对象，未引用图片对象可能残留在本机存储中。本机触发接口的 `automation-api.json` 与 token 同样不在备份内，verify 仍通过；新建 Profile 或恢复后默认关闭且无令牌，重新打开已有受保护 Profile（reload）保留配置/密文并可恢复监听。

备份不包含模型配置与明文 API Key（`models.json`）、网页检索配置与明文 API Key（`web-search.json`）、本地语音配置（`speech.json`）、可重建图片缓存或授权目录中的全部原始文件。恢复只写入新的隔离目录并生成待审查标记，不自动激活目录授权或执行所有权，也不迁移旧格式。

轮次工作区 Diff 是当前 Host/Session 的临时比较数据，dispose 或重启后显示不可用；工具自身的持久文件 Diff 仍通过工具历史读取。

### 界面缓存与资源读取

Renderer 的状态是 main 数据的投影。状态归属遵循一条固定规则：main 已提交状态进入 TanStack Query 缓存并由 scope / notice 刷新（[query-client.ts](../../apps/renderer/src/app/query-client.ts)），纯界面临时状态使用 Zustand 或组件内 state，复杂交互流程由显式状态模型与纯函数辅助管理；桌面桥访问统一经 [desktop-bridge.ts](../../apps/renderer/src/app/clients/desktop-bridge.ts) 及按领域拆分的 typed clients；不要为本地 IPC 引入网络或焦点启发式刷新。资源标签布局和轻量阅读状态独立于正文；最近会话与资源正文有保留上限，隐藏页面暂停读取，被淘汰的正文重新打开时再次授权加载。子代理草稿和待确认命令不随正文卸载丢弃。

Jobs 与 Workflow 通过作用域通知更新摘要，只在活动面板展开且可见时持续读取进度。Job 结果消费、清理及持久确认后，最近输出可短期保留；淘汰后仍保留历史元数据，并标记输出已释放。

设置页、数学渲染和语法高亮按需加载。Markdown 不执行任意 HTML，图片与文件引用继续经过 Host 授权。语音状态展示读取快照，资源准备与执行准入检查实际资源。

## 开发命令与验证

### 常用命令

以下均在仓库根目录执行，实际定义见 [package.json](../../package.json) 和 [turbo.json](../../turbo.json)。

| 命令                                                                                    | 用途                                                                                                     |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                                                              | 完整桌面开发环境                                                                                         |
| `pnpm --filter @workspace/shared build`，再执行 `pnpm --filter @workspace/renderer dev` | 只运行 Renderer；桌面功能需要 preload 桥                                                                 |
| `pnpm --filter @workspace/desktop runtime:prepare`                                      | 准备工具使用的 Primary Runtime；可能下载固定资源                                                         |
| `pnpm test:storage`                                                                     | 使用隔离 Electron Profile 验证真实持久化与重启                                                           |
| `pnpm test:workbench`                                                                   | Electron 工作台交互检查（脚本先构建独立 `.harness`；含 B01–B05）                                         |
| `pnpm test:live`                                                                        | 可选真实 Provider 冒烟（需 `PI_LIVE=1` 及目标地址、模型、Key）                                           |
| `pnpm check:unused`                                                                     | Knip 未使用代码检查，本地/发布前按需执行（当前已通过）                                                   |
| `pnpm check:maintainability`                                                            | 维护性检查，本地/发布前按需执行（已通过；当前登记 43 个文件和 201 个函数基线豁免，新增代码不应新增豁免） |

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
node apps/desktop/scripts/srt-vendor-notices.ts --check  # 校验 srt vendor 固定通知是否最新
node apps/desktop/scripts/srt-vendor-notices.ts --write  # 更新 srt-vendor-manifest.json 后重新生成通知
```

Desktop 产物位于根目录 `release/`。打包需要对应平台的 Electron、Chromium、固定运行资源及原生工具链，资源缺失时可能需要网络；脚本使用 `--publish never` 禁止自动发布。跨平台交付流程见 [.github/workflows/delivery.yml](../../.github/workflows/delivery.yml)。

不要直接编辑 `dist/`、`.harness/`、`release/`、`.desktop-stage/` 或 `.runtime/`。原生 CUA helper 由 `agent-desktop` 适配，不再生成 Swift 协议文件；构建资源的来源与目标文件名统一定义在 `packaged-resources.ts` 与 [ADR-0010](../adr/0010-packaging-supply-chain-and-third-party.md)。

## 常见问题

| 现象                                           | 先检查什么                                                                                                                                                                                                                       |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 浏览器能打开界面，但项目、设置或执行功能不可用 | Vite 页面没有 Electron 的 `window.harness`；通过 `pnpm dev` 启动并使用桌面窗口                                                                                                                                                   |
| Vite 提示 5173 被占用，或 Desktop 等待后退出   | 端口固定且启用 `strictPort`，先停止占用进程；桌面脚本等待 Vite 最长约 30 秒                                                                                                                                                      |
| Electron 缺失或安装不完整                      | 执行 `pnpm --filter @workspace/desktop exec install-electron`，检查下载网络与代理；Electron 二进制会在首次运行 Electron 时按需下载                                                                                               |
| macOS 原生 CUA helper 缺失或权限被拒           | 检查 `agent-desktop` / `xa11y` 依赖与 macOS 辅助功能/屏幕录制授权；查看 `nativeHelperSupport` 状态                                                                                                                               |
| `pnpm test` 提示缺少 Chromium                  | 执行 `pnpm --filter @workspace/renderer exec playwright install chromium`；Linux 额外系统依赖参考 CI                                                                                                                             |
| Desktop 更新后仍是旧界面或旧行为               | 查看开发终端是否构建失败；失败时会保留旧 Electron 实例，修复错误后保存以触发重建                                                                                                                                                 |
| 退出开发后 Key、项目与会话消失                 | 开发 Profile 是退出即清理的临时目录；跨重启持久化验证使用 `pnpm test:storage`                                                                                                                                                    |
| 真实模型无法发送或任务创建禁用                 | 先在“本机设置 → 模型”配置服务（含 Key 并等待目录同步），再在新会话输入框选择可用模型；检查项目权限与主进程原生确认窗口                                                                                                           |
| 工具运行提示 Primary Runtime 不可用            | 查看全局持久运行环境错误 toast，可重试失败点击“修复”并在准备中观察进度/取消（执行阶段失败会提示检查磁盘空间或权限后重试），不可重试失败按主进程诊断消息重装应用；开发时可运行 `pnpm --filter @workspace/desktop runtime:prepare` |
| 操作提示版本变化、作用域过期或保存未确认       | 刷新并读取已保存状态；保留原输入，按错误信息核验权限或存储，重试未确认命令时保留其身份                                                                                                                                           |
| 关闭窗口后应用仍运行                           | 关闭通常隐藏到托盘或 Dock；从应用菜单选择“退出”才结束 Runtime                                                                                                                                                                    |

### 存储、权限与门禁排障

| 现象                                                      | 可能原因                                                                                                                                           | 处理                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 启动提示本地数据格式不兼容，原文件已保留                  | Profile 缺 marker、未知格式或旧 `conversation-v1` 未迁移                                                                                           | 按提示路径保留原目录；使用兼容版本读取或从已验证备份恢复；不要手改 `store-format`                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 全局持久错误 toast 提示“本机存储写入失败，当前更改未保存” | 写入失败触发存储冻结（`onWriteFailure`）或磁盘漂移                                                                                                 | 检查磁盘空间/权限/损坏文件；点击错误 toast“重新加载本机数据”运行 `recoverLocalStorage`，不要直接删除 `projects.json`；没有可用本机数据时重启应用                                                                                                                                                                                                                                                                                                                                                                                               |
| 退出时提示草稿或检查点保存失败                            | 退出排空/准备失败，Lifecycle step 未完成                                                                                                           | 选择“重试保存并退出”；取消只回到 ready；强制退出仅保留最近确认快照                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Profile lifecycle requires recovery or shutdown retry     | Profile 处于 suspended/recovering/closed 的非 ready 状态                                                                                           | 先完成 OS resume、显式 `recover()`；`lost` Runtime 必须恢复而非自动重试                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Unauthorized local resource request                       | IPC sender/URL/参数个数不匹配                                                                                                                      | 确认通过主窗口可信文档调用；不要绕过 registration 直接 invoke                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 打开外部链接/原生权限/模型发送没有反应                    | 确认被取消或请求漂移                                                                                                                               | 查看确认文案与操作记录；刷新后重新发起（binding 变化会拒绝提交）                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 插件/MCP/Web 设置保存失败                                 | revision 冲突或语义变化需重新确认                                                                                                                  | 重新读取当前设置后再提交，不重放旧确认                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Renderer 浏览器测试超时                                   | 未安装 Chromium / 隐藏窗口定时器 / act flush 缺失                                                                                                  | `pnpm --filter @workspace/renderer exec playwright install chromium`；使用显式 fake clock 与 `act`/`settleBrowserTest`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 打包审计 Missing production resource                      | 新入口/资源未纳入清单，或 retired 入口残留                                                                                                         | 对照 `apps/desktop/scripts/audit-package.ts` 与 `execution-manifest.ts` 更新源清单，不绕过审计；`srt` vendor 二进制通过 `electron-builder.json` `asarUnpack` 解包并由 `audit-package.ts` 校验（不在 `execution-manifest`）                                                                                                                                                                                                                                                                                                                     |
| 受限执行报沙箱不可用或初始化失败                          | `srt` 不可用/初始化失败；Linux 缺 `bwrap`/`socat`/`ripgrep`/user namespace 或 AppArmor 限制；Windows 未安装/版本不匹配/状态非 ready 或升级后未重装 | 受限模式按设计 fail-closed，不绕过；补齐系统前置或通过 设置 → 执行设置 的 Windows 沙箱组件入口安装/重装（仅 Windows UA 显示，经固定 IPC，卸载前二次确认；Windows 真机 UAC、状态（尤其非提权 `cannot-read`、`seclogon`、`loopback-mismatch`、`credPresent`）与卸载流程尚未验证）；只有显式 `danger-full-access` 可绕过且仍须原生确认与审批                                                                                                                                                                                                      |
| 沙箱内联网失败、无法访问宿主服务或敏感文件读取被拒        | 受限模式默认断网/白名单未命中、loopback 默认禁止或命中内置 `denyRead`；Windows 沙箱内 Schannel 客户端不可用                                        | 核对由 main 持有的项目/任务/日程白名单与快照（项目内文件不能修改）；Linux 独立 loopback 不能访问宿主，macOS/Windows 默认禁 loopback；`denyRead` 为有意保护且无运行时开关；Windows 改用非 Schannel 工具或按平台限制处理                                                                                                                                                                                                                                                                                                                         |
| Windows 沙箱/终端测试失败                                 | 需提权准备、`srt-win` 安装/状态或 LF 换行漂移                                                                                                      | `.github/workflows/delivery.yml` 仅在 Windows package job 保留 `installWindowsSandboxAsync({ skipProfileGrant: true, allowLoopback: false })` 准备步骤及安装后 `checkWindowsSandboxStatusAsync` 状态校验（步骤 `timeout-minutes: 10`；test job 不执行机器级 UAC 安装），尚未在真实 CI 验证；本机 Windows 检查/使用 设置 → 执行设置 的安装/重装入口与 `srt` 状态；`windows-sandbox.test.ts` 仅做状态类型探测，真机隔离/安装卸载测试仍待补齐；检查 `.gitattributes` 与适配器分支（见 [ADR-0043](../adr/0043-sandbox-runtime-full-migration.md)） |
| IPC 报错但界面只显示通用文案                              | 受信任边界脱敏，详细信息只在 main 诊断                                                                                                             | 打开应用菜单 → 维护项 → “查看诊断摘要…”，或“导出诊断信息…”发送脱敏 JSON；字段见 [错误、诊断与供应链策略](../reference/policies-and-diagnostics.md)                                                                                                                                                                                                                                                                                                                                                                                             |
| 诊断/日志疑似缺失                                         | 日志轮转或解码失败                                                                                                                                 | 检查 Profile userData `logs/main.jsonl*` 是否超上限/轮转；诊断写入失败被静默忽略，不阻塞主流程                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| OTLP 导出无数据                                           | 未显式同意/端点不合规/被丢弃/失败                                                                                                                  | 查看诊断摘要中的 `OTLP enabled/pending/delivered/failed/dropped`；导出仅在进程启动时读取显式同意与安全端点，不重试不落盘                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 工作区覆盖率门禁失败                                      | 整体覆盖率低于工作区基线阈值或测试失败                                                                                                             | 先运行 `pnpm test:coverage` 定位失败的工作区与 LCOV 缺口；为真实行为补测试，不降低阈值绕过                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 许可证门禁失败                                            | 新依赖 copyleft 或未知许可证                                                                                                                       | 按 [许可证策略](../reference/policies-and-diagnostics.md) 评估替代或添加最小范围复核例外                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Bundle 预算或性能基准超限                                 | 新增/改动导致产物体积或耗时上升                                                                                                                    | 先定位回归；仅真实改进或合理环境变化时更新预算/基线，并在 PR 记录测量与原因；共享微基准按 `<platform>-<arch>` 保存基线，缺失时只报告不比较                                                                                                                                                                                                                                                                                                                                                                                                     |
| 依赖漏洞审计失败                                          | 新披露 high/critical advisory 或 allowlist 过期/配置错误                                                                                           | 优先升级/override 修复；临时例外按 [依赖漏洞审计策略](../reference/policies-and-diagnostics.md) 写入 `scripts/audit-allowlist.json` 的 `advisory/package/reason/reviewBy`，过期条目必须复核或移除                                                                                                                                                                                                                                                                                                                                              |
| 变异测试分数低于门槛（手动/发布前）                       | 关键模块测试未杀死变异                                                                                                                             | 运行 `pnpm test:mutation` 并查看 `coverage/mutation/mutation.json` 定位幸存变异，补充行为断言；不要降低门槛绕过                                                                                                                                                                                                                                                                                                                                                                                                                                |

更多背景：[生命周期、任务执行与状态机](../architecture/lifecycle.md)、[存储、恢复与历史分页](../architecture/storage.md)、[授权与权限矩阵](../architecture/authorization.md)、[错误、诊断与供应链策略](../reference/policies-and-diagnostics.md)、[测试策略、质量门禁与性能预算](../architecture/testing.md)。
