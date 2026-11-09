# TwilightHarness

TwilightHarness 是以本机 Profile 为边界的 Electron 工作台，使用 Pi 执行模型与工具循环。项目、会话、草稿、附件和执行记录保存在本机；配置模型后可以发起真实请求，也可使用现有 FakeModel 验证本地执行链路。

当前服务端仅提供健康检查，不参与桌面登录、会话存储或文件同步。无需 PostgreSQL、Mailpit 或邮箱登录。

## 开发与运行

使用仓库固定的 pnpm 版本和 Node.js 24.22.0 或更高版本：

```bash
pnpm install
pnpm dev
```

`pnpm dev` 先完成构建，再启动工作区监听、Vite 与 Electron。Vite 地址为 `http://127.0.0.1:5173/`；桌面开发进程使用系统临时目录中的独立 `TwilightHarness-dev-*` userData，退出时清理。

```bash
pnpm dev:desktop     # 等同 pnpm dev
pnpm dev:renderer    # 仅 Renderer；桌面能力需要 preload 桥
pnpm server:local    # 构建并启动健康服务
pnpm dev:server      # 监听并重建健康服务
```

健康服务默认监听 `127.0.0.1:4318`，`GET /health` 返回 `{ "ok": true }`。配置项为 `SERVER_HOST` 和 `SERVER_PORT`，示例见 `apps/server/.env.example`。

## 工作区职责

| 目录                                                   | 职责                                                                       |
| ------------------------------------------------------ | -------------------------------------------------------------------------- |
| `apps/desktop`                                         | Electron main、preload、Pi Runtime、工具执行、持久化、原生辅助程序和安装包 |
| `apps/renderer`                                        | React 工作台、设置、会话阅读与资源预览；package name 为 `react-template`   |
| `apps/server`                                          | 独立健康服务                                                               |
| `packages/shared`                                      | 共享协议、TypeBox schema、类型及公共逻辑                                   |
| `packages/contracts`                                   | 提供给 Renderer 的公开协议入口                                             |
| `packages/ui`                                          | 共享 UI 组件                                                               |
| `packages/eslint-config`、`packages/typescript-config` | 工作区检查配置                                                             |

各应用通过公开包入口共享代码，不引用其他应用源码。Desktop 打包消费 Renderer 的构建产物。

## 执行与权限边界

- **main** 持有 Profile、项目授权、文件存储、模型凭据和执行服务。IPC 检查调用窗口、frame、来源、TypeBox 参数及当前作用域；实际操作再次检查所需权限。
- **preload** 提供有限且类型明确的桥接方法。窗口保持 `contextIsolation`、`sandbox`，关闭 `nodeIntegration`。
- **Renderer** 展示状态并提交用户操作，不直接打开持久存储、任意主进程通道或执行宿主。
- **Runtime** 通过 Pi 驱动模型与工具循环。准入、工具意图和结果等待 main 的持久确认；工具通过现有注册和执行管线调用。
- **执行宿主** 管理受约束进程、取消与清理。Workflow 复用成员完成 Promise；修改类 RPC 串行执行，只读结果等待使用有界独立请求。
- **浏览器与原生操作** 各自核验会话、观察结果和操作许可。原生辅助程序面向 macOS 14+；其他平台的能力以实际支持检查为准。

对话框和外部进程等待不占用全局提交队列。返回后仍核验作用域与权限；会话维护操作由现有 TaskController 协调。

## 本地存储与备份

本机 Profile 从宿主启动参数选择；默认名称为 `default`。业务目录位于：

```text
<userData>/profiles/<Profile 名称的 SHA-256>/
  projects.json                 项目、目录授权与文件引用
  ui-preferences.json           本机界面偏好
  execution-settings.json       执行设置
  artifacts/<projectId>/        不可变内容 Blob
  attachments/v1/objects/       按哈希寻址的规范化图片
  attachments/v1/sources/       图片上传来源记录
  sessions-v2/                  会话日志与可重建索引
  cache/                        可重建缓存
```

模型凭据、插件和运行资源由各自服务管理，不因出现在 Profile 内就自动进入备份。会话日志记录提交事实；恢复读取不自动重放外部工具副作用。

备份使用 format 4，复制已提交状态及其引用的 Blob、图片对象和必要来源记录，核验大小、哈希、归属与引用闭合。草稿和已发送输入中的图片同样纳入。缺失或损坏的图片会使校验失败，不把不完整备份标记为成功。备份不包含模型凭据、可重建图片缓存或授权目录中的全部原始文件。

恢复只写入新的隔离目录，并生成待审查标记；不会自动激活目录授权或执行所有权。不提供旧格式数据迁移。

轮次工作区 Diff 属于当前 Host/Session 的临时比较数据，dispose 或重启后明确显示不可用；工具自身的持久文件 Diff 仍通过工具历史读取。Fork 不还原工作区文件。

## 界面与缓存

资源标签布局和轻量阅读状态独立于正文组件。最近会话与资源正文采用有界保留；隐藏页面暂停读取，超出上限的正文重新打开时再次授权加载。子代理草稿和待确认命令不会随正文卸载丢弃。

Jobs 与 Workflow 通过作用域通知更新摘要；展开且可见的活动面板才持续读取进度。Job 结果消费、清理及持久化确认后，最近输出可短期保留；淘汰后历史元数据仍可见，输出明确标记为已释放。

设置页、数学渲染和语法高亮按需加载。Markdown 不执行任意 HTML，图片与文件引用继续经过 Host 授权。语音状态展示读取快照，显式检查、模型准备及执行准入验证实际资源。

## 检查与打包

从根目录依次执行：

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

需要确保实际重跑时为命令设置 `TURBO_FORCE=true`。其他现有入口：

```bash
pnpm test:storage       # 隔离 Electron Profile 的真实持久化与重启检查
pnpm test:workbench     # 现有 Electron 工作台交互检查
pnpm test:server        # 健康服务真实 HTTP 检查
pnpm package:desktop    # 当前平台目录包及包内容审计
pnpm package:installer  # 当前平台安装包
pnpm package:server    # 独立健康服务产物
```

存储和工作台检查使用自行创建的临时 Profile，不使用正式应用数据。打包需要对应平台的 Electron、浏览器、固定运行资源和原生工具链；缺失资源的准备可能需要网络。`package:desktop` 内置产物审计，打包脚本禁止自动发布。

`docs/research` 中的调研、对齐文档属于历史资料；当前入口、协议和检查命令以代码及本 README 为准。协作与交付规范见 `AGENTS.md`。
