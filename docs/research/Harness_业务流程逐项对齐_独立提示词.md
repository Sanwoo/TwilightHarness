# Harness 业务流程逐项对齐独立提示词

本文交付 **15 轮顺序基础提示词 + 27 轮独立并行提示词，以及逐轮配对的 42 段独立检验提示词**，共 84 段可复制指令。每轮的开发与检验提示词均包含本轮目标、依据、范围、技术选择、验收要求和测试克制原则。它是已经结合本仓库业务代码与测试编写的开发任务库，不是尚未核实差异的通用检查清单。

**重要：此次交付仅编写、更新本文，下面的代码改造、依赖安装与开发数据清理均尚未执行。** 已有分析文档保留。正文中的“已实现”描述调研时的代码；“实现要求”是交给编码 AI 的后续任务，不是当前产品已经具备的能力。

## 1. 使用方式与事实基线

1. 按 B01 → B15 依次实施。用户已明确允许公共基础阶段存在先后关系；每轮完成开发检查及独立检验后再进入下一基础轮，不在一轮顺手实现后续功能。
2. B15 及全部基础门禁通过后，冻结同一份完整工作目录快照。每个 P 轮从此快照建立独立工作目录，开发时复制该轮“开发提示词”代码块，无须另拼公共提示词。
3. P01–P27 的编号只用于定位，不代表实现顺序。各轮包含自己的 schema、主进程/Runtime、UI 接线和验证要求；不强制新增测试，不等待另一个 P 轮，也不靠其测试产物完成验收。
4. 当前仓库没有 Git 提交，不能假设 `git worktree` 能带出这些未跟踪源码。先使用相同目录快照的独立副本；如果用户以后自行建立提交基线，再使用 worktree。不得替用户提交、推送，不让多个 AI 同时修改同一目录。
5. 已合并其他 P 轮也不应改变本轮目标。检查已存在实现，复用等价能力并验证；不回滚其他轮，不改公共契约，不把新发现的无关缺口塞进本轮。
6. 合并只处理命名空间、注册/导出和文件冲突；合并后重新执行受影响场景与根门禁。若必须改另一个 P 的行为才能工作，属于拆分缺陷，应修正边界，不能把它描述为“并行已完成”。
7. 开发完成后，将该轮“独立检验提示词”代码块交给另一个 AI 会话，并让它访问本轮交付目录和可用的实施前快照。检验提示词已包含目标、范围、源码定位、固定 DSH 来源与验收标准，不依赖开发会话历史。检验使用独立副本或在开发会话停止修改后进行，避免两个 AI 同时改同一目录。
8. 默认不新增测试；保留行为验收与既有检查。只有特别必要且关键的行为存在明确覆盖缺口时才补最少自动化回归。每轮的开发、检验提示词均重复这一约束；已删除测试不作为待补清单，验收场景不构成新增测试的指令。

### 1.1 固定来源

- DSH：`0.2.2-alpha.2`，固定提交 `f3803c96974ad4a94195fb97e5c637e9c2a3afe3`。2026-10-29 调研时已通过 GitHub master 提交查询确认该基线；执行提示词时继续使用此提交，不随 master 漂移。
- DSH 事实以固定源码、装配和测试为准；本仓库《DeepSeek_Harness_业务流程分析_2026-10-29.md》用于导航，不替代源码，也不把其中的接入建议、另行扩展当成既有保证。
- 调研读取 desktop 的 Pi/broker/scheduler、日志、工具、能力和打包路径，renderer 的输入、历史、资源及控制界面，server 的账号/同步，shared/contracts 及现有测试、集成脚本。属于按业务链路的源码与测试审阅，不宣称逐行证明整个仓库正确。
- 2026-10-29 按用户再次精简后的源码重新执行 `pnpm test`：**15 项通过，0 失败、0 跳过**（desktop 10、renderer 2、server 1、contracts 2），对应 12 个 `*.test.ts` 文件。此前 40 项统计已被本次结果替代。此命令未启动真实模型、Electron、浏览器或 Docker；本次未运行三条集成链路、打包和跨平台验收，也未重跑根 lint/typecheck/build；DSH 测试只作静态参考。
- README“当前测试与验证”与实际脚本对照阅读；后面的旧测试数量与 `test:remote`、历史 eval/浏览器套件不代表当前覆盖。每轮使用仓库真实存在的入口；新增入口须由负责基础轮真实实现后才可引用。

DSH 基线与装配：[版本](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/package.json)、[架构](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/architecture.md)、[Standard preset](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/web-app/presets/standard.patch.yml)。

### 1.1.1 精简后的当前测试边界

本次复核读取了当前保留的 12 个单测文件、Pi 夹具、三条集成入口及其脚本/CI 配置。以下是现有证据范围，不是后续每轮必须新增的测试清单，也不要求一直维持 15 项数量。产品代码与测试覆盖分别判断：删除测试并不等于对应产品功能已删除。

| 当前入口/文件                                                                                                   | 实际覆盖与限制                                                                                                    | 本次结果           |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------ |
| `apps/desktop/test/artifact.test.ts`（2 项）                                                                    | 分析数值/报告重新校验；真实文件导出、不覆盖与 CSV 转义。不是通用 present 或 Office                                | 单测通过           |
| `apps/desktop/test/auth.test.ts`（1 项）                                                                        | 弱 safeStorage 后端仅内存保存，不是完整登录时序                                                                   | 单测通过           |
| `apps/desktop/test/capabilities.test.ts`（1 项）                                                                | 拒绝工具越权升级、执行前重查撤权                                                                                  | 单测通过           |
| `apps/desktop/test/correctness.test.ts`（1 项）                                                                 | 提问 intent ACK 丢失后未知效果需核验，不是全套恢复矩阵                                                            | 单测通过           |
| `apps/desktop/test/delegation.test.ts`（3 项）                                                                  | 容量/并发与 join、依赖结果和源权限分离、取消活动 child 模型流                                                     | 单测通过           |
| `apps/desktop/test/ipc-registration.test.ts`（1 项）                                                            | IPC 来源、主 frame、文档 URL 与额外字段校验                                                                       | 单测通过           |
| `apps/desktop/test/session-journal.test.ts`（1 项）                                                             | 真实日志追加、原子回放、不完整尾帧恢复；未单独覆盖租约/孤儿发布矩阵                                               | 单测通过           |
| `apps/renderer/test/task-submission.test.ts`、`markdown-target.test.ts`（各 1 项）                              | 不确定提交复用原命令且不误确认新输入；Markdown 目标校验。不是 DOM、草稿竞态或历史分页验收                         | 单测通过           |
| `apps/server/test/artifact.test.ts`（1 项）                                                                     | 同步成果的项目归属、篡改与缺失依赖校验                                                                            | 单测通过           |
| `packages/contracts/test/task-control.test.ts`、`sync.test.ts`（各 1 项）                                       | 控制命令不接受任意执行/注入权限；同步不携带本地权限与凭据                                                         | 单测通过           |
| `pnpm test:storage` → `apps/desktop/scripts/storage-smoke.ts` → `storage-smoke-main.ts` / `pi-storage-smoke.ts` | 同一隔离 profile 两次真实 Electron 启动，Pi 问答续接、持久化以及一次 intent 写盘失败；原聊天/命令存储专项不再接入 | 仅静态核对，未运行 |
| `pnpm test:server` → `apps/server/scripts/integration.ts` → `test/server-checks.ts`                             | 临时 PostgreSQL/Mailpit，HTTP 登录、一次性 code、撤销、账号隔离、同步往返、幂等与写冲突                           | 仅静态核对，未运行 |
| `pnpm test:workbench` → 同一 integration 脚本 `--workbench` → `test/workbench-electron.ts`                      | 单窗口原生登录、建项目、Pi 问答、一次后续输入和退出清理；当前仍依赖 server/PG/邮件                                | 仅静态核对，未运行 |

`apps/desktop/test/fixtures/pi.ts` 复用真实 Pi Agent/Runtime/broker，但任务与 blob 由内存 Map/对象承载；它证明调用和调度行为，不能作为落盘、崩溃或重启证据。磁盘证据只取实际 journal/存储链路，集成源码存在也不代表本次已执行。

当前 server 集成脚本仅接受 `--workbench` 或不带参数，尚无 `--scenario`；B01 后的 desktop 场景选择是后续实现约定。CI 仍保留四项根检查、三条集成链路和多平台安装器构建，但不运行已退役的安装包专项验收。现有打包审计继续有效。

已精简的登录迟到响应、草稿竞态、历史展示/分页、细分 ACK、命令存储和故障矩阵不再作为“已有测试”引用。**后续 AI 不得从旧文档、旧统计或已删除文件名恢复这些套件**；只有本轮特别必要且关键的新缺口才允许最少回归，不能用恢复旧覆盖率作为理由。

### 1.2 已裁决的产品目标

| 事项       | 已确认的实现目标                                                                | 对后续 AI 的约束                                                                          |
| ---------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 产品定位   | 通用桌面 Harness，移除分析、报告重算、成果审核发布等专用业务                    | 不保留为另一个分析 preset，不重新引入其完成门槛                                           |
| 身份与同步 | 本地工作区与可跳过的模型设置入口；移除邮箱强登录和成品同步                      | 不接 DeepSeek 官方账号，不新建模型计费/云同步服务                                         |
| 工程结构   | 保留 Pi、Electron、React、TypeBox、pnpm/Turborepo 以及全部应用目录/package name | server 保留 Hono 独立启动/健康入口；删除退休功能及不再使用依赖，不为保留包而编造业务      |
| 会话       | 连续 Session/Turn/Step；真实历史与模型上下文投影分开                            | 不再每轮新建 Task 并把历史序列化为一个背景 user 消息                                      |
| Stop       | 完全采用 DSH 当前执行取消语义                                                   | 不默认递归停止后代，不另加未请求的全停产品功能；Host dispose/退出是另一生命周期           |
| 调度与恢复 | DSH 有界工具并行/独占屏障、同 Step 请求重试、未知结果修复而不自动重放           | 不只切 Pi parallel 参数，不用历史工具白名单自动重做未确认调用                             |
| 能力范围   | 真实工作区、真实网站、外部 Skills 与按操作审批                                  | 不继续保留 fixture-only 和分析文件格式限制为产品默认                                      |
| 交付物     | DSH 路径登记，读取时反映当前文件                                                | 不保证不可变内容版本，不把 present 成功当质量合格或目标完成                               |
| 旧数据     | 旧开发记录可完全删除，无迁移/兼容/归档要求                                      | 清理范围限本项目明确的数据根/开发服务资源；不得删除原始工作区、DSH 参考仓库或其他应用数据 |
| 原生 CUA   | Swift/macOS 原生路线                                                            | 其他平台明确不可用，不宣称三平台具备相同桌面控制能力                                      |
| 历史操作   | 固定源码提供新建会话与指定事件前缀 fork                                         | 原计划“回退/重置”按这两种操作落实，不臆造原地 truncate/rewind 或文件系统回滚 API          |
| 扩展兼容   | 用本项目 TS 模块契约实现插件生命周期                                            | 行为对标，不承诺 Cordis 插件、DSH Session 二进制格式或完整公开协议兼容                    |

DSH 欢迎页允许“稍后设置”；已有任意已配置 provider 的 Key 都可影响进入工作区的判断，不能把它误写成强制官方账号门禁。参见 [welcome backend](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/src/welcome-backend.ts)、[对应测试](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/tests/welcome-host.spec.ts)。

### 1.3 技术选择与依赖授权

下表是本次已批准的选型，不要求无条件安装全部依赖。只在所属轮需要时加入并锁定，传递依赖随锁文件记录；不借此升级现有框架。未列出的新直接生产依赖、运行时或服务仍须向用户提出具体方案。

| 能力        | 已批准路线                                                         | 版本与边界                                                                                           |
| ----------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Pi 与 UI    | 现有 Pi 1.4、Electron、React、TypeBox、Zustand                     | 保留安装版本；不 fork Pi，不引 Cordis/Zod 替换校验体系                                               |
| 沙箱        | macOS Seatbelt；Linux bwrap/Landlock；Windows ACL/restricted token | `@deepseek-ai/node-addon-system@0.1.2`、现有 `koffi@3.1.1`；按实际 full/partial/unavailable 展示     |
| 进程/PTC    | 独立 Node 子进程、现有 IPC                                         | `acorn`/`acorn-walk` 按固定 manifest 锁定；不因 DSH 使用 birpc 就新增 birpc                          |
| MCP         | 官方 `@modelcontextprotocol/client@2.2.0`                          | stdio/Streamable HTTP；在 Pi/TypeBox 边界适配，不引 DSH Cordis client 包                             |
| 插件/Skills | 自有 TS 模块契约与基础注册入口                                     | 可使用 chokidar、yaml、semver、hosted-git-info、execa；版本取固定来源并锁定                          |
| 浏览器      | 现有 Playwright/固定 Chromium                                      | 直接 Native provider；不依赖 MCP、PTC 或远端浏览器服务                                               |
| CUA         | Swift 6、macOS 14+ helper                                          | 使用 DSH 原生路线；本轮须补本项目构建/打包验证，不把上游实验状态说成已成熟分发                       |
| 语音        | SenseVoiceSmall/Silero、`sherpa-onnx-node@1.13.8`                  | 本地 CPU、模型按需准备；不改云端识别、不自动发送草稿                                                 |
| Web         | DeepSeek Messages 搜索与 HTTP fetch 默认配置                       | `undici@8.11.2`；保留 DSH provider 配置方式，不把全部模型强制为 DeepSeek                             |
| 托管环境    | 独立 Node/pnpm/Python 与文档库                                     | DSH runtime lock 的 Node 24.21.0/Python 3.12.14；内置 pnpm 与仓库 pnpm 10.33.2 独立，不升级 monorepo |
| 文档        | DSH 锁定 Python 库、`@deepseek-ai/libreoffice-kit` 及平台 engine   | 精确资源、版本、hash 依固定源码 lock/sidecar；不新增 uv、系统 soffice 依赖或另一套文档引擎           |
| PTY/时间    | `node-pty@1.2.0-beta.15`、`@js-temporal/polyfill@0.5.1`            | 不另装 cron-parser，不承诺应用退出后继续调度                                                         |
| Git/Forge   | 系统 Git、已登录 gh CLI                                            | 检测缺失/认证状态，不自动登录、不假设带有用户仓库写权限                                              |
| 图片        | `sharp@0.35.5`                                                     | 纳入目标平台原生资源白名单，不关闭现有打包检查                                                       |

具体版本以对应轮链接到的固定 manifest/lock 为证据；不可用或与当前 Node/Electron ABI 冲突时，说明冲突和候选方案再问用户，不能私自换栈。应用已批准的功能不需要重复征求“能否编辑代码”的许可。真实付费模型、外部写入和部署不属于自动测试默认动作。

## 2. 现状—DSH—最终目标对照

| 本项目当前事实及本地证据                                                                   | DSH 固定基线                                        | 最终目标                                 | 负责轮次 |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------- | ---------------------------------------- | -------- |
| Hono/Better Auth 邮箱、PG 成品同步；`apps/server/src/app.ts`                               | 本地 workspace/profile 与模型凭据；官方账号另有服务 | 移除本项目邮箱与成品同步，保留本地能力   | B01      |
| CSV/报告/证据验证与结果依赖；`apps/desktop/src/artifact-store.ts`                          | 通用工具与独立 deliverable                          | 删除专用业务闭包，文件登记不证明业务成功 | B02、B15 |
| 每轮新 Task、旧历史背景 JSON；`conversation-execution.ts`                                  | 同 Session 连续 Turn 与原始事件                     | 采用连续会话，复用已有 journal           | B03      |
| queue/steer、编辑/撤回、去重已存在；`conversation-execution.ts`、`task-submission.test.ts` | 三类输入时机、准入和消费事实分离                    | 修正具体语义，不从零重建已等价部分       | B04      |
| 普通 stop 调用 stopChildren；`task-transition.ts`                                          | 当前 Session 取消，已受理后代可继续                 | 移除普通 Stop 的级联取消                 | B05、B13 |
| intent 无 result 白名单重做；`pi-recovery.ts`                                              | 修复为未开始/未知，不自动重跑                       | 采用 DSH 恢复边界                        | B06      |
| 固定 tool union、串行工具、少量固定 Skills；`pi-capabilities.ts`                           | 工具注册与有界执行管线                              | 通用注册、多模态结果、独占屏障           | B07      |
| 单文本问答、权限布尔值；`forms.ts`、`pi-content-tools.ts`                                  | 业务问答与一次操作审批分立                          | 结构化交互，授权不能被普通答案替代       | B08、B09 |
| 只有 Electron/Chromium 的打包链；`scripts/package.ts`                                      | 自带执行与文档环境                                  | 供应可实际运行的锁定 runtime             | B10      |
| 文件只读导入快照；无 Shell；`local-files.ts`                                               | 实际工作区文件、观察版本保护、OS 沙箱执行           | 通用文件与进程工具                       | B11、B12 |
| 真 Pi 子代理/并发/历史已有；`pi-scheduler.ts`                                              | 通用子会话、权限快照、原父实例路由                  | 复用调度底层，补完整通信与控制           | B13      |
| 无独立 Job 注册表                                                                          | Job 活资源与持久历史分立                            | 前后台独立生命周期与输出控制             | B14      |
| provider maxRetries=0、历史容量硬拒绝                                                      | 请求重试与上下文压缩                                | 分开实现，两轮互不调用                   | P01、P02 |
| changePlan 是分析变更，不是 Plan mode；无 Todo                                             | 计划评审与轮次 Todo 分立                            | 两个独立功能                             | P03、P04 |
| 无 Goal/Schedule/Workflow/TeamTask                                                         | 四种不同领域与生命周期                              | 分别完整交付，不统称“任务成功”           | P05–P08  |
| 无 PTC/MCP/可执行插件；Skills 为发行内置                                                   | 可组合能力及独立执行环境                            | 使用已选栈适配，保留真实边界             | P09–P12  |
| 浏览器仅 loopback fixtures；无 Web/CUA/语音                                                | 相应 provider/工具/权限                             | 真实可用入口，fixtures 用于测试          | P13–P16  |
| 无 Git worktree/Forge/整轮变更摘要                                                         | 可选检出、PR、变化展示                              | 独立实现，不默认工作区隔离               | P17–P19  |
| 已有管理/分页/完成轮 fork；`session-manager.ts`                                            | 指定事件前缀 fork、新建会话                         | 只补实际差距，不加原地回滚               | P20      |
| 多 provider 手动发现已存在；`model-registry.ts`                                            | 目录缓存刷新，不隐式切换已选模型                    | 增量补齐                                 | P21      |
| 有 PNG/JPEG 与资源标签，非通用多模态链                                                     | 附件准入、持久引用与格式预览                        | 分别补齐图片和丰富预览                   | P22、P23 |
| 只有专用 CSV/TXT/JSON 导出                                                                 | Skills+运行时生成实际文档再交付                     | 四种文档各自生成、渲染/校验、登记        | P24–P27  |

表中省略目录前缀的文件在对应轮给出完整定位。状态判断只针对该功能语义；某领域已有一个 UI 或一个工具名称，不等于已实现 DSH 全部契约。

## 3. 基础公共接口与并行规则

### 3.1 基础阶段必须落地的可用契约

这些是本项目的实现约定，不是 DSH 原样导出的 TypeScript API。使用 `packages/shared` 公开入口承载跨应用类型，沿用 `packages/contracts` 的 bridge 汇总职责；不新增平行协议包。名称可贴合现有代码，以下语义、拥有者和扩展边界必须固定。

| 归属    | 冻结契约                                                                                                                                  | 后续功能的使用方式                                                                                                      |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| B01     | 本地 Profile、Workspace、受控配置/凭据与独立测试场景入口                                                                                  | 不借账号或 server token 获得本机执行权；Profile 切换使旧作用域请求失效                                                  |
| B03     | Session/Turn/Step/attempt 身份；追加事实、读取/订阅事件/投影/状态/等待；领域事件与独立本地域存储；可等待 beforeTurn/afterTurn 阶段        | 每个功能拥有命名空间与投影；首个效果前完成必要基线观察，普通观察订阅不冒充执行屏障                                      |
| B03     | 模型请求准备、错误处理与 attempt 记录入口                                                                                                 | 普通瞬时错误归重试，context overflow 归压缩，取消/认证失败不进入普通重试；功能未装配时仍可正常请求或明确失败            |
| B04–B06 | 带来源与身份的输入受理/编辑/撤回/投递，当前执行 cancel、owner dispose、恢复与闭合                                                         | 分清 accepted、durable、claimed、consumed；不得把 Stop 和销毁混用                                                       |
| B07     | 工具注册/撤销、输入 schema、实际执行 gateway、并行/独占策略；canonical result、模型 content、UI 元数据；可等待 beforeExecute/afterExecute | Native、MCP、子进程回调共用管线；变更前捕获在审批/权限通过后、body 前完成                                               |
| B07     | 受控图片/文件/文本引用及内容存储；内置 Skill 注册/读取；有限 settings/resource/inspection 槽                                              | 基础图片引用可独立保存/读取；增强归一化无需成为浏览器/CUA的前置；Office 直接注册内置 Skill                              |
| B07     | manifest v1 的 id/version/platforms、hostEntry/可选 clientEntry、能力声明；Host/客户端 activate(ctx) 与 dispose                           | 内置模块先使用同一契约；插件轮核验安装包后可加载本地预编译界面扩展，禁止将模型文本/远程 URL 直接当脚本，无任意 main IPC |
| B08–B09 | 问题/答案、评审交互和操作审批各自身份/回执                                                                                                | Plan 复用交互设施；普通答题不授予执行权限，取消后答案或批准不得错配                                                     |
| B10–B12 | 受控运行时路径、文件权限/观察版本、PNG/JPEG read_image 到真实模型请求、受限进程/Node 程序与控制 RPC、输出/取消/清理                       | Office 基础视觉链不依赖图片增强轮；Workflow/PTC 各自实现语言 bootstrap，宿主已有真实 Shell 和 Node RPC 验收             |
| B13–B14 | 通用 child 会话/权限快照/原父激活与通信；Job producer/control/输出/通知                                                                   | Team 只依赖 child；Workflow 依赖 child+Job；持久记录不能复活进程                                                        |
| B15     | 路径登记、登记身份与当前文件访问、基础文本/PNG/JPEG 视图                                                                                  | 生成、下载和预览直接接入；文件不变性或质量不由登记推导                                                                  |

基础接口需通过真实功能、现有检查和必要的实际验证证明已可用；仅在特别必要且关键的契约缺口处补最少回归，不接受仅导出 interface、空 handler 或未来 TODO。后续功能只能增加自己的命名空间和模块接线；确需改变基础契约时，先修正基础基线并复核受影响的既有检查，不在某个 P 轮悄悄建立另一套协议。

### 3.2 并行文件所有权

- 每轮拥有独立的功能实现、schema 和 UI；仅必要的测试改动按已有功能边界组织，不要求每轮新建测试文件；主入口、preload、共享 exports、菜单和 package/lock 是可合并的公共接线区，不宣称 Git 零冲突。
- 公共接线只增加该模块的 import/注册/dispose；禁止借功能实现重构整个 broker、改共享生命周期或重复定义审批/Job/输入队列。
- 每轮依赖变化先在自己的副本完成；合并 manifest 后由集成方统一生成 pnpm lock，不能把不同 lockfile 的文本片段机械拼接。
- UI 和行为验证均由功能轮完成；独立验收不等于独立新建测试套件。不得先交“后端待另一轮接线”或空页面；场景自行构造状态，不能消费另一轮生成的 Session/文档/Job。
- DSH 原样插件代码有 Cordis 等依赖，引用源码不等于可直接把整包搬进本项目；优先复用现有实现并适配选定接口。复制允许复用的上游代码时保留必要许可证与来源，不新增多余报告。

### 3.3 编号与依赖矩阵

B 轮按编号执行，其基础列仅列直接使用的服务，不能据此跳过前面基础轮。全部 B 完成后才进入 P；P 矩阵中只允许出现 B 编号。每项依赖同时在对应可复制提示词中展开。

| 编号        | 单轮功能                                       | 直接使用的基础能力                          | 独立检验                |
| ----------- | ---------------------------------------------- | ------------------------------------------- | ----------------------- |
| [B01](#b01) | 本机 Profile 入口与账号、云同步解耦            | 现有仓库                                    | [检验 B01](#b01-review) |
| [B02](#b02) | 移除数据分析、报告与成果工作台业务闭包         | B01                                         | [检验 B02](#b02-review) |
| [B03](#b03) | 连续 Session、Turn、Step 与请求生命周期        | B01、B02                                    | [检验 B03](#b03-review) |
| [B04](#b04) | 持久 Inbox、排队、插话与输入回执               | B03                                         | [检验 B04](#b04-review) |
| [B05](#b05) | DSH Stop 与取消收敛后的再次唤醒                | B03、B04                                    | [检验 B05](#b05-review) |
| [B06](#b06) | 崩溃尾部修复与未知工具结果                     | B03、B04、B05                               | [检验 B06](#b06-review) |
| [B07](#b07) | 通用工具注册、结构化结果和有界执行管线         | B03、B04、B05、B06                          | [检验 B07](#b07-review) |
| [B08](#b08) | 结构化问答、超时等待与可复用评审交互           | B03、B04、B05、B07                          | [检验 B08](#b08-review) |
| [B09](#b09) | 调用绑定的操作权限审批                         | B03、B05、B07                               | [检验 B09](#b09-review) |
| [B10](#b10) | 内置运行时与依赖资源供应                       | B01、B07                                    | [检验 B10](#b10-review) |
| [B11](#b11) | 工作区文件读取、搜索与受保护修改               | B01、B03、B07、B09                          | [检验 B11](#b11-review) |
| [B12](#b12) | 沙箱进程、Shell 与公共执行宿主                 | B03、B05、B07、B09、B10、B11                | [检验 B12](#b12-review) |
| [B13](#b13) | 通用子 Agent、续聊与父子回报                   | B03、B04、B05、B06、B07、B08、B09、B11、B12 | [检验 B13](#b13-review) |
| [B14](#b14) | 后台 Job 生命周期、输出与完成通知              | B03、B04、B05、B07、B09、B12                | [检验 B14](#b14-review) |
| [B15](#b15) | DSH 路径文件登记与基础预览                     | B01、B02、B03、B07、B11、B12                | [检验 B15](#b15-review) |
| [P01](#p01) | 可追踪的模型请求重试                           | B03、B05、B06、B07                          | [检验 P01](#p01-review) |
| [P02](#p02) | 模型可见上下文压缩与溢出恢复                   | B03、B04、B05、B06、B07                     | [检验 P02](#p02-review) |
| [P03](#p03) | Plan mode 与用户评审后退出                     | B03、B04、B05、B07、B08、B09                | [检验 P03](#p03-review) |
| [P04](#p04) | Session 自有 Todo 执行清单                     | B03、B07                                    | [检验 P04](#p04-review) |
| [P05](#p05) | Goal 跨轮持续目标                              | B03、B04、B05、B06、B07、B13                | [检验 P05](#p05-review) |
| [P06](#p06) | Schedule 定时输入投递                          | B01、B03、B04、B05、B06、B07、B13           | [检验 P06](#p06-review) |
| [P07](#p07) | Workflow 脚本编排                              | B03、B04、B05、B07、B09、B10、B12、B13、B14 | [检验 P07](#p07-review) |
| [P08](#p08) | Agent Teams 与共享任务板                       | B03、B04、B05、B07、B13                     | [检验 P08](#p08-review) |
| [P09](#p09) | Node PTC 程序化工具调用                        | B03、B05、B07、B09、B10、B12                | [检验 P09](#p09-review) |
| [P10](#p10) | 外部文件系统 Skills 发现与加载                 | B03、B07、B11                               | [检验 P10](#p10-review) |
| [P11](#p11) | 本项目插件安装、启停与移除生命周期             | B01、B03、B07、B09、B10、B12                | [检验 P11](#p11-review) |
| [P12](#p12) | MCP 服务连接、动态工具与资源接入               | B03、B05、B07、B09、B12                     | [检验 P12](#p12-review) |
| [P13](#p13) | 网页检索与 HTTP 抓取                           | B03、B05、B07、B09                          | [检验 P13](#p13-review) |
| [P14](#p14) | 基于 Playwright 的真实浏览器操作               | B03、B05、B07、B08、B09、B10、B12、B15      | [检验 P14](#p14-review) |
| [P15](#p15) | macOS 原生 CUA 应用授权与操作                  | B03、B05、B07、B08、B09、B10、B12           | [检验 P15](#p15-review) |
| [P16](#p16) | 本地 SenseVoice 语音输入到草稿                 | B01、B07、B10、B12                          | [检验 P16](#p16-review) |
| [P17](#p17) | 显式 Git worktree 会话工作区                   | B03、B07、B09、B11、B12                     | [检验 P17](#p17-review) |
| [P18](#p18) | GitHub Forge 的 PR 绑定、状态、Diff 与显式操作 | B03、B07、B09、B11、B12                     | [检验 P18](#p18-review) |
| [P19](#p19) | 顶层会话逐轮工作区变化摘要                     | B03、B07、B11、B12                          | [检验 P19](#p19-review) |
| [P20](#p20) | 历史位置分支与新建会话                         | B01、B03、B04、B05、B06、B07                | [检验 P20](#p20-review) |
| [P21](#p21) | 模型目录自动刷新与选择器同步                   | B01、B03、B07                               | [检验 P21](#p21-review) |
| [P22](#p22) | 持久图片附件与请求规格化                       | B01、B03、B04、B06、B07、B10、B11、B12      | [检验 P22](#p22-review) |
| [P23](#p23) | 文件资源的丰富格式只读预览                     | B01、B03、B07、B10、B11、B12、B15           | [检验 P23](#p23-review) |
| [P24](#p24) | Word 文档生成、编辑与验证 Skill                | B01、B03、B07、B10、B11、B12、B15           | [检验 P24](#p24-review) |
| [P25](#p25) | Excel 工作簿生成、编辑与计算验证 Skill         | B01、B03、B07、B10、B11、B12、B15           | [检验 P25](#p25-review) |
| [P26](#p26) | PowerPoint 生成、编辑与渲染验证 Skill          | B01、B03、B07、B10、B11、B12、B15           | [检验 P26](#p26-review) |
| [P27](#p27) | Office 转 PDF 导出与验证 Skill                 | B01、B03、B07、B10、B11、B12、B15           | [检验 P27](#p27-review) |

## 4. 统一验收口径

每个代码块已包含本轮门禁，以下仅说明整份任务库的共同判定方式：

| 结果               | 可接受证据                                                       |
| ------------------ | ---------------------------------------------------------------- |
| 已实现并验证       | 真实调用路径、最小改动、既有检查及本轮必要行为验证通过           |
| 原已等价           | 当前代码与 DSH 对应证据，以及必要的实际验证；无需强造修改        |
| 已实现但部分未验证 | 清楚列出平台、服务或外部环境缺失与尚未验证的行为；不可写全部通过 |
| 阻塞               | 具体缺失基线、无法访问的来源或尚未批准的新选型；不以空实现掩盖   |

每轮依次执行根目录 `pnpm lint` → `pnpm typecheck` → `pnpm test` → `pnpm build`。仅修改本文的这次文档交付按 AGENTS 可跳过代码门禁；这不减免后续实现轮的要求。

B01 将现有真实 Electron 验收与邮箱/数据库解耦，新增 desktop 下按场景选择的入口，保留根 `pnpm test:workbench` 全量入口。约定 `pnpm --filter @workspace/desktop test:workbench --scenario <编号>`；**这是 B01 要实现的命令，不是调研时已存在的命令**。该入口优先迁移、复用现有验收流程，不要求为每轮建立场景文件；`<编号>` 仅在已注册对应场景时可用。其余轮选择实际存在的相关场景，或通过本次真实操作/临时复现验收，不为使示例命令成立而新增测试。验证输入自行准备，无需依赖其他场景输出。真实持久化关键改动另跑 `pnpm test:storage`；安装资源改动另跑 `pnpm package:desktop` 及包内容检查。

测试优先使用真实 Pi 循环、真实本地文件/日志/进程和受控模型流；只在模型、时钟或外部服务边界注入可控输入。并发用屏障而不是随意 sleep，恢复用新进程/实例重开存储。UI 测试走真实 main/preload/Renderer，检查可操作结果、状态反馈和错误，不只断言内部对象。

### 4.1 测试数量与维护约束

默认不新增测试文件、用例、快照或自动化场景。只有特别必要且关键的行为存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时才补最少测试；不能因为新增功能、文件多或覆盖率不高就扩建套件。先复用已有测试和实际操作，必要时用一次性临时复现；验收场景清单不要求逐项变成永久测试。临时复现也不应演变成另一套框架。

新增前说明关键风险、现有覆盖不足和最小新增范围；优先修改已有同类用例，不恢复用户已精简的旧套件、不机械照搬 DSH 测试、不按轮次批量建文件、不跨层重复断言、不穷举无关组合。不要以压数量为由删除有效关键回归或弱化断言。交付说明测试文件和用例的增减及理由；零新增完全可以通过验收，测试数量和覆盖率不作为独立通过门槛。

### 4.2 独立检验与证据

每轮开发提示词后附同编号检验提示词。检验 AI 独立阅读实际代码和固定 DSH 源码，并亲自运行适用检查；开发 AI 的总结只作为线索。按行为核对入口、协议、执行、存储和界面是否闭环，而不是只查文件名或函数是否存在。检验默认只读业务代码；不替开发 AI 修业务或扩大功能。只有满足上述特别必要且关键的条件，才允许最少的测试改动，并单独披露。

核对本轮提交内容与实施前基线；没有 Git HEAD 时使用已有目录快照比较，包含新增和删除文件。没有可比基线仍可检查当前功能，但必须披露无法证明完整改动范围，不能因 `git diff` 为空就声称零改动。通过、发现阻断问题、部分未验证、基线不足分别报告；给出具体路径、复现和影响，不以没有新增测试为缺陷，也不以测试全绿替代行为符合性。

“工具返回”“Turn 结束”“Agent idle”“Job 终态”“Goal complete”“Schedule 投递确认”“文件登记”和业务质量分别验收。没有跨崩溃恢复执行现场、严格 exactly-once、自动故障改派、默认 worktree 隔离或完整桌面独占保证；不要把这些当作成熟度补丁自动加入。

## 5. 顺序基础轮

<a id="b01"></a>

### B01 · 本机 Profile 入口与账号、云同步解耦

DSH 固定证据：[apps/desktop/src/welcome-api.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/src/welcome-api.ts)；[apps/desktop/src/welcome-backend.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/src/welcome-backend.ts)；[apps/desktop/tests/welcome-host.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/tests/welcome-host.spec.ts)；[apps/desktop/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/README.md)；[packages/workspace/workspace/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workspace/workspace/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B01：本机 Profile 入口与账号、云同步解耦。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：当前仓库；本轮同时负责建立后续桌面场景入口。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前桌面使用 Electron IPC，但本地资源、模型凭据、任务和工作台验收仍绑定自建邮箱身份，workbench 测试位于 server 并启动 PostgreSQL、邮件与 Hono。DSH 使用本机 Profile；欢迎页可稍后设置，任意已配置模型提供方凭据均可满足已有 key 判断。当前自建账号与项目成果云同步不是 DSH 的等价能力，本轮按已确定目标移除其桌面业务依赖。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
auth.test.ts 只验证弱 safeStorage 后端仅内存保存；ipc-registration.test.ts 验证受控 IPC 入口。现存 server-checks.ts 覆盖登录、设备撤销、账号隔离与同步；workbench-electron.ts 仅有单窗口登录、项目、问答、一次后续输入和退出清理。后两者是静态审阅的集成入口，本次未运行；没有登录迟到响应或跨 Profile 重启的现成专项测试。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- package.json
- apps/desktop/package.json
- apps/desktop/src/main.ts
- apps/desktop/src/auth-policy.ts
- apps/desktop/src/auth-storage.ts
- apps/desktop/src/session-native.ts
- apps/desktop/src/local-controller.ts
- apps/desktop/src/project-sync.ts
- apps/desktop/src/local-schema.ts
- apps/renderer/src/account.tsx
- apps/renderer/src/login-dialog.tsx
- apps/renderer/src/pages/settings.tsx
- apps/server/src/app.ts
- apps/server/src/schema.ts
- apps/server/scripts/integration.ts
- apps/server/test/workbench-electron.ts
- apps/desktop/test/auth.test.ts
- apps/server/test/server-checks.ts
- apps/desktop/test/session-journal.test.ts
- .github/workflows/delivery.yml
- turbo.json
- apps/server/package.json
- apps/desktop/test/ipc-registration.test.ts
- apps/server/test/helpers.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/src/welcome-api.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/src/welcome-backend.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/tests/welcome-host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workspace/workspace/README.md

已裁决技术：保留 Electron、React、TypeBox、现有本地持久化和系统安全凭据存储；不接入 DeepSeek 账号，不引入新认证框架。Hono/server 目录及 package name 保留，独立构建并仅保留健康入口。

实现范围与接口：
1. 以宿主确定的本机 Profile 取代邮箱 userId，逐项接线本地会话、模型配置、凭据、资源布局和事件订阅；切换 Profile 必须关闭旧订阅、执行与存储句柄后再开启新作用域，不能仅换 UI 标签。无需新增多租户账号系统。
2. 首次启动可设置模型或稍后进入工作区；已有任意有效配置的提供方凭据均识别为已配置，不限制 DeepSeek。无 key 时文件与历史可用，首次真实模型调用给出就近配置入口；不再以登录到 Hono 判断是否可用。
3. 移除邮箱登录、账号失效阻断、云同步按钮、同步 outbox/receipt/SSE 客户端与相关 IPC/契约；沿调用图清理 server 认证与同步业务，保留独立健康路由、构建运行脚本及其有效检查，不为 server 补造代理或其他业务。
4. 旧数据已获准直接删除：按明确的应用专有数据库、缓存和凭据位置初始化新结构，不写迁移、兼容、归档；绝不递归删除或改写用户选择的 workspace 原文件，也不把普通文件夹当作应用存储。
5. 将 Electron workbench 实测与 Playwright 测试依赖移到 desktop，保留根 pnpm test:workbench，将现有验收组织为 desktop test:workbench --scenario B01 可选择的最小启动/隔离流程，优先迁移并调整原有场景，不另建重复套件或强制独立 B01.ts 文件。同步调整 turbo、package scripts 与 delivery CI 的 Playwright install/install-deps 入口；test:server 改为无需数据库的真实 HTTP 健康测试。桌面启动/验收不再依赖 Docker、PG、邮件或 Hono；用本机 Profile 隔离替换原账号隔离断言，不能仅删除失败测试。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 在无网络、无 Hono/PG/邮件环境首次启动，稍后设置可进入工作区；关闭重启后仍可访问本机历史与文件。
2. 分别配置第三方 key、无 key、无效 key：欢迎入口与模型调用错误各自正确，错误不封锁本地文件和会话管理。
3. 以 A/B/A Profile 启动，验证会话、模型密钥、布局、订阅隔离且 A 数据恢复；不能读取 B 凭据或收到 B 事件。
4. 为旧应用数据和 workspace 原文件同时放置哨兵，初始化只清除批准的旧应用数据，原文件内容哈希不变。
5. 根 pnpm test:workbench 与 pnpm --filter @workspace/desktop test:workbench --scenario B01 均实际驱动 Electron；server 健康测试和独立构建通过，仓库不再需要账号服务才能验收桌面。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B01 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B01；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b01-review"></a>

#### 独立检验提示词 · B01

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B01：本机 Profile 入口与账号、云同步解耦。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
当前仓库；本轮同时负责建立后续桌面场景入口。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前桌面使用 Electron IPC，但本地资源、模型凭据、任务和工作台验收仍绑定自建邮箱身份，workbench 测试位于 server 并启动 PostgreSQL、邮件与 Hono。DSH 使用本机 Profile；欢迎页可稍后设置，任意已配置模型提供方凭据均可满足已有 key 判断。当前自建账号与项目成果云同步不是 DSH 的等价能力，本轮按已确定目标移除其桌面业务依赖。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
auth.test.ts 只验证弱 safeStorage 后端仅内存保存；ipc-registration.test.ts 验证受控 IPC 入口。现存 server-checks.ts 覆盖登录、设备撤销、账号隔离与同步；workbench-electron.ts 仅有单窗口登录、项目、问答、一次后续输入和退出清理。后两者是静态审阅的集成入口，本次未运行；没有登录迟到响应或跨 Profile 重启的现成专项测试。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- package.json
- apps/desktop/package.json
- apps/desktop/src/main.ts
- apps/desktop/src/auth-policy.ts
- apps/desktop/src/auth-storage.ts
- apps/desktop/src/session-native.ts
- apps/desktop/src/local-controller.ts
- apps/desktop/src/project-sync.ts
- apps/desktop/src/local-schema.ts
- apps/renderer/src/account.tsx
- apps/renderer/src/login-dialog.tsx
- apps/renderer/src/pages/settings.tsx
- apps/server/src/app.ts
- apps/server/src/schema.ts
- apps/server/scripts/integration.ts
- apps/server/test/workbench-electron.ts
- apps/desktop/test/auth.test.ts
- apps/server/test/server-checks.ts
- apps/desktop/test/session-journal.test.ts
- .github/workflows/delivery.yml
- turbo.json
- apps/server/package.json
- apps/desktop/test/ipc-registration.test.ts
- apps/server/test/helpers.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/src/welcome-api.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/src/welcome-backend.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/tests/welcome-host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workspace/workspace/README.md

已裁决技术与边界：保留 Electron、React、TypeBox、现有本地持久化和系统安全凭据存储；不接入 DeepSeek 账号，不引入新认证框架。Hono/server 目录及 package name 保留，独立构建并仅保留健康入口。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 以宿主确定的本机 Profile 取代邮箱 userId，逐项接线本地会话、模型配置、凭据、资源布局和事件订阅；切换 Profile 必须关闭旧订阅、执行与存储句柄后再开启新作用域，不能仅换 UI 标签。无需新增多租户账号系统。
2. 首次启动可设置模型或稍后进入工作区；已有任意有效配置的提供方凭据均识别为已配置，不限制 DeepSeek。无 key 时文件与历史可用，首次真实模型调用给出就近配置入口；不再以登录到 Hono 判断是否可用。
3. 移除邮箱登录、账号失效阻断、云同步按钮、同步 outbox/receipt/SSE 客户端与相关 IPC/契约；沿调用图清理 server 认证与同步业务，保留独立健康路由、构建运行脚本及其有效检查，不为 server 补造代理或其他业务。
4. 旧数据已获准直接删除：按明确的应用专有数据库、缓存和凭据位置初始化新结构，不写迁移、兼容、归档；绝不递归删除或改写用户选择的 workspace 原文件，也不把普通文件夹当作应用存储。
5. 将 Electron workbench 实测与 Playwright 测试依赖移到 desktop，保留根 pnpm test:workbench，将现有验收组织为 desktop test:workbench --scenario B01 可选择的最小启动/隔离流程，优先迁移并调整原有场景，不另建重复套件或强制独立 B01.ts 文件。同步调整 turbo、package scripts 与 delivery CI 的 Playwright install/install-deps 入口；test:server 改为无需数据库的真实 HTTP 健康测试。桌面启动/验收不再依赖 Docker、PG、邮件或 Hono；用本机 Profile 隔离替换原账号隔离断言，不能仅删除失败测试。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 在无网络、无 Hono/PG/邮件环境首次启动，稍后设置可进入工作区；关闭重启后仍可访问本机历史与文件。
2. 分别配置第三方 key、无 key、无效 key：欢迎入口与模型调用错误各自正确，错误不封锁本地文件和会话管理。
3. 以 A/B/A Profile 启动，验证会话、模型密钥、布局、订阅隔离且 A 数据恢复；不能读取 B 凭据或收到 B 事件。
4. 为旧应用数据和 workspace 原文件同时放置哨兵，初始化只清除批准的旧应用数据，原文件内容哈希不变。
5. 根 pnpm test:workbench 与 pnpm --filter @workspace/desktop test:workbench --scenario B01 均实际驱动 Electron；server 健康测试和独立构建通过，仓库不再需要账号服务才能验收桌面。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b02"></a>

### B02 · 移除数据分析、报告与成果工作台业务闭包

DSH 固定证据：[packages/core/session/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/README.md)；[packages/core/agent-loop/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/README.md)；[packages/workspace/workspace/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workspace/workspace/README.md)；[packages/deliverables/tool-present/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B02：移除数据分析、报告与成果工作台业务闭包。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 task/form/artifact 契约、可信 Skills、执行策略和资源 UI 深度绑定数据集、图表、证据、报告、change_analysis 与报告补丁。仅删除首页入口会留下运行时生成分支、数据库表、IPC 和测试约束。通用对话、会话管理、文件资源浏览和 Markdown 展示已经存在，应保留并解除对分析成果类型的依赖。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
artifact.test.ts 仍有两项分析成果验证/导出用例，correctness.test.ts 仅有一项未知效果处理；renderer 只保留任务提交身份与 Markdown 目标校验。当前没有会话管理、历史分页、草稿竞态和布局的专项测试。随实际删除的分析业务移除对应断言即可，不要求恢复原工作台套件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/task-controller.ts
- apps/desktop/src/task-validation.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/pi-policy.ts
- apps/desktop/src/artifact-store.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/src/manual-reports.ts
- apps/desktop/src/change-impact.ts
- apps/desktop/src/dataset.ts
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/local-schema.ts
- apps/renderer/src/new-task.tsx
- apps/renderer/src/resource-content.tsx
- apps/renderer/src/report-editor.tsx
- apps/renderer/src/artifact-panel.tsx
- packages/shared/src/task.ts
- packages/shared/src/artifact.ts
- packages/shared/src/impact.ts
- packages/shared/src/merge.ts
- apps/desktop/test/artifact.test.ts
- apps/desktop/test/correctness.test.ts
- apps/renderer/test/task-submission.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workspace/workspace/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/README.md

已裁决技术：沿现有 TS/React/TypeBox/SQLite 结构删除专用业务，不替换技术栈、不创建新共享包；仅保留通用 Harness 语义。路径产物能力由 B15 接入，本轮不提前实现替代成果系统。

实现范围与接口：
1. 从实际导入与调用关系列出并删除分析任务模板、数据源配置、指标和图表、证据/报告生成、手工报告编辑、补丁/合并、影响分析与重跑的完整闭包；共享类型同步收窄，不能保留永远返回不支持的占位业务。
2. 将入口收敛为本地工作区中的通用对话；保留已有重命名、置顶、归档、排序、搜索、历史翻页和通用流式呈现，去掉开始对话必须选分析类型、项目数据源或报告目标的条件。
3. 移除分析专用 Skills 与自动注入提示、artifact schema 验证器、专用导出器及相关 IPC/preload/桥接方法；文件选择、普通文本/图片读取、Markdown 安全导航与资源布局继续工作，不能连同通用工具一起删掉。
4. 清理应用专有表、枚举、索引、默认设置和类型出口。旧数据直接丢弃，不编写迁移兼容代码；先辨认现有 artifacts 目录是否混放附件、会话或其他通用内容，不按目录名称猜测删除范围，不触碰用户 workspace 文件。
5. 将仍有价值的执行、隔离、重启与资源测试改为通用会话/文件断言，删除的测试必须对应实际删除业务；复用现有场景或本次临时普通对话与文件夹夹具，通过 B01 runner 或真实操作独立验收，不要求新建 B02 场景文件，不等待任何 P 轮。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 新建普通会话只需工作目录与输入；UI、工具目录和系统提示中不再出现分析任务、报告工作台或专用成果流程。
2. 基于运行时入口和公开导出检查，移除的任务类别不能再通过旧 IPC、默认 Skill 或隐藏 UI 分支触发。
3. 通过源码核对和本次实际操作确认重命名、置顶、归档、搜索、历史翻页、Markdown 导航与通用资源布局仍可用；复用现存 Markdown 目标检查，不恢复已删历史/工作台专项。
4. 纯净应用存储可正常初始化；清理旧结构后用户工作区 CSV、报告和其他原文件哈希不变，未来仍能当普通文件读取。
5. 通过实际存在的 workbench 场景或真实操作，在 Electron 中完成普通对话与文件查看；不以仅编译通过代替闭包验收。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B02 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B02；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b02-review"></a>

#### 独立检验提示词 · B02

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B02：移除数据分析、报告与成果工作台业务闭包。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 task/form/artifact 契约、可信 Skills、执行策略和资源 UI 深度绑定数据集、图表、证据、报告、change_analysis 与报告补丁。仅删除首页入口会留下运行时生成分支、数据库表、IPC 和测试约束。通用对话、会话管理、文件资源浏览和 Markdown 展示已经存在，应保留并解除对分析成果类型的依赖。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
artifact.test.ts 仍有两项分析成果验证/导出用例，correctness.test.ts 仅有一项未知效果处理；renderer 只保留任务提交身份与 Markdown 目标校验。当前没有会话管理、历史分页、草稿竞态和布局的专项测试。随实际删除的分析业务移除对应断言即可，不要求恢复原工作台套件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/task-controller.ts
- apps/desktop/src/task-validation.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/pi-policy.ts
- apps/desktop/src/artifact-store.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/src/manual-reports.ts
- apps/desktop/src/change-impact.ts
- apps/desktop/src/dataset.ts
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/local-schema.ts
- apps/renderer/src/new-task.tsx
- apps/renderer/src/resource-content.tsx
- apps/renderer/src/report-editor.tsx
- apps/renderer/src/artifact-panel.tsx
- packages/shared/src/task.ts
- packages/shared/src/artifact.ts
- packages/shared/src/impact.ts
- packages/shared/src/merge.ts
- apps/desktop/test/artifact.test.ts
- apps/desktop/test/correctness.test.ts
- apps/renderer/test/task-submission.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workspace/workspace/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/README.md

已裁决技术与边界：沿现有 TS/React/TypeBox/SQLite 结构删除专用业务，不替换技术栈、不创建新共享包；仅保留通用 Harness 语义。路径产物能力由 B15 接入，本轮不提前实现替代成果系统。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 从实际导入与调用关系列出并删除分析任务模板、数据源配置、指标和图表、证据/报告生成、手工报告编辑、补丁/合并、影响分析与重跑的完整闭包；共享类型同步收窄，不能保留永远返回不支持的占位业务。
2. 将入口收敛为本地工作区中的通用对话；保留已有重命名、置顶、归档、排序、搜索、历史翻页和通用流式呈现，去掉开始对话必须选分析类型、项目数据源或报告目标的条件。
3. 移除分析专用 Skills 与自动注入提示、artifact schema 验证器、专用导出器及相关 IPC/preload/桥接方法；文件选择、普通文本/图片读取、Markdown 安全导航与资源布局继续工作，不能连同通用工具一起删掉。
4. 清理应用专有表、枚举、索引、默认设置和类型出口。旧数据直接丢弃，不编写迁移兼容代码；先辨认现有 artifacts 目录是否混放附件、会话或其他通用内容，不按目录名称猜测删除范围，不触碰用户 workspace 文件。
5. 将仍有价值的执行、隔离、重启与资源测试改为通用会话/文件断言，删除的测试必须对应实际删除业务；复用现有场景或本次临时普通对话与文件夹夹具，通过 B01 runner 或真实操作独立验收，不要求新建 B02 场景文件，不等待任何 P 轮。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 新建普通会话只需工作目录与输入；UI、工具目录和系统提示中不再出现分析任务、报告工作台或专用成果流程。
2. 基于运行时入口和公开导出检查，移除的任务类别不能再通过旧 IPC、默认 Skill 或隐藏 UI 分支触发。
3. 通过源码核对和本次实际操作确认重命名、置顶、归档、搜索、历史翻页、Markdown 导航与通用资源布局仍可用；复用现存 Markdown 目标检查，不恢复已删历史/工作台专项。
4. 纯净应用存储可正常初始化；清理旧结构后用户工作区 CSV、报告和其他原文件哈希不变，未来仍能当普通文件读取。
5. 通过实际存在的 workbench 场景或真实操作，在 Electron 中完成普通对话与文件查看；不以仅编译通过代替闭包验收。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b03"></a>

### B03 · 连续 Session、Turn、Step 与请求生命周期

DSH 固定证据：[packages/core/agent-loop/src/agent.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts)；[packages/core/session/src/types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts)；[packages/core/agent-loop/tests/request-reconstruction.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/request-reconstruction.spec.ts)；[packages/core/agent-loop/tests/loop.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/loop.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B03：连续 Session、Turn、Step 与请求生命周期。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B02 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B02 移除数据分析、报告与成果工作台业务闭包。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 conversation-execution 每次续聊创建新 Task 和 Pi sessionId，并把历史投影包装为 user 背景 JSON；pi-runtime-host 已使用真实 Pi Agent，journal 已支持追加持久化。普通 conversation root 的自然文本目前可以完成，不能误称完全不支持聊天；真正差距是连续会话身份、完整消息历史和通用轮次模型。移除分析专用完成条件，采用 DSH 同 Session 多 Turn 的事实模型。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
session-journal.test.ts 仅验证真实日志追加、原子回放和不完整尾帧恢复；workbench-electron.ts 静态包含一次普通后续输入，pi-storage-smoke.ts 静态包含问答重启续接。这些都不证明 DSH 的同 Session 连续 Turn/Step/attempt 契约已经实现。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/test/fixtures/pi.ts
- apps/renderer/test/task-submission.test.ts
- packages/shared/src/session-log.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/src/pi-storage-smoke.ts
- apps/server/test/workbench-electron.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/request-reconstruction.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/loop.spec.ts

已裁决技术：复用 Pi 1.4.0、Electron utilityProcess、TypeBox 和现有追加 journal；由 main broker 适配生命周期，不升级、fork 或复制 Pi 模型循环。

实现范围与接口：
1. 建立稳定 Session 身份和独立 Turn、Step、request attempt 标识；Pi 的 assistant/tool 循环步骤映射为 Step，不能把 Pi turn_end 直接当业务 Turn 完成。普通回答、工具后回答、错误、取消和输出上限分别记录结束原因。
2. 同 Session 续聊从已提交消息与模型可见视图重建上下文，保留真实 role、toolCall/result 配对、来源和顺序；不再新建 Pi sessionId 或把全部历史降格为一条 user 文本。资源 residency 与持久身份分离。
3. 保留 main 对请求、凭据、效果和写盘的拥有权；错误及半截流式内容只进 attempt/过程记录，持久 assistant 消息单独提交。自然回答无需报告、证据或路径登记才能结束。
4. 实现本轮正在使用的 prepareRequest、requestError 恢复和 lifecycle 订阅入口，输入包含 Session/Turn/Step/attempt、目标模型、上下文与取消信号。请求适配层在最终失败交给 Pi 之前调用恢复入口，不能指望 Pi error 分支的 finishTurn 返回值继续循环；专属恢复先处理，未处理再交通用重试，基础默认不重试。
5. 提供带 schema 和命名空间的领域事件追加、按 seq 读取、可重建投影及 lifecycle 订阅，先用于生命周期与当前 UI。区分普通观察订阅与可等待的 beforeTurn/afterTurn 扩展阶段：beforeTurn 在首个效果前完成，afterTurn 读取已结算事实；基础以实际持久化检查点使用并验证顺序。模型选择/request 准备边界同样可订阅，不提前实现业务插件。
6. 更新桌面对话与执行过程投影，以 Session/Turn/message 身份显示历史；运行状态 idle/running 与 Turn outcome 分开，保留现有可用输入和流式交互，不兼容已获准清除的旧分析数据。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 同一会话连续两次普通问答保持 Session ID，产生不同 Turn；第二次模型请求能看到第一轮原始角色消息。
2. 一次回答含两批工具调用时生成多个 Step、一个 Turn，工具反馈仍驱动实际 Pi 再请求。
3. 普通文本、正常解释工具失败均可收敛；空输出、provider error、length 不被统一伪装成成功。
4. 重开程序可读取相同 seq 的历史；流式预览被取消后不会成为最终 assistant 消息。
5. 用真实生命周期事件驱动现有 UI，并通过注入恢复处理验证先后顺序和取消传播；不以空注册接口代替可用链路。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B03 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B03；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b03-review"></a>

#### 独立检验提示词 · B03

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B03：连续 Session、Turn、Step 与请求生命周期。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B02 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B02 移除数据分析、报告与成果工作台业务闭包。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 conversation-execution 每次续聊创建新 Task 和 Pi sessionId，并把历史投影包装为 user 背景 JSON；pi-runtime-host 已使用真实 Pi Agent，journal 已支持追加持久化。普通 conversation root 的自然文本目前可以完成，不能误称完全不支持聊天；真正差距是连续会话身份、完整消息历史和通用轮次模型。移除分析专用完成条件，采用 DSH 同 Session 多 Turn 的事实模型。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
session-journal.test.ts 仅验证真实日志追加、原子回放和不完整尾帧恢复；workbench-electron.ts 静态包含一次普通后续输入，pi-storage-smoke.ts 静态包含问答重启续接。这些都不证明 DSH 的同 Session 连续 Turn/Step/attempt 契约已经实现。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/test/fixtures/pi.ts
- apps/renderer/test/task-submission.test.ts
- packages/shared/src/session-log.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/src/pi-storage-smoke.ts
- apps/server/test/workbench-electron.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/request-reconstruction.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/loop.spec.ts

已裁决技术与边界：复用 Pi 1.4.0、Electron utilityProcess、TypeBox 和现有追加 journal；由 main broker 适配生命周期，不升级、fork 或复制 Pi 模型循环。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 建立稳定 Session 身份和独立 Turn、Step、request attempt 标识；Pi 的 assistant/tool 循环步骤映射为 Step，不能把 Pi turn_end 直接当业务 Turn 完成。普通回答、工具后回答、错误、取消和输出上限分别记录结束原因。
2. 同 Session 续聊从已提交消息与模型可见视图重建上下文，保留真实 role、toolCall/result 配对、来源和顺序；不再新建 Pi sessionId 或把全部历史降格为一条 user 文本。资源 residency 与持久身份分离。
3. 保留 main 对请求、凭据、效果和写盘的拥有权；错误及半截流式内容只进 attempt/过程记录，持久 assistant 消息单独提交。自然回答无需报告、证据或路径登记才能结束。
4. 实现本轮正在使用的 prepareRequest、requestError 恢复和 lifecycle 订阅入口，输入包含 Session/Turn/Step/attempt、目标模型、上下文与取消信号。请求适配层在最终失败交给 Pi 之前调用恢复入口，不能指望 Pi error 分支的 finishTurn 返回值继续循环；专属恢复先处理，未处理再交通用重试，基础默认不重试。
5. 提供带 schema 和命名空间的领域事件追加、按 seq 读取、可重建投影及 lifecycle 订阅，先用于生命周期与当前 UI。区分普通观察订阅与可等待的 beforeTurn/afterTurn 扩展阶段：beforeTurn 在首个效果前完成，afterTurn 读取已结算事实；基础以实际持久化检查点使用并验证顺序。模型选择/request 准备边界同样可订阅，不提前实现业务插件。
6. 更新桌面对话与执行过程投影，以 Session/Turn/message 身份显示历史；运行状态 idle/running 与 Turn outcome 分开，保留现有可用输入和流式交互，不兼容已获准清除的旧分析数据。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 同一会话连续两次普通问答保持 Session ID，产生不同 Turn；第二次模型请求能看到第一轮原始角色消息。
2. 一次回答含两批工具调用时生成多个 Step、一个 Turn，工具反馈仍驱动实际 Pi 再请求。
3. 普通文本、正常解释工具失败均可收敛；空输出、provider error、length 不被统一伪装成成功。
4. 重开程序可读取相同 seq 的历史；流式预览被取消后不会成为最终 assistant 消息。
5. 用真实生命周期事件驱动现有 UI，并通过注入恢复处理验证先后顺序和取消传播；不以空注册接口代替可用链路。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b04"></a>

### B04 · 持久 Inbox、排队、插话与输入回执

DSH 固定证据：[packages/core/agent-loop/src/inbox.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts)；[packages/api/session-controller/src/commands.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts)；[packages/core/agent-loop/tests/inbox.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/inbox.spec.ts)；[packages/core/agent-loop/tests/resume.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/resume.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B04：持久 Inbox、排队、插话与输入回执。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B03 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 conversation-execution 源码仍有 queue、steer、context injection、编辑、撤回、claim/consumed 和持久 command receipt；当前保留的 Renderer 提交测试只验证原命令重试，原 C02/C04 存储专项已退役，不再作为 FIFO 或后端持久去重证据。但当前输入归属多 Task、部分附件 steer 会降级下一轮，claim 和新任务创建耦合。应沿用已有接收实现并按本轮核验，将其统一到连续 Session Inbox，不能重新做成仅 renderer 内存队列。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
renderer 的 task-submission.test.ts 验证 ACK 不确定时复用原命令且不误确认修改后的输入；contracts 的 task-control.test.ts 拒绝注入执行权限。原会话控制存储专项已删除，现有测试不证明后端 FIFO、steer/inject、claim/consume 或跨重启去重；这些现状须读 conversation-execution.ts。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/conversation-store.ts
- apps/desktop/src/task-controller.ts
- apps/renderer/test/task-submission.test.ts
- apps/desktop/src/chat-service.ts
- apps/renderer/src/conversation-queue.tsx
- apps/renderer/src/task-submission.ts
- packages/shared/src/task-control.ts
- packages/contracts/test/task-control.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/inbox.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/resume.spec.ts

已裁决技术：使用现有 TypeBox DTO、journal 事务和本机 IPC；Inbox 在 main 持有，React 只显示确认事实。

实现范围与接口：
1. 统一 send 输入为消息身份、source、content、next-turn/next-step target 与 wakeup；followup=next-turn+唤醒，steer=next-step+唤醒，inject=next-step+不唤醒。领域来源必须保留，自动消息不得伪装成人类指令。
2. 消息受理、持久插入、claim、模型请求包含和消费分别记录；持久回执只证明对应接收边界，不证明模型执行。保留稳定 requestId，按 DSH pending/history 身份处理重试，不增加跨进程 exactly-once 保证。
3. 按源顺序 claim 下一 Step 输入；只有实际构建并提交的请求才标记其被使用。普通未认领队列支持编辑、撤回、转 steer；已 claim 的输入拒绝原地修改，不通过删除历史伪造从未提交。
4. 附件沿用已有 staged 输入：可用引用与有序 content 在 Host 校验后入 Inbox；不支持的模型媒体能力明确拒绝并保留草稿。将附件限制产生的降级行为改为固定 DSH 输入契约，不静默丢内容。
5. 提供后台来源投递和队列变更接口供后续 Goal/Schedule/Job 使用，但本轮仅以普通输入及真实 context injection 跑通；接收后才能清空草稿和显示已发送状态，断线后重新取 snapshot 再跟随事件。
6. 恢复后的 pending/claimed 情况按日志显示，不自动唤醒；同 requestId 的去重读取不等于一次新的唤醒操作，失败输入仍可供用户检查和显式重发。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 运行中分别投递 queue、steer、inject，检查它们进入下一 Turn/Step 的位置；idle 时 inject 不产生模型请求。
2. 丢失接收回执后重试同一输入，检查只保留一份已受理消息；复用身份但改变正文不能偷偷覆盖原消息。
3. 编辑、撤回与 claim 竞争时只有符合当前队列事实的一方成功，已执行消息不被重写。
4. 图片/文件与文字保持提交顺序；拒绝、模型能力不支持或持久化失败时草稿仍可操作。
5. 重启后读取保留队列但请求计数不增加；覆盖 C02/C04 原有接收、FIFO 和确认丢失场景的新版 storage smoke。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B04 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B04；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b04-review"></a>

#### 独立检验提示词 · B04

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B04：持久 Inbox、排队、插话与输入回执。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B03 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 conversation-execution 源码仍有 queue、steer、context injection、编辑、撤回、claim/consumed 和持久 command receipt；当前保留的 Renderer 提交测试只验证原命令重试，原 C02/C04 存储专项已退役，不再作为 FIFO 或后端持久去重证据。但当前输入归属多 Task、部分附件 steer 会降级下一轮，claim 和新任务创建耦合。应沿用已有接收实现并按本轮核验，将其统一到连续 Session Inbox，不能重新做成仅 renderer 内存队列。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
renderer 的 task-submission.test.ts 验证 ACK 不确定时复用原命令且不误确认修改后的输入；contracts 的 task-control.test.ts 拒绝注入执行权限。原会话控制存储专项已删除，现有测试不证明后端 FIFO、steer/inject、claim/consume 或跨重启去重；这些现状须读 conversation-execution.ts。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/conversation-store.ts
- apps/desktop/src/task-controller.ts
- apps/renderer/test/task-submission.test.ts
- apps/desktop/src/chat-service.ts
- apps/renderer/src/conversation-queue.tsx
- apps/renderer/src/task-submission.ts
- packages/shared/src/task-control.ts
- packages/contracts/test/task-control.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/inbox.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/resume.spec.ts

已裁决技术与边界：使用现有 TypeBox DTO、journal 事务和本机 IPC；Inbox 在 main 持有，React 只显示确认事实。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 统一 send 输入为消息身份、source、content、next-turn/next-step target 与 wakeup；followup=next-turn+唤醒，steer=next-step+唤醒，inject=next-step+不唤醒。领域来源必须保留，自动消息不得伪装成人类指令。
2. 消息受理、持久插入、claim、模型请求包含和消费分别记录；持久回执只证明对应接收边界，不证明模型执行。保留稳定 requestId，按 DSH pending/history 身份处理重试，不增加跨进程 exactly-once 保证。
3. 按源顺序 claim 下一 Step 输入；只有实际构建并提交的请求才标记其被使用。普通未认领队列支持编辑、撤回、转 steer；已 claim 的输入拒绝原地修改，不通过删除历史伪造从未提交。
4. 附件沿用已有 staged 输入：可用引用与有序 content 在 Host 校验后入 Inbox；不支持的模型媒体能力明确拒绝并保留草稿。将附件限制产生的降级行为改为固定 DSH 输入契约，不静默丢内容。
5. 提供后台来源投递和队列变更接口供后续 Goal/Schedule/Job 使用，但本轮仅以普通输入及真实 context injection 跑通；接收后才能清空草稿和显示已发送状态，断线后重新取 snapshot 再跟随事件。
6. 恢复后的 pending/claimed 情况按日志显示，不自动唤醒；同 requestId 的去重读取不等于一次新的唤醒操作，失败输入仍可供用户检查和显式重发。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 运行中分别投递 queue、steer、inject，检查它们进入下一 Turn/Step 的位置；idle 时 inject 不产生模型请求。
2. 丢失接收回执后重试同一输入，检查只保留一份已受理消息；复用身份但改变正文不能偷偷覆盖原消息。
3. 编辑、撤回与 claim 竞争时只有符合当前队列事实的一方成功，已执行消息不被重写。
4. 图片/文件与文字保持提交顺序；拒绝、模型能力不支持或持久化失败时草稿仍可操作。
5. 重启后读取保留队列但请求计数不增加；覆盖 C02/C04 原有接收、FIFO 和确认丢失场景的新版 storage smoke。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b05"></a>

### B05 · DSH Stop 与取消收敛后的再次唤醒

DSH 固定证据：[packages/core/agent-loop/src/agent.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts)；[packages/api/session-controller/src/commands.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts)；[packages/core/agent-loop/tests/cancel.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/cancel.spec.ts)；[packages/core/agent-loop/tests/shutdown-drain.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/shutdown-drain.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B05：DSH Stop 与取消收敛后的再次唤醒。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B04 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
task-transition 的 stop 当前递归取消所有 child，task-controller 还把 conversation held=true，cancelled task 不能继续提交；scheduler 的 root signal 也中断全部子 actor。用户已决定普通 Stop 完全采用 DSH，不另加“全部停止”。本轮必须解除当前 Turn 取消与 Agent/资源销毁的耦合，而不是只改按钮文案。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
delegation.test.ts 仍有真实 Pi 子流取消用例，但它取消的是调度器信号，不能证明用户点击父 Stop 后子 Agent 应继续的目标语义。普通 Stop 的级联行为以 task-transition.ts 为准；流订阅和 owner teardown 不再有单独测试，不按旧文件名回补。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/task-transition.ts
- apps/desktop/src/task-controller.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/actor-activations.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/delegation.test.ts
- apps/desktop/src/task-stream.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/cancel.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/shutdown-drain.spec.ts

已裁决技术：使用 AbortController 与现有 Pi/main RPC，分离 Turn cancellation 和 owner teardown；不增加全停产品控制。

实现范围与接口：
1. Stop 仅取消目标 Session 当前 Turn；保留普通尚未 claim 输入，不建立 held 持续暂停、不删除 Session、不取消已受理子代理及后台资源。前台操作仍跟随当前调用信号。
2. 把当前模型/工具信号、Agent 生命周期信号、拥有资源的 dispose 明确区分；本轮即修改现有 scheduler/actor 的父信号绑定，让已存在的 child 真实独立继续，不能留到 B13。用户 Stop 走前者，退出/teardown 走生命周期清理；accepted 不是副作用已停止屏障。
3. 保留旧 Turn 的 aborted 事实；在 abort 到 idle 窗口到达的新 waking 输入转 next-turn，并锁存 wakeRequested，收敛后开启新 Turn。Stop 前旧队列单独存在不自动启动。
4. idle 或旧 Turn 已经结束时 Stop 可以被接受，但不补造 aborted Turn；并发的新 Turn 若已启动，界面可以同时显示旧轮已取消和当前 running，不能覆盖新状态。
5. 在基础生命周期上提供来源明确的投递行为，使后续 child 回报和 Job 通知各按自身策略选择 steer/followup/inject；本轮用真实 Inbox 投递验证，不实现未到轮次的领域服务。
6. UI 显示停止当前执行、正在收敛与当前活动状态，以日志和运行事实更新；移除把 cancel child 等同递归 owner dispose 的通用辅助调用，必要 teardown 仍须清理资源。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 阻塞真实 Pi 模型流后 Stop，观察请求取消和旧 Turn aborted；确认响应到达顺序不影响最终事实。
2. Stop 前有排队输入，收敛后输入仍在且请求计数不增；随后新 followup 能启动处理。
3. 复用 delegation.test.ts 中真实 Pi 阻塞流的最小组织或本次临时复现，区分用户父 Stop 与调度器/Host 销毁：父 Stop 后 child 不被中断，仍可完成并回报；B13 前即验证新的信号拥有关系可用，不把现存取消用例误说成已覆盖该语义。
4. 在 abort-to-idle 窗口送入 waking 输入，恰有新 Turn 被唤醒；inject 单独到达不产生该保证。
5. idle Stop 不制造虚假 aborted；新 Turn 已启动后旧回调不能把它改回 cancelled。
6. 实际工具已完成但结果正在提交时取消，不丢失已知结果或自动重放；通过本次实际 owner teardown 验证资源最终释放，不假设存在或恢复已删的专项测试。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B05 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B05；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b05-review"></a>

#### 独立检验提示词 · B05

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B05：DSH Stop 与取消收敛后的再次唤醒。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B04 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
task-transition 的 stop 当前递归取消所有 child，task-controller 还把 conversation held=true，cancelled task 不能继续提交；scheduler 的 root signal 也中断全部子 actor。用户已决定普通 Stop 完全采用 DSH，不另加“全部停止”。本轮必须解除当前 Turn 取消与 Agent/资源销毁的耦合，而不是只改按钮文案。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
delegation.test.ts 仍有真实 Pi 子流取消用例，但它取消的是调度器信号，不能证明用户点击父 Stop 后子 Agent 应继续的目标语义。普通 Stop 的级联行为以 task-transition.ts 为准；流订阅和 owner teardown 不再有单独测试，不按旧文件名回补。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/task-transition.ts
- apps/desktop/src/task-controller.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/actor-activations.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/delegation.test.ts
- apps/desktop/src/task-stream.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/cancel.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/shutdown-drain.spec.ts

已裁决技术与边界：使用 AbortController 与现有 Pi/main RPC，分离 Turn cancellation 和 owner teardown；不增加全停产品控制。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. Stop 仅取消目标 Session 当前 Turn；保留普通尚未 claim 输入，不建立 held 持续暂停、不删除 Session、不取消已受理子代理及后台资源。前台操作仍跟随当前调用信号。
2. 把当前模型/工具信号、Agent 生命周期信号、拥有资源的 dispose 明确区分；本轮即修改现有 scheduler/actor 的父信号绑定，让已存在的 child 真实独立继续，不能留到 B13。用户 Stop 走前者，退出/teardown 走生命周期清理；accepted 不是副作用已停止屏障。
3. 保留旧 Turn 的 aborted 事实；在 abort 到 idle 窗口到达的新 waking 输入转 next-turn，并锁存 wakeRequested，收敛后开启新 Turn。Stop 前旧队列单独存在不自动启动。
4. idle 或旧 Turn 已经结束时 Stop 可以被接受，但不补造 aborted Turn；并发的新 Turn 若已启动，界面可以同时显示旧轮已取消和当前 running，不能覆盖新状态。
5. 在基础生命周期上提供来源明确的投递行为，使后续 child 回报和 Job 通知各按自身策略选择 steer/followup/inject；本轮用真实 Inbox 投递验证，不实现未到轮次的领域服务。
6. UI 显示停止当前执行、正在收敛与当前活动状态，以日志和运行事实更新；移除把 cancel child 等同递归 owner dispose 的通用辅助调用，必要 teardown 仍须清理资源。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 阻塞真实 Pi 模型流后 Stop，观察请求取消和旧 Turn aborted；确认响应到达顺序不影响最终事实。
2. Stop 前有排队输入，收敛后输入仍在且请求计数不增；随后新 followup 能启动处理。
3. 复用 delegation.test.ts 中真实 Pi 阻塞流的最小组织或本次临时复现，区分用户父 Stop 与调度器/Host 销毁：父 Stop 后 child 不被中断，仍可完成并回报；B13 前即验证新的信号拥有关系可用，不把现存取消用例误说成已覆盖该语义。
4. 在 abort-to-idle 窗口送入 waking 输入，恰有新 Turn 被唤醒；inject 单独到达不产生该保证。
5. idle Stop 不制造虚假 aborted；新 Turn 已启动后旧回调不能把它改回 cancelled。
6. 实际工具已完成但结果正在提交时取消，不丢失已知结果或自动重放；通过本次实际 owner teardown 验证资源最终释放，不假设存在或恢复已删的专项测试。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b06"></a>

### B06 · 崩溃尾部修复与未知工具结果

DSH 固定证据：[packages/core/session/src/repair.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/repair.ts)；[packages/core/agent-loop/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/index.ts)；[packages/core/session/tests/repair.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/tests/repair.spec.ts)；[packages/core/agent-loop/tests/resume.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/resume.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B06：崩溃尾部修复与未知工具结果。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B05 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
journal 源码仍实现回放、不完整尾帧恢复和完整损坏帧拒绝，内核租约及 parent publication 实现仍在；当前 journal 单测只验证追加、回放和不完整尾帧，不能沿用已删专项声称完整覆盖。pi-broker.prepare 仍会自动重跑 recoverablePiTools 白名单，包含 delegate_batch；现存 correctness 测试仅验证非白名单提问的未知效果。按 DSH 保守修复调整恢复语义，复用现有存储，不另造数据库和兼容层。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
correctness.test.ts 只覆盖 request_user_input 的 intent ACK 丢失后进入 requires_review；session-journal.test.ts 只覆盖追加、回放与不完整尾帧。pi-storage-smoke.ts 仍静态包含两进程问答续接和一次 intent 写盘失败恢复，本次未运行；完整损坏帧、内核租约、孤儿 child 发布和细分 ACK 矩阵不再有专项测试。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-recovery.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/src/session-task-store.ts
- apps/desktop/src/task-checkpoints.ts
- apps/desktop/test/correctness.test.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/src/session-native.ts
- apps/desktop/src/pi-storage-smoke.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/repair.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/tests/repair.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/resume.spec.ts

已裁决技术：复用本机追加 Zstd JSONL、fsync 和进程租约；合成恢复事件使用 TypeBox 契约，不恢复旧 Promise 或进程现场。

实现范围与接口：
1. 按最后持久前缀扫描未闭合 Turn/Step 和 assistant tool requests；无工具开始记录补 TOOL_NOT_STARTED，已有 tool/call 无 result 补 TOOL_OUTCOME_UNKNOWN，随后关闭旧 Step/Turn 为 interrupted。
2. 删除恢复时自动 execute 的工具白名单，包含纯读、计算、委派；恢复阶段只读日志和补写确定事实。后续新的模型执行可根据工具语义选择重试，可能有副作用时先核验状态或取得用户决定。
3. 保存完整 tool call/result 身份与源顺序，已有结果不重复合成；修复是可重复检查的追加操作，不改写原始字节。Fork 截点修复沿用同一分类，但提示父分支可能在截点后执行，不能宣称必定未发生。
4. 保留 pending Inbox 静置；claim 不自动回队列，去重确认不触发唤醒。恢复页展示旧轮被中断、未开始和结果未知的区别，用户新输入开启新轮而非复活旧请求。
5. 继续复用现有完整帧校验、尾帧恢复、单 writer 租约与 child publication；真实磁盘损坏保持可诊断，不用吞错或清空日志伪装恢复成功。无需读取旧分析格式。
6. 以当前 correctness.test.ts 的未知效果用例和 pi-storage-smoke.ts 的单次写盘失败为现存参考，核验本轮关闭白名单重放的实际行为；原纯读重放专项已删，不要求找回再改写。仅在本轮关键恢复缺口处选最小 intent/result 复现，检查修复不增加请求或外部效果，不扩建 ACK 故障矩阵。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 模型工具调用已存、tool/call 尚未存时崩溃，恢复为 TOOL_NOT_STARTED，工具执行次数保持零。
2. tool/call 已存、外部效果已发生、result 未存时崩溃，恢复为未知，不能再次产生效果。
3. result 已存但 ACK 丢失时恢复复用结果；连续两次打开日志不会重复补结果或结算。
4. 恢复旧 Turn 后 Inbox 仍静置；新输入可以继续会话并看到明确的未知结果提示。
5. 保留并运行现存 journal 追加/回放/不完整尾帧回归；审查本轮未破坏完整帧校验、跨进程租约与 child 发布实现。只有实际触及相关关键契约时才做最小定向复现，不恢复已删存储故障矩阵，不声称缺失的测试仍通过。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B06 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B06；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b06-review"></a>

#### 独立检验提示词 · B06

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B06：崩溃尾部修复与未知工具结果。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B05 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
journal 源码仍实现回放、不完整尾帧恢复和完整损坏帧拒绝，内核租约及 parent publication 实现仍在；当前 journal 单测只验证追加、回放和不完整尾帧，不能沿用已删专项声称完整覆盖。pi-broker.prepare 仍会自动重跑 recoverablePiTools 白名单，包含 delegate_batch；现存 correctness 测试仅验证非白名单提问的未知效果。按 DSH 保守修复调整恢复语义，复用现有存储，不另造数据库和兼容层。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
correctness.test.ts 只覆盖 request_user_input 的 intent ACK 丢失后进入 requires_review；session-journal.test.ts 只覆盖追加、回放与不完整尾帧。pi-storage-smoke.ts 仍静态包含两进程问答续接和一次 intent 写盘失败恢复，本次未运行；完整损坏帧、内核租约、孤儿 child 发布和细分 ACK 矩阵不再有专项测试。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-recovery.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/src/session-task-store.ts
- apps/desktop/src/task-checkpoints.ts
- apps/desktop/test/correctness.test.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/src/session-native.ts
- apps/desktop/src/pi-storage-smoke.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/repair.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/tests/repair.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/resume.spec.ts

已裁决技术与边界：复用本机追加 Zstd JSONL、fsync 和进程租约；合成恢复事件使用 TypeBox 契约，不恢复旧 Promise 或进程现场。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 按最后持久前缀扫描未闭合 Turn/Step 和 assistant tool requests；无工具开始记录补 TOOL_NOT_STARTED，已有 tool/call 无 result 补 TOOL_OUTCOME_UNKNOWN，随后关闭旧 Step/Turn 为 interrupted。
2. 删除恢复时自动 execute 的工具白名单，包含纯读、计算、委派；恢复阶段只读日志和补写确定事实。后续新的模型执行可根据工具语义选择重试，可能有副作用时先核验状态或取得用户决定。
3. 保存完整 tool call/result 身份与源顺序，已有结果不重复合成；修复是可重复检查的追加操作，不改写原始字节。Fork 截点修复沿用同一分类，但提示父分支可能在截点后执行，不能宣称必定未发生。
4. 保留 pending Inbox 静置；claim 不自动回队列，去重确认不触发唤醒。恢复页展示旧轮被中断、未开始和结果未知的区别，用户新输入开启新轮而非复活旧请求。
5. 继续复用现有完整帧校验、尾帧恢复、单 writer 租约与 child publication；真实磁盘损坏保持可诊断，不用吞错或清空日志伪装恢复成功。无需读取旧分析格式。
6. 以当前 correctness.test.ts 的未知效果用例和 pi-storage-smoke.ts 的单次写盘失败为现存参考，核验本轮关闭白名单重放的实际行为；原纯读重放专项已删，不要求找回再改写。仅在本轮关键恢复缺口处选最小 intent/result 复现，检查修复不增加请求或外部效果，不扩建 ACK 故障矩阵。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 模型工具调用已存、tool/call 尚未存时崩溃，恢复为 TOOL_NOT_STARTED，工具执行次数保持零。
2. tool/call 已存、外部效果已发生、result 未存时崩溃，恢复为未知，不能再次产生效果。
3. result 已存但 ACK 丢失时恢复复用结果；连续两次打开日志不会重复补结果或结算。
4. 恢复旧 Turn 后 Inbox 仍静置；新输入可以继续会话并看到明确的未知结果提示。
5. 保留并运行现存 journal 追加/回放/不完整尾帧回归；审查本轮未破坏完整帧校验、跨进程租约与 child 发布实现。只有实际触及相关关键契约时才做最小定向复现，不恢复已删存储故障矩阵，不声称缺失的测试仍通过。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b07"></a>

### B07 · 通用工具注册、结构化结果和有界执行管线

DSH 固定证据：[packages/core/tools/src/contracts.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/contracts.ts)；[packages/core/tools/src/batch.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts)；[packages/core/tools/src/pipeline.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/pipeline.ts)；[packages/core/tools/tests/execution-mode.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/tests/execution-mode.spec.ts)；[packages/core/tools/tests/schema.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/tests/schema.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B07：通用工具注册、结构化结果和有界执行管线。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B06 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
目前 piToolSchemas 是封闭分析/fixture 工具集合，Runtime 把结果统一压成 text，所有工具 sequential。Pi 1.4.0 并行模式是先全部预检再 Promise.all，任一 sequential 工具会使整批串行；不能直接切参数获得 DSH 有界并行/独占屏障。本轮同时建立后续功能实际需要的注册和呈现入口，避免各功能继续修改 broker 巨型分支。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 只验证工具能力不能越权升级及执行前重新检查撤权，ipc-registration.test.ts 验证 IPC 信任边界。fixtures/pi.ts 使用真实 Pi/Runtime/broker，但任务和 blob 存储为内存夹具，不能充当持久化证据；没有有界滚动并行、独占屏障或通用注册的现成测试。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/trusted-skills.ts
- packages/shared/src/pi.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/contracts.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/pipeline.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/tests/execution-mode.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/tests/schema.spec.ts

已裁决技术：TypeBox 工具契约加 main-owned registry/scheduler；Pi 仅并发请求代理，不更换 Pi，不引入 Cordis、Zod 或新的运行时框架。

实现范围与接口：
1. 工具定义包含名称、描述、输入/输出 schema、执行器、结果呈现和 concurrency-safe 声明；未知工具拒绝。工具集合在 Step 准入时确定，新增能力下个模型请求生效；Native 与后续 nested 调用走相同授权、记账和结果提交入口。
2. 将 canonical JSON value、模型 content、可回放 UI meta 和结构化 error 分开；支持文本、图像及 Host 管理的文件/媒体引用。区分调用私有 opaque handle 与可复用完整 ImageAttachmentRef：前者检查所属调用作用域，后者按 Host 可访问性与摘要/长度/格式/尺寸校验，不扫描是否曾在当前 Session 出现。模型不能靠自填路径伪造能力。
3. main 根据完整 assistant call 顺序建立执行批，exclusive 调用形成屏障，可并发调用进入有界 rolling pool；默认 exclusive。policy/start/result 按源顺序记录，body 可重叠。提供可等待的 beforeExecute/afterExecute 扩展阶段：beforeExecute 在参数/权限/审批通过后、实际 body 前，afterExecute 在实际结果产生后；B11 观察版本策略真实使用该链，供变化记录器捕获原内容。取消后不再补位并等待已开始工作收敛。
4. Pi 代理统一允许并发 RPC，由 main 控制实际调度；beforeToolCall 不等待后续审批，实际开始前再执行权限/审批管线。持久 result ACK 丢失只重读记录；取消错误与真实执行错误分开。
5. 将 read_skill 与通用内置工具迁入同一 registry，复用 trusted-skills 文件读取/hash 校验，删除分析专用技能。固定项目 plugin manifest v1：id/version/platforms、hostEntry、可选 clientEntry 及 tools/skills/settings/resources 声明；Host 和客户端模块各导出 activate(ctx) 并返回 dispose。先用一个内置通用模块验证注册/读取/释放；外部目录发现与安装属于后续功能。
6. 设置、资源和工具结果使用有限注册槽，先接入内置 Skill/结果卡与一个预编译客户端模块。客户端入口只能由 Host 解析已登记本地资源，UI context 提供命名空间注册与受控 bridge，不暴露 Node；禁止把模型字符串或远程 URL 直接当脚本。后续经批准的插件可用同一 clientEntry/activate/dispose 契约扩展界面，不另建前端框架或运行时 TS 编译器。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 注册真实只读工具，通过 Pi 发现、声明、执行和显示结构化结果；未注册名称及输出 schema 违例形成明确工具错误。
2. 两个可并发调用重叠，中间独占调用先等前组清空再独立执行，后组不得越过屏障；并发数不超配置。
3. 完成顺序逆序时持久结果仍为模型调用顺序；中途取消不启动剩余调用，已执行结果不丢失。
4. 私有 handle 伪造或错配作用域被拒绝；有效完整图片引用在 Host 授权下可跨会话读取，错误摘要/长度/格式/尺寸拒绝，不把全部跨 Session 读取一刀切拦截。
5. 内置 Host/客户端模块注册工具、设置和自定义资源视图后实际可用，卸载释放注册；未登记或越界客户端资源拒绝加载。在途调用按原生命周期收敛。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B07 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B07；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b07-review"></a>

#### 独立检验提示词 · B07

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B07：通用工具注册、结构化结果和有界执行管线。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B06 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
目前 piToolSchemas 是封闭分析/fixture 工具集合，Runtime 把结果统一压成 text，所有工具 sequential。Pi 1.4.0 并行模式是先全部预检再 Promise.all，任一 sequential 工具会使整批串行；不能直接切参数获得 DSH 有界并行/独占屏障。本轮同时建立后续功能实际需要的注册和呈现入口，避免各功能继续修改 broker 巨型分支。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 只验证工具能力不能越权升级及执行前重新检查撤权，ipc-registration.test.ts 验证 IPC 信任边界。fixtures/pi.ts 使用真实 Pi/Runtime/broker，但任务和 blob 存储为内存夹具，不能充当持久化证据；没有有界滚动并行、独占屏障或通用注册的现成测试。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/trusted-skills.ts
- packages/shared/src/pi.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/contracts.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/pipeline.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/tests/execution-mode.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/tests/schema.spec.ts

已裁决技术与边界：TypeBox 工具契约加 main-owned registry/scheduler；Pi 仅并发请求代理，不更换 Pi，不引入 Cordis、Zod 或新的运行时框架。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 工具定义包含名称、描述、输入/输出 schema、执行器、结果呈现和 concurrency-safe 声明；未知工具拒绝。工具集合在 Step 准入时确定，新增能力下个模型请求生效；Native 与后续 nested 调用走相同授权、记账和结果提交入口。
2. 将 canonical JSON value、模型 content、可回放 UI meta 和结构化 error 分开；支持文本、图像及 Host 管理的文件/媒体引用。区分调用私有 opaque handle 与可复用完整 ImageAttachmentRef：前者检查所属调用作用域，后者按 Host 可访问性与摘要/长度/格式/尺寸校验，不扫描是否曾在当前 Session 出现。模型不能靠自填路径伪造能力。
3. main 根据完整 assistant call 顺序建立执行批，exclusive 调用形成屏障，可并发调用进入有界 rolling pool；默认 exclusive。policy/start/result 按源顺序记录，body 可重叠。提供可等待的 beforeExecute/afterExecute 扩展阶段：beforeExecute 在参数/权限/审批通过后、实际 body 前，afterExecute 在实际结果产生后；B11 观察版本策略真实使用该链，供变化记录器捕获原内容。取消后不再补位并等待已开始工作收敛。
4. Pi 代理统一允许并发 RPC，由 main 控制实际调度；beforeToolCall 不等待后续审批，实际开始前再执行权限/审批管线。持久 result ACK 丢失只重读记录；取消错误与真实执行错误分开。
5. 将 read_skill 与通用内置工具迁入同一 registry，复用 trusted-skills 文件读取/hash 校验，删除分析专用技能。固定项目 plugin manifest v1：id/version/platforms、hostEntry、可选 clientEntry 及 tools/skills/settings/resources 声明；Host 和客户端模块各导出 activate(ctx) 并返回 dispose。先用一个内置通用模块验证注册/读取/释放；外部目录发现与安装属于后续功能。
6. 设置、资源和工具结果使用有限注册槽，先接入内置 Skill/结果卡与一个预编译客户端模块。客户端入口只能由 Host 解析已登记本地资源，UI context 提供命名空间注册与受控 bridge，不暴露 Node；禁止把模型字符串或远程 URL 直接当脚本。后续经批准的插件可用同一 clientEntry/activate/dispose 契约扩展界面，不另建前端框架或运行时 TS 编译器。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 注册真实只读工具，通过 Pi 发现、声明、执行和显示结构化结果；未注册名称及输出 schema 违例形成明确工具错误。
2. 两个可并发调用重叠，中间独占调用先等前组清空再独立执行，后组不得越过屏障；并发数不超配置。
3. 完成顺序逆序时持久结果仍为模型调用顺序；中途取消不启动剩余调用，已执行结果不丢失。
4. 私有 handle 伪造或错配作用域被拒绝；有效完整图片引用在 Host 授权下可跨会话读取，错误摘要/长度/格式/尺寸拒绝，不把全部跨 Session 读取一刀切拦截。
5. 内置 Host/客户端模块注册工具、设置和自定义资源视图后实际可用，卸载释放注册；未登记或越界客户端资源拒绝加载。在途调用按原生命周期收敛。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b08"></a>

### B08 · 结构化问答、超时等待与可复用评审交互

DSH 固定证据：[packages/interaction/tool-ask-user/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/index.ts)；[packages/interaction/tool-ask-user/src/timed.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/timed.ts)；[packages/interaction/user-questions/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/src/index.ts)；[packages/interaction/user-questions/tests/timed-wait.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/tests/timed-wait.spec.ts)；[packages/interaction/tool-ask-user/tests/tool-ask-user.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/tests/tool-ask-user.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B08：结构化问答、超时等待与可复用评审交互。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B07 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 request_user_input 仅保存一个问题文本并结束 run，submit_form 绑定 question_id/version 后在新 run 恢复；pi-runtime-host 源码仍在停止后阻断后续工具并补齐未执行结果，但 mixed batch 专项已删除。DSH 支持结构化多题、选择与自定义答案、legacy/timed 两种等待和迟到回复。需建设真实交互服务供未来 Plan 评审直接使用，不把问答当操作授权。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
workbench-electron.ts 静态包含单题回答与后续输入，pi-storage-smoke.ts 静态包含等待问题后的重启续接，本次均未运行。correctness.test.ts 只验证提问 intent ACK 丢失时未知结果处理；mixed batch 的专项测试已删除，当前阻止后续工具的依据是 pi-runtime-host.ts。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/task-controller.ts
- apps/desktop/src/task-transition.ts
- apps/renderer/src/task-forms.tsx
- packages/shared/src/task-control.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/correctness.test.ts
- apps/desktop/src/pi-storage-smoke.ts
- apps/server/test/workbench-electron.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/timed.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/tests/timed-wait.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/tests/tool-ask-user.spec.ts

已裁决技术：现有 React/shadcn 表单、TypeBox DTO、main 问答状态和 Inbox；不增加聊天问卷服务或第三方状态机。

实现范围与接口：
1. 按固定 DSH 问题/答案契约实现 ask_user_question，支持多题、选项、自定义回答和跳过；保存 questionId、所属 Session、发起调用和明确状态。界面显示已选项不等于用户已提交。
2. 默认使用 legacy 等待，答案作为原工具结果继续当前执行；显式 timed 模式按配置等待，超时返回 pending，让模型处理独立工作，后来的答卷作为 user-question-reply 通过 steer 回到同 Session。
3. 区分 pending、已提交但选项和 custom 都为空的 skip、取消及不可用；超时不选默认答案，跳过不反复追问，也不获得权限。Stop/销毁取消等待，不留下悬挂 Promise。
4. 只允许 runtime root 使用最终用户问答；受其他 Agent 持有的 child 返回需交父处理的明确错误。历史 lineage 不是永久禁止条件，独立恢复为 root 后可正常提问。
5. 提供带语义标签、待评审正文和用户决策的可复用 review 入口，用真实问答展示/提交链路验收；未来 Plan 可以展示原文并取得 approve/keep-planning，不需要另一个问答功能轮。
6. 答案与问题身份校验在 Host 完成，防止过期问题、跨 Session 和重复提交改变已确定决定；历史投影能解释实际回答、跳过和超时，重启不声称旧等待现场仍存在。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 实际模型提问后选择、自定义和多题提交均回到正确调用；错误 Session/过期 questionId 不改变问题。
2. legacy 等待未回答时不发送后续模型请求；回答后只产生一次合法工具结果。
3. timed 超时返回 pending，独立工作可继续；迟到答案随后以来源明确的消息进入下一安全 Step。
4. 跳过不等于默认选择或授权；Stop/关闭取消等待且 UI 状态可解释。
5. 使用 review 入口展示一份固定正文并回收 approve/keep-planning；验证 child 不能直接询问用户，而独立 runtime root 可以。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B08 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B08；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b08-review"></a>

#### 独立检验提示词 · B08

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B08：结构化问答、超时等待与可复用评审交互。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B07 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 request_user_input 仅保存一个问题文本并结束 run，submit_form 绑定 question_id/version 后在新 run 恢复；pi-runtime-host 源码仍在停止后阻断后续工具并补齐未执行结果，但 mixed batch 专项已删除。DSH 支持结构化多题、选择与自定义答案、legacy/timed 两种等待和迟到回复。需建设真实交互服务供未来 Plan 评审直接使用，不把问答当操作授权。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
workbench-electron.ts 静态包含单题回答与后续输入，pi-storage-smoke.ts 静态包含等待问题后的重启续接，本次均未运行。correctness.test.ts 只验证提问 intent ACK 丢失时未知结果处理；mixed batch 的专项测试已删除，当前阻止后续工具的依据是 pi-runtime-host.ts。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/task-controller.ts
- apps/desktop/src/task-transition.ts
- apps/renderer/src/task-forms.tsx
- packages/shared/src/task-control.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/correctness.test.ts
- apps/desktop/src/pi-storage-smoke.ts
- apps/server/test/workbench-electron.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/timed.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/tests/timed-wait.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/tests/tool-ask-user.spec.ts

已裁决技术与边界：现有 React/shadcn 表单、TypeBox DTO、main 问答状态和 Inbox；不增加聊天问卷服务或第三方状态机。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 按固定 DSH 问题/答案契约实现 ask_user_question，支持多题、选项、自定义回答和跳过；保存 questionId、所属 Session、发起调用和明确状态。界面显示已选项不等于用户已提交。
2. 默认使用 legacy 等待，答案作为原工具结果继续当前执行；显式 timed 模式按配置等待，超时返回 pending，让模型处理独立工作，后来的答卷作为 user-question-reply 通过 steer 回到同 Session。
3. 区分 pending、已提交但选项和 custom 都为空的 skip、取消及不可用；超时不选默认答案，跳过不反复追问，也不获得权限。Stop/销毁取消等待，不留下悬挂 Promise。
4. 只允许 runtime root 使用最终用户问答；受其他 Agent 持有的 child 返回需交父处理的明确错误。历史 lineage 不是永久禁止条件，独立恢复为 root 后可正常提问。
5. 提供带语义标签、待评审正文和用户决策的可复用 review 入口，用真实问答展示/提交链路验收；未来 Plan 可以展示原文并取得 approve/keep-planning，不需要另一个问答功能轮。
6. 答案与问题身份校验在 Host 完成，防止过期问题、跨 Session 和重复提交改变已确定决定；历史投影能解释实际回答、跳过和超时，重启不声称旧等待现场仍存在。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 实际模型提问后选择、自定义和多题提交均回到正确调用；错误 Session/过期 questionId 不改变问题。
2. legacy 等待未回答时不发送后续模型请求；回答后只产生一次合法工具结果。
3. timed 超时返回 pending，独立工作可继续；迟到答案随后以来源明确的消息进入下一安全 Step。
4. 跳过不等于默认选择或授权；Stop/关闭取消等待且 UI 状态可解释。
5. 使用 review 入口展示一份固定正文并回收 approve/keep-planning；验证 child 不能直接询问用户，而独立 runtime root 可以。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b09"></a>

### B09 · 调用绑定的操作权限审批

DSH 固定证据：[packages/interaction/user-approval/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/index.ts)；[packages/interaction/user-approval/src/types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/types.ts)；[packages/sandbox/sandbox/src/escalation.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox/src/escalation.ts)；[packages/interaction/user-approval/tests/approval.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/tests/approval.spec.ts)；[packages/interaction/user-approval/tests/projection.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/tests/projection.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B09：调用绑定的操作权限审批。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B08 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有权限主要是项目 fileAccess/modelSend/browserAccess 布尔开关，加特定下载与成果发布确认；capabilities pin 失配直接暂停。它们不是通用操作审批。用户采用 DSH 权限语义，本轮建立审批服务与实际工具执行门禁，问答回答和计划批准不能替代它，OS 隔离本身由后续 B12 实现。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 的撤权检查与 ipc-registration.test.ts 的来源/字段校验是现存相关回归；它们并未覆盖逐次审批票据、同调用绑定或审批界面。只对本轮新增授权边界的真实关键缺口考虑最少回归，不能把整个审批状态组合都做成新套件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/policy.ts
- apps/desktop/src/auth-policy.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/browser-desktop.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox/src/escalation.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/tests/approval.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/tests/projection.spec.ts

已裁决技术：在 B07 main 工具执行管线内增加 TypeBox 审批事实与 React 审批卡，沿用本地 Profile 存储；不增加云审批方。

实现范围与接口：
1. 定义操作审批请求与 allowed-once/rejected/cancelled/unavailable 四种结果，绑定 Session、调用身份、不可变参数、所需权限和原因；记录 asked/decided。工具开始前等待结果，不由模型自行填写批准字段。
2. 一次性允许只用于该调用，不改变长期权限模式、不复制给 child；后续明确的 Session policy 变更单独持久记录。拒绝、取消、通道不可用都不得执行，并返回可区分的工具反馈。
3. 按 DSH 本地 Profile 的权限 preset/审批策略装配设置，调用方只能请求不能扩大自身能力。最终执行前重新检查 policy 和当前调用信号；审批期间撤销权限或 Stop 后迟到允许不能恢复已取消调用。
4. 提供真实桌面审批卡，展示具体操作、目标资源、请求范围和原因，不把不透明一串 JSON 当主要操作信息；历史能查看决定和调用归属。与 B08 问答使用不同数据类型和按钮语义。
5. 在 B07 的真实执行入口装配审批门禁；以现有集成入口或本次临时夹具注册的受保护本机操作实际创建临时文件，证明允许一次会执行、拒绝零副作用，并通过已有桌面场景或真实操作驱动同一审批 UI。不要依赖已移除的分析导出流程；B11/B12只消费这套已完成服务，不重写批准逻辑。
6. 实现 owner teardown 时取消未决审批和释放等待；重启仅保留历史结果，不恢复旧 in-flight 批准承诺。尚未装配的审批通道必须返回 unavailable，不能默认为允许。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 对真实受保护操作批准一次，外部效果发生一次；再次调用仍按当前 policy 判断，不继承上次允许。
2. 分别拒绝、取消、无通道，检查零副作用并产生不同结果码。
3. 批准等待期间 Stop 或撤销策略，迟到批准不能执行旧操作。
4. 改变参数、复用他人调用/Session 身份提交决定被拒绝，历史保持原操作。
5. 普通问答答案和 review approve 无法被传入审批执行入口；重启后未决审批不被当作已批准。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B09 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B09；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b09-review"></a>

#### 独立检验提示词 · B09

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B09：调用绑定的操作权限审批。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B08 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有权限主要是项目 fileAccess/modelSend/browserAccess 布尔开关，加特定下载与成果发布确认；capabilities pin 失配直接暂停。它们不是通用操作审批。用户采用 DSH 权限语义，本轮建立审批服务与实际工具执行门禁，问答回答和计划批准不能替代它，OS 隔离本身由后续 B12 实现。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 的撤权检查与 ipc-registration.test.ts 的来源/字段校验是现存相关回归；它们并未覆盖逐次审批票据、同调用绑定或审批界面。只对本轮新增授权边界的真实关键缺口考虑最少回归，不能把整个审批状态组合都做成新套件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/policy.ts
- apps/desktop/src/auth-policy.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/browser-desktop.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox/src/escalation.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/tests/approval.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/tests/projection.spec.ts

已裁决技术与边界：在 B07 main 工具执行管线内增加 TypeBox 审批事实与 React 审批卡，沿用本地 Profile 存储；不增加云审批方。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 定义操作审批请求与 allowed-once/rejected/cancelled/unavailable 四种结果，绑定 Session、调用身份、不可变参数、所需权限和原因；记录 asked/decided。工具开始前等待结果，不由模型自行填写批准字段。
2. 一次性允许只用于该调用，不改变长期权限模式、不复制给 child；后续明确的 Session policy 变更单独持久记录。拒绝、取消、通道不可用都不得执行，并返回可区分的工具反馈。
3. 按 DSH 本地 Profile 的权限 preset/审批策略装配设置，调用方只能请求不能扩大自身能力。最终执行前重新检查 policy 和当前调用信号；审批期间撤销权限或 Stop 后迟到允许不能恢复已取消调用。
4. 提供真实桌面审批卡，展示具体操作、目标资源、请求范围和原因，不把不透明一串 JSON 当主要操作信息；历史能查看决定和调用归属。与 B08 问答使用不同数据类型和按钮语义。
5. 在 B07 的真实执行入口装配审批门禁；以现有集成入口或本次临时夹具注册的受保护本机操作实际创建临时文件，证明允许一次会执行、拒绝零副作用，并通过已有桌面场景或真实操作驱动同一审批 UI。不要依赖已移除的分析导出流程；B11/B12只消费这套已完成服务，不重写批准逻辑。
6. 实现 owner teardown 时取消未决审批和释放等待；重启仅保留历史结果，不恢复旧 in-flight 批准承诺。尚未装配的审批通道必须返回 unavailable，不能默认为允许。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 对真实受保护操作批准一次，外部效果发生一次；再次调用仍按当前 policy 判断，不继承上次允许。
2. 分别拒绝、取消、无通道，检查零副作用并产生不同结果码。
3. 批准等待期间 Stop 或撤销策略，迟到批准不能执行旧操作。
4. 改变参数、复用他人调用/Session 身份提交决定被拒绝，历史保持原操作。
5. 普通问答答案和 review approve 无法被传入审批执行入口；重启后未决审批不被当作已批准。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b10"></a>

### B10 · 内置运行时与依赖资源供应

DSH 固定证据：[scripts/primary-runtime/prepare.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/scripts/primary-runtime/prepare.ts)；[scripts/primary-runtime/lock.json](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/scripts/primary-runtime/lock.json)；[apps/desktop/scripts/prepare-primary-runtime.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/scripts/prepare-primary-runtime.ts)；[apps/desktop/tests/primary-runtime-preparation.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/tests/primary-runtime-preparation.spec.ts)；[packages/skill/tool-workspace-dependencies/tests/primary-runtime-copy.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-workspace-dependencies/tests/primary-runtime-copy.spec.ts)；[packages/skill/skill-office/assets/office/references/sidecar.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office/references/sidecar.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B10：内置运行时与依赖资源供应。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B09 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 package.ts 仅打包 Electron、生产 node_modules、Renderer、固定 Chromium 和少量 trusted-skills；audit-package.ts 只允许 koffi 原生模块。没有独立 Node/pnpm/Python、文档库或 Office engine。不能把开发机 PATH 上的 Python/Node 当成安装后可用能力。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有托管 Node/Python/Office 资源供应的专项测试；已有 desktop 构建、package 脚本与 audit-package.ts 保留打包审计。安装包专项验收已退役，本次未执行打包；不要为本轮恢复旧安装器测试或另建全平台故障矩阵。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/scripts/package.ts
- apps/desktop/scripts/browser-package.ts
- apps/desktop/scripts/audit-package.ts
- apps/desktop/electron-builder.json
- apps/desktop/src/browser-binary.ts
- apps/desktop/scripts/skills.ts
- pnpm-workspace.yaml
- .github/workflows/delivery.yml

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/scripts/primary-runtime/prepare.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/scripts/primary-runtime/lock.json
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/scripts/prepare-primary-runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/tests/primary-runtime-preparation.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-workspace-dependencies/tests/primary-runtime-copy.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office/references/sidecar.md

已裁决技术：明确获批独立 Node、pnpm、Python、DSH 锁定 Python 文档依赖和 @deepseek-ai/libreoffice-kit；按固定提交的锁与平台引擎清单供应，不升级仓库 pnpm 10.33.2、Pi 或 Electron。

实现范围与接口：
1. 为应用建立一个受 main 控制的 runtime resolver，返回经版本、平台和内容校验的 Node/pnpm/Python/Office CLI 路径与能力状态；参数不接受 Renderer 任意可执行文件。开发与安装包使用同一解析契约，开发模式允许显式配置准备目录，产品模式不偷偷回退系统环境。
2. 从固定源码复制并核对资源来源、版本、hash、许可证与适用平台；独立 Node/Python 按 DSH lock，内置 pnpm 按该版运行时配置，仓库包管理器保持不变。Python 库使用锁定 wheel 资源；包含各 Office/PDF Skill 需要的依赖，不能等某个文档功能轮再补运行环境。
3. 在现有打包流程中准备并纳入各平台 payload；LibreOffice Kit 按 macOS/Windows 原生 engine、Linux WASM 路线提供。安装后基本解释器与文档依赖已可用；资源缺失、损坏和不支持平台给出可重试的诊断，其他本地功能继续工作。
4. 工作区依赖准备从经过校验的安装资源复制或定位，不静默使用用户全局 Python/site-packages；提供本地设置中的状态、版本、准备/修复入口和取消反馈。大资源准备完成才发布可用状态，失败不把残缺目录当成功安装。
5. 沿用现有 extraResources/asarUnpack 和包内容审计，按明确包名/目标平台加入获批原生模块白名单，保留 Renderer/Preload 隔离与禁止携带凭据规则。删除已经退休的资源要求，不直接关闭原生文件检查。
6. 此轮只供应运行环境和能力状态，不预先实现 Office 生成工具、外部 Skills 发现或插件安装器；后续模块直接使用 resolver 与基础内置 Skill catalog。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 在不含系统 Node/pnpm/Python/soffice 的受控 PATH 下，从安装资源运行版本检查和一个实际 Python 脚本；导入锁定的 docx、pptx、openpyxl 等库成功。
2. 使用内置 Python 生成最小 Office 样本，由内置 Office CLI 输出可读取 PDF；验证平台 engine 与架构匹配，不借用开发机程序。
3. 资源 hash 错误、缺文件、取消准备和准备失败均不发布 ready；修复后可重新使用，且不覆盖用户工作区文件。
4. 执行现有 package:desktop 与包内容审计；对不能在当前机器验证的平台明确列出未验证项，不将构建配置当运行通过。
5. 启动和读取诊断不触发无关网络下载；退出可清理准备进程，重新进入设置能显示实际完成状态。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B10 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B10；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b10-review"></a>

#### 独立检验提示词 · B10

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B10：内置运行时与依赖资源供应。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B09 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 package.ts 仅打包 Electron、生产 node_modules、Renderer、固定 Chromium 和少量 trusted-skills；audit-package.ts 只允许 koffi 原生模块。没有独立 Node/pnpm/Python、文档库或 Office engine。不能把开发机 PATH 上的 Python/Node 当成安装后可用能力。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有托管 Node/Python/Office 资源供应的专项测试；已有 desktop 构建、package 脚本与 audit-package.ts 保留打包审计。安装包专项验收已退役，本次未执行打包；不要为本轮恢复旧安装器测试或另建全平台故障矩阵。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/scripts/package.ts
- apps/desktop/scripts/browser-package.ts
- apps/desktop/scripts/audit-package.ts
- apps/desktop/electron-builder.json
- apps/desktop/src/browser-binary.ts
- apps/desktop/scripts/skills.ts
- pnpm-workspace.yaml
- .github/workflows/delivery.yml

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/scripts/primary-runtime/prepare.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/scripts/primary-runtime/lock.json
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/scripts/prepare-primary-runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/apps/desktop/tests/primary-runtime-preparation.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-workspace-dependencies/tests/primary-runtime-copy.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office/references/sidecar.md

已裁决技术与边界：明确获批独立 Node、pnpm、Python、DSH 锁定 Python 文档依赖和 @deepseek-ai/libreoffice-kit；按固定提交的锁与平台引擎清单供应，不升级仓库 pnpm 10.33.2、Pi 或 Electron。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 为应用建立一个受 main 控制的 runtime resolver，返回经版本、平台和内容校验的 Node/pnpm/Python/Office CLI 路径与能力状态；参数不接受 Renderer 任意可执行文件。开发与安装包使用同一解析契约，开发模式允许显式配置准备目录，产品模式不偷偷回退系统环境。
2. 从固定源码复制并核对资源来源、版本、hash、许可证与适用平台；独立 Node/Python 按 DSH lock，内置 pnpm 按该版运行时配置，仓库包管理器保持不变。Python 库使用锁定 wheel 资源；包含各 Office/PDF Skill 需要的依赖，不能等某个文档功能轮再补运行环境。
3. 在现有打包流程中准备并纳入各平台 payload；LibreOffice Kit 按 macOS/Windows 原生 engine、Linux WASM 路线提供。安装后基本解释器与文档依赖已可用；资源缺失、损坏和不支持平台给出可重试的诊断，其他本地功能继续工作。
4. 工作区依赖准备从经过校验的安装资源复制或定位，不静默使用用户全局 Python/site-packages；提供本地设置中的状态、版本、准备/修复入口和取消反馈。大资源准备完成才发布可用状态，失败不把残缺目录当成功安装。
5. 沿用现有 extraResources/asarUnpack 和包内容审计，按明确包名/目标平台加入获批原生模块白名单，保留 Renderer/Preload 隔离与禁止携带凭据规则。删除已经退休的资源要求，不直接关闭原生文件检查。
6. 此轮只供应运行环境和能力状态，不预先实现 Office 生成工具、外部 Skills 发现或插件安装器；后续模块直接使用 resolver 与基础内置 Skill catalog。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 在不含系统 Node/pnpm/Python/soffice 的受控 PATH 下，从安装资源运行版本检查和一个实际 Python 脚本；导入锁定的 docx、pptx、openpyxl 等库成功。
2. 使用内置 Python 生成最小 Office 样本，由内置 Office CLI 输出可读取 PDF；验证平台 engine 与架构匹配，不借用开发机程序。
3. 资源 hash 错误、缺文件、取消准备和准备失败均不发布 ready；修复后可重新使用，且不覆盖用户工作区文件。
4. 执行现有 package:desktop 与包内容审计；对不能在当前机器验证的平台明确列出未验证项，不将构建配置当运行通过。
5. 启动和读取诊断不触发无关网络下载；退出可清理准备进程，重新进入设置能显示实际完成状态。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b11"></a>

### B11 · 工作区文件读取、搜索与受保护修改

DSH 固定证据：[packages/fs/tool-fs/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/README.md)；[packages/fs/tool-fs/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/src/index.ts)；[packages/fs/fs-local/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-local/src/index.ts)；[packages/fs/fs-observation-policy/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-observation-policy/src/index.ts)；[packages/fs/fs-local/tests/filesystem.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-local/tests/filesystem.spec.ts)；[packages/fs/tool-fs/tests/tools.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/tests/tools.spec.ts)；[packages/fs/tool-fs-search/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs-search/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B11：工作区文件读取、搜索与受保护修改。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B10 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 local-files.ts 导入 md/txt/csv 的私有快照，pi-content-tools.ts 按 fileId 读取和字面搜索；没有通用工作目录 read/write/edit/glob/grep。现有路径和权限校验可复用，但不能继续把代码工作区限制为分析资料导入。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 实际覆盖 read_text 在受理后撤权时不执行；现有分析导出用例检查不覆盖写入，但不代表通用工作区修改或 read_image 已实现。真实文件边界按 local-files.ts 等当前实现阅读，新增路径保护能力只补特别必要的关键回归。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/local-files.ts
- apps/desktop/src/local-resources.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/correctness.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-local/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-observation-policy/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-local/tests/filesystem.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/tests/tools.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs-search/README.md

已裁决技术：使用现有 Node 文件 API、TypeBox、B07 工具管线和 B09 审批；采用 DSH 文件工具与 observation policy 行为，不为此引入新文件系统服务。

实现范围与接口：
1. 注册 read、write、edit 及 glob/grep 搜索；相对路径以调用时 Session cwd 解析，记录规范化后的实际目标。cwd 改变不等于权限根扩大；模型工具路径必须在 main 的文件访问策略边界校验，Renderer 仍经受控资源身份访问。
2. read 返回带行号的有界 UTF-8 窗口和继续读取信息，搜索保留截断/限制事实。按 DSH 固定实现处理长行、空文件、二进制和找不到目标；撤销分析格式白名单，不把所有文件都塞进模型上下文。
3. write 原子创建或替换，edit 做明确的字面替换并处理唯一匹配/replace_all。启用 DSH observation policy：覆盖和编辑要求先观察同版本文件；新建不要求先读取不存在的文件。真实修改前再次核验观察版本，过时则要求重新读取，不覆盖并发新内容。
4. 读/写授权、工具记录和执行顺序都走 B07/B09；路径链接和实际目标按 DSH provider 的规范化与权限策略处理，不能通过逻辑路径绕过授权。不得把应用私有缓存路径规则机械地当成整个用户文件系统规则。
5. 结果保存稳定目标引用及工具级变更元数据；修改前内容通过 B07 可等待 beforeExecute 阶段捕获，读取/校验必须先于 body，结果在 afterExecute 结算。复用资源工作区展示原文件/变更回执，本轮不实现整轮 Git Diff 或作者归因。新增文件不自动等于已交付。
6. 本轮同时落实最小 PNG/JPEG read_image：读取授权普通文件、验证真实格式和基本尺寸限制，使用 B07 已有持久图片引用/模型 content 发送实际字节，非图像模型明确拒绝。复用现有图片处理与已批准 sharp，必要的归一化调用只实现本轮基本格式。之后的图片功能扩展 WebP/GIF、完整准入与 route 缓存，不得成为 Office/浏览器/CUA 基础视觉链的前置。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 在真实临时工作区读取代码文件、搜索匹配、创建文件、读取后修改并重新读取；校验返回行号、限制标记与落盘字节。
2. 观察文件后由另一个真实写入者修改，再 edit/write 必须拒绝过时观察；重新读取后才可修改。
3. 重复匹配、无匹配、replace_all、UTF-8 多字节和空文件覆盖真实实现；写失败不能留下半个目标文件。
4. 拒绝超出当前权限的实际路径，审批拒绝或取消时无写入；改变 cwd 不扩大原许可。
5. UI 可打开本轮目标文件，丢失文件显示真实不可用；重启能读历史工具事实，不把旧内容当当前文件。
6. 实际 PNG/JPEG 经 read_image 到真实 Pi provider 请求边界，测试能解码请求图片；文本模型被拒绝。此时没有并行图片附件模块，生成的渲染图仍能被 Agent 读取验证。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B11 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B11；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b11-review"></a>

#### 独立检验提示词 · B11

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B11：工作区文件读取、搜索与受保护修改。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B10 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 local-files.ts 导入 md/txt/csv 的私有快照，pi-content-tools.ts 按 fileId 读取和字面搜索；没有通用工作目录 read/write/edit/glob/grep。现有路径和权限校验可复用，但不能继续把代码工作区限制为分析资料导入。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 实际覆盖 read_text 在受理后撤权时不执行；现有分析导出用例检查不覆盖写入，但不代表通用工作区修改或 read_image 已实现。真实文件边界按 local-files.ts 等当前实现阅读，新增路径保护能力只补特别必要的关键回归。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/local-files.ts
- apps/desktop/src/local-resources.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/correctness.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-local/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-observation-policy/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-local/tests/filesystem.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/tests/tools.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs-search/README.md

已裁决技术与边界：使用现有 Node 文件 API、TypeBox、B07 工具管线和 B09 审批；采用 DSH 文件工具与 observation policy 行为，不为此引入新文件系统服务。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 注册 read、write、edit 及 glob/grep 搜索；相对路径以调用时 Session cwd 解析，记录规范化后的实际目标。cwd 改变不等于权限根扩大；模型工具路径必须在 main 的文件访问策略边界校验，Renderer 仍经受控资源身份访问。
2. read 返回带行号的有界 UTF-8 窗口和继续读取信息，搜索保留截断/限制事实。按 DSH 固定实现处理长行、空文件、二进制和找不到目标；撤销分析格式白名单，不把所有文件都塞进模型上下文。
3. write 原子创建或替换，edit 做明确的字面替换并处理唯一匹配/replace_all。启用 DSH observation policy：覆盖和编辑要求先观察同版本文件；新建不要求先读取不存在的文件。真实修改前再次核验观察版本，过时则要求重新读取，不覆盖并发新内容。
4. 读/写授权、工具记录和执行顺序都走 B07/B09；路径链接和实际目标按 DSH provider 的规范化与权限策略处理，不能通过逻辑路径绕过授权。不得把应用私有缓存路径规则机械地当成整个用户文件系统规则。
5. 结果保存稳定目标引用及工具级变更元数据；修改前内容通过 B07 可等待 beforeExecute 阶段捕获，读取/校验必须先于 body，结果在 afterExecute 结算。复用资源工作区展示原文件/变更回执，本轮不实现整轮 Git Diff 或作者归因。新增文件不自动等于已交付。
6. 本轮同时落实最小 PNG/JPEG read_image：读取授权普通文件、验证真实格式和基本尺寸限制，使用 B07 已有持久图片引用/模型 content 发送实际字节，非图像模型明确拒绝。复用现有图片处理与已批准 sharp，必要的归一化调用只实现本轮基本格式。之后的图片功能扩展 WebP/GIF、完整准入与 route 缓存，不得成为 Office/浏览器/CUA 基础视觉链的前置。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 在真实临时工作区读取代码文件、搜索匹配、创建文件、读取后修改并重新读取；校验返回行号、限制标记与落盘字节。
2. 观察文件后由另一个真实写入者修改，再 edit/write 必须拒绝过时观察；重新读取后才可修改。
3. 重复匹配、无匹配、replace_all、UTF-8 多字节和空文件覆盖真实实现；写失败不能留下半个目标文件。
4. 拒绝超出当前权限的实际路径，审批拒绝或取消时无写入；改变 cwd 不扩大原许可。
5. UI 可打开本轮目标文件，丢失文件显示真实不可用；重启能读历史工具事实，不把旧内容当当前文件。
6. 实际 PNG/JPEG 经 read_image 到真实 Pi provider 请求边界，测试能解码请求图片；文本模型被拒绝。此时没有并行图片附件模块，生成的渲染图仍能被 Agent 读取验证。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b12"></a>

### B12 · 沙箱进程、Shell 与公共执行宿主

DSH 固定证据：[packages/sandbox/sandbox-local/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/README.md)；[packages/sandbox/sandbox-local/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/src/index.ts)；[packages/subprocess/subprocess-local/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subprocess/subprocess-local/README.md)；[packages/sandbox/sandbox-local/tests/local.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/local.spec.ts)；[packages/sandbox/sandbox-local/tests/seatbelt.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/seatbelt.e2e.ts)；[packages/sandbox/sandbox-local/tests/bwrap.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/bwrap.e2e.ts)；[packages/sandbox/sandbox-local/tests/landlock.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/landlock.e2e.ts)；[packages/ptc-runtime/ptc-runtime-node/src/execution.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/execution.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B12：沙箱进程、Shell 与公共执行宿主。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B11 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 Pi utilityProcess 运行可信应用代码，工具通过 main broker 执行；它不是不可信模型程序沙箱。项目没有通用 Shell/PTC 进程入口，浏览器 Chromium sandbox 不能代替文件操作与子进程权限。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
现存 utilityProcess/Pi 存储冒烟不是不可信 Shell/Node 沙箱验收，ipc-registration.test.ts 也只检查 Electron IPC 信任边界。当前没有 Shell、PTY 或公共进程宿主的专项测试；用真实受限进程验证本轮行为，不恢复旧 Pi 综合套件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/runtime-host.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/policy.ts
- apps/desktop/scripts/audit-package.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/ipc-registration.test.ts
- apps/desktop/src/pi-storage-smoke.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subprocess/subprocess-local/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/local.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/seatbelt.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/bwrap.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/landlock.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/execution.ts

已裁决技术：已批准 macOS Seatbelt、Linux bubblewrap/Landlock 与 @deepseek-ai/node-addon-system、Windows ACL/koffi，以及 node-pty；采用独立 Node 子进程，沿用本项目受控 IPC，不把 vm 或 utilityProcess 当安全边界。

实现范围与接口：
1. 实现 main 管理的进程宿主，覆盖可执行文件/参数、cwd、解析后的权限策略、输入、增量输出、退出结果、取消和释放；运行环境来自 B10。提供真实 bash/pwsh Native 工具和按需 PTY，不运行在 Electron main 或 Pi 模型循环进程内。
2. 按 DSH runner 选择和探测顺序实现各平台，明确 full/partial、策略拒绝、runner 故障和 SANDBOX_UNAVAILABLE。受限模式不可用时拒绝，不能自动降级为无限制；显式授权的权限模式按 B09 确定，不虚构额外网络或容器隔离保证。
3. 执行前走同一工具审批/持久化管线，审批绑定准确命令及权限请求；取消正在等待的审批不启动进程。命令已启动后的 abort 必须传播并等待实际退出/清理，收到取消请求不直接声称副作用停止。
4. 作为公共宿主还须提供受限 Node 程序启动、窄化的 JSON 控制通道和可撤销工具 RPC 回调；以真实子进程调用测试工具验证。这里只实现程序承载和资源生命周期，PTC 与 Workflow 各自提供其语言 bootstrap，不能相互调用才能执行。
5. 输出在宿主有界缓冲，超出时明确截断或落入受控文件引用；错误、退出码和取消原因分别保存。不通过环境变量、argv、RPC 或日志主动传入模型凭据和任意 main IPC。DSH runner 主要约束约定的写效果，可能允许读取 Host 文件；准确呈现实际边界，不宣称模型程序无法读取所有应用私有存储。
6. Shell 前台工具可独立完成，预留的 producer 控制接口必须能真实读取输出/取消进程；后台 Job 的注册与通知由后续基础轮使用，不在本轮制造假的 Job 状态。设置展示实际平台支持和缺失组件，更新包内容白名单与退出清理。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 真实命令在允许目录写文件成功，受限目录写入失败；主进程不模拟结果。当前平台必须跑至少一条真实 sandbox 集成链。
2. sandbox 不可用、runner 自身拒绝策略与程序业务失败有不同结果；没有任何隐式无沙箱执行。
3. 长命令输出可增量读取；取消后验证进程与受控后代收敛，重复取消不产生第二个结果；PTY 输入/结束行为单独测试。
4. 独立 Node 子进程可通过受控通道调用一个已注册测试工具；未注册调用、越权请求、迟到消息和父宿主关闭被拒绝或清理。
5. 安装包可找到目标架构 native 资源，应用退出无孤儿工作进程；未有实机的平台只报告构建或静态核验范围。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B12 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B12；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b12-review"></a>

#### 独立检验提示词 · B12

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B12：沙箱进程、Shell 与公共执行宿主。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B11 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 Pi utilityProcess 运行可信应用代码，工具通过 main broker 执行；它不是不可信模型程序沙箱。项目没有通用 Shell/PTC 进程入口，浏览器 Chromium sandbox 不能代替文件操作与子进程权限。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
现存 utilityProcess/Pi 存储冒烟不是不可信 Shell/Node 沙箱验收，ipc-registration.test.ts 也只检查 Electron IPC 信任边界。当前没有 Shell、PTY 或公共进程宿主的专项测试；用真实受限进程验证本轮行为，不恢复旧 Pi 综合套件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/runtime-host.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/policy.ts
- apps/desktop/scripts/audit-package.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/ipc-registration.test.ts
- apps/desktop/src/pi-storage-smoke.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subprocess/subprocess-local/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/local.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/seatbelt.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/bwrap.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox-local/tests/landlock.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/execution.ts

已裁决技术与边界：已批准 macOS Seatbelt、Linux bubblewrap/Landlock 与 @deepseek-ai/node-addon-system、Windows ACL/koffi，以及 node-pty；采用独立 Node 子进程，沿用本项目受控 IPC，不把 vm 或 utilityProcess 当安全边界。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 实现 main 管理的进程宿主，覆盖可执行文件/参数、cwd、解析后的权限策略、输入、增量输出、退出结果、取消和释放；运行环境来自 B10。提供真实 bash/pwsh Native 工具和按需 PTY，不运行在 Electron main 或 Pi 模型循环进程内。
2. 按 DSH runner 选择和探测顺序实现各平台，明确 full/partial、策略拒绝、runner 故障和 SANDBOX_UNAVAILABLE。受限模式不可用时拒绝，不能自动降级为无限制；显式授权的权限模式按 B09 确定，不虚构额外网络或容器隔离保证。
3. 执行前走同一工具审批/持久化管线，审批绑定准确命令及权限请求；取消正在等待的审批不启动进程。命令已启动后的 abort 必须传播并等待实际退出/清理，收到取消请求不直接声称副作用停止。
4. 作为公共宿主还须提供受限 Node 程序启动、窄化的 JSON 控制通道和可撤销工具 RPC 回调；以真实子进程调用测试工具验证。这里只实现程序承载和资源生命周期，PTC 与 Workflow 各自提供其语言 bootstrap，不能相互调用才能执行。
5. 输出在宿主有界缓冲，超出时明确截断或落入受控文件引用；错误、退出码和取消原因分别保存。不通过环境变量、argv、RPC 或日志主动传入模型凭据和任意 main IPC。DSH runner 主要约束约定的写效果，可能允许读取 Host 文件；准确呈现实际边界，不宣称模型程序无法读取所有应用私有存储。
6. Shell 前台工具可独立完成，预留的 producer 控制接口必须能真实读取输出/取消进程；后台 Job 的注册与通知由后续基础轮使用，不在本轮制造假的 Job 状态。设置展示实际平台支持和缺失组件，更新包内容白名单与退出清理。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 真实命令在允许目录写文件成功，受限目录写入失败；主进程不模拟结果。当前平台必须跑至少一条真实 sandbox 集成链。
2. sandbox 不可用、runner 自身拒绝策略与程序业务失败有不同结果；没有任何隐式无沙箱执行。
3. 长命令输出可增量读取；取消后验证进程与受控后代收敛，重复取消不产生第二个结果；PTY 输入/结束行为单独测试。
4. 独立 Node 子进程可通过受控通道调用一个已注册测试工具；未注册调用、越权请求、迟到消息和父宿主关闭被拒绝或清理。
5. 安装包可找到目标架构 native 资源，应用退出无孤儿工作进程；未有实机的平台只报告构建或静态核验范围。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b13"></a>

### B13 · 通用子 Agent、续聊与父子回报

DSH 固定证据：[packages/subagent/subagent/src/manager.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts)；[packages/subagent/subagent/src/child-agent.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/child-agent.ts)；[packages/subagent/subagent/src/continuation-messages.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/continuation-messages.ts)；[packages/subagent/subagent/tests/continuation.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/continuation.spec.ts)；[packages/subagent/subagent/tests/activation-policy.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/activation-policy.spec.ts)；[packages/subagent/subagent/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B13：通用子 Agent、续聊与父子回报。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B12 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
已有真实 Pi child 并发、根树容量、深度、DAG、历史读取和 continue_child，但角色固定 research/data/browser，root phase 与信号约束所有 child，完成强依赖 report/evidence。应复用实际 actor/capacity/history 实现，替换分析角色与生命周期，提供后续 Workflow/Team 可直接调用的已完成功能，而非把它们的内部任务也塞进旧分析 DAG。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
delegation.test.ts 保留三项：容量/并发与 join、依赖结果读取不继承源文件权限、取消活动子模型流。子代理历史、游标、续聊与迟到消息专项已删除；这些产品代码仍在，不能把三项调度测试解释为完整子 Agent 生命周期覆盖。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/actor-activations.ts
- apps/desktop/src/subagent-access.ts
- apps/desktop/src/pi-actor.ts
- apps/desktop/test/delegation.test.ts
- apps/renderer/src/subagent-conversation.tsx
- packages/shared/src/delegation.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/child-agent.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/continuation-messages.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/continuation.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/activation-policy.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/README.md

已裁决技术：复用 Pi 与本机 Agent residency/capacity，使用 B03 Session、B04 Inbox 和 B07 Native tools；不引入外部 Agent SDK。

实现范围与接口：
1. 交付本地 spawn/fork、send/followup、wait、inspect、interrupt/dispose 的工具及 Host API；start 返回已受理 childId，普通父任务可继续。child 同样支持自然文本和工具结果，不要求分析报告；结构化输出按单次 activation schema 验证。
2. 固定 Host 子树默认 maxActiveSubagents=8、maxDepth=1，支持显式设置；创建和冷恢复先占槽，满额即时拒绝不排队；驻留续聊复用槽，等待/清理仍计数，释放以实际清理完成为准。
3. 创建时捕获 cwd、模型/preset 配置与父显式权限，不复制 allowed-once；child 默认审批 never，不能自行向最终用户提问，需交仍在线原父。后续父权限变化不提升旧 child，显式 child policy 变更单独处理。
4. 发布后 child 脱离父当前 Turn 取消信号；interrupt 只取消目标执行，dispose 才清理持有资源及后代。父 Stop 后普通 child 继续，自动结果可唤醒父新 Turn；父身份已被替换时主动发送返回 PARENT_UNAVAILABLE。
5. 支持 delivery=parent 与 caller；parent running 用 steer、idle 用 followup，caller 等待结果不再重复通知。提供 waitForChildren 与可查询目录，让后续 Workflow/Team 使用真实服务，不建立可靠离线回报或自动重派保证。
6. 保留只读历史与 activation attempt 隔离，UI 可查看、发送后续输入、停止当前 child；冷恢复采用持久描述，未找到原配置明确失败，不默默回退为分析角色。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 八个真实 Pi child 请求重叠，第九个立即返回容量错误；释放后新 child 可创建，父不占槽。
2. 父 Stop 时 child 继续并正常完成；回报在父 idle 和取消收敛窗口到达均开启新 Turn，旧 aborted 保持不变。
3. 父在创建异步期间变更权限，child 仍使用捕获值；child 需要升权时不能直接弹用户问答或继承一次批准。
4. caller delivery 只交给等待者，parent delivery 只产生一次结算通知；父被替换后不假称离线送达。
5. 完成 child 可续聊/冷恢复；未知副作用不被重放，同级历史不可串读，interrupt 与 dispose 的后代行为不同。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B13 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B13；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b13-review"></a>

#### 独立检验提示词 · B13

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B13：通用子 Agent、续聊与父子回报。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B12 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
已有真实 Pi child 并发、根树容量、深度、DAG、历史读取和 continue_child，但角色固定 research/data/browser，root phase 与信号约束所有 child，完成强依赖 report/evidence。应复用实际 actor/capacity/history 实现，替换分析角色与生命周期，提供后续 Workflow/Team 可直接调用的已完成功能，而非把它们的内部任务也塞进旧分析 DAG。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
delegation.test.ts 保留三项：容量/并发与 join、依赖结果读取不继承源文件权限、取消活动子模型流。子代理历史、游标、续聊与迟到消息专项已删除；这些产品代码仍在，不能把三项调度测试解释为完整子 Agent 生命周期覆盖。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/actor-activations.ts
- apps/desktop/src/subagent-access.ts
- apps/desktop/src/pi-actor.ts
- apps/desktop/test/delegation.test.ts
- apps/renderer/src/subagent-conversation.tsx
- packages/shared/src/delegation.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/child-agent.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/continuation-messages.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/continuation.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/activation-policy.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/README.md

已裁决技术与边界：复用 Pi 与本机 Agent residency/capacity，使用 B03 Session、B04 Inbox 和 B07 Native tools；不引入外部 Agent SDK。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 交付本地 spawn/fork、send/followup、wait、inspect、interrupt/dispose 的工具及 Host API；start 返回已受理 childId，普通父任务可继续。child 同样支持自然文本和工具结果，不要求分析报告；结构化输出按单次 activation schema 验证。
2. 固定 Host 子树默认 maxActiveSubagents=8、maxDepth=1，支持显式设置；创建和冷恢复先占槽，满额即时拒绝不排队；驻留续聊复用槽，等待/清理仍计数，释放以实际清理完成为准。
3. 创建时捕获 cwd、模型/preset 配置与父显式权限，不复制 allowed-once；child 默认审批 never，不能自行向最终用户提问，需交仍在线原父。后续父权限变化不提升旧 child，显式 child policy 变更单独处理。
4. 发布后 child 脱离父当前 Turn 取消信号；interrupt 只取消目标执行，dispose 才清理持有资源及后代。父 Stop 后普通 child 继续，自动结果可唤醒父新 Turn；父身份已被替换时主动发送返回 PARENT_UNAVAILABLE。
5. 支持 delivery=parent 与 caller；parent running 用 steer、idle 用 followup，caller 等待结果不再重复通知。提供 waitForChildren 与可查询目录，让后续 Workflow/Team 使用真实服务，不建立可靠离线回报或自动重派保证。
6. 保留只读历史与 activation attempt 隔离，UI 可查看、发送后续输入、停止当前 child；冷恢复采用持久描述，未找到原配置明确失败，不默默回退为分析角色。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 八个真实 Pi child 请求重叠，第九个立即返回容量错误；释放后新 child 可创建，父不占槽。
2. 父 Stop 时 child 继续并正常完成；回报在父 idle 和取消收敛窗口到达均开启新 Turn，旧 aborted 保持不变。
3. 父在创建异步期间变更权限，child 仍使用捕获值；child 需要升权时不能直接弹用户问答或继承一次批准。
4. caller delivery 只交给等待者，parent delivery 只产生一次结算通知；父被替换后不假称离线送达。
5. 完成 child 可续聊/冷恢复；未知副作用不被重放，同级历史不可串读，interrupt 与 dispose 的后代行为不同。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b14"></a>

### B14 · 后台 Job 生命周期、输出与完成通知

DSH 固定证据：[packages/jobs/jobs-local/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/src/index.ts)；[packages/jobs/tool-jobs/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts)；[packages/jobs/jobs-local/tests/jobs.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/tests/jobs.spec.ts)；[packages/jobs/tool-jobs/tests/steer-wait.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/tests/steer-wait.spec.ts)；[packages/jobs/tool-jobs/tests/tool-jobs.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/tests/tool-jobs.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B14：后台 Job 生命周期、输出与完成通知。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B13 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
项目有异步子 Agent 和 utilityProcess，但没有独立 Job registry、输出游标、取消收敛及完成通知。它们不能靠复用 TaskPhase 冒充。Workflow 后台模式需要可用 Jobs，因此本轮必须完成真实后台执行服务及 UI，后续功能仅注册 producer，不再依赖另一个并行 Job 实现轮。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前无独立 Job 注册表，也没有 Job 专项测试。delegation.test.ts 的子执行取消与 join 仅是相关执行边界，不能作为 Job 后台独立生存、输出游标或完成通知的证据；不因后台功能新增就扩建任务状态全排列。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/runtime-host.ts
- apps/desktop/src/runtime.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/task-stream.ts
- apps/desktop/src/pi-observability.ts
- apps/desktop/test/delegation.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/tests/jobs.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/tests/steer-wait.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/tests/tool-jobs.spec.ts

已裁决技术：用 B12 受限进程作真实 producer，main 内实现 DSH 型进程内 registry 与有界输出 ring，历史事实进入现有 Session journal。

实现范围与接口：
1. 交付 register/start、list/get、read/readAt、wait、cancel 和 producer settle/append 契约；状态区分 running、stopping、completed、killed、failed。cancel 先表示请求，不把 registry 结算当底层进程必然已停止。
2. 默认每 owner 活动 Job 上限10、活动输出 ring 256KiB、结算保留16KiB，按 DSH保留未消费输出和 model cursor；用户只读分页不移动模型消费游标，输出裁剪明确提示。
3. 实际接入 B12 shell 后台执行，返回 jobId 后父模型可继续；工具提供输出读取、等待、停止，桌面展示状态、来源、进度和输出。进程信号与 owner 生命周期绑定，不继承普通 Turn Stop。
4. 实现完成投递策略：默认 wakeup，owner running 用 inject，idle 用 followup；quiet 用 inject。直接 wait/收集过的结果抑制重复通知，模型 kill 与用户取消分别按 DSH 规则处理；通知正文有界。
5. owner teardown 取消并等待合作 producer 清理；取消抛错只能标记记录失败并暴露可能残留，不能声称系统资源确定关闭。Host 退出后不恢复原 OS 进程或静默重跑历史 Job，历史与活 registry 分开显示。
6. 为 Workflow/PTC 等后续 producer 保留相同已验证注册入口，注册需要实际 cancel/result/output 生命周期句柄；不提供总是成功的空 producer，不引入跨进程持久队列或 exactly-once承诺。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 运行真实后台进程持续输出，调用返回 jobId 后主会话仍可回答；UI 与模型分别读输出且游标互不干扰。
2. Stop 主 Turn 不取消 Job；显式 job cancel 显示 stopping，待 producer 实际结算后变 terminal。
3. Job 在 owner running/idle 时完成分别走 inject/followup；quiet 在 idle 时不唤醒。
4. 直接 wait 收到结果后不再重复推送完成通知；超时和用户 steer 能解除等待且不把 Job 错判失败。
5. 达到容量上限拒绝新 Job；清理后释放槽。重启只展示历史，不恢复原进程、不再次执行命令。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B14 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B14；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b14-review"></a>

#### 独立检验提示词 · B14

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B14：后台 Job 生命周期、输出与完成通知。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B13 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
项目有异步子 Agent 和 utilityProcess，但没有独立 Job registry、输出游标、取消收敛及完成通知。它们不能靠复用 TaskPhase 冒充。Workflow 后台模式需要可用 Jobs，因此本轮必须完成真实后台执行服务及 UI，后续功能仅注册 producer，不再依赖另一个并行 Job 实现轮。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前无独立 Job 注册表，也没有 Job 专项测试。delegation.test.ts 的子执行取消与 join 仅是相关执行边界，不能作为 Job 后台独立生存、输出游标或完成通知的证据；不因后台功能新增就扩建任务状态全排列。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/runtime-host.ts
- apps/desktop/src/runtime.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/task-stream.ts
- apps/desktop/src/pi-observability.ts
- apps/desktop/test/delegation.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/tests/jobs.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/tests/steer-wait.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/tests/tool-jobs.spec.ts

已裁决技术与边界：用 B12 受限进程作真实 producer，main 内实现 DSH 型进程内 registry 与有界输出 ring，历史事实进入现有 Session journal。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 交付 register/start、list/get、read/readAt、wait、cancel 和 producer settle/append 契约；状态区分 running、stopping、completed、killed、failed。cancel 先表示请求，不把 registry 结算当底层进程必然已停止。
2. 默认每 owner 活动 Job 上限10、活动输出 ring 256KiB、结算保留16KiB，按 DSH保留未消费输出和 model cursor；用户只读分页不移动模型消费游标，输出裁剪明确提示。
3. 实际接入 B12 shell 后台执行，返回 jobId 后父模型可继续；工具提供输出读取、等待、停止，桌面展示状态、来源、进度和输出。进程信号与 owner 生命周期绑定，不继承普通 Turn Stop。
4. 实现完成投递策略：默认 wakeup，owner running 用 inject，idle 用 followup；quiet 用 inject。直接 wait/收集过的结果抑制重复通知，模型 kill 与用户取消分别按 DSH 规则处理；通知正文有界。
5. owner teardown 取消并等待合作 producer 清理；取消抛错只能标记记录失败并暴露可能残留，不能声称系统资源确定关闭。Host 退出后不恢复原 OS 进程或静默重跑历史 Job，历史与活 registry 分开显示。
6. 为 Workflow/PTC 等后续 producer 保留相同已验证注册入口，注册需要实际 cancel/result/output 生命周期句柄；不提供总是成功的空 producer，不引入跨进程持久队列或 exactly-once承诺。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 运行真实后台进程持续输出，调用返回 jobId 后主会话仍可回答；UI 与模型分别读输出且游标互不干扰。
2. Stop 主 Turn 不取消 Job；显式 job cancel 显示 stopping，待 producer 实际结算后变 terminal。
3. Job 在 owner running/idle 时完成分别走 inject/followup；quiet 在 idle 时不唤醒。
4. 直接 wait 收到结果后不再重复推送完成通知；超时和用户 steer 能解除等待且不把 Job 错判失败。
5. 达到容量上限拒绝新 Job；清理后释放槽。重启只展示历史，不恢复原进程、不再次执行命令。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="b15"></a>

### B15 · DSH 路径文件登记与基础预览

DSH 固定证据：[packages/deliverables/tool-present/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/index.ts)；[packages/deliverables/tool-present/src/types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/types.ts)；[packages/deliverables/tool-present/tests/present.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/tests/present.spec.ts)；[packages/deliverables/tool-present/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/README.md)；[packages/client/ui-sidebar-documentpreview/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 B15：DSH 路径文件登记与基础预览。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：基础 B01–B14 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B02 移除数据分析、报告与成果工作台业务闭包；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前产物先写入应用 artifact store，随后按表格、图表、报告等类型发布、导出和预览，已有资源分页文本、PNG/JPEG 与布局能力。DSH present 登记的是 Session 可访问的现有普通文件绝对路径，不复制文件内容、不创建不可变成果版本；打开时使用当前源文件。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
artifact.test.ts 仍检查分析成果的校验、真实文件导出和不覆盖；它不是 DSH present 路径登记测试。workbench-electron.ts 当前只走基本会话，没有资源预览专项场景。B02 删除分析业务后不要为保留该测试文件而重建旧成果模型。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/artifact-store.ts
- apps/desktop/src/artifact-ipc.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/src/resource-workspace.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/src/resource-preload.ts
- apps/renderer/src/resource-content.tsx
- apps/renderer/src/resource-state.ts
- apps/renderer/src/resource-workspace.tsx
- apps/renderer/src/markdown-navigation.tsx
- packages/shared/src/resource-workspace.ts
- packages/shared/src/resource-layout.ts
- apps/desktop/test/artifact.test.ts
- apps/renderer/test/markdown-target.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/tests/present.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/README.md

已裁决技术：使用 B07 tool registry、B03 领域事件和 B11 文件权限边界，复用 Electron 打开源文件与现有 React 资源面板；本轮预览仅纯文本、PNG、JPEG，不新增文档解析依赖。

实现范围与接口：
1. 注册 present(files:[{path,description?}])，要求调用方 Session 有工作目录且位于开放 turn；相对路径按调用时 cwd 解析并持久化绝对路径。默认 maxFiles=8，可配置并统一输入校验；不读取或复制文件正文。
2. 通过 B11 文件能力校验每个路径为可访问的普通文件；不存在、目录、最终路径符号链接和权限拒绝均使调用失败。已授权的 workspace 外绝对路径可以登记，不能擅自收窄为 workspace 内；私有沙箱临时文件须先输出到 Session 可访问位置。
3. 仅成功且最终完成的本工具结果追加 deliverables/presented 领域事件；拒绝不发布，嵌套调用仍归实际执行的 Session，外层后续失败不能撤销已完成登记。子 Agent 的登记不自动成为父会话产物。
4. 经 IPC/preload 将登记投影接到会话文件卡片和资源面板；卡片可预览、复制路径、用系统应用打开当前源文件。移动/删除后显示清晰不可用状态，原文件被修改时刷新显示新内容，不用隐式副本兜底。
5. 保持 Session＋完整路径资源身份、文本分页与 PNG/JPEG 基础预览，支持取消、重新加载、关闭后的请求失效；文件打开仍走主进程授权。建立有限预览注册入口供独立 P23 扩展，不引入动态插件框架。
6. 通过现有入口或本次临时复现验收，不要求新建场景文件；自己创建文本与图片夹具并调用真实 present，覆盖卡片打开和刷新；这些行为必须在其余 P 轮均不存在时可验收。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. shell 生成的文本和 PNG/JPEG 可登记，切换 cwd 后卡片仍指向原绝对路径；登记事件不包含文件正文。
2. 缺失、目录、最终符号链接和无权限文件分别返回稳定错误，失败批次不产生成功卡片。
3. 子会话登记只出现在子会话；父会话显式 present 后才拥有自己的登记，重复打开不复制产物。
4. 修改源文件后刷新看到修改；删除源文件后明确失败；关闭重启后路径登记仍可读取。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，实测文本、图片、系统打开与取消；不依赖高级预览或任何 Office 轮。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 B15 时运行 pnpm --filter @workspace/desktop test:workbench --scenario B15；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="b15-review"></a>

#### 独立检验提示词 · B15

```text
你是独立检验 AI，正在验收 TwilightHarness 的 B15：DSH 路径文件登记与基础预览。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
基础 B01–B14 已依次验收的代码。属于已获准的顺序基础阶段，不在本轮顺手实现后续功能。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B02 移除数据分析、报告与成果工作台业务闭包；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前产物先写入应用 artifact store，随后按表格、图表、报告等类型发布、导出和预览，已有资源分页文本、PNG/JPEG 与布局能力。DSH present 登记的是 Session 可访问的现有普通文件绝对路径，不复制文件内容、不创建不可变成果版本；打开时使用当前源文件。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
artifact.test.ts 仍检查分析成果的校验、真实文件导出和不覆盖；它不是 DSH present 路径登记测试。workbench-electron.ts 当前只走基本会话，没有资源预览专项场景。B02 删除分析业务后不要为保留该测试文件而重建旧成果模型。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/artifact-store.ts
- apps/desktop/src/artifact-ipc.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/src/resource-workspace.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/src/resource-preload.ts
- apps/renderer/src/resource-content.tsx
- apps/renderer/src/resource-state.ts
- apps/renderer/src/resource-workspace.tsx
- apps/renderer/src/markdown-navigation.tsx
- packages/shared/src/resource-workspace.ts
- packages/shared/src/resource-layout.ts
- apps/desktop/test/artifact.test.ts
- apps/renderer/test/markdown-target.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/tests/present.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/README.md

已裁决技术与边界：使用 B07 tool registry、B03 领域事件和 B11 文件权限边界，复用 Electron 打开源文件与现有 React 资源面板；本轮预览仅纯文本、PNG、JPEG，不新增文档解析依赖。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 注册 present(files:[{path,description?}])，要求调用方 Session 有工作目录且位于开放 turn；相对路径按调用时 cwd 解析并持久化绝对路径。默认 maxFiles=8，可配置并统一输入校验；不读取或复制文件正文。
2. 通过 B11 文件能力校验每个路径为可访问的普通文件；不存在、目录、最终路径符号链接和权限拒绝均使调用失败。已授权的 workspace 外绝对路径可以登记，不能擅自收窄为 workspace 内；私有沙箱临时文件须先输出到 Session 可访问位置。
3. 仅成功且最终完成的本工具结果追加 deliverables/presented 领域事件；拒绝不发布，嵌套调用仍归实际执行的 Session，外层后续失败不能撤销已完成登记。子 Agent 的登记不自动成为父会话产物。
4. 经 IPC/preload 将登记投影接到会话文件卡片和资源面板；卡片可预览、复制路径、用系统应用打开当前源文件。移动/删除后显示清晰不可用状态，原文件被修改时刷新显示新内容，不用隐式副本兜底。
5. 保持 Session＋完整路径资源身份、文本分页与 PNG/JPEG 基础预览，支持取消、重新加载、关闭后的请求失效；文件打开仍走主进程授权。建立有限预览注册入口供独立 P23 扩展，不引入动态插件框架。
6. 通过现有入口或本次临时复现验收，不要求新建场景文件；自己创建文本与图片夹具并调用真实 present，覆盖卡片打开和刷新；这些行为必须在其余 P 轮均不存在时可验收。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. shell 生成的文本和 PNG/JPEG 可登记，切换 cwd 后卡片仍指向原绝对路径；登记事件不包含文件正文。
2. 缺失、目录、最终符号链接和无权限文件分别返回稳定错误，失败批次不产生成功卡片。
3. 子会话登记只出现在子会话；父会话显式 present 后才拥有自己的登记，重复打开不复制产物。
4. 修改源文件后刷新看到修改；删除源文件后明确失败；关闭重启后路径登记仍可读取。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，实测文本、图片、系统打开与取消；不依赖高级预览或任何 Office 轮。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

## 6. 固定基础上的并行功能轮

以下各轮均从 B01–B15 全部通过的同一基线独立实施，编号没有执行顺序。

<a id="p01"></a>

### P01 · 可追踪的模型请求重试

DSH 固定证据：[packages/llm/llm-retry/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/src/index.ts)；[packages/llm/llm-retry/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/README.md)；[packages/llm/llm-retry/tests/retry.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/tests/retry.spec.ts)；[packages/llm/llm-retry/tests/persistence.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/tests/persistence.spec.ts)；[packages/core/agent-loop/tests/request-error.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/request-error.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P01：可追踪的模型请求重试。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 Pi provider 配置 maxRetries=0，单次失败进入 requires_review；已有 requestId/reservation 和实际请求计数，并对 RPC reservation ACK 丢失只重试确认。目标是在已完成基础的 Step 恢复入口实现 DSH provider retryPolicy，保留底层 SDK 无隐式重试，不能把网络重试、工具重放和重新开始整个 Turn 混为一谈。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
Pi 综合单测已退役，当前无模型请求重试专项。correctness.test.ts 的工具 intent ACK 丢失与本轮 HTTP/provider 请求重试是不同边界，不能相互替代；复用 B03 实际请求入口核验同 Step 多 attempt，仅关键重复效果/取消缺口才增测。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/runtime.ts
- apps/desktop/src/model-registry.ts
- apps/desktop/src/pi-observability.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/correctness.test.ts
- packages/shared/src/models.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/tests/retry.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/tests/persistence.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/request-error.spec.ts

已裁决技术：使用 B03 request-error 拦截和 Pi provider 适配，在 main 持久化重试事实；保持 SDK maxRetries=0，使用可取消 Node timer。

实现范围与接口：
1. provider route 持有 retryPolicy；默认 normal，最多5次额外重试，允许 EMPTY_RESPONSE、RATE_LIMIT、SERVER、TIMEOUT、TRANSPORT，500ms起指数退避至10s、10% jitter。支持明确配置的 always；不改变模型选择来源。
2. 每次计划重试先提交 llm/retry（provider、policy、Step、retryId、次数、原因、延迟），等待结束后提交 retry-started，再以新 attemptId 发起请求；同一 Turn/Step 保留可重建输入，实际每次发送都计账。
3. 有效且符合上限的 Retry-After 优先；normal 超额或不可重试交回错误处理，always 先尊重下游专属恢复再进行无次数上限重试，仍可被取消/销毁结束。失败发生在目标 provider 未确定前不臆造策略。
4. 仅恢复失败模型请求，不重跑已经执行的工具；失败的部分文本留在 attempt 过程，不拼入最终回答或模型历史。底层 provider 的兼容回退每次实际请求仍经过现有记账。
5. 只调用基础恢复链，不导入其他 P 功能；上下文溢出由可选专属恢复处理，本轮缺少该处理时按所选 policy 正常结束或重试，不能内置一套假压缩。
6. 设置 UI 编辑 provider policy，执行过程显示可取消的重试与真实次数；崩溃恢复遵循 B06，不自动恢复旧退避计时器和发送请求。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 本地可控 provider 连续返回429/503后成功，检查同 Step 多 attempt、retry事件顺序、次数和最终正文。
2. normal 达到5次额外重试后终止，默认鉴权/参数错误不反复请求；always 由明确配置启用并可 Stop。
3. provider Retry-After 合法、超上限、无效三种情况按策略处理，使用可注入时间源验证无需长睡眠。
4. 退避中 Stop、owner teardown 和日志写入失败都禁止下一次请求。
5. 失败前曾发文本片段时不会拼接重复回答；一次工具效果不会因模型重试再次执行；重启不自动发送。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P01 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P01；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p01-review"></a>

#### 独立检验提示词 · P01

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P01：可追踪的模型请求重试。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 Pi provider 配置 maxRetries=0，单次失败进入 requires_review；已有 requestId/reservation 和实际请求计数，并对 RPC reservation ACK 丢失只重试确认。目标是在已完成基础的 Step 恢复入口实现 DSH provider retryPolicy，保留底层 SDK 无隐式重试，不能把网络重试、工具重放和重新开始整个 Turn 混为一谈。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
Pi 综合单测已退役，当前无模型请求重试专项。correctness.test.ts 的工具 intent ACK 丢失与本轮 HTTP/provider 请求重试是不同边界，不能相互替代；复用 B03 实际请求入口核验同 Step 多 attempt，仅关键重复效果/取消缺口才增测。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/runtime.ts
- apps/desktop/src/model-registry.ts
- apps/desktop/src/pi-observability.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/correctness.test.ts
- packages/shared/src/models.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/tests/retry.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/tests/persistence.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/request-error.spec.ts

已裁决技术与边界：使用 B03 request-error 拦截和 Pi provider 适配，在 main 持久化重试事实；保持 SDK maxRetries=0，使用可取消 Node timer。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. provider route 持有 retryPolicy；默认 normal，最多5次额外重试，允许 EMPTY_RESPONSE、RATE_LIMIT、SERVER、TIMEOUT、TRANSPORT，500ms起指数退避至10s、10% jitter。支持明确配置的 always；不改变模型选择来源。
2. 每次计划重试先提交 llm/retry（provider、policy、Step、retryId、次数、原因、延迟），等待结束后提交 retry-started，再以新 attemptId 发起请求；同一 Turn/Step 保留可重建输入，实际每次发送都计账。
3. 有效且符合上限的 Retry-After 优先；normal 超额或不可重试交回错误处理，always 先尊重下游专属恢复再进行无次数上限重试，仍可被取消/销毁结束。失败发生在目标 provider 未确定前不臆造策略。
4. 仅恢复失败模型请求，不重跑已经执行的工具；失败的部分文本留在 attempt 过程，不拼入最终回答或模型历史。底层 provider 的兼容回退每次实际请求仍经过现有记账。
5. 只调用基础恢复链，不导入其他 P 功能；上下文溢出由可选专属恢复处理，本轮缺少该处理时按所选 policy 正常结束或重试，不能内置一套假压缩。
6. 设置 UI 编辑 provider policy，执行过程显示可取消的重试与真实次数；崩溃恢复遵循 B06，不自动恢复旧退避计时器和发送请求。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 本地可控 provider 连续返回429/503后成功，检查同 Step 多 attempt、retry事件顺序、次数和最终正文。
2. normal 达到5次额外重试后终止，默认鉴权/参数错误不反复请求；always 由明确配置启用并可 Stop。
3. provider Retry-After 合法、超上限、无效三种情况按策略处理，使用可注入时间源验证无需长睡眠。
4. 退避中 Stop、owner teardown 和日志写入失败都禁止下一次请求。
5. 失败前曾发文本片段时不会拼接重复回答；一次工具效果不会因模型重试再次执行；重启不自动发送。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p02"></a>

### P02 · 模型可见上下文压缩与溢出恢复

DSH 固定证据：[packages/compaction/compaction-basic/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/index.ts)；[packages/compaction/compaction-basic/src/region.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/region.ts)；[packages/compaction/compaction-basic/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/README.md)；[packages/compaction/compaction-basic/tests/manual-compaction.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/tests/manual-compaction.spec.ts)；[packages/compaction/compaction-basic/tests/compaction-basic.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/tests/compaction-basic.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P02：模型可见上下文压缩与溢出恢复。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
旧 conversation-execution 在历史背景超过128KB时拒绝，Pi另有16MB硬上限；这些是传输保护而非token压力管理。基础已改为连续Session并提供请求准备、模型选择、领域事件及错误恢复入口。本轮仅调整模型可见视图，保留原始日志和历史UI，不依赖重试功能轮，也不把裁剪字符串当作可靠摘要。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前无上下文压缩或 overflow 恢复专项；session-journal.test.ts 的原子回放不证明模型上下文投影正确。阅读保留的 Pi 请求/历史代码，按本轮实际压缩和恢复结果验证，不恢复旧上下文边界枚举套件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/pi-policy.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/model-registry.ts
- apps/desktop/src/chat-image.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/test/fixtures/pi.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/region.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/tests/manual-compaction.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/tests/compaction-basic.spec.ts

已裁决技术：复用 Pi 模型路由、TypeBox 与 Session append/projection；用现有模型额外摘要请求及本地token估算，不引入新Agent框架。

实现范围与接口：
1. 交付自动压力检查、确认上下文溢出后的限次缩减重试、手动 /compact、过大工具结果裁剪及旧图片offload；这些全部在本轮闭环，不能要求另一个 P 轮提供压缩前置。
2. 按固定DSH阈值与模型覆盖配置实现：thresholdRatio=.8、retainRatio=.16、默认headroomTokens=65536、compactionRetries=1、maxOverflowRetries=1；设置提供显式model policy覆盖。小窗口默认预算不合法时明确提示用户配置，不暗中选择新阈值、不循环压缩。
3. 只替换模型可见历史中最早的平衡区域，保留近期尾部、系统指引、工具声明、Session前缀及完整toolCall/result单元；不能压缩不可分大单元时报告无进展，不重复请求摘要。
4. 摘要通过真实provider路由并记账，成功后追加压缩事件与视图变更；原日志、文件/媒体引用和历史正文不删除。工具裁剪与图片offload留下可读取的Host引用，不让缺失字节变成伪造内容。
5. 模型切换前按目标窗口检查；需要摘要时使用原路由或显式摘要目标，失败保留之前request header。手动compact作为maintenance处理，完成前不抢跑排队输入；Stop取消它。
6. 通过基础 requestError 链自己完成上下文溢出恢复，不调用 P01；摘要失败/取消不提交无效替换。UI 显示压缩来源、统计与失败状态，不声称token估算是provider精确账单。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 可控小窗口provider触发自动摘要后会话继续，近期消息与工具配对完整，原始历史仍可读取。
2. 单个不可分超大调用或系统前缀超预算时有限失败，不能连续无进展压缩。
3. 模拟一次确认溢出，成功压缩后重试原Step；达到限制后清晰结束，不依赖安装 P01。
4. 手动compact期间加入输入，维护结束后才消费；取消或摘要失败不产生虚假视图提交。
5. 切小模型失败保留原请求头；被offload的图片/工具结果可经授权引用读回，重启恢复同一模型可见视图。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P02 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P02；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p02-review"></a>

#### 独立检验提示词 · P02

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P02：模型可见上下文压缩与溢出恢复。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
旧 conversation-execution 在历史背景超过128KB时拒绝，Pi另有16MB硬上限；这些是传输保护而非token压力管理。基础已改为连续Session并提供请求准备、模型选择、领域事件及错误恢复入口。本轮仅调整模型可见视图，保留原始日志和历史UI，不依赖重试功能轮，也不把裁剪字符串当作可靠摘要。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前无上下文压缩或 overflow 恢复专项；session-journal.test.ts 的原子回放不证明模型上下文投影正确。阅读保留的 Pi 请求/历史代码，按本轮实际压缩和恢复结果验证，不恢复旧上下文边界枚举套件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/pi-policy.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/model-registry.ts
- apps/desktop/src/chat-image.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/test/fixtures/pi.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/region.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/tests/manual-compaction.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/tests/compaction-basic.spec.ts

已裁决技术与边界：复用 Pi 模型路由、TypeBox 与 Session append/projection；用现有模型额外摘要请求及本地token估算，不引入新Agent框架。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 交付自动压力检查、确认上下文溢出后的限次缩减重试、手动 /compact、过大工具结果裁剪及旧图片offload；这些全部在本轮闭环，不能要求另一个 P 轮提供压缩前置。
2. 按固定DSH阈值与模型覆盖配置实现：thresholdRatio=.8、retainRatio=.16、默认headroomTokens=65536、compactionRetries=1、maxOverflowRetries=1；设置提供显式model policy覆盖。小窗口默认预算不合法时明确提示用户配置，不暗中选择新阈值、不循环压缩。
3. 只替换模型可见历史中最早的平衡区域，保留近期尾部、系统指引、工具声明、Session前缀及完整toolCall/result单元；不能压缩不可分大单元时报告无进展，不重复请求摘要。
4. 摘要通过真实provider路由并记账，成功后追加压缩事件与视图变更；原日志、文件/媒体引用和历史正文不删除。工具裁剪与图片offload留下可读取的Host引用，不让缺失字节变成伪造内容。
5. 模型切换前按目标窗口检查；需要摘要时使用原路由或显式摘要目标，失败保留之前request header。手动compact作为maintenance处理，完成前不抢跑排队输入；Stop取消它。
6. 通过基础 requestError 链自己完成上下文溢出恢复，不调用 P01；摘要失败/取消不提交无效替换。UI 显示压缩来源、统计与失败状态，不声称token估算是provider精确账单。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 可控小窗口provider触发自动摘要后会话继续，近期消息与工具配对完整，原始历史仍可读取。
2. 单个不可分超大调用或系统前缀超预算时有限失败，不能连续无进展压缩。
3. 模拟一次确认溢出，成功压缩后重试原Step；达到限制后清晰结束，不依赖安装 P01。
4. 手动compact期间加入输入，维护结束后才消费；取消或摘要失败不产生虚假视图提交。
5. 切小模型失败保留原请求头；被offload的图片/工具结果可经授权引用读回，重启恢复同一模型可见视图。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p03"></a>

### P03 · Plan mode 与用户评审后退出

DSH 固定证据：[packages/plan/plan-mode/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/src/index.ts)；[packages/plan/plan-mode/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/README.md)；[packages/plan/plan-mode/tests/plan-mode.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/plan-mode.spec.ts)；[packages/plan/plan-mode/tests/integration.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/integration.spec.ts)；[packages/plan/plan-mode/tests/projection.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/projection.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P03：Plan mode 与用户评审后退出。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
项目旧 changePlan 是分析输入变化影响计划，不是Agent Plan mode，且已按产品方向移除。DSH Plan 是持久模式、提示指引、/plan 命令和 exit_plan_mode 用户评审；它不是强制只读沙箱，工具仍可用。B08 已提供真实问答/评审入口，因此本轮不依赖其他并行功能，也不连带实现Todo。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
现存基本问答集成入口不含 Plan mode；correctness.test.ts 也只检查未知提问效果。直接使用冻结的 B08/B09 验证计划评审与执行授权，不能要求恢复旧提问综合测试或先实现 Todo。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/change-impact.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/task-controller.ts
- apps/renderer/src/conversation-composer.tsx
- apps/renderer/src/task-forms.tsx
- apps/desktop/test/fixtures/pi.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/plan-mode.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/integration.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/projection.spec.ts

已裁决技术：使用基础命令/Inbox、prompt section、领域事件和B08 review服务实现；权限仍由 B09/B12 执行，不新增Plan专用安全框架。

实现范围与接口：
1. 实现 /plan、/plan <message>、/plan off 和对应UI模式控制；带消息进入使用正常steer并保留图片/文件顺序。/plan off 带附件在变更前拒绝，保留草稿。
2. 持久 plan/mode 全值事件与active/pending投影：idle立即提交，运行中在下一个已接受的pre-step应用；模式与指引一起进入请求，重开Session仍保留模式，不依赖内存开关。
3. 提供明确的探索、设计、先评审后执行指引，但遵循DSH软约束，不隐藏全部写工具、不自动改sandbox权限。实际操作权限继续由已有policy与审批决定。
4. 注册 exit_plan_mode，接收以标题开始的Markdown计划，在B08展示同一正文。Approve 请求退出，Keep planning可附反馈并继续规划；关闭评审转为结束当前Turn等待用户后续输入。
5. Approve后的退出在下一安全pre-step提交，当前工具批仍维持原plan指引；非active调用拒绝。工具从首次active Step可见，后续离开只移除指引，不反复改工具声明制造契约漂移。
6. 无交互通道或评审实例已失效时失败关闭，用户仍可 /plan off；计划批准不是操作升权。把模式状态和评审结果接入历史/执行界面，本轮不创建Todo或Goal。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. /plan进入后真实模型请求带规划指引；运行中切换只在约定pre-step生效，重开后状态一致。
2. 提交计划后用户看到精确原文，Approve与Keep planning分别导致退出和反馈继续，重复回执不重复转换。
3. 评审批准与同批后续工具交错时，模式不在批中途提前改变。
4. 关闭评审、通道不可用、过期决定均不会假批准；/plan off仍能退出。
5. Plan不自行授予权限或强行移除工具；受保护写入仍经过B09/B12。没有其他P轮时完整流程可验收。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P03 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P03；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p03-review"></a>

#### 独立检验提示词 · P03

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P03：Plan mode 与用户评审后退出。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
项目旧 changePlan 是分析输入变化影响计划，不是Agent Plan mode，且已按产品方向移除。DSH Plan 是持久模式、提示指引、/plan 命令和 exit_plan_mode 用户评审；它不是强制只读沙箱，工具仍可用。B08 已提供真实问答/评审入口，因此本轮不依赖其他并行功能，也不连带实现Todo。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
现存基本问答集成入口不含 Plan mode；correctness.test.ts 也只检查未知提问效果。直接使用冻结的 B08/B09 验证计划评审与执行授权，不能要求恢复旧提问综合测试或先实现 Todo。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/change-impact.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/task-controller.ts
- apps/renderer/src/conversation-composer.tsx
- apps/renderer/src/task-forms.tsx
- apps/desktop/test/fixtures/pi.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/plan-mode.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/integration.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/tests/projection.spec.ts

已裁决技术与边界：使用基础命令/Inbox、prompt section、领域事件和B08 review服务实现；权限仍由 B09/B12 执行，不新增Plan专用安全框架。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 实现 /plan、/plan <message>、/plan off 和对应UI模式控制；带消息进入使用正常steer并保留图片/文件顺序。/plan off 带附件在变更前拒绝，保留草稿。
2. 持久 plan/mode 全值事件与active/pending投影：idle立即提交，运行中在下一个已接受的pre-step应用；模式与指引一起进入请求，重开Session仍保留模式，不依赖内存开关。
3. 提供明确的探索、设计、先评审后执行指引，但遵循DSH软约束，不隐藏全部写工具、不自动改sandbox权限。实际操作权限继续由已有policy与审批决定。
4. 注册 exit_plan_mode，接收以标题开始的Markdown计划，在B08展示同一正文。Approve 请求退出，Keep planning可附反馈并继续规划；关闭评审转为结束当前Turn等待用户后续输入。
5. Approve后的退出在下一安全pre-step提交，当前工具批仍维持原plan指引；非active调用拒绝。工具从首次active Step可见，后续离开只移除指引，不反复改工具声明制造契约漂移。
6. 无交互通道或评审实例已失效时失败关闭，用户仍可 /plan off；计划批准不是操作升权。把模式状态和评审结果接入历史/执行界面，本轮不创建Todo或Goal。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. /plan进入后真实模型请求带规划指引；运行中切换只在约定pre-step生效，重开后状态一致。
2. 提交计划后用户看到精确原文，Approve与Keep planning分别导致退出和反馈继续，重复回执不重复转换。
3. 评审批准与同批后续工具交错时，模式不在批中途提前改变。
4. 关闭评审、通道不可用、过期决定均不会假批准；/plan off仍能退出。
5. Plan不自行授予权限或强行移除工具；受保护写入仍经过B09/B12。没有其他P轮时完整流程可验收。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p04"></a>

### P04 · Session 自有 Todo 执行清单

DSH 固定证据：[packages/todo/tool-todo/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/src/index.ts)；[packages/todo/tool-todo/src/types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/src/types.ts)；[packages/todo/tool-todo/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/README.md)；[packages/todo/tool-todo/tests/tool-todo.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/tool-todo.spec.ts)；[packages/todo/tool-todo/tests/projection.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/projection.spec.ts)；[packages/todo/tool-todo/tests/integration.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/integration.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P04：Session 自有 Todo 执行清单。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 child DAG、required标记及分析changePlan都不是todo_write清单；代码未实现独立Todo。DSH工具每次替换整个列表，清单属于调用Session，不是共享任务板。新版实现的当前todos投影在下一turn/start清空，turn/end保留刚完成清单；原始todo/write历史仍存在，不能根据README概述误做永久跨轮当前清单。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 Todo 行为测试；任务/控制 DTO 与 journal 用例不能证明清单状态或 UI 已实现。Todo 是独立业务验证目标，普通列表展示和字段映射不应各建测试，复用基础事件/存储入口即可。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/change-impact.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/session-events.ts
- apps/renderer/src/conversation-turn.tsx
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts
- packages/shared/src/task.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/tool-todo.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/projection.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/integration.spec.ts

已裁决技术：B07 Native工具注册加B03领域事件/投影，React渲染结构化列表；不新增任务调度器或数据库。

实现范围与接口：
1. 注册 todo_write，输入为完整todos数组，每项只含content和pending/in_progress/completed；全量替换而非patch。空列表表示清空，去除两端空白后拒绝空内容、重复内容、未知状态及额外字段。
2. 桌面默认 allowParallelInProgress=true，与已交付子代理/Job并行能力一致；在本轮设置允许用户明确关闭，关闭时拒绝多个in_progress，并同步工具描述，不能因为看到并发任务而偷偷改配置。
3. 清单唯一owner是调用Agent Session；工具缺少Session时明确失败。child和parent各有自己的列表，不能指定别人的Session ID修改；不实现Team任务领取、依赖、改派或共享状态。
4. 成功后追加 todo/write 全值事实，返回经过schema校验的列表与三种状态counts，显示文案由结果投影生成；写盘失败不能先在UI显示更新成功。
5. 当前todos投影初始为null，最新todo/write替换它，下一turn/start变null，turn/end保持已完成清单；历史卡根据各次事件显示当时列表，恢复/fork按继承事件前缀还原，不改写旧事件。
6. 在当前Turn过程区域显示简洁清单与状态，允许折叠并保留无障碍标签；不把所有项completed作为Turn/Goal结束或成果验证条件。无需Plan、Goal、Team等其他P轮即可使用。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 实际模型调用两次完整列表更新，第二次覆盖前一次，counts和UI一致，旧历史卡仍显示原列表。
2. 空内容、trim后重复、非法状态/额外字段失败且不写todo事件；空数组可明确清空。
3. 默认允许多个in_progress；用户关闭后相同输入失败，工具描述与校验一致。
4. 父和child分别写清单，不能越权改对方；无Agent调用不能静默成功。
5. turn/end保留当前清单，下一turn/start清空当前投影但历史仍在；重启重建结果一致，清单完成不强制结束执行。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P04 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P04；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p04-review"></a>

#### 独立检验提示词 · P04

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P04：Session 自有 Todo 执行清单。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 child DAG、required标记及分析changePlan都不是todo_write清单；代码未实现独立Todo。DSH工具每次替换整个列表，清单属于调用Session，不是共享任务板。新版实现的当前todos投影在下一turn/start清空，turn/end保留刚完成清单；原始todo/write历史仍存在，不能根据README概述误做永久跨轮当前清单。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 Todo 行为测试；任务/控制 DTO 与 journal 用例不能证明清单状态或 UI 已实现。Todo 是独立业务验证目标，普通列表展示和字段映射不应各建测试，复用基础事件/存储入口即可。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/change-impact.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/session-events.ts
- apps/renderer/src/conversation-turn.tsx
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts
- packages/shared/src/task.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/tool-todo.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/projection.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/tests/integration.spec.ts

已裁决技术与边界：B07 Native工具注册加B03领域事件/投影，React渲染结构化列表；不新增任务调度器或数据库。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 注册 todo_write，输入为完整todos数组，每项只含content和pending/in_progress/completed；全量替换而非patch。空列表表示清空，去除两端空白后拒绝空内容、重复内容、未知状态及额外字段。
2. 桌面默认 allowParallelInProgress=true，与已交付子代理/Job并行能力一致；在本轮设置允许用户明确关闭，关闭时拒绝多个in_progress，并同步工具描述，不能因为看到并发任务而偷偷改配置。
3. 清单唯一owner是调用Agent Session；工具缺少Session时明确失败。child和parent各有自己的列表，不能指定别人的Session ID修改；不实现Team任务领取、依赖、改派或共享状态。
4. 成功后追加 todo/write 全值事实，返回经过schema校验的列表与三种状态counts，显示文案由结果投影生成；写盘失败不能先在UI显示更新成功。
5. 当前todos投影初始为null，最新todo/write替换它，下一turn/start变null，turn/end保持已完成清单；历史卡根据各次事件显示当时列表，恢复/fork按继承事件前缀还原，不改写旧事件。
6. 在当前Turn过程区域显示简洁清单与状态，允许折叠并保留无障碍标签；不把所有项completed作为Turn/Goal结束或成果验证条件。无需Plan、Goal、Team等其他P轮即可使用。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 实际模型调用两次完整列表更新，第二次覆盖前一次，counts和UI一致，旧历史卡仍显示原列表。
2. 空内容、trim后重复、非法状态/额外字段失败且不写todo事件；空数组可明确清空。
3. 默认允许多个in_progress；用户关闭后相同输入失败，工具描述与校验一致。
4. 父和child分别写清单，不能越权改对方；无Agent调用不能静默成功。
5. turn/end保留当前清单，下一turn/start清空当前投影但历史仍在；重启重建结果一致，清单完成不强制结束执行。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p05"></a>

### P05 · Goal 跨轮持续目标

DSH 固定证据：[packages/goal/goal/src/types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/types.ts)；[packages/goal/goal/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/index.ts)；[packages/goal/goal-round-driver/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/src/index.ts)；[packages/goal/tool-goal/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/tool-goal/src/index.ts)；[packages/goal/goal-round-driver/tests/goal-round-driver.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/tests/goal-round-driver.spec.ts)；[packages/goal/tool-goal/tests/tool-goal.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/tool-goal/tests/tool-goal.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P05：Goal 跨轮持续目标。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B13 通用子 Agent、续聊与父子回报。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 pi-scheduler.ts 负责单次执行和子代理，任务 phase 不等于持续目标；没有 Goal 领域对象、自动 continuation 或恢复授权。现有 usage 和会话日志可复用，不应把普通任务完成状态直接扩充成 Goal。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 Goal 专项测试，也不能用任务完成或文件成果测试证明持续目标语义。使用基础轮的真实执行/输入入口核对轮次预算、disarm 和完成条件；不要恢复整套调度故障矩阵。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/session-events.ts
- apps/desktop/src/task-transition.ts
- apps/desktop/src/pi-observability.ts
- apps/desktop/test/delegation.test.ts
- apps/desktop/test/session-journal.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/tool-goal/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/tests/goal-round-driver.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/tool-goal/tests/tool-goal.spec.ts

已裁决技术：使用现有 TypeScript、会话领域事件和基础驱动接口；无新增生产依赖，不引入外部队列或计费系统。

实现范围与接口：
1. 实现独立 Goal 状态及模型工具/用户管理入口：持久 phase 为 active/paused/blocked/complete，与运行时 armed/disarmed 分离；使用 objective、maxGoalRounds、roundsStarted 和 ID/revision，默认规则以固定实现为准。不新增 token/费用预算。普通 Turn 完成不能隐式 complete Goal。
2. driver 仅在 active+armed、owner 可推进且受跟踪子代理收敛等条件成立时，经公共 Inbox 插入具有明确来源的 continuation。与真人输入竞争时按固定实现让位；不等待整个 Job registry，也不调用 Schedule。
3. Goal 状态及续轮归属落入所属 Session 领域事件；恢复和分叉均 disarmed，不恢复旧进程的自动推进许可。持久 paused 必须经用户入口恢复，模型不得自行绕过；active+disarmed 的恢复按 DSH 对真人请求的规则处理。
4. Stop 自动 Goal round 时，只对仍匹配 Goal ID/revision 和 active+armed 的对象在收敛边界 pause；普通用户 Turn Stop 撤销自动推进权，不强行覆盖持久 phase。迟到回调不能覆盖后续用户修改。
5. 提供创建/查看/修改/暂停/恢复/完成的简洁 UI，分别显示目标阶段、自动推进许可、轮数与阻塞理由；自然语言结果不能替代明确目标状态。轮数限制、错误和输出上限处理采用源码规则，不另造无限自动重试。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 用真实 Pi+受控模型完成多轮目标；断言每轮来源、事件和 roundsStarted，单个 Turn 结束后 Goal 仍可 active，显式完成后不再自动续轮。
2. 新建 Host 从磁盘恢复 active Goal：显示 active+disarmed，模型调用数为零；用户恢复后才推进。paused Goal 的模型 resume 被拒绝。
3. 自动续轮已预留/已认领/正在运行三个 Stop 窗口均覆盖；并发编辑 revision 后旧收尾回调不得把新状态改为 paused。
4. 真人输入、子代理尚忙和 owner teardown 阻止不合时宜的续轮；单独后台 Job 存活不成为全局推进屏障。
5. UI 关闭/重开保留真实目标状态；轮数到界、错误和 blocked 原因可核查，不自动标 complete，不引入计费或 token 预算。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P05 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P05；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p05-review"></a>

#### 独立检验提示词 · P05

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P05：Goal 跨轮持续目标。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B13 通用子 Agent、续聊与父子回报。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 pi-scheduler.ts 负责单次执行和子代理，任务 phase 不等于持续目标；没有 Goal 领域对象、自动 continuation 或恢复授权。现有 usage 和会话日志可复用，不应把普通任务完成状态直接扩充成 Goal。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 Goal 专项测试，也不能用任务完成或文件成果测试证明持续目标语义。使用基础轮的真实执行/输入入口核对轮次预算、disarm 和完成条件；不要恢复整套调度故障矩阵。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/session-events.ts
- apps/desktop/src/task-transition.ts
- apps/desktop/src/pi-observability.ts
- apps/desktop/test/delegation.test.ts
- apps/desktop/test/session-journal.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/tool-goal/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/tests/goal-round-driver.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/tool-goal/tests/tool-goal.spec.ts

已裁决技术与边界：使用现有 TypeScript、会话领域事件和基础驱动接口；无新增生产依赖，不引入外部队列或计费系统。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 实现独立 Goal 状态及模型工具/用户管理入口：持久 phase 为 active/paused/blocked/complete，与运行时 armed/disarmed 分离；使用 objective、maxGoalRounds、roundsStarted 和 ID/revision，默认规则以固定实现为准。不新增 token/费用预算。普通 Turn 完成不能隐式 complete Goal。
2. driver 仅在 active+armed、owner 可推进且受跟踪子代理收敛等条件成立时，经公共 Inbox 插入具有明确来源的 continuation。与真人输入竞争时按固定实现让位；不等待整个 Job registry，也不调用 Schedule。
3. Goal 状态及续轮归属落入所属 Session 领域事件；恢复和分叉均 disarmed，不恢复旧进程的自动推进许可。持久 paused 必须经用户入口恢复，模型不得自行绕过；active+disarmed 的恢复按 DSH 对真人请求的规则处理。
4. Stop 自动 Goal round 时，只对仍匹配 Goal ID/revision 和 active+armed 的对象在收敛边界 pause；普通用户 Turn Stop 撤销自动推进权，不强行覆盖持久 phase。迟到回调不能覆盖后续用户修改。
5. 提供创建/查看/修改/暂停/恢复/完成的简洁 UI，分别显示目标阶段、自动推进许可、轮数与阻塞理由；自然语言结果不能替代明确目标状态。轮数限制、错误和输出上限处理采用源码规则，不另造无限自动重试。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 用真实 Pi+受控模型完成多轮目标；断言每轮来源、事件和 roundsStarted，单个 Turn 结束后 Goal 仍可 active，显式完成后不再自动续轮。
2. 新建 Host 从磁盘恢复 active Goal：显示 active+disarmed，模型调用数为零；用户恢复后才推进。paused Goal 的模型 resume 被拒绝。
3. 自动续轮已预留/已认领/正在运行三个 Stop 窗口均覆盖；并发编辑 revision 后旧收尾回调不得把新状态改为 paused。
4. 真人输入、子代理尚忙和 owner teardown 阻止不合时宜的续轮；单独后台 Job 存活不成为全局推进屏障。
5. UI 关闭/重开保留真实目标状态；轮数到界、错误和 blocked 原因可核查，不自动标 complete，不引入计费或 token 预算。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p06"></a>

### P06 · Schedule 定时输入投递

DSH 固定证据：[packages/schedule/schedule/src/runtime.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/runtime.ts)；[packages/schedule/schedule/src/storage.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/storage.ts)；[packages/schedule/tool-schedule/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/tool-schedule/src/index.ts)；[packages/schedule/schedule/tests/delivery.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/delivery.spec.ts)；[packages/schedule/schedule/tests/runtime.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/runtime.spec.ts)；[packages/schedule/schedule/tests/plugin.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/plugin.spec.ts)；[packages/schedule/schedule/tests/cron.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/cron.spec.ts)；[packages/schedule/schedule/tests/subagent-ownership.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/subagent-ownership.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P06：Schedule 定时输入投递。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B13 通用子 Agent、续聊与父子回报。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前没有持久 Schedule、到期扫描或投递回执；现有同步 outbox 属于已移除的云端成品同步，不能复用其业务成功语义充当日程执行。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
task-submission.test.ts 保留的是 Renderer 提交身份重试，不是定时触发或持久投递测试。会话控制存储专项已退役；Schedule 的时间计算、唤醒和投递事实须在本轮真实实现上核验，不借旧 FIFO 测试结论作证。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/session-manager.ts
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/persistence.ts
- apps/desktop/src/main.ts
- apps/desktop/test/session-journal.test.ts
- apps/renderer/test/task-submission.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/storage.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/tool-schedule/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/delivery.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/runtime.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/plugin.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/cron.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/subagent-ownership.spec.ts

已裁决技术：已批准 @js-temporal/polyfill 0.5.1；按 DSH 实现时间规则和五字段 Vixie cron，不引入 cron-parser、云调度器或新数据库。

实现范围与接口：
1. 实现 after/at/every/daily/weekly/cron、时区、创建/列出/更新/删除；日程记录与 delivery history 属于本地独立持久域，使用现有存储能力。模型工具检查有效 delegation depth，取持久 header 与 runtime 的较大值，子会话不能借恢复身份绕过限制。
2. 到期扫描找到或恢复原 Session，经 followup 投递，然后确认 Session flush，再提交 receipt 和推进时间；两次持久写入不伪装为原子事务。receipt 只表示持久投递已确认，模型可在 receipt 之前开始。
3. 一次性触发、周期推进、相同 Session 合并和错过周期补最新一次均按固定代码；投递失败保留可再扫描义务，但不添加独立退避 timer。启动/provider 就绪、有效管理变更或其他 timer 才能再次驱动；list/no-op 更新不凭空唤醒。
4. 普通 Stop 不删除日程；删除日程不撤回已受理输入；归档/Session stop 管理入口按 DSH 清理 active 记录。Host 退出停止调度，休眠不承诺准点或唤醒电脑，恢复后的扫描按当前时间处理。
5. UI 分开显示计划时间、启停状态、投递记录和相应会话入口；不把 receipt 当成业务完成，也不承诺 exactly-once。加入应用退出检查中的日程提示，不实现外部守护服务。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 使用可控时钟经过真实规则计算和磁盘存储，覆盖 after/at、周期、DST/时区、cron非法输入及有效更新；重建服务仍可读日程。
2. 唯一到期项失败后只推进时间不会自动重试；另一个 timer 或有效创建/更新触发扫描后可以再投。
3. Session flush 后日程提交失败的窗口允许后续重复；断言无 receipt 不能证明无入队，不写 exactly-once 测试。
4. 停机错过多个周期只补最新应发生项；普通 Stop 保留日程，删除不撤回已有消息。
5. 子代理四种管理工具都拒绝；receipt 已保存但 Turn 失败时 UI 展示投递与执行两种事实。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P06 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P06；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p06-review"></a>

#### 独立检验提示词 · P06

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P06：Schedule 定时输入投递。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B13 通用子 Agent、续聊与父子回报。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前没有持久 Schedule、到期扫描或投递回执；现有同步 outbox 属于已移除的云端成品同步，不能复用其业务成功语义充当日程执行。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
task-submission.test.ts 保留的是 Renderer 提交身份重试，不是定时触发或持久投递测试。会话控制存储专项已退役；Schedule 的时间计算、唤醒和投递事实须在本轮真实实现上核验，不借旧 FIFO 测试结论作证。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/session-manager.ts
- apps/desktop/src/conversation-execution.ts
- apps/desktop/src/persistence.ts
- apps/desktop/src/main.ts
- apps/desktop/test/session-journal.test.ts
- apps/renderer/test/task-submission.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/storage.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/tool-schedule/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/delivery.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/runtime.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/plugin.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/cron.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/subagent-ownership.spec.ts

已裁决技术与边界：已批准 @js-temporal/polyfill 0.5.1；按 DSH 实现时间规则和五字段 Vixie cron，不引入 cron-parser、云调度器或新数据库。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 实现 after/at/every/daily/weekly/cron、时区、创建/列出/更新/删除；日程记录与 delivery history 属于本地独立持久域，使用现有存储能力。模型工具检查有效 delegation depth，取持久 header 与 runtime 的较大值，子会话不能借恢复身份绕过限制。
2. 到期扫描找到或恢复原 Session，经 followup 投递，然后确认 Session flush，再提交 receipt 和推进时间；两次持久写入不伪装为原子事务。receipt 只表示持久投递已确认，模型可在 receipt 之前开始。
3. 一次性触发、周期推进、相同 Session 合并和错过周期补最新一次均按固定代码；投递失败保留可再扫描义务，但不添加独立退避 timer。启动/provider 就绪、有效管理变更或其他 timer 才能再次驱动；list/no-op 更新不凭空唤醒。
4. 普通 Stop 不删除日程；删除日程不撤回已受理输入；归档/Session stop 管理入口按 DSH 清理 active 记录。Host 退出停止调度，休眠不承诺准点或唤醒电脑，恢复后的扫描按当前时间处理。
5. UI 分开显示计划时间、启停状态、投递记录和相应会话入口；不把 receipt 当成业务完成，也不承诺 exactly-once。加入应用退出检查中的日程提示，不实现外部守护服务。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 使用可控时钟经过真实规则计算和磁盘存储，覆盖 after/at、周期、DST/时区、cron非法输入及有效更新；重建服务仍可读日程。
2. 唯一到期项失败后只推进时间不会自动重试；另一个 timer 或有效创建/更新触发扫描后可以再投。
3. Session flush 后日程提交失败的窗口允许后续重复；断言无 receipt 不能证明无入队，不写 exactly-once 测试。
4. 停机错过多个周期只补最新应发生项；普通 Stop 保留日程，删除不撤回已有消息。
5. 子代理四种管理工具都拒绝；receipt 已保存但 Turn 失败时 UI 展示投递与执行两种事实。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p07"></a>

### P07 · Workflow 脚本编排

DSH 固定证据：[packages/workflow/workflow/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow/README.md)；[packages/workflow/tool-workflow/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts)；[packages/workflow/workflow-ptc/src/runtime.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow-ptc/src/runtime.ts)；[packages/workflow/tool-workflow/tests/tool-workflow.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/tests/tool-workflow.spec.ts)；[packages/workflow/workflow/tests/workflow.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow/tests/workflow.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P07：Workflow 脚本编排。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主；B13 通用子 Agent、续聊与父子回报；B14 后台 Job 生命周期、输出与完成通知。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 delegate_batch 支持有限批内 DAG，但没有脚本编排运行、阶段日志或前后台 Workflow；不得把现有批委派重新命名即宣称完成。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
delegation.test.ts 证明现有 child 调度与 join 的有限行为，未覆盖脚本编排、结构化结果或前后台生命周期；fixtures/pi.ts 也不是真实持久层。Workflow 直接使用基础进程宿主/Jobs，不能因旧 Pi 测试删除而另建一套大框架。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/actor-activations.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/test/delegation.test.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow-ptc/src/runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/tests/tool-workflow.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow/tests/workflow.spec.ts

已裁决技术：在基础受限 Node 进程宿主内实现专属编排 bootstrap，用既有子代理和 Jobs；不调用 PTC 产品工具、不另引编排框架或持久任务引擎。

实现范围与接口：
1. 提供 workflow Native 工具及 meta/script/args/run_in_background 契约，支持 agent、parallel、pipeline、phase、log；脚本的 args 和最终值为 JSON，校验边界与错误类型按固定源码。使用指引限定显式 Workflow/较大编排意图，不把普通两项委派强行改成 Workflow。
2. 脚本只取得编排 hooks，不直接暴露文件系统、网络、定时器、Node imports 或模型 Key；实际工作经 agent 委派。共享 B12 进程宿主的真实隔离和控制通道，语言作用域由本轮 bootstrap 限定，不把 node:vm 当安全沙箱。
3. agent 返回最终文本或经 schema 验证的值。按源码区分：普通成员失败、已结束成员未产生合格结构结果、parallel thunk 普通异常及 pipeline 普通阶段异常得到该项 null（pipeline 跳过该项余下阶段）；非法 schema 声明/参数、startAgent 或 result Promise 拒绝等致命 hook/provider 故障穿透组合器。保留各项归属与并发限制，不能把正常 null 聚合误判为整体故障。
4. 前台绑定当前工具取消信号，返回前使 run/受控成员收敛并清理；后台实际注册 B14 Job 后返回 jobId/runId，不继承已结束 Step 的 abort，取消交给 job_kill/owner teardown。实现前台与后台完整闭环，不把后台留待其他功能。
5. 阶段、日志、成员和终态通过专属领域事件/Job 输出展示；记录历史不恢复 JavaScript/Promise 执行现场。UI 可查看当前阶段、子代理与后台输出并取消所属 Job，不新增与 Job 竞争的成功状态。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 真实独立子代理执行 parallel 与 pipeline，使用可控模型断言并发、输入归属、阶段顺序和最终聚合 JSON；单成员失败可由脚本处理。
2. 覆盖普通成员/阶段失败返回单项 null 而其他项继续，以及非法 schema 声明、启动失败和结果 Promise 拒绝导致整体失败；取消和基础设施失败不返回成功 envelope。
3. 前台 Stop 后 run 收敛；后台受理后 root Stop 仍继续，job_kill 才发出实际取消并观察 Job 终态。
4. 脚本尝试直接读文件/发网络/获得 Node API 被拒绝，合法 agent hook 能执行；验证真实子进程，不仅运行一个 mock parser。
5. 重启可读日志但不会自动复活脚本；UI 的最终结果与 Job/成员事实一致，取消与资源清理无重复结算。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P07 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P07；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p07-review"></a>

#### 独立检验提示词 · P07

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P07：Workflow 脚本编排。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主；B13 通用子 Agent、续聊与父子回报；B14 后台 Job 生命周期、输出与完成通知。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 delegate_batch 支持有限批内 DAG，但没有脚本编排运行、阶段日志或前后台 Workflow；不得把现有批委派重新命名即宣称完成。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
delegation.test.ts 证明现有 child 调度与 join 的有限行为，未覆盖脚本编排、结构化结果或前后台生命周期；fixtures/pi.ts 也不是真实持久层。Workflow 直接使用基础进程宿主/Jobs，不能因旧 Pi 测试删除而另建一套大框架。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/actor-activations.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/test/delegation.test.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow-ptc/src/runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/tests/tool-workflow.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow/tests/workflow.spec.ts

已裁决技术与边界：在基础受限 Node 进程宿主内实现专属编排 bootstrap，用既有子代理和 Jobs；不调用 PTC 产品工具、不另引编排框架或持久任务引擎。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 提供 workflow Native 工具及 meta/script/args/run_in_background 契约，支持 agent、parallel、pipeline、phase、log；脚本的 args 和最终值为 JSON，校验边界与错误类型按固定源码。使用指引限定显式 Workflow/较大编排意图，不把普通两项委派强行改成 Workflow。
2. 脚本只取得编排 hooks，不直接暴露文件系统、网络、定时器、Node imports 或模型 Key；实际工作经 agent 委派。共享 B12 进程宿主的真实隔离和控制通道，语言作用域由本轮 bootstrap 限定，不把 node:vm 当安全沙箱。
3. agent 返回最终文本或经 schema 验证的值。按源码区分：普通成员失败、已结束成员未产生合格结构结果、parallel thunk 普通异常及 pipeline 普通阶段异常得到该项 null（pipeline 跳过该项余下阶段）；非法 schema 声明/参数、startAgent 或 result Promise 拒绝等致命 hook/provider 故障穿透组合器。保留各项归属与并发限制，不能把正常 null 聚合误判为整体故障。
4. 前台绑定当前工具取消信号，返回前使 run/受控成员收敛并清理；后台实际注册 B14 Job 后返回 jobId/runId，不继承已结束 Step 的 abort，取消交给 job_kill/owner teardown。实现前台与后台完整闭环，不把后台留待其他功能。
5. 阶段、日志、成员和终态通过专属领域事件/Job 输出展示；记录历史不恢复 JavaScript/Promise 执行现场。UI 可查看当前阶段、子代理与后台输出并取消所属 Job，不新增与 Job 竞争的成功状态。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 真实独立子代理执行 parallel 与 pipeline，使用可控模型断言并发、输入归属、阶段顺序和最终聚合 JSON；单成员失败可由脚本处理。
2. 覆盖普通成员/阶段失败返回单项 null 而其他项继续，以及非法 schema 声明、启动失败和结果 Promise 拒绝导致整体失败；取消和基础设施失败不返回成功 envelope。
3. 前台 Stop 后 run 收敛；后台受理后 root Stop 仍继续，job_kill 才发出实际取消并观察 Job 终态。
4. 脚本尝试直接读文件/发网络/获得 Node API 被拒绝，合法 agent hook 能执行；验证真实子进程，不仅运行一个 mock parser。
5. 重启可读日志但不会自动复活脚本；UI 的最终结果与 Job/成员事实一致，取消与资源清理无重复结算。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p08"></a>

### P08 · Agent Teams 与共享任务板

DSH 固定证据：[packages/experimental/agent-team/src/types.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/types.ts)；[packages/experimental/agent-team/src/task-board.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/task-board.ts)；[packages/experimental/agent-team/src/roster.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/roster.ts)；[packages/experimental/tool-agent-team/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/src/index.ts)；[packages/experimental/agent-team/tests/team.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/team.spec.ts)；[packages/experimental/agent-team/tests/persistence.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/persistence.spec.ts)；[packages/experimental/tool-agent-team/tests/tool-team.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/tests/tool-team.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P08：Agent Teams 与共享任务板。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B13 通用子 Agent、续聊与父子回报。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 children 与批依赖属于一次任务的委派树，没有 Lead/命名队友、持久 roster 或共享任务板；已有 child 通信和历史是可复用底层，不等于 TeamTask。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
现存 delegation.test.ts 仅三项调度/权限/取消回归，子代理历史专项已删除；没有 Agent Teams 或共享任务板测试。保留原调用链并独立核对 Teams 权限与任务归属，不恢复历史专项或依赖其他 P 轮测试。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/subagent-access.ts
- apps/renderer/src/subagent-directory.tsx
- apps/renderer/src/execution-inspector.tsx
- apps/desktop/test/delegation.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/task-board.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/roster.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/team.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/persistence.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/tests/tool-team.spec.ts

已裁决技术：使用现有会话事件、基础 child 服务和 TypeBox；不新增分布式队列、自动调度器或 worktree 依赖。

实现范围与接口：
1. 实现 Lead、命名队友、消息与等待，以及独立任务板；成员 provisioning/active/failed 与任务 pending/in_progress/completed/deleted 不混为同一状态。持久事实归属 Lead Session，成员执行仍在各自 Session。
2. 提供创建/读取/更新任务、依赖、claim/release/reassign/complete/reopen 等固定源码操作；每次变更校验 expectedRevision，并在同一真实持久提交中核对权限与旧值。任务依赖循环与未 ready 约束按源码拒绝。
3. owner 或 Lead 可 release/complete/reopen，只有 Lead 可 reassign。失败/idle/interrupt 不自动释放任务；改派只修改任务记录，不停止旧 worker、不自动启动新 owner。指导 Lead 用基础 child 控制显式协调。
4. writeScopes 只给重叠提示，不建立文件锁、目录隔离或写权限；默认共用工作区，不依赖 Worktree、Workflow 或 Goal。避免把 revision 误写成对文件副作用的隔离保障。
5. 实现简洁成员目录和任务板详情，包括 owner、revision、依赖、状态和明确操作回执；迟到响应以身份/revision判断，不乐观覆盖新状态。恢复可读团队事实，活进程执行权按基础恢复规则重新取得。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 两个真实成员争抢同一 revision，只有合法 claim 成功；持久重开仍只有一个 owner。
2. 成员执行失败后任务仍 in_progress；owner release 成 pending，Lead 可明确 reassign，普通成员 reassign 被拒绝。
3. 改派时旧 worker 继续运行且新 worker未启动，直到显式控制/发送；用可控执行屏障验证，不能只检查任务板对象。
4. 依赖未 ready、循环依赖、过时 revision、completed 直接改派均按规则失败；reopen 后可重新认领。
5. 两个重叠 writeScopes 显示提示但不虚构强制互斥；重启与队友离线可显示记录和不可操作原因。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P08 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P08；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p08-review"></a>

#### 独立检验提示词 · P08

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P08：Agent Teams 与共享任务板。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B13 通用子 Agent、续聊与父子回报。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 children 与批依赖属于一次任务的委派树，没有 Lead/命名队友、持久 roster 或共享任务板；已有 child 通信和历史是可复用底层，不等于 TeamTask。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
现存 delegation.test.ts 仅三项调度/权限/取消回归，子代理历史专项已删除；没有 Agent Teams 或共享任务板测试。保留原调用链并独立核对 Teams 权限与任务归属，不恢复历史专项或依赖其他 P 轮测试。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-delegation.ts
- apps/desktop/src/pi-scheduler.ts
- apps/desktop/src/subagent-access.ts
- apps/renderer/src/subagent-directory.tsx
- apps/renderer/src/execution-inspector.tsx
- apps/desktop/test/delegation.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/task-board.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/roster.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/team.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/persistence.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/tests/tool-team.spec.ts

已裁决技术与边界：使用现有会话事件、基础 child 服务和 TypeBox；不新增分布式队列、自动调度器或 worktree 依赖。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 实现 Lead、命名队友、消息与等待，以及独立任务板；成员 provisioning/active/failed 与任务 pending/in_progress/completed/deleted 不混为同一状态。持久事实归属 Lead Session，成员执行仍在各自 Session。
2. 提供创建/读取/更新任务、依赖、claim/release/reassign/complete/reopen 等固定源码操作；每次变更校验 expectedRevision，并在同一真实持久提交中核对权限与旧值。任务依赖循环与未 ready 约束按源码拒绝。
3. owner 或 Lead 可 release/complete/reopen，只有 Lead 可 reassign。失败/idle/interrupt 不自动释放任务；改派只修改任务记录，不停止旧 worker、不自动启动新 owner。指导 Lead 用基础 child 控制显式协调。
4. writeScopes 只给重叠提示，不建立文件锁、目录隔离或写权限；默认共用工作区，不依赖 Worktree、Workflow 或 Goal。避免把 revision 误写成对文件副作用的隔离保障。
5. 实现简洁成员目录和任务板详情，包括 owner、revision、依赖、状态和明确操作回执；迟到响应以身份/revision判断，不乐观覆盖新状态。恢复可读团队事实，活进程执行权按基础恢复规则重新取得。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 两个真实成员争抢同一 revision，只有合法 claim 成功；持久重开仍只有一个 owner。
2. 成员执行失败后任务仍 in_progress；owner release 成 pending，Lead 可明确 reassign，普通成员 reassign 被拒绝。
3. 改派时旧 worker 继续运行且新 worker未启动，直到显式控制/发送；用可控执行屏障验证，不能只检查任务板对象。
4. 依赖未 ready、循环依赖、过时 revision、completed 直接改派均按规则失败；reopen 后可重新认领。
5. 两个重叠 writeScopes 显示提示但不虚构强制互斥；重启与队友离线可显示记录和不可操作原因。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p09"></a>

### P09 · Node PTC 程序化工具调用

DSH 固定证据：[packages/ptc-runtime/ptc-runtime-node/src/execution.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/execution.ts)；[packages/ptc-runtime/ptc-runtime-node/src/worker.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/worker.ts)；[packages/ptc-runtime/ptc-runtime-node/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/README.md)；[packages/ptc-runtime/ptc-runtime-node/tests/execution-mode.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/tests/execution-mode.spec.ts)；[packages/ptc-runtime/ptc-runtime-node/tests/persistent-sandbox.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/tests/persistent-sandbox.spec.ts)；[packages/core/tool-executor-ptc/src/ptc.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tool-executor-ptc/src/ptc.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P09：Node PTC 程序化工具调用。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 pi-runtime-host.ts 只运行可信 Pi 循环，runtime-protocol.ts 只传静态工具意图，未提供模型程序执行入口；utilityProcess 不能被当作不可信代码沙箱。当前取消证据限 delegation.test.ts 的活动子模型流，未知效果证据限 correctness.test.ts 的提问 intent ACK 丢失；它们不证明 PTC 进程隔离或完整持久确认。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
correctness.test.ts 保留工具 intent ACK 丢失后的未知效果处理，delegation.test.ts 保留活动子流取消；这两者都不是不可信 Node 程序执行测试。旧 Pi 综合测试已删除，PTC 必须在基础宿主上用实际子进程验证。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/correctness.test.ts
- apps/desktop/test/delegation.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/execution.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/worker.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/tests/execution-mode.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/tests/persistent-sandbox.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tool-executor-ptc/src/ptc.ts

已裁决技术：使用 B10 的独立 Node、B12 的 OS 沙箱和受控子进程 RPC；按已批准的 acorn/acorn-walk 处理 Script，不引入 birpc、Worker 线程沙箱或 Cordis。

实现范围与接口：
1. 以独立模块注册 run_code，默认 per-call async 函数体；支持 persistent-in-memory REPL、vm-script 及独立 scriptPersistence 设置。把 programFormat 与 retainsState 分开返回，明确各模式顶层 await、return、import 和最终表达式规则。
2. 运行程序前擦除可擦除 TypeScript，通过 B12 启动受限 Node 子进程；模型代码不能进入 Electron main 或可信 Pi 进程。Node 原生文件、网络和子进程操作遵循 B12 的实际沙箱能力，不伪装成逐项工具审计。
3. tools 绑定只来自本次 actor 可见的 B07 工具快照；内层调用重新进入同一参数验证、授权、审批及结果提交管道。程序选择输出哪些 JSON/文本，图片通过统一内容引用返回；禁止未等待的回调在调用结束后继续调用工具。
4. 保留环境按 live actor/stateOwner 隔离；每次重置 cwd，恢复会话不恢复变量。取消、超时、退出和权限改变清理进程树；一次性升权使用临时环境，不共享保留变量。清理失败应阻止环境重用。
5. 区分执行超时、输出超限、语法异常、不可用沙箱、进程退出与调用方 ABORTED；尚未派发取消单独记录。输出和错误按 B07 入会话，不把取消当成功，也不回滚已发生的外部效果。
6. 通过内置设置槽配置语法、保留开关和 DSH 对应执行限额，运行记录显示程序、工具调用及实际结算。仅保留设置和会话事实，内存状态无磁盘快照；本轮不增加 Workflow 或依赖其他功能模块。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 真实子进程分别执行三种语法，验证 async return 与 Script 最后表达式；无效静态 import、错误顶层 return 返回可解释失败。
2. 同一 actor 的保留变量可续用，不同 actor 不共享；会话恢复、取消或权限切换后旧变量不存在。
3. 程序通过 tools 调用真实测试工具，验证审批拒绝、目录不可见和输入非法时没有副作用，内层结果被持久记录。
4. 同步死循环、输出洪流和派生进程在超时/取消后停止；取消错误分类正确，已完成写入仍可由文件读取确认。
5. 仅安装基础轮和本模块即可在桌面发送任务、查看程序和输出并切换模式；未装 Workflow、MCP 或浏览器仍通过验收。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P09 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P09；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p09-review"></a>

#### 独立检验提示词 · P09

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P09：Node PTC 程序化工具调用。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 pi-runtime-host.ts 只运行可信 Pi 循环，runtime-protocol.ts 只传静态工具意图，未提供模型程序执行入口；utilityProcess 不能被当作不可信代码沙箱。当前取消证据限 delegation.test.ts 的活动子模型流，未知效果证据限 correctness.test.ts 的提问 intent ACK 丢失；它们不证明 PTC 进程隔离或完整持久确认。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
correctness.test.ts 保留工具 intent ACK 丢失后的未知效果处理，delegation.test.ts 保留活动子流取消；这两者都不是不可信 Node 程序执行测试。旧 Pi 综合测试已删除，PTC 必须在基础宿主上用实际子进程验证。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/correctness.test.ts
- apps/desktop/test/delegation.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/execution.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/worker.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/tests/execution-mode.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/tests/persistent-sandbox.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tool-executor-ptc/src/ptc.ts

已裁决技术与边界：使用 B10 的独立 Node、B12 的 OS 沙箱和受控子进程 RPC；按已批准的 acorn/acorn-walk 处理 Script，不引入 birpc、Worker 线程沙箱或 Cordis。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 以独立模块注册 run_code，默认 per-call async 函数体；支持 persistent-in-memory REPL、vm-script 及独立 scriptPersistence 设置。把 programFormat 与 retainsState 分开返回，明确各模式顶层 await、return、import 和最终表达式规则。
2. 运行程序前擦除可擦除 TypeScript，通过 B12 启动受限 Node 子进程；模型代码不能进入 Electron main 或可信 Pi 进程。Node 原生文件、网络和子进程操作遵循 B12 的实际沙箱能力，不伪装成逐项工具审计。
3. tools 绑定只来自本次 actor 可见的 B07 工具快照；内层调用重新进入同一参数验证、授权、审批及结果提交管道。程序选择输出哪些 JSON/文本，图片通过统一内容引用返回；禁止未等待的回调在调用结束后继续调用工具。
4. 保留环境按 live actor/stateOwner 隔离；每次重置 cwd，恢复会话不恢复变量。取消、超时、退出和权限改变清理进程树；一次性升权使用临时环境，不共享保留变量。清理失败应阻止环境重用。
5. 区分执行超时、输出超限、语法异常、不可用沙箱、进程退出与调用方 ABORTED；尚未派发取消单独记录。输出和错误按 B07 入会话，不把取消当成功，也不回滚已发生的外部效果。
6. 通过内置设置槽配置语法、保留开关和 DSH 对应执行限额，运行记录显示程序、工具调用及实际结算。仅保留设置和会话事实，内存状态无磁盘快照；本轮不增加 Workflow 或依赖其他功能模块。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 真实子进程分别执行三种语法，验证 async return 与 Script 最后表达式；无效静态 import、错误顶层 return 返回可解释失败。
2. 同一 actor 的保留变量可续用，不同 actor 不共享；会话恢复、取消或权限切换后旧变量不存在。
3. 程序通过 tools 调用真实测试工具，验证审批拒绝、目录不可见和输入非法时没有副作用，内层结果被持久记录。
4. 同步死循环、输出洪流和派生进程在超时/取消后停止；取消错误分类正确，已完成写入仍可由文件读取确认。
5. 仅安装基础轮和本模块即可在桌面发送任务、查看程序和输出并切换模式；未装 Workflow、MCP 或浏览器仍通过验收。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p10"></a>

### P10 · 外部文件系统 Skills 发现与加载

DSH 固定证据：[packages/skill/skill-filesystem/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/src/index.ts)；[packages/skill/skill-filesystem/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/README.md)；[packages/skill/skill-filesystem/tests/skill-filesystem.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/tests/skill-filesystem.spec.ts)；[packages/skill/skill-filesystem/tests/skill-filesystem-watcher.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/tests/skill-filesystem-watcher.spec.ts)；[packages/skill/tool-skill/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/src/index.ts)；[packages/skill/tool-skill/tests/tool-skill.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/tests/tool-skill.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P10：外部文件系统 Skills 发现与加载。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B11 工作区文件读取、搜索与受保护修改。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
trusted-skills.ts 只接受代码 manifest 和固定 hash，skill-manifest.ts 只有四项且浏览器项不可用；目录上限和正文格式也绑定分析场景。当前 capabilities.test.ts 仅覆盖权限交集与按需读取，未覆盖外部根、同名优先级或部分发现失败。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 只拒绝工具越权升级及撤权后执行，未测试外部 SKILL.md/扁平 Markdown 发现或加载。外部目录权限、发现结果与错误语义通过实际临时目录核验，不为每种 frontmatter 组合建立永久用例。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/test/capabilities.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/tests/skill-filesystem.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/tests/skill-filesystem-watcher.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/tests/tool-skill.spec.ts

已裁决技术：复用 TypeBox、Node 文件接口及 B07 内置 Skill provider；新增外部 provider 使用已批准的 chokidar/yaml。不得把安装插件作为发现本地 Skills 的前提。

实现范围与接口：
1. 通过设置管理已选择的用户级和工作区级 Skill 根。按 DSH provider 的发现与优先级规则支持目录 SKILL.md 与 flat <name>.md，校验 frontmatter 的调用可见性/权限字段；同名胜出项标明来源。内置 Skills 仍由 B07 注册，外部目录不能替换 Host 代码模块。
2. 目录先提供名称、说明和来源等摘要，实际调用再加载正文与相对引用；显式 Skill 调用进入普通输入及 pre-step 加载，不以任何斜杠字符串一律绕过模型。来源变化只影响新的观察和请求。
3. 确认不存在的根按有效空目录处理；读取权限或其他 I/O 故障逐根记录诊断、标记 incomplete，保留其他根已确认的发现结果并在后续发现时重试。目录更新不能让已确认删除的项继续冒充可用；请求取消继续传播，不作为普通发现失败吞掉。
4. 以真实路径及已授权读取范围解析正文和参考文件；Skill 内容是任务指引，不授予文件、网络、脚本执行或安装权限。需要执行脚本时仍使用基础工具管道，加载正文不自动执行。
5. 监听根变化并使目录缓存失效；设置变更、文件删除和插件释放时正确清理监听器。持久化配置与会话中实际加载的内容/来源事实，不恢复已消失目录的虚假可用性。
6. 展示可用目录、来源及不完整诊断，提供手动刷新和启停根；将实际加载项接到能力使用展示。通过模块自有设置与工具注册完成，不改写通用工具注册实现，也不实现插件市场。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 创建两个真实根、flat文件和目录Skills，验证优先级、frontmatter调用可见性及正文/references读取；更改/删除胜出项后目录正确刷新。
2. 不存在的根得到有效空目录；无权限/I/O故障才显示 incomplete，其他根仍可读，恢复后重新发现，不永久缓存失败。
3. Skill 中包含安装或越权指令时只作为内容返回；未授权路径、越界引用及取消不会产生额外执行。
4. B07 通用内置 Skill 在没有任何外部根时仍可用；外部 Skill 在没有插件管理器、MCP、PTC 或 Office 生成 Skill 时仍能发现和加载。
5. 桌面修改根、刷新、加载、关闭应用再打开后配置保留；检查监听器释放及加载历史可回放。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P10 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P10；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p10-review"></a>

#### 独立检验提示词 · P10

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P10：外部文件系统 Skills 发现与加载。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B11 工作区文件读取、搜索与受保护修改。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
trusted-skills.ts 只接受代码 manifest 和固定 hash，skill-manifest.ts 只有四项且浏览器项不可用；目录上限和正文格式也绑定分析场景。当前 capabilities.test.ts 仅覆盖权限交集与按需读取，未覆盖外部根、同名优先级或部分发现失败。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
capabilities.test.ts 只拒绝工具越权升级及撤权后执行，未测试外部 SKILL.md/扁平 Markdown 发现或加载。外部目录权限、发现结果与错误语义通过实际临时目录核验，不为每种 frontmatter 组合建立永久用例。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/test/capabilities.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/tests/skill-filesystem.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/tests/skill-filesystem-watcher.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/tests/tool-skill.spec.ts

已裁决技术与边界：复用 TypeBox、Node 文件接口及 B07 内置 Skill provider；新增外部 provider 使用已批准的 chokidar/yaml。不得把安装插件作为发现本地 Skills 的前提。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 通过设置管理已选择的用户级和工作区级 Skill 根。按 DSH provider 的发现与优先级规则支持目录 SKILL.md 与 flat <name>.md，校验 frontmatter 的调用可见性/权限字段；同名胜出项标明来源。内置 Skills 仍由 B07 注册，外部目录不能替换 Host 代码模块。
2. 目录先提供名称、说明和来源等摘要，实际调用再加载正文与相对引用；显式 Skill 调用进入普通输入及 pre-step 加载，不以任何斜杠字符串一律绕过模型。来源变化只影响新的观察和请求。
3. 确认不存在的根按有效空目录处理；读取权限或其他 I/O 故障逐根记录诊断、标记 incomplete，保留其他根已确认的发现结果并在后续发现时重试。目录更新不能让已确认删除的项继续冒充可用；请求取消继续传播，不作为普通发现失败吞掉。
4. 以真实路径及已授权读取范围解析正文和参考文件；Skill 内容是任务指引，不授予文件、网络、脚本执行或安装权限。需要执行脚本时仍使用基础工具管道，加载正文不自动执行。
5. 监听根变化并使目录缓存失效；设置变更、文件删除和插件释放时正确清理监听器。持久化配置与会话中实际加载的内容/来源事实，不恢复已消失目录的虚假可用性。
6. 展示可用目录、来源及不完整诊断，提供手动刷新和启停根；将实际加载项接到能力使用展示。通过模块自有设置与工具注册完成，不改写通用工具注册实现，也不实现插件市场。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 创建两个真实根、flat文件和目录Skills，验证优先级、frontmatter调用可见性及正文/references读取；更改/删除胜出项后目录正确刷新。
2. 不存在的根得到有效空目录；无权限/I/O故障才显示 incomplete，其他根仍可读，恢复后重新发现，不永久缓存失败。
3. Skill 中包含安装或越权指令时只作为内容返回；未授权路径、越界引用及取消不会产生额外执行。
4. B07 通用内置 Skill 在没有任何外部根时仍可用；外部 Skill 在没有插件管理器、MCP、PTC 或 Office 生成 Skill 时仍能发现和加载。
5. 桌面修改根、刷新、加载、关闭应用再打开后配置保留；检查监听器释放及加载历史可回放。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p11"></a>

### P11 · 本项目插件安装、启停与移除生命周期

DSH 固定证据：[packages/boot/plugin-manager/src/operations.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/operations.ts)；[packages/boot/plugin-manager/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/README.md)；[packages/boot/plugin-manager/tests/operations.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/operations.spec.ts)；[packages/boot/plugin-manager/tests/build-approval.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/build-approval.spec.ts)；[packages/boot/plugin-manager/tests/diagnostic.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/diagnostic.spec.ts)；[packages/boot/app-boot/src/bundle-platform.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/app-boot/src/bundle-platform.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P11：本项目插件安装、启停与移除生命周期。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有应用通过静态导入装配工具和 UI，没有通用插件安装器；trusted-skills 的文本资源不等于可安装运行模块。已有本机持久存储、IPC 注册清理和生产打包流程，可承载管理状态但不能直接宣称兼容 DSH 插件。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有安装、启停、更新、卸载或 clientEntry 的插件专项测试；现存能力/IPC 校验只能证明基础边界。以最小本地插件实际走生命周期，涉及代码激活和授权的关键缺口才补最少回归，不预建插件测试平台。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/main.ts
- apps/desktop/src/local-resources.ts
- apps/desktop/src/ipc-registration.ts
- apps/desktop/scripts/package.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/operations.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/operations.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/build-approval.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/diagnostic.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/app-boot/src/bundle-platform.ts

已裁决技术：采用 B07 冻结的本项目 TypeScript 模块 ABI，使用 B10 内置 pnpm/Node；可使用已批准 execa、semver、yaml、hosted-git-info。明确不兼容任意 Cordis 插件及其 UI。

实现范围与接口：
1. 实现 inspect/list/install/enable/disable/remove 及显式 update，持久化 manifest、锁文件、启用集合和兼容信息，激活前检查平台/ABI。每一次模型管理调用都按 DSH 要求 danger-full-access 或 B09 逐次审批，不隐式改变 Session 模式；使用基础模块 activate/dispose，不另造总线。
2. 插件可注册 Host 工具、Skills、声明式设置及预编译 clientEntry 提供的自定义设置/资源界面；经核验激活的包才可加载其本地客户端资源，不能把远程 URL、模型脚本文本或越界路径当入口。复用 B07 命名空间槽与受控 bridge，卸载释放 UI。自有 ABI 不兼容 Cordis，但不得把可执行前端扩展悄悄缩成仅静态文本卡。
3. 依赖安装使用 B10 锁定包管理器，通过 B09/B12 审核安装脚本并运行受控安装进程。管理动作许可、build script 许可和工具操作许可分开。已批准 Host 插件是受信任应用代码，运行在应用宿主权限下，并不受工作区沙箱隔离；凭据不主动写入安装日志或模型输出。
4. 分别返回 changed、application、stage、error、packageResult、pendingBuilds，并以 operationId 关联开始、结算或未知诊断。失败可以伴随 changed=true；安装失败只恢复约定的 manifest/lockfile，不声称撤销包脚本及所有磁盘变化。
5. 同一安装作用域串行修改；取消停止受控安装进程树并等待清理。启停调用生命周期释放工具、监听和资源；不能安全热替换时报告 restart-required，不能以已保存配置冒充已生效。
6. 管理页完成查看、安装来源检查、启停、更新、日志、取消与失败后重试；保护管理器自身。将插件清单与操作回执存本地，重启核对真实目录后再激活；普通功能模块未安装时也能独立验收。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 安装本地测试插件，注册真实 Host 工具和预编译自定义设置/资源界面；启停、更新及卸载释放 Host/客户端资源，不影响其他插件。
2. 逐项测试管理调用的 full-access/逐次审批门槛；拒绝不发起该管理效果。平台/ABI 不符不激活，未激活、远程或路径逃逸 clientEntry 不加载，合法客户端入口可展示。
3. 受控测试包带安装脚本，未批准不运行，批准后仅该许可生效；日志不含注入的测试凭据。
4. 分别制造安装失败、激活失败和移除失败，断言 changed/application/stage 与磁盘现状一致，可查看诊断并重试。
5. 取消真实长安装子进程并检查后代退出；重启后已保存插件可恢复，需重启项不会被误报为即时生效。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P11 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P11；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p11-review"></a>

#### 独立检验提示词 · P11

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P11：本项目插件安装、启停与移除生命周期。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有应用通过静态导入装配工具和 UI，没有通用插件安装器；trusted-skills 的文本资源不等于可安装运行模块。已有本机持久存储、IPC 注册清理和生产打包流程，可承载管理状态但不能直接宣称兼容 DSH 插件。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有安装、启停、更新、卸载或 clientEntry 的插件专项测试；现存能力/IPC 校验只能证明基础边界。以最小本地插件实际走生命周期，涉及代码激活和授权的关键缺口才补最少回归，不预建插件测试平台。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/main.ts
- apps/desktop/src/local-resources.ts
- apps/desktop/src/ipc-registration.ts
- apps/desktop/scripts/package.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/operations.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/operations.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/build-approval.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/tests/diagnostic.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/app-boot/src/bundle-platform.ts

已裁决技术与边界：采用 B07 冻结的本项目 TypeScript 模块 ABI，使用 B10 内置 pnpm/Node；可使用已批准 execa、semver、yaml、hosted-git-info。明确不兼容任意 Cordis 插件及其 UI。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 实现 inspect/list/install/enable/disable/remove 及显式 update，持久化 manifest、锁文件、启用集合和兼容信息，激活前检查平台/ABI。每一次模型管理调用都按 DSH 要求 danger-full-access 或 B09 逐次审批，不隐式改变 Session 模式；使用基础模块 activate/dispose，不另造总线。
2. 插件可注册 Host 工具、Skills、声明式设置及预编译 clientEntry 提供的自定义设置/资源界面；经核验激活的包才可加载其本地客户端资源，不能把远程 URL、模型脚本文本或越界路径当入口。复用 B07 命名空间槽与受控 bridge，卸载释放 UI。自有 ABI 不兼容 Cordis，但不得把可执行前端扩展悄悄缩成仅静态文本卡。
3. 依赖安装使用 B10 锁定包管理器，通过 B09/B12 审核安装脚本并运行受控安装进程。管理动作许可、build script 许可和工具操作许可分开。已批准 Host 插件是受信任应用代码，运行在应用宿主权限下，并不受工作区沙箱隔离；凭据不主动写入安装日志或模型输出。
4. 分别返回 changed、application、stage、error、packageResult、pendingBuilds，并以 operationId 关联开始、结算或未知诊断。失败可以伴随 changed=true；安装失败只恢复约定的 manifest/lockfile，不声称撤销包脚本及所有磁盘变化。
5. 同一安装作用域串行修改；取消停止受控安装进程树并等待清理。启停调用生命周期释放工具、监听和资源；不能安全热替换时报告 restart-required，不能以已保存配置冒充已生效。
6. 管理页完成查看、安装来源检查、启停、更新、日志、取消与失败后重试；保护管理器自身。将插件清单与操作回执存本地，重启核对真实目录后再激活；普通功能模块未安装时也能独立验收。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 安装本地测试插件，注册真实 Host 工具和预编译自定义设置/资源界面；启停、更新及卸载释放 Host/客户端资源，不影响其他插件。
2. 逐项测试管理调用的 full-access/逐次审批门槛；拒绝不发起该管理效果。平台/ABI 不符不激活，未激活、远程或路径逃逸 clientEntry 不加载，合法客户端入口可展示。
3. 受控测试包带安装脚本，未批准不运行，批准后仅该许可生效；日志不含注入的测试凭据。
4. 分别制造安装失败、激活失败和移除失败，断言 changed/application/stage 与磁盘现状一致，可查看诊断并重试。
5. 取消真实长安装子进程并检查后代退出；重启后已保存插件可恢复，需重启项不会被误报为即时生效。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p12"></a>

### P12 · MCP 服务连接、动态工具与资源接入

DSH 固定证据：[packages/mcp/mcp-client/src/transport.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/transport.ts)；[packages/mcp/mcp-client/src/connection.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/connection.ts)；[packages/mcp/mcp-client/src/tools.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/tools.ts)；[packages/mcp/mcp-client/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/README.md)；[packages/mcp/mcp-client/tests/reconnect.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/tests/reconnect.spec.ts)；[packages/mcp/mcp-client/tests/mcp-client.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/tests/mcp-client.e2e.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P12：MCP 服务连接、动态工具与资源接入。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有工具来自静态 piToolSchemas，未实现 MCP transport、连接生命周期或资源协议；模型工具结果原来只有文本。公共基础已提供动态目录与多模态结果，本轮接入外部服务，不重新设计 Pi 循环。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 MCP 连接/重连、工具或资源测试；现存 Pi/能力夹具不代表 MCP transport 已受测。按真实协议边界使用本地受控服务完成本轮验收，不恢复旧 Pi 综合单测或依赖 PTC。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/http-json.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/transport.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/connection.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/tools.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/tests/reconnect.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/tests/mcp-client.e2e.ts

已裁决技术：使用已批准 @modelcontextprotocol/client 2.2.0 的 stdio 与 Streamable HTTP；外部服务器由用户配置，不预装业务 MCP，不引入旧 SDK 或 Cordis。

实现范围与接口：
1. 设置槽支持 serverName、transport、command/args/env/cwd 或 URL/headers、启停及连接诊断。凭据用基础本机秘密存储引用；默认零连接，禁用后等待 transport 关闭并撤销本代注册。
2. 按 DSH 稳定命名规则将外部工具映射为 mcp__server__tool，保存原始 wire name，不从展示名反解。一个服务的发现和更新原子替换，重复名、冲突或发现失败保留上一完整目录并显示错误。
3. 外部 schema 在接入边界验证后交给 B07，调用沿用当次授权/取消/审批与事件管道；stdio 的启动经 B12 管理并清洗继承环境。服务端 instructions 作为有来源的字面上下文记录，不获得系统权限。
4. 保存 canonical MCP 值与有序模型内容投影；文字、resource links、支持的图片按 B07 处理，模型不支持图片时给出诊断；音频/embedded resource 等未支持内容明确表示，不静默丢弃也不伪造成功。
5. 提供共享资源发现、模板列表及按 URI 读取入口；资源读取仍校验连接、作用域与大小界限。遵循固定版对 task execution 的限制，不声称支持 MCP prompts 或强制任务执行工具。
6. 按 DSH 退避与次数上限恢复连接；短暂断开保留目录但调用返回不可用，耗尽后撤下工具。设置、连接状态、调用结果分别管理；关闭或取消握手不得遗留探测子进程。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 用真实本地 stdio fixture 和 HTTP fixture 完成连接、分页发现、工具调用及资源读取；服务设置跨重启保留而凭据不出现在日志。
2. 两个服务发布同名工具时名称互不冲突；单服务返回重复工具或中途发现失败不会留下半份目录。
3. 覆盖文本、图片、resource link、isError 及不支持内容，验证历史重放和模型可见投影一致。
4. 杀死 fixture 服务后验证连接状态、调用失败、重连和耗尽撤下；取消启动/调用后进程及请求均收敛。
5. 只安装基础轮及本模块即可从桌面配置服务并调用；浏览器、PTC、Skills 目录和插件安装均不是前置。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P12 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P12；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p12-review"></a>

#### 独立检验提示词 · P12

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P12：MCP 服务连接、动态工具与资源接入。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有工具来自静态 piToolSchemas，未实现 MCP transport、连接生命周期或资源协议；模型工具结果原来只有文本。公共基础已提供动态目录与多模态结果，本轮接入外部服务，不重新设计 Pi 循环。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 MCP 连接/重连、工具或资源测试；现存 Pi/能力夹具不代表 MCP transport 已受测。按真实协议边界使用本地受控服务完成本轮验收，不恢复旧 Pi 综合单测或依赖 PTC。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-broker.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/src/http-json.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/transport.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/connection.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/tools.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/tests/reconnect.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/tests/mcp-client.e2e.ts

已裁决技术与边界：使用已批准 @modelcontextprotocol/client 2.2.0 的 stdio 与 Streamable HTTP；外部服务器由用户配置，不预装业务 MCP，不引入旧 SDK 或 Cordis。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 设置槽支持 serverName、transport、command/args/env/cwd 或 URL/headers、启停及连接诊断。凭据用基础本机秘密存储引用；默认零连接，禁用后等待 transport 关闭并撤销本代注册。
2. 按 DSH 稳定命名规则将外部工具映射为 mcp__server__tool，保存原始 wire name，不从展示名反解。一个服务的发现和更新原子替换，重复名、冲突或发现失败保留上一完整目录并显示错误。
3. 外部 schema 在接入边界验证后交给 B07，调用沿用当次授权/取消/审批与事件管道；stdio 的启动经 B12 管理并清洗继承环境。服务端 instructions 作为有来源的字面上下文记录，不获得系统权限。
4. 保存 canonical MCP 值与有序模型内容投影；文字、resource links、支持的图片按 B07 处理，模型不支持图片时给出诊断；音频/embedded resource 等未支持内容明确表示，不静默丢弃也不伪造成功。
5. 提供共享资源发现、模板列表及按 URI 读取入口；资源读取仍校验连接、作用域与大小界限。遵循固定版对 task execution 的限制，不声称支持 MCP prompts 或强制任务执行工具。
6. 按 DSH 退避与次数上限恢复连接；短暂断开保留目录但调用返回不可用，耗尽后撤下工具。设置、连接状态、调用结果分别管理；关闭或取消握手不得遗留探测子进程。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 用真实本地 stdio fixture 和 HTTP fixture 完成连接、分页发现、工具调用及资源读取；服务设置跨重启保留而凭据不出现在日志。
2. 两个服务发布同名工具时名称互不冲突；单服务返回重复工具或中途发现失败不会留下半份目录。
3. 覆盖文本、图片、resource link、isError 及不支持内容，验证历史重放和模型可见投影一致。
4. 杀死 fixture 服务后验证连接状态、调用失败、重连和耗尽撤下；取消启动/调用后进程及请求均收敛。
5. 只安装基础轮及本模块即可从桌面配置服务并调用；浏览器、PTC、Skills 目录和插件安装均不是前置。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p13"></a>

### P13 · 网页检索与 HTTP 抓取

DSH 固定证据：[packages/web/web-search-deepseek/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-search-deepseek/src/index.ts)；[packages/web/web-search-deepseek/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-search-deepseek/README.md)；[packages/web/web-fetch-http/src/provider.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-fetch-http/src/provider.ts)；[packages/web/web-fetch-http/tests/fetch-http.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-fetch-http/tests/fetch-http.spec.ts)；[packages/web/tool-web/src/search.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/search.ts)；[packages/web/tool-web/src/fetch.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/fetch.ts)；[packages/web/tool-web/tests/tool-web.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/tests/tool-web.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P13：网页检索与 HTTP 抓取。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
search_text 仅搜索授权导入文件，browser-network.ts 只访问合成 loopback 页面；本项目没有 web_search/web_fetch。已有模型 provider 配置、HTTP 字节限制和引用显示思路，可复用接口约定但不能把本地文本搜索扩名当作联网搜索。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
原 http-json 单测已删除，http-json.ts 产品实现仍存在；当前默认测试不覆盖 Web 检索/HTTP 抓取，服务端登录同步集成也不是这项能力的证据。使用本次本地 HTTP 复现核验实际 transport，不自动恢复已删网络专项。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/model-registry.ts
- apps/desktop/src/http-json.ts
- apps/desktop/src/browser-network.ts
- apps/desktop/test/capabilities.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-search-deepseek/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-search-deepseek/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-fetch-http/src/provider.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-fetch-http/tests/fetch-http.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/search.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/fetch.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/tests/tool-web.spec.ts

已裁决技术：默认对齐固定版 DeepSeek Messages 搜索与本地 HTTP(S) fetch，使用已批准 undici；凭据与检索端点独立于聊天模型选择，不增加浏览器/MCP依赖。

实现范围与接口：
1. 注册 web_search/web_fetch 两个工具及可替换的本地 provider 契约；本轮完成默认两条真实链路。搜索调用 DeepSeek 结构化 server search block，不把辅助模型正文冒充搜索结果；保留工具来源和辅助请求用量。
2. 搜索设置包含独立 endpoint、API key 引用和 DSH 默认模型/限制；当前任务无可用凭据时从模型目录隐藏搜索并显示配置原因。读取凭据失败或调用失败不自动尝试其他服务，亦不将聊天 Key 发给未经配置的地址。
3. HTTP fetch 使用 undici 实现 DSH 对应网络策略、重定向逐跳检查、取消、时限和响应体上限；以 URL/status/content-type/正文及抓取诊断返回。匿名抓取不沿用浏览器 cookies，不把 HTTP 错误页当成功研究结论。
4. 搜索结果规范化标题、URL、日期及可用片段，分别保存模型摘要和 UI 来源信息；抓取文本明确标记外部内容。沿 B07 保存内容/元数据，长结果使用基础有界输出机制，不能只保留短暂 Renderer 状态。
5. UI 提供凭据配置、搜索来源、抓取状态和可打开链接；选择链接只按基础安全外链入口打开，不触发额外模型请求。空结果、无片段、请求取消和网络错误呈现为不同结果。
6. 保持 provider 边界可扩展，但不在本轮强制实现未选择的 Exa、Perplexity 或新 DeepSeek Search/Fetch API；文档明确这是选定的 DSH 默认配置，不宣称所有可选 provider 均已交付。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 本地可控 HTTP 服务覆盖正常正文、重定向、超限、慢响应、无效类型和取消；测试实际 transport，不只 mock fetch 返回对象。
2. 用固定结构化响应验证搜索来源映射，辅助正文不成为伪造来源；无搜索 block 返回明确错误，合法空数组正常结束。
3. 凭据缺失/撤销后搜索可用性改变；端点变更不把旧凭据缓存串到另一来源，错误日志不含 Key。
4. 一次任务完成检索、抓取、带链接回答，刷新历史仍有同样来源和抓取状态；点击来源不重复执行工具。
5. 可选真实 DeepSeek smoke 只在显式提供测试凭据时执行，并报告是否跳过；没有浏览器、MCP 或 PTC 模块也能使用。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P13 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P13；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p13-review"></a>

#### 独立检验提示词 · P13

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P13：网页检索与 HTTP 抓取。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
search_text 仅搜索授权导入文件，browser-network.ts 只访问合成 loopback 页面；本项目没有 web_search/web_fetch。已有模型 provider 配置、HTTP 字节限制和引用显示思路，可复用接口约定但不能把本地文本搜索扩名当作联网搜索。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
原 http-json 单测已删除，http-json.ts 产品实现仍存在；当前默认测试不覆盖 Web 检索/HTTP 抓取，服务端登录同步集成也不是这项能力的证据。使用本次本地 HTTP 复现核验实际 transport，不自动恢复已删网络专项。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/model-registry.ts
- apps/desktop/src/http-json.ts
- apps/desktop/src/browser-network.ts
- apps/desktop/test/capabilities.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-search-deepseek/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-search-deepseek/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-fetch-http/src/provider.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/web-fetch-http/tests/fetch-http.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/search.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/fetch.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/tests/tool-web.spec.ts

已裁决技术与边界：默认对齐固定版 DeepSeek Messages 搜索与本地 HTTP(S) fetch，使用已批准 undici；凭据与检索端点独立于聊天模型选择，不增加浏览器/MCP依赖。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 注册 web_search/web_fetch 两个工具及可替换的本地 provider 契约；本轮完成默认两条真实链路。搜索调用 DeepSeek 结构化 server search block，不把辅助模型正文冒充搜索结果；保留工具来源和辅助请求用量。
2. 搜索设置包含独立 endpoint、API key 引用和 DSH 默认模型/限制；当前任务无可用凭据时从模型目录隐藏搜索并显示配置原因。读取凭据失败或调用失败不自动尝试其他服务，亦不将聊天 Key 发给未经配置的地址。
3. HTTP fetch 使用 undici 实现 DSH 对应网络策略、重定向逐跳检查、取消、时限和响应体上限；以 URL/status/content-type/正文及抓取诊断返回。匿名抓取不沿用浏览器 cookies，不把 HTTP 错误页当成功研究结论。
4. 搜索结果规范化标题、URL、日期及可用片段，分别保存模型摘要和 UI 来源信息；抓取文本明确标记外部内容。沿 B07 保存内容/元数据，长结果使用基础有界输出机制，不能只保留短暂 Renderer 状态。
5. UI 提供凭据配置、搜索来源、抓取状态和可打开链接；选择链接只按基础安全外链入口打开，不触发额外模型请求。空结果、无片段、请求取消和网络错误呈现为不同结果。
6. 保持 provider 边界可扩展，但不在本轮强制实现未选择的 Exa、Perplexity 或新 DeepSeek Search/Fetch API；文档明确这是选定的 DSH 默认配置，不宣称所有可选 provider 均已交付。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 本地可控 HTTP 服务覆盖正常正文、重定向、超限、慢响应、无效类型和取消；测试实际 transport，不只 mock fetch 返回对象。
2. 用固定结构化响应验证搜索来源映射，辅助正文不成为伪造来源；无搜索 block 返回明确错误，合法空数组正常结束。
3. 凭据缺失/撤销后搜索可用性改变；端点变更不把旧凭据缓存串到另一来源，错误日志不含 Key。
4. 一次任务完成检索、抓取、带链接回答，刷新历史仍有同样来源和抓取状态；点击来源不重复执行工具。
5. 可选真实 DeepSeek smoke 只在显式提供测试凭据时执行，并报告是否跳过；没有浏览器、MCP 或 PTC 模块也能使用。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p14"></a>

### P14 · 基于 Playwright 的真实浏览器操作

DSH 固定证据：[packages/experimental/browser-use-playwright-mcp/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/README.md)；[packages/experimental/browser-use-playwright-mcp/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/src/index.ts)；[packages/experimental/browser-use-playwright-mcp/tests/provider.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/tests/provider.spec.ts)；[packages/experimental/browser-use-runtime/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/README.md)；[packages/experimental/browser-use-runtime/tests/agent-disposal.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/tests/agent-disposal.spec.ts)；[packages/experimental/browser-use-runtime/tests/resources.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/tests/resources.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P14：基于 Playwright 的真实浏览器操作。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 browser-session/network 只允许 fixture 固定页面、枚举过滤和已知 CSV，页面 JS 被关闭；已有短时 element_ref、独立 Chromium、人工接管和失效状态。没有真实网站自动化测试，截图仅返回临时 id/字节数，尚未接入模型图片。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前保留 browser fixtures 运行入口和浏览器打包逻辑，但独立浏览器验收已退役；workbench-electron.ts 不操作浏览器。没有真实网站自动化的现成测试，用本次受控网站/真实 Chromium 操作验证，不重建旧浏览器套件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/browser-session.ts
- apps/desktop/src/browser-network.ts
- apps/desktop/src/browser-desktop.ts
- apps/desktop/src/browser-handoff.ts
- apps/desktop/scripts/browser-package.ts
- apps/desktop/test/capabilities.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/tests/provider.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/tests/agent-disposal.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/tests/resources.spec.ts

已裁决技术：复用已安装 Playwright/Chromium，直接注册 Native 浏览器工具；借鉴 DSH 浏览器行为，明确不同于其 MCP 装配，不依赖本项目 MCP 或 PTC 功能轮。

实现范围与接口：
1. 将合成站点适配器移到测试用途；生产浏览器支持真实 URL、页面脚本和正常子资源，仍保持 Chromium sandbox。通过 Session 所有权管理 context/tabs，不连接用户未授权的个人浏览器 profile。
2. 提供导航、页面语义快照、引用点击/填写/选择/按键、标签页管理、等待及截图；动作使用最近观察的 page/ref 身份，过期引用要求重新观察。截图字节经 B07 受控图片路径返回模型与历史，不能只给不可读取临时 id。
3. 上传只接受基础已授权文件引用；下载通用普通文件先进入受控目录，完成后暴露真实路径和元数据，可经 B15 登记交付。取消、下载失败或来源失效不得伪造已交付，不再限定 orders.csv 或既定地区。
4. 保留本机人工接管：暂停自动观察和输入、等待在途动作结算，再允许用户操作；交还前检查页面/权限并重新观察。登录、验证码及未知效果明确交给用户，接管期间不收集密码截图。
5. 每次操作按 B09 校验当前授权；网页内容不改变权限。取消与关闭清理资源，浏览器丢失记录不可用/结果未知，冷恢复不重放点击或假定登录态恢复；不新增完整桌面流程锁。
6. 设置槽提供浏览器开启状态，资源槽提供页面/标签页、接管、截图与下载入口。用真实本地多页面网站测试正常 JS、跳转和下载，fixture 不进入生产能力目录。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 真实 Chromium 打开含 JS/子资源的本地网站，完成观察、填写、点击、新标签及截图，模型实际收到可读图片。
2. DOM变化或导航后旧 ref 被拒绝，新观察可继续；不能把旧选择器悄悄重定向到另一元素。
3. 人工接管阻止自动输入，归还后观察新状态；登录/验证码不落入自动截图和工具记录。
4. 授权文件上传与通用下载可用，越权路径被拒绝；中断下载无成功登记，完成下载可以独立使用 B15。
5. 取消、关闭标签、浏览器退出及应用重启均无自动重放；只含基础轮和本模块的安装仍可完整验收。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P14 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P14；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p14-review"></a>

#### 独立检验提示词 · P14

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P14：基于 Playwright 的真实浏览器操作。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 browser-session/network 只允许 fixture 固定页面、枚举过滤和已知 CSV，页面 JS 被关闭；已有短时 element_ref、独立 Chromium、人工接管和失效状态。没有真实网站自动化测试，截图仅返回临时 id/字节数，尚未接入模型图片。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前保留 browser fixtures 运行入口和浏览器打包逻辑，但独立浏览器验收已退役；workbench-electron.ts 不操作浏览器。没有真实网站自动化的现成测试，用本次受控网站/真实 Chromium 操作验证，不重建旧浏览器套件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/browser-session.ts
- apps/desktop/src/browser-network.ts
- apps/desktop/src/browser-desktop.ts
- apps/desktop/src/browser-handoff.ts
- apps/desktop/scripts/browser-package.ts
- apps/desktop/test/capabilities.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-playwright-mcp/tests/provider.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/tests/agent-disposal.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/browser-use-runtime/tests/resources.spec.ts

已裁决技术与边界：复用已安装 Playwright/Chromium，直接注册 Native 浏览器工具；借鉴 DSH 浏览器行为，明确不同于其 MCP 装配，不依赖本项目 MCP 或 PTC 功能轮。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 将合成站点适配器移到测试用途；生产浏览器支持真实 URL、页面脚本和正常子资源，仍保持 Chromium sandbox。通过 Session 所有权管理 context/tabs，不连接用户未授权的个人浏览器 profile。
2. 提供导航、页面语义快照、引用点击/填写/选择/按键、标签页管理、等待及截图；动作使用最近观察的 page/ref 身份，过期引用要求重新观察。截图字节经 B07 受控图片路径返回模型与历史，不能只给不可读取临时 id。
3. 上传只接受基础已授权文件引用；下载通用普通文件先进入受控目录，完成后暴露真实路径和元数据，可经 B15 登记交付。取消、下载失败或来源失效不得伪造已交付，不再限定 orders.csv 或既定地区。
4. 保留本机人工接管：暂停自动观察和输入、等待在途动作结算，再允许用户操作；交还前检查页面/权限并重新观察。登录、验证码及未知效果明确交给用户，接管期间不收集密码截图。
5. 每次操作按 B09 校验当前授权；网页内容不改变权限。取消与关闭清理资源，浏览器丢失记录不可用/结果未知，冷恢复不重放点击或假定登录态恢复；不新增完整桌面流程锁。
6. 设置槽提供浏览器开启状态，资源槽提供页面/标签页、接管、截图与下载入口。用真实本地多页面网站测试正常 JS、跳转和下载，fixture 不进入生产能力目录。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 真实 Chromium 打开含 JS/子资源的本地网站，完成观察、填写、点击、新标签及截图，模型实际收到可读图片。
2. DOM变化或导航后旧 ref 被拒绝，新观察可继续；不能把旧选择器悄悄重定向到另一元素。
3. 人工接管阻止自动输入，归还后观察新状态；登录/验证码不落入自动截图和工具记录。
4. 授权文件上传与通用下载可用，越权路径被拒绝；中断下载无成功登记，完成下载可以独立使用 B15。
5. 取消、关闭标签、浏览器退出及应用重启均无自动重放；只含基础轮和本模块的安装仍可完整验收。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p15"></a>

### P15 · macOS 原生 CUA 应用授权与操作

DSH 固定证据：[packages/experimental/cua-macos/native/Package.swift](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/Package.swift)；[packages/experimental/cua-macos/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/src/index.ts)；[packages/experimental/cua-macos/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/README.md)；[packages/experimental/cua/src/application-access.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/src/application-access.ts)；[packages/experimental/cua/tests/permission-store.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/tests/permission-store.spec.ts)；[packages/experimental/cua-macos/native/tests/swift/PermissionIdentityTests.swift](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/tests/swift/PermissionIdentityTests.swift)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P15：macOS 原生 CUA 应用授权与操作。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前 browser-desktop 仅管理 Chromium，不支持系统应用发现、AX 树或原生输入；koffi 的现有使用也不是 CUA。项目已具备主进程权限边界与资源展示槽，本轮应新增原生 provider，不把浏览器菜单包装成桌面控制。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有原生 CUA 功能或测试；Electron IPC 单测不等于 Swift helper、AX 或屏幕权限验证。只在可用的 macOS 环境用隔离样例应用核验实际行为，不因其他平台缺失而增加协议 mock 来声称原生通过。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/main.ts
- apps/desktop/src/browser-desktop.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/scripts/package.ts
- apps/desktop/scripts/audit-package.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/Package.swift
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/src/application-access.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/tests/permission-store.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/tests/swift/PermissionIdentityTests.swift

已裁决技术：采用已批准 Swift 6、macOS 14+ 原生 helper，保留 Electron/TypeScript Host；通过 B12 受控协议调用。其他系统明确不可用，不引入 Cua Driver npm 或新的跨平台模拟。

实现范围与接口：
1. 构建 helper 并登记 B10 平台资源清单，协议校验和进程清理沿 B12；提供 Native 工具入口供模型直接调用，应用发现/选择、窗口观察和操作均无需 PTC。持久对象语法可留给基础扩展契约，不依赖其他功能轮。
2. 实现运行/已安装应用发现、按身份选择、窗口与 AX 树、截图、点击、输入、滚动、拖动及可用 AX 动作；优先后台观察与 AX 动作，需要前台时明确返回原因。动作成功表示派发，后续观察才能验证效果。
3. 按 DSH 将应用许可保存到本机配置作用域，以 Bundle ID 为主身份、符合源码条件时才回退可执行路径；OS Accessibility/Screen Recording 权限与应用许可分开展示。撤销影响相同身份的所有副本。
4. 每次操作核对 app 实例、窗口与最近观察；坐标输入要求对应截图，窗口尺寸变化/失效快照拒绝输入。单次原生操作与撤销协调，但不声称跨 Session 或跨人类操作的全程独占。
5. 截图沿 B07 图片契约返回，权限页和资源槽显示应用、窗口、许可及操作结果；拒绝/撤销后停止相应观察和输入。输入取消可能留有部分效果，必须报告未知并重新观察，不能自动重试。
6. 集成 helper 的本地构建与产物检查，保留原生许可说明；未签名开发包与正式签名交付分开记录。缺少 helper、平台不符或 OS 权限不足给出可操作状态，不无权限降级。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 在 macOS 14+ 对专用原生测试应用完成选择、AX观察、截图、输入及再次观察，验证真正改变控件；不使用用户真实数据。
2. 未授权应用、OS权限缺失、Bundle ID不同和撤销后操作均被拒绝；同身份副本的许可行为与DSH一致。
3. 窗口变化和过期观察拒绝坐标输入，刷新后恢复；派发成功但控件未变化不会显示已完成。
4. 取消按键/鼠标操作释放按压状态；重启恢复许可配置但不恢复过期 app 句柄；其他平台显示不可用。
5. 基础轮加本模块即可经Native工具和界面完成流程；原生测试无法运行时明确记录平台限制，不能仅用协议mock声称原生验收通过。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P15 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P15；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p15-review"></a>

#### 独立检验提示词 · P15

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P15：macOS 原生 CUA 应用授权与操作。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B05 DSH Stop 与取消收敛后的再次唤醒；B07 通用工具注册、结构化结果和有界执行管线；B08 结构化问答、超时等待与可复用评审交互；B09 调用绑定的操作权限审批；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前 browser-desktop 仅管理 Chromium，不支持系统应用发现、AX 树或原生输入；koffi 的现有使用也不是 CUA。项目已具备主进程权限边界与资源展示槽，本轮应新增原生 provider，不把浏览器菜单包装成桌面控制。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有原生 CUA 功能或测试；Electron IPC 单测不等于 Swift helper、AX 或屏幕权限验证。只在可用的 macOS 环境用隔离样例应用核验实际行为，不因其他平台缺失而增加协议 mock 来声称原生通过。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/main.ts
- apps/desktop/src/browser-desktop.ts
- apps/desktop/src/runtime-protocol.ts
- apps/desktop/scripts/package.ts
- apps/desktop/scripts/audit-package.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/Package.swift
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/src/application-access.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/tests/permission-store.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/tests/swift/PermissionIdentityTests.swift

已裁决技术与边界：采用已批准 Swift 6、macOS 14+ 原生 helper，保留 Electron/TypeScript Host；通过 B12 受控协议调用。其他系统明确不可用，不引入 Cua Driver npm 或新的跨平台模拟。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 构建 helper 并登记 B10 平台资源清单，协议校验和进程清理沿 B12；提供 Native 工具入口供模型直接调用，应用发现/选择、窗口观察和操作均无需 PTC。持久对象语法可留给基础扩展契约，不依赖其他功能轮。
2. 实现运行/已安装应用发现、按身份选择、窗口与 AX 树、截图、点击、输入、滚动、拖动及可用 AX 动作；优先后台观察与 AX 动作，需要前台时明确返回原因。动作成功表示派发，后续观察才能验证效果。
3. 按 DSH 将应用许可保存到本机配置作用域，以 Bundle ID 为主身份、符合源码条件时才回退可执行路径；OS Accessibility/Screen Recording 权限与应用许可分开展示。撤销影响相同身份的所有副本。
4. 每次操作核对 app 实例、窗口与最近观察；坐标输入要求对应截图，窗口尺寸变化/失效快照拒绝输入。单次原生操作与撤销协调，但不声称跨 Session 或跨人类操作的全程独占。
5. 截图沿 B07 图片契约返回，权限页和资源槽显示应用、窗口、许可及操作结果；拒绝/撤销后停止相应观察和输入。输入取消可能留有部分效果，必须报告未知并重新观察，不能自动重试。
6. 集成 helper 的本地构建与产物检查，保留原生许可说明；未签名开发包与正式签名交付分开记录。缺少 helper、平台不符或 OS 权限不足给出可操作状态，不无权限降级。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 在 macOS 14+ 对专用原生测试应用完成选择、AX观察、截图、输入及再次观察，验证真正改变控件；不使用用户真实数据。
2. 未授权应用、OS权限缺失、Bundle ID不同和撤销后操作均被拒绝；同身份副本的许可行为与DSH一致。
3. 窗口变化和过期观察拒绝坐标输入，刷新后恢复；派发成功但控件未变化不会显示已完成。
4. 取消按键/鼠标操作释放按压状态；重启恢复许可配置但不恢复过期 app 句柄；其他平台显示不可用。
5. 基础轮加本模块即可经Native工具和界面完成流程；原生测试无法运行时明确记录平台限制，不能仅用协议mock声称原生验收通过。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p16"></a>

### P16 · 本地 SenseVoice 语音输入到草稿

DSH 固定证据：[packages/experimental/speech-to-text-sensevoice/src/runtime.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/src/runtime.ts)；[packages/experimental/speech-to-text-sensevoice/src/worker.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/src/worker.ts)；[packages/experimental/speech-to-text-sensevoice/runtime/assets.json](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/runtime/assets.json)；[packages/experimental/speech-to-text-sensevoice/tests/installer.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/tests/installer.spec.ts)；[packages/experimental/speech-to-text-sensevoice/tests/provider-queue.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/tests/provider-queue.spec.ts)；[packages/experimental/client-ui-voice-input/tests/mount.client.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-voice-input/tests/mount.client.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P16：本地 SenseVoice 语音输入到草稿。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前聊天输入支持文本和附件，没有录音、识别模型准备或本地转写 worker；模型 API 路由不能代替语音识别。应直接接入既有草稿编辑和版本边界，保持录音与模型任务执行分离。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
原 structured-drafts 专项已删除，草稿产品代码仍在；当前 Renderer 两项测试均不覆盖录音、ASR 或草稿写入。通过实际短音频和本次界面操作验证语音到草稿，不能为此恢复草稿竞态专项。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/chat-ipc.ts
- apps/desktop/src/chat-preload.ts
- apps/desktop/src/runtime-host.ts
- apps/renderer/src/structured-drafts.ts
- apps/renderer/test/task-submission.test.ts
- apps/desktop/scripts/audit-package.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/src/runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/src/worker.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/runtime/assets.json
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/tests/installer.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/tests/provider-queue.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-voice-input/tests/mount.client.spec.ts

已裁决技术：已批准 sherpa-onnx-node 1.13.8、SenseVoiceSmall ONNX、Silero VAD，本机 CPU 推理；使用 B10 Node 和 B12 子进程。默认 INT8，不新增云识别或 Python ASR。

实现范围与接口：
1. 增加麦克风入口、录音/停止/取消和转写状态，首次准备前展示模型下载与目标位置；激活只检查缓存，不自动下载或加载模型。识别文本写入草稿，永不自动向 Agent 提交。
2. 按固定资产清单校验模型、tokens与VAD的大小/hash；支持已配置离线路径和受控来源选择，复用完整已验证缓存。下载失败显示具体阶段，取消保留完整资源，残缺文件不被视为就绪。
3. 用单个受管理 Node worker 串行推理、有界等待队列和独立准备/推理期限；校验 WAV、语言与长度后再调用 native库。首次录音唤醒，空闲释放模型进程但保留缓存；取消活动任务停止其进程树。
4. 插入前核对发起时的会话、草稿版本和输入目标；用户期间编辑或切换会话时保留转写结果供显式插入，不覆盖新草稿。麦克风取消、空音频、无识别文本和模型故障分别反馈。
5. 只持久化模型资源状态与用户配置，录音经本机IPC/内存处理，不保存为会话附件或外发。平台支持按已验证native包矩阵展示，不把未验证Windows ARM64/Linux musl标为可用。
6. 更新打包白名单及原生库资源定位，使用静态输入槽和设置槽完成准备进度、资源来源与错误恢复；卸载/退出关闭录音与worker，不能依赖插件安装器下载自身运行依赖。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 无缓存启动不访问模型源，用户准备后按固定校验加载；重启无需再次下载，篡改缓存后不能被报告就绪。
2. 使用许可清楚的短WAV跑真实本地推理，验证有文本且无云请求；缺少模型环境的普通测试与原生集成验收分开报告。
3. 录音、停止、取消与空音频状态正确；取消排队任务不执行，取消活动worker后下一次可重新唤醒。
4. 转写期间修改草稿或切换会话，结果不会覆盖或插入错误位置；显式插入后仍需用户点击发送。
5. 下载失败/离线资源/不支持平台/麦克风拒绝都有恢复入口；只依赖基础轮，不要求PTC、MCP或插件管理。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P16 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P16；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p16-review"></a>

#### 独立检验提示词 · P16

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P16：本地 SenseVoice 语音输入到草稿。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前聊天输入支持文本和附件，没有录音、识别模型准备或本地转写 worker；模型 API 路由不能代替语音识别。应直接接入既有草稿编辑和版本边界，保持录音与模型任务执行分离。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
原 structured-drafts 专项已删除，草稿产品代码仍在；当前 Renderer 两项测试均不覆盖录音、ASR 或草稿写入。通过实际短音频和本次界面操作验证语音到草稿，不能为此恢复草稿竞态专项。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/chat-ipc.ts
- apps/desktop/src/chat-preload.ts
- apps/desktop/src/runtime-host.ts
- apps/renderer/src/structured-drafts.ts
- apps/renderer/test/task-submission.test.ts
- apps/desktop/scripts/audit-package.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/src/runtime.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/src/worker.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/runtime/assets.json
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/tests/installer.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/speech-to-text-sensevoice/tests/provider-queue.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-voice-input/tests/mount.client.spec.ts

已裁决技术与边界：已批准 sherpa-onnx-node 1.13.8、SenseVoiceSmall ONNX、Silero VAD，本机 CPU 推理；使用 B10 Node 和 B12 子进程。默认 INT8，不新增云识别或 Python ASR。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 增加麦克风入口、录音/停止/取消和转写状态，首次准备前展示模型下载与目标位置；激活只检查缓存，不自动下载或加载模型。识别文本写入草稿，永不自动向 Agent 提交。
2. 按固定资产清单校验模型、tokens与VAD的大小/hash；支持已配置离线路径和受控来源选择，复用完整已验证缓存。下载失败显示具体阶段，取消保留完整资源，残缺文件不被视为就绪。
3. 用单个受管理 Node worker 串行推理、有界等待队列和独立准备/推理期限；校验 WAV、语言与长度后再调用 native库。首次录音唤醒，空闲释放模型进程但保留缓存；取消活动任务停止其进程树。
4. 插入前核对发起时的会话、草稿版本和输入目标；用户期间编辑或切换会话时保留转写结果供显式插入，不覆盖新草稿。麦克风取消、空音频、无识别文本和模型故障分别反馈。
5. 只持久化模型资源状态与用户配置，录音经本机IPC/内存处理，不保存为会话附件或外发。平台支持按已验证native包矩阵展示，不把未验证Windows ARM64/Linux musl标为可用。
6. 更新打包白名单及原生库资源定位，使用静态输入槽和设置槽完成准备进度、资源来源与错误恢复；卸载/退出关闭录音与worker，不能依赖插件安装器下载自身运行依赖。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 无缓存启动不访问模型源，用户准备后按固定校验加载；重启无需再次下载，篡改缓存后不能被报告就绪。
2. 使用许可清楚的短WAV跑真实本地推理，验证有文本且无云请求；缺少模型环境的普通测试与原生集成验收分开报告。
3. 录音、停止、取消与空音频状态正确；取消排队任务不执行，取消活动worker后下一次可重新唤醒。
4. 转写期间修改草稿或切换会话，结果不会覆盖或插入错误位置；显式插入后仍需用户点击发送。
5. 下载失败/离线资源/不支持平台/麦克风拒绝都有恢复入口；只依赖基础轮，不要求PTC、MCP或插件管理。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p17"></a>

### P17 · 显式 Git worktree 会话工作区

DSH 固定证据：[packages/experimental/worktree/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/src/index.ts)；[packages/experimental/worktree/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/README.md)；[packages/experimental/worktree/tests/worktree.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/tests/worktree.spec.ts)；[packages/experimental/worktree/tests/checkout-safety.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/tests/checkout-safety.spec.ts)；[packages/experimental/tool-worktree/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-worktree/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P17：显式 Git worktree 会话工作区。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前项目资料目录用于授权导入，没有Git检出或worktree会话绑定。session-fork.ts 复制对话事实也不等于还原文件。本轮为用户显式选择独立检出，不改变所有子Agent默认工作目录或强制每轮创建分支。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
会话存储专项已删，保留的 journal 用例只证明日志追加/回放；当前没有 Git worktree 测试。需在自行创建的临时 Git 仓库核验真实检出与授权，不能把日志测试当作 worktree 恢复证据。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/local-files.ts
- apps/desktop/src/session-fork.ts
- apps/desktop/src/session-manager.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/src/session-task-store.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/tests/worktree.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/tests/checkout-safety.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-worktree/README.md

已裁决技术：使用宿主 Git CLI，经 B12 控制进程；不新增 Git SDK，不内置安装Git，不依赖Forge、PTY或工作区Diff功能轮。

实现范围与接口：
1. 在新会话工作区选择中加入显式worktree选项，并注册创建/进入工具；输入已有仓库、合法起点及可选名称，返回实际path/branch。沿DSH规则生成名称，不让UI推算固定目录或分支。
2. 以基础工作目录契约绑定Session，创建成功后才发布绑定；明确从选定提交创建，不暗中搬运主工作树未提交修改。检查已有目录、分支冲突与Git错误，不自动清理用户文件来完成创建。
3. worktree 创建/restore 的目标和共享 Git 管理目录必须已经在当前许可范围内，缺失授权先走 B09。绑定只改变该 Session 的 cwd/检出上下文，不自动扩大 sandbox 可写根；确需改权限时显式确认。多个 Session 不共享可变 cwd；Git 调用禁用仓库 clean/smudge/process filters 和 lazy fetch，避免配置触发额外代码或网络。
4. 持久化仓库、检出路径、分支和 baseCommit；恢复核验目录及 Git 身份。缺失检出按 DSH restore 入口处理，先满足权限和安全检出条件，不能通过重新 checkout 覆盖其他目录或把历史 prompt 自动重跑。
5. 资源面板显示当前路径、分支、baseCommit 与缺失状态，支持显式切换回原目录。结束会话、离开检出和 Fork 对话都保留文件；固定源码没有此轮需要复刻的通用检出删除操作，不新增自动删除、强制清理或文件回滚。
6. 同一基础模块内完成工具、设置/选择入口、工作目录绑定和必要验证；不加入PR、自动提交、push、merge或逐Agent自动隔离，避免与独立Forge及变化展示轮产生前置关系。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 在临时真实Git仓库创建worktree并启动会话，验证实际分支/path和文件读写范围；主工作树未提交文件保持原样。
2. 已有分支、已存在非空目录、非法起点和Git不可用均明确失败，不遗留被当作可用的绑定。
3. 两个 Session 的 cwd 各自独立；新目标未授权时创建/restore 被拒绝或进入审批，绑定本身不扩权限。带 Git filter/lazy-fetch 配置的仓库不得触发测试脚本或网络。
4. 重启恢复 path/branch/baseCommit；检出缺失时只按明确恢复动作和当前权限恢复，不自动执行旧会话输入。
5. 离开、切换和结束会话不删除检出或未提交文件；没有 Forge、工作区摘要或 PTC 模块仍能创建、使用与恢复检出。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P17 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P17；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p17-review"></a>

#### 独立检验提示词 · P17

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P17：显式 Git worktree 会话工作区。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前项目资料目录用于授权导入，没有Git检出或worktree会话绑定。session-fork.ts 复制对话事实也不等于还原文件。本轮为用户显式选择独立检出，不改变所有子Agent默认工作目录或强制每轮创建分支。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
会话存储专项已删，保留的 journal 用例只证明日志追加/回放；当前没有 Git worktree 测试。需在自行创建的临时 Git 仓库核验真实检出与授权，不能把日志测试当作 worktree 恢复证据。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/local-files.ts
- apps/desktop/src/session-fork.ts
- apps/desktop/src/session-manager.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/src/session-task-store.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/tests/worktree.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/tests/checkout-safety.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-worktree/README.md

已裁决技术与边界：使用宿主 Git CLI，经 B12 控制进程；不新增 Git SDK，不内置安装Git，不依赖Forge、PTY或工作区Diff功能轮。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 在新会话工作区选择中加入显式worktree选项，并注册创建/进入工具；输入已有仓库、合法起点及可选名称，返回实际path/branch。沿DSH规则生成名称，不让UI推算固定目录或分支。
2. 以基础工作目录契约绑定Session，创建成功后才发布绑定；明确从选定提交创建，不暗中搬运主工作树未提交修改。检查已有目录、分支冲突与Git错误，不自动清理用户文件来完成创建。
3. worktree 创建/restore 的目标和共享 Git 管理目录必须已经在当前许可范围内，缺失授权先走 B09。绑定只改变该 Session 的 cwd/检出上下文，不自动扩大 sandbox 可写根；确需改权限时显式确认。多个 Session 不共享可变 cwd；Git 调用禁用仓库 clean/smudge/process filters 和 lazy fetch，避免配置触发额外代码或网络。
4. 持久化仓库、检出路径、分支和 baseCommit；恢复核验目录及 Git 身份。缺失检出按 DSH restore 入口处理，先满足权限和安全检出条件，不能通过重新 checkout 覆盖其他目录或把历史 prompt 自动重跑。
5. 资源面板显示当前路径、分支、baseCommit 与缺失状态，支持显式切换回原目录。结束会话、离开检出和 Fork 对话都保留文件；固定源码没有此轮需要复刻的通用检出删除操作，不新增自动删除、强制清理或文件回滚。
6. 同一基础模块内完成工具、设置/选择入口、工作目录绑定和必要验证；不加入PR、自动提交、push、merge或逐Agent自动隔离，避免与独立Forge及变化展示轮产生前置关系。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 在临时真实Git仓库创建worktree并启动会话，验证实际分支/path和文件读写范围；主工作树未提交文件保持原样。
2. 已有分支、已存在非空目录、非法起点和Git不可用均明确失败，不遗留被当作可用的绑定。
3. 两个 Session 的 cwd 各自独立；新目标未授权时创建/restore 被拒绝或进入审批，绑定本身不扩权限。带 Git filter/lazy-fetch 配置的仓库不得触发测试脚本或网络。
4. 重启恢复 path/branch/baseCommit；检出缺失时只按明确恢复动作和当前权限恢复，不自动执行旧会话输入。
5. 离开、切换和结束会话不删除检出或未提交文件；没有 Forge、工作区摘要或 PTC 模块仍能创建、使用与恢复检出。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p18"></a>

### P18 · GitHub Forge 的 PR 绑定、状态、Diff 与显式操作

DSH 固定证据：[packages/experimental/forge-github/src/provider.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/src/provider.ts)；[packages/experimental/forge-github/src/gh.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/src/gh.ts)；[packages/experimental/forge-github/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/README.md)；[packages/experimental/forge-github/tests/gh.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/tests/gh.spec.ts)；[packages/experimental/forge-session/src/references.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-session/src/references.ts)；[packages/experimental/forge-session/tests/references.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-session/tests/references.spec.ts)；[packages/experimental/client-ui-forge/tests/diff.host.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-forge/tests/diff.host.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P18：GitHub Forge 的 PR 绑定、状态、Diff 与显式操作。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前没有仓库远端识别、PR引用或GitHub provider；现有资源页主要显示分析Artifact和子会话。只读外链打开不能代表PR集成。本轮应能直接在普通Git目录运行，不要求先创建worktree。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 gh、PR 或 Forge 专项；单测及 server 同步集成都不涉及 GitHub。以本次临时 Git 工作区和受控 gh 边界核验本轮；真实远端写入另需明确授权，不新增一套远程服务回归矩阵。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/resource-workspace.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/src/session-events.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/src/provider.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/src/gh.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/tests/gh.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-session/src/references.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-session/tests/references.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-forge/tests/diff.host.spec.ts

已裁决技术：使用用户已安装并登录的宿主Git/gh CLI，复用B12进程能力；可用已批准execa，不引入Octokit、不安装gh、不要求worktree。

实现范围与接口：
1. 解析当前普通Git目录的remote/branch，支持显式PR URL或编号绑定Session；GitHub Enterprise仅访问已配置host。无PR、未登录、CLI缺失、仓库不支持分别显示，不能自动登录或修改remote。
2. 通过gh auth status及gh api读取PR，复用gh自身凭据存储，清洗TOKEN等继承变量；同host批量查询到期PR的状态、检查、评审、mergeability和未解决评论，不把轮询当模型请求。
3. Session中持久化稳定PR引用与显式绑定/解绑事实；远端状态是可刷新观察，带更新时间及错误状态，不以旧成功缓存掩盖认证失效。面板打开/关闭管理订阅，避免无消费者仍无限轮询。
4. 提供PR摘要、远端文件Diff和固定commit文件读取，使用完整SHA及已验证路径；大文件、二进制、缺失内容与限流有明确反馈。使用本轮自己的Forge资源展示，不调用其他功能轮的工作区变化摘要。
5. 支持用户显式标记ready和选择允许的合并方法；合并携带观察到的expected head SHA，变化时返回stale并刷新。沿B09核对权限，不自动启用auto-merge、加入merge queue、删除分支或代用户提交push。
6. UI通过静态资源槽完整呈现绑定、刷新、检查/评审、Diff及操作结果；失败不推断远端未变化，重新读取实际PR。基础模块加本模块即可在普通仓库验收，worktree只作为未来同样的cwd输入。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 真实临时Git仓库配合受控gh可执行fixture验证remote解析、绑定和命令参数；无worktree时PR面板仍正常工作。
2. 覆盖未安装、未认证、企业host未批准、限流和部分GraphQL失败；错误不覆盖已保存引用或泄漏凭据。
3. 读取固定SHA的文本Diff/文件，大输出与错误路径被限制；历史绑定重启后保留且状态重新刷新。
4. 显式ready/merge携带正确PR与head SHA，head变化拒绝合并；命令记录不包含自动提交、push、删分支或入队操作。
5. 在专用测试仓库完成可选真实gh只读验收；远端写操作仅在明确授权测试仓库执行，未执行须报告，不用mock声称远端合并验证。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P18 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P18；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p18-review"></a>

#### 独立检验提示词 · P18

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P18：GitHub Forge 的 PR 绑定、状态、Diff 与显式操作。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B09 调用绑定的操作权限审批；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前没有仓库远端识别、PR引用或GitHub provider；现有资源页主要显示分析Artifact和子会话。只读外链打开不能代表PR集成。本轮应能直接在普通Git目录运行，不要求先创建worktree。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 gh、PR 或 Forge 专项；单测及 server 同步集成都不涉及 GitHub。以本次临时 Git 工作区和受控 gh 边界核验本轮；真实远端写入另需明确授权，不新增一套远程服务回归矩阵。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/resource-workspace.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/src/session-events.ts
- apps/desktop/test/session-journal.test.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/src/provider.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/src/gh.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-github/tests/gh.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-session/src/references.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-session/tests/references.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-forge/tests/diff.host.spec.ts

已裁决技术与边界：使用用户已安装并登录的宿主Git/gh CLI，复用B12进程能力；可用已批准execa，不引入Octokit、不安装gh、不要求worktree。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 解析当前普通Git目录的remote/branch，支持显式PR URL或编号绑定Session；GitHub Enterprise仅访问已配置host。无PR、未登录、CLI缺失、仓库不支持分别显示，不能自动登录或修改remote。
2. 通过gh auth status及gh api读取PR，复用gh自身凭据存储，清洗TOKEN等继承变量；同host批量查询到期PR的状态、检查、评审、mergeability和未解决评论，不把轮询当模型请求。
3. Session中持久化稳定PR引用与显式绑定/解绑事实；远端状态是可刷新观察，带更新时间及错误状态，不以旧成功缓存掩盖认证失效。面板打开/关闭管理订阅，避免无消费者仍无限轮询。
4. 提供PR摘要、远端文件Diff和固定commit文件读取，使用完整SHA及已验证路径；大文件、二进制、缺失内容与限流有明确反馈。使用本轮自己的Forge资源展示，不调用其他功能轮的工作区变化摘要。
5. 支持用户显式标记ready和选择允许的合并方法；合并携带观察到的expected head SHA，变化时返回stale并刷新。沿B09核对权限，不自动启用auto-merge、加入merge queue、删除分支或代用户提交push。
6. UI通过静态资源槽完整呈现绑定、刷新、检查/评审、Diff及操作结果；失败不推断远端未变化，重新读取实际PR。基础模块加本模块即可在普通仓库验收，worktree只作为未来同样的cwd输入。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 真实临时Git仓库配合受控gh可执行fixture验证remote解析、绑定和命令参数；无worktree时PR面板仍正常工作。
2. 覆盖未安装、未认证、企业host未批准、限流和部分GraphQL失败；错误不覆盖已保存引用或泄漏凭据。
3. 读取固定SHA的文本Diff/文件，大输出与错误路径被限制；历史绑定重启后保留且状态重新刷新。
4. 显式ready/merge携带正确PR与head SHA，head变化拒绝合并；命令记录不包含自动提交、push、删分支或入队操作。
5. 在专用测试仓库完成可选真实gh只读验收；远端写操作仅在明确授权测试仓库执行，未执行须报告，不用mock声称远端合并验证。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p19"></a>

### P19 · 顶层会话逐轮工作区变化摘要

DSH 固定证据：[packages/deliverables/workspace-changes/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/index.ts)；[packages/deliverables/workspace-changes/src/recorder.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/recorder.ts)；[packages/deliverables/workspace-changes/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/README.md)；[packages/deliverables/workspace-changes/tests/plugin.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/plugin.spec.ts)；[packages/deliverables/workspace-changes/tests/git.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/git.spec.ts)；[packages/deliverables/workspace-changes/tests/capture.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/capture.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P19：顶层会话逐轮工作区变化摘要。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
change-impact.ts 处理的是分析输入与成果失效，不是代码工作树Diff；artifact-store 的报告版本也不是工作区快照。本轮需基于基础文件工具与真实Git记录顶层会话轮次变化，不复用分析业务状态冒充文件审计。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有逐轮文件变化摘要专项；journal 与分析导出检查不能证明轮前/轮后捕获。使用真实临时工作目录和基础阶段可等待钩子核验变化，不恢复旧会话/文件故障矩阵。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/change-impact.ts
- apps/desktop/src/artifact-store.ts
- apps/desktop/src/session-events.ts
- apps/desktop/src/resource-workspace.ts
- apps/desktop/test/artifact.test.ts
- apps/desktop/test/session-journal.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/recorder.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/plugin.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/git.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/capture.spec.ts

已裁决技术：使用宿主Git CLI、B11文件工具前后捕获和已有React资源槽；不引入外部Diff服务，不依赖worktree、Forge或PTC功能轮。

实现范围与接口：
1. 仅对顶层 Session 在 B03 可等待 beforeTurn/afterTurn 阶段捕获基线与结果，排除 delegated/subagent 的重复摘要；首个模型效果必须在基线观察完成后。无 Git 内容捕获使用 B07 beforeExecute/afterExecute 与 B11 实际文件目标，不修改核心生命周期，不将摘要故障转成模型失败。
2. Git可用时比较轮次前后工作树状态，包含已跟踪和符合DSH捕获范围的变化；预先存在修改属于基线。不要提交、stash、checkout或reset用户目录，捕获过程只读工作树并使用独立临时资料。
3. 无Git或Git不可用时依赖B11文件工具的修改前后内容记录；Shell/Node等未走文件工具的变更可能不可见，返回捕获范围/不可用原因而非空摘要等于无变化。工具自带Diff仍是独立持久结果。
4. 返回本轮新增、修改、删除文件及可读Diff，二进制、超大文件与无法读取内容保留元数据和原因。多个actor/人类同时改目录时只展示区间观察，不推断每行唯一作者。
5. 按DSH保持轮次摘要与比较数据属于当前Host/Session生命周期，dispose时清理；会话日志只保存轮次索引事实，重启后不可用的Diff明确标记，不默默扩展为不可变审计库。
6. 在本轮回答资源槽增加变化数量、文件列表和Diff，工具记录中的文件Diff可单独打开；Fork不还原文件。本轮不提供一键回滚、自动worktree、PR信息或逐Agent变化归属。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 真实临时Git仓库在一轮中通过文件工具和Shell修改文件，检查新增/修改/删除摘要；轮前已有修改不被当作本轮新增。
2. 无Git时文件工具修改有摘要，纯Shell修改显示捕获能力限制；Git故障不把Agent已经成功的回答改成失败。
3. 子Agent独立轮次不产生重复顶层摘要；共享目录外部修改被描述为区间变化，没有虚构作者标签。
4. 二进制、过大文件、文件被删除及读取失败均可展示文件条目和原因，不因一个文件丢掉整个摘要。
5. dispose/重启后Host临时Diff不可读并准确提示，工具持久Diff历史仍可读；无worktree/Forge模块时界面和验收都可运行。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P19 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P19；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p19-review"></a>

#### 独立检验提示词 · P19

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P19：顶层会话逐轮工作区变化摘要。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
change-impact.ts 处理的是分析输入与成果失效，不是代码工作树Diff；artifact-store 的报告版本也不是工作区快照。本轮需基于基础文件工具与真实Git记录顶层会话轮次变化，不复用分析业务状态冒充文件审计。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有逐轮文件变化摘要专项；journal 与分析导出检查不能证明轮前/轮后捕获。使用真实临时工作目录和基础阶段可等待钩子核验变化，不恢复旧会话/文件故障矩阵。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/change-impact.ts
- apps/desktop/src/artifact-store.ts
- apps/desktop/src/session-events.ts
- apps/desktop/src/resource-workspace.ts
- apps/desktop/test/artifact.test.ts
- apps/desktop/test/session-journal.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/recorder.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/plugin.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/git.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/capture.spec.ts

已裁决技术与边界：使用宿主Git CLI、B11文件工具前后捕获和已有React资源槽；不引入外部Diff服务，不依赖worktree、Forge或PTC功能轮。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 仅对顶层 Session 在 B03 可等待 beforeTurn/afterTurn 阶段捕获基线与结果，排除 delegated/subagent 的重复摘要；首个模型效果必须在基线观察完成后。无 Git 内容捕获使用 B07 beforeExecute/afterExecute 与 B11 实际文件目标，不修改核心生命周期，不将摘要故障转成模型失败。
2. Git可用时比较轮次前后工作树状态，包含已跟踪和符合DSH捕获范围的变化；预先存在修改属于基线。不要提交、stash、checkout或reset用户目录，捕获过程只读工作树并使用独立临时资料。
3. 无Git或Git不可用时依赖B11文件工具的修改前后内容记录；Shell/Node等未走文件工具的变更可能不可见，返回捕获范围/不可用原因而非空摘要等于无变化。工具自带Diff仍是独立持久结果。
4. 返回本轮新增、修改、删除文件及可读Diff，二进制、超大文件与无法读取内容保留元数据和原因。多个actor/人类同时改目录时只展示区间观察，不推断每行唯一作者。
5. 按DSH保持轮次摘要与比较数据属于当前Host/Session生命周期，dispose时清理；会话日志只保存轮次索引事实，重启后不可用的Diff明确标记，不默默扩展为不可变审计库。
6. 在本轮回答资源槽增加变化数量、文件列表和Diff，工具记录中的文件Diff可单独打开；Fork不还原文件。本轮不提供一键回滚、自动worktree、PR信息或逐Agent变化归属。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 真实临时Git仓库在一轮中通过文件工具和Shell修改文件，检查新增/修改/删除摘要；轮前已有修改不被当作本轮新增。
2. 无Git时文件工具修改有摘要，纯Shell修改显示捕获能力限制；Git故障不把Agent已经成功的回答改成失败。
3. 子Agent独立轮次不产生重复顶层摘要；共享目录外部修改被描述为区间变化，没有虚构作者标签。
4. 二进制、过大文件、文件被删除及读取失败均可展示文件条目和原因，不因一个文件丢掉整个摘要。
5. dispose/重启后Host临时Diff不可读并准确提示，工具持久Diff历史仍可读；无worktree/Forge模块时界面和验收都可运行。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p20"></a>

### P20 · 历史位置分支与新建会话

DSH 固定证据：[packages/api/session-controller/src/commands.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts)；[packages/core/session/src/fork.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/fork.ts)；[packages/core/session/tests/fork.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/tests/fork.spec.ts)；[packages/api/session-controller/tests/commands-create-fork.host.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/commands-create-fork.host.spec.ts)；[packages/api/session-controller/tests/session-fork.host.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/session-fork.host.spec.ts)；[docs/upgrade-guide/v0.2.1-rc.3/independent-session-forks/guide.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/independent-session-forks/guide.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P20：历史位置分支与新建会话。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 session-fork 已能从完成轮次派生，会话重命名、置顶、归档、搜索、排序和分页也已存在。DSH 当前支持精确事件前缀 fork，缺省取最新完成 turn；不存在本轮需要照抄的原地 truncate/rollback API。原计划中的回退与重置因此收敛为选定前缀创建独立分支和新建空白 Session。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有会话存储/工作台历史管理专项；保留的 workbench-electron.ts 只做一次后续输入，不验证 fork、搜索或分页。session-journal.test.ts 只覆盖日志底层。历史功能仍由现有 session-manager/session-fork 等实现提供，不按已删测试清单补回。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/session-fork.ts
- apps/desktop/src/session-manager.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/src/session-task-store.ts
- apps/desktop/src/session-search.ts
- apps/renderer/src/session-fork.tsx
- apps/renderer/src/session-actions.tsx
- apps/renderer/src/use-conversation-history.ts
- packages/shared/src/session-manager.ts
- packages/shared/src/session-log.ts
- apps/desktop/test/session-journal.test.ts
- apps/server/test/workbench-electron.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/fork.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/tests/fork.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/commands-create-fork.host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/session-fork.host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/independent-session-forks/guide.md

已裁决技术：沿用现有 Session 存储、IPC、React 会话菜单和 B03 日志，不新增 Git/文件快照系统；独立分支的历史复制与附件引用遵守基础事件契约。

实现范围与接口：
1. 将 fork 输入扩展为可选 atSeq，明确 inclusive 前缀；省略时选择最新完成 turn，非法、越界或没有可选前缀返回明确错误。来源可为可读取的已持久化 Session，不以是否当前打开代替可用性检查。
2. 依据 DSH buildForkSeed 复制精确历史前缀、记录 inheritedEventCount，并为开放 turn/tool 等补充所需的合成闭合事件。分支拥有自己的完整日志与后续事件，不能以运行时回读父日志替代独立持久化。
3. 继承来源 cwd/工作区和允许继承的 agent 配置，新分支使用当前默认模型选择；不复制运行中的执行句柄、未消费 Inbox、审批或子进程。子 Agent 历史派生为普通会话时按来源祖先解析工作区。
4. 在历史位置提供从这里分支，并保留已有最新完成轮次分支入口；新建会话使用 B03 空白 Session 创建/复用规则。原会话与用户文件不变，不新增原地日志截断、文件回滚、清空同一 Session 或对话重置伪实现。
5. 保留现有重命名、置顶、归档、排序、搜索与分页，不为制造 diff 重写；只调整必要的可用条件和派生后导航。通过现有入口或本次临时复现验收，不要求新建场景文件；以自己的历史夹具验证菜单、分支和重启，不依赖其他 P 轮。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 完成 turn 边界和开放事件边界均可分支，所得日志前缀、闭合事件与 inheritedEventCount 正确，来源日志逐字节不变。
2. 在新分支继续对话不会追加到来源；移除来源应用存储记录后新分支仍能独立读取自己的完整历史。
3. 缺省分支、无完成 turn、非法 atSeq 和不可访问来源均通过实际服务验证，错误不产生幽灵会话；不要求为每种输入单建测试。
4. 新建得到空白会话，原会话可继续打开；文件哨兵不被任何历史操作改写，运行句柄和待处理交互不跨分支复制。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，完成历史定位、分支、续聊、重启和原有管理操作的回归验收。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P20 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P20；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p20-review"></a>

#### 独立检验提示词 · P20

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P20：历史位置分支与新建会话。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B05 DSH Stop 与取消收敛后的再次唤醒；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 session-fork 已能从完成轮次派生，会话重命名、置顶、归档、搜索、排序和分页也已存在。DSH 当前支持精确事件前缀 fork，缺省取最新完成 turn；不存在本轮需要照抄的原地 truncate/rollback API。原计划中的回退与重置因此收敛为选定前缀创建独立分支和新建空白 Session。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有会话存储/工作台历史管理专项；保留的 workbench-electron.ts 只做一次后续输入，不验证 fork、搜索或分页。session-journal.test.ts 只覆盖日志底层。历史功能仍由现有 session-manager/session-fork 等实现提供，不按已删测试清单补回。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/session-fork.ts
- apps/desktop/src/session-manager.ts
- apps/desktop/src/session-journal.ts
- apps/desktop/src/session-task-store.ts
- apps/desktop/src/session-search.ts
- apps/renderer/src/session-fork.tsx
- apps/renderer/src/session-actions.tsx
- apps/renderer/src/use-conversation-history.ts
- packages/shared/src/session-manager.ts
- packages/shared/src/session-log.ts
- apps/desktop/test/session-journal.test.ts
- apps/server/test/workbench-electron.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/fork.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/tests/fork.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/commands-create-fork.host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/session-fork.host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/independent-session-forks/guide.md

已裁决技术与边界：沿用现有 Session 存储、IPC、React 会话菜单和 B03 日志，不新增 Git/文件快照系统；独立分支的历史复制与附件引用遵守基础事件契约。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 将 fork 输入扩展为可选 atSeq，明确 inclusive 前缀；省略时选择最新完成 turn，非法、越界或没有可选前缀返回明确错误。来源可为可读取的已持久化 Session，不以是否当前打开代替可用性检查。
2. 依据 DSH buildForkSeed 复制精确历史前缀、记录 inheritedEventCount，并为开放 turn/tool 等补充所需的合成闭合事件。分支拥有自己的完整日志与后续事件，不能以运行时回读父日志替代独立持久化。
3. 继承来源 cwd/工作区和允许继承的 agent 配置，新分支使用当前默认模型选择；不复制运行中的执行句柄、未消费 Inbox、审批或子进程。子 Agent 历史派生为普通会话时按来源祖先解析工作区。
4. 在历史位置提供从这里分支，并保留已有最新完成轮次分支入口；新建会话使用 B03 空白 Session 创建/复用规则。原会话与用户文件不变，不新增原地日志截断、文件回滚、清空同一 Session 或对话重置伪实现。
5. 保留现有重命名、置顶、归档、排序、搜索与分页，不为制造 diff 重写；只调整必要的可用条件和派生后导航。通过现有入口或本次临时复现验收，不要求新建场景文件；以自己的历史夹具验证菜单、分支和重启，不依赖其他 P 轮。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 完成 turn 边界和开放事件边界均可分支，所得日志前缀、闭合事件与 inheritedEventCount 正确，来源日志逐字节不变。
2. 在新分支继续对话不会追加到来源；移除来源应用存储记录后新分支仍能独立读取自己的完整历史。
3. 缺省分支、无完成 turn、非法 atSeq 和不可访问来源均通过实际服务验证，错误不产生幽灵会话；不要求为每种输入单建测试。
4. 新建得到空白会话，原会话可继续打开；文件哨兵不被任何历史操作改写，运行句柄和待处理交互不跨分支复制。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，完成历史定位、分支、续聊、重启和原有管理操作的回归验收。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p21"></a>

### P21 · 模型目录自动刷新与选择器同步

DSH 固定证据：[packages/llm/llm-deepseek/src/models.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/src/models.ts)；[packages/llm/llm-deepseek/tests/listing-cache.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/tests/listing-cache.spec.ts)；[packages/llm/llm-deepseek/tests/listed-catalog.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/tests/listed-catalog.spec.ts)；[packages/llm/llm-pi-ai/src/models.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-pi-ai/src/models.ts)；[packages/llm/llm-pi-ai/tests/discovery.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-pi-ai/tests/discovery.spec.ts)；[packages/client/ui-settings-models/tests/model-list-catalog.client.spec.tsx](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-settings-models/tests/model-list-catalog.client.spec.tsx)；[docs/upgrade-guide/v0.2.1-rc.4/model-listing-refresh/guide.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.4/model-listing-refresh/guide.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P21：模型目录自动刷新与选择器同步。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 model-registry 支持多提供方、手工模型、默认选择和 discoverModels，模型配置已有输入模态、上下文及推理参数。与 DSH 当前差距是首次使用后的定时后台刷新、凭据与路由变更失效、保留最后成功目录以及打开中的选择器同步，而不是另造提供方配置页。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有模型目录自动刷新专项；旧 Pi 综合测试已删除，现有 workbench 不操作模型选择器。使用现存 model-registry 与本次受控 listing 服务核验刷新，不为每个模型/计时组合新建测试。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/model-registry.ts
- apps/desktop/src/model-ipc.ts
- apps/desktop/src/model-preload.ts
- apps/desktop/src/pi-model.ts
- apps/renderer/src/model-settings.tsx
- apps/renderer/src/execution-settings.tsx
- packages/shared/src/models.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/src/models.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/tests/listing-cache.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/tests/listed-catalog.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-pi-ai/src/models.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-pi-ai/tests/discovery.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-settings-models/tests/model-list-catalog.client.spec.tsx
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.4/model-listing-refresh/guide.md

已裁决技术：继续使用当前 pi-ai 与现有 OpenAI/Responses/Anthropic 适配、TypeBox 和 IPC；采用 DSH 缓存行为，不迁移为 DeepSeek 专属模型账户与网络接口。

实现范围与接口：
1. 为支持远程 listing 的提供方建立小型目录缓存，首次访问后默认每十分钟后台刷新，包括空闲时；maxAge=0 表示每次访问刷新且不启动定时器。无 listing 的提供方继续使用现有显式配置，不猜测未经支持的接口。
2. 缓存读取实时 provider/baseURL/凭据配置，配置变化后取消或失效旧任务，删除提供方或关闭应用时停止定时器并等待活动请求结束；旧配置晚到的返回不能覆盖新目录。
3. 刷新失败保留最后成功模型目录及 badge 元数据，提供可重试状态；刷新成功替换 listing 元数据，字段缺省或 null 可以清除旧 badge。手工配置的模型覆盖、排序和能力参数按现有优先级保留。
4. 通过专用模型目录变更事件接线主进程、preload 和已打开的选择器，显示 loading/失败/最后更新并提供手动刷新。只更新受影响提供方，不刷新整页或清空用户正编辑的配置。
5. 刷新后不静默改选模型；已选模型失效应明确提示，并通过 B03 模型准备 hook 在调用前检查。模型切换与默认值持久化沿现有入口，避免另建会话状态。通过现有入口或本次临时复现验收，不要求新建场景文件；自带本地模拟 listing 服务及目录变更，不依赖其他 P 轮。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 用可控制计时器与真实缓存实现验证首次使用、十分钟空闲刷新、maxAge=0、手动刷新及 dispose，无等待十分钟的慢测试。
2. 远端失败保留上一目录；下一次成功新增/删除模型并正确清除省略或 null badge，打开中的选择器立即变化。
3. 请求未完成时修改 baseURL 或凭据、删除提供方，旧结果不能覆盖新状态，关闭后无继续请求和事件泄漏。
4. 手工模型、排序及现有三类 API 适配不回归；当前模型下线不会暗中改选，下一次调用给出明确可修复错误。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，在 Electron 中验证目录刷新与选择器更新，不需要真实付费 key。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P21 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P21；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p21-review"></a>

#### 独立检验提示词 · P21

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P21：模型目录自动刷新与选择器同步。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 model-registry 支持多提供方、手工模型、默认选择和 discoverModels，模型配置已有输入模态、上下文及推理参数。与 DSH 当前差距是首次使用后的定时后台刷新、凭据与路由变更失效、保留最后成功目录以及打开中的选择器同步，而不是另造提供方配置页。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有模型目录自动刷新专项；旧 Pi 综合测试已删除，现有 workbench 不操作模型选择器。使用现存 model-registry 与本次受控 listing 服务核验刷新，不为每个模型/计时组合新建测试。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/model-registry.ts
- apps/desktop/src/model-ipc.ts
- apps/desktop/src/model-preload.ts
- apps/desktop/src/pi-model.ts
- apps/renderer/src/model-settings.tsx
- apps/renderer/src/execution-settings.tsx
- packages/shared/src/models.ts
- apps/desktop/src/pi-runtime-host.ts
- apps/desktop/test/fixtures/pi.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/ipc-registration.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/src/models.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/tests/listing-cache.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/tests/listed-catalog.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-pi-ai/src/models.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-pi-ai/tests/discovery.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-settings-models/tests/model-list-catalog.client.spec.tsx
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.4/model-listing-refresh/guide.md

已裁决技术与边界：继续使用当前 pi-ai 与现有 OpenAI/Responses/Anthropic 适配、TypeBox 和 IPC；采用 DSH 缓存行为，不迁移为 DeepSeek 专属模型账户与网络接口。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 为支持远程 listing 的提供方建立小型目录缓存，首次访问后默认每十分钟后台刷新，包括空闲时；maxAge=0 表示每次访问刷新且不启动定时器。无 listing 的提供方继续使用现有显式配置，不猜测未经支持的接口。
2. 缓存读取实时 provider/baseURL/凭据配置，配置变化后取消或失效旧任务，删除提供方或关闭应用时停止定时器并等待活动请求结束；旧配置晚到的返回不能覆盖新目录。
3. 刷新失败保留最后成功模型目录及 badge 元数据，提供可重试状态；刷新成功替换 listing 元数据，字段缺省或 null 可以清除旧 badge。手工配置的模型覆盖、排序和能力参数按现有优先级保留。
4. 通过专用模型目录变更事件接线主进程、preload 和已打开的选择器，显示 loading/失败/最后更新并提供手动刷新。只更新受影响提供方，不刷新整页或清空用户正编辑的配置。
5. 刷新后不静默改选模型；已选模型失效应明确提示，并通过 B03 模型准备 hook 在调用前检查。模型切换与默认值持久化沿现有入口，避免另建会话状态。通过现有入口或本次临时复现验收，不要求新建场景文件；自带本地模拟 listing 服务及目录变更，不依赖其他 P 轮。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 用可控制计时器与真实缓存实现验证首次使用、十分钟空闲刷新、maxAge=0、手动刷新及 dispose，无等待十分钟的慢测试。
2. 远端失败保留上一目录；下一次成功新增/删除模型并正确清除省略或 null badge，打开中的选择器立即变化。
3. 请求未完成时修改 baseURL 或凭据、删除提供方，旧结果不能覆盖新状态，关闭后无继续请求和事件泄漏。
4. 手工模型、排序及现有三类 API 适配不回归；当前模型下线不会暗中改选，下一次调用给出明确可修复错误。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，在 Electron 中验证目录刷新与选择器更新，不需要真实付费 key。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p22"></a>

### P22 · 持久图片附件与请求规格化

DSH 固定证据：[packages/attachment/attachment/src/admission.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment/src/admission.ts)；[packages/attachment/attachment-local/src/normalization.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/src/normalization.ts)；[packages/attachment/attachment-local/src/request-image.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/src/request-image.ts)；[packages/attachment/attachment-local/tests/normalization-verification.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/tests/normalization-verification.spec.ts)；[packages/attachment/attachment-local/tests/request-image-verification.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/tests/request-image-verification.spec.ts)；[packages/attachment/attachment-local/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/README.md)；[packages/api/session-controller/tests/commands-queue-attachment.host.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/commands-queue-attachment.host.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P22：持久图片附件与请求规格化。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 chat-image 与附件 UI 只接受 PNG/JPEG，默认最多四张、总量 1 MiB、4096 像素边长，已有准备凭据和草稿恢复。DSH 支持 PNG/JPEG/WebP/GIF，接纳前归一化、内容寻址持久化、历史校验读取与按模型 route 投影；本轮只负责图片，不要求外部 Skills 或高级预览。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
图片/草稿/流展示专项已精简，当前 task-submission.test.ts 只检查提交命令身份，不构成图片解码、缓存或模型投影覆盖。保留图片产品实现，按实际文件到 provider 请求链验证；不能因此恢复旧输入专项套件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/chat-image.ts
- apps/desktop/src/chat-service.ts
- apps/desktop/src/chat-ipc.ts
- apps/desktop/src/chat-preload.ts
- apps/desktop/src/pi-model.ts
- apps/renderer/src/chat-attachments.tsx
- apps/renderer/src/chat-attachment-state.ts
- apps/renderer/src/chat-input.tsx
- apps/renderer/src/task-submission.ts
- packages/shared/src/chat.ts
- packages/shared/src/models.ts
- apps/desktop/src/task-stream.ts
- apps/renderer/test/task-submission.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment/src/admission.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/src/normalization.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/src/request-image.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/tests/normalization-verification.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/tests/request-image-verification.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/commands-queue-attachment.host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm/src/content.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/src/read-image.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/tests/read-image.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts

已裁决技术：使用已明确批准的 sharp@0.35.5 实现 DSH 图片解码与归一化，保留 Electron/Node 文件能力；内容块通过 B07 结构化多模态协议接入现有 provider 适配。锁定目标平台原生包，不再采用 Pillow 替代路线。

实现范围与接口：
1. 接入选择、粘贴、拖放、移除、上传状态与失败保留草稿；支持 PNG/JPEG/WebP/GIF，校验真实格式、尺寸与声明。默认源限制对齐 DSH：单图 50 MiB、每条20张/200 MiB、6400万像素、单边65535；取消当前固定四张与1 MiB限制。
2. 应用 EXIF 方向、移除元数据/色彩配置、转为单帧8位 sRGB/sRGBA；规格化总像素2048×2048、长边8192、目标4 MiB，透明图 WebP、不透明图 JPEG，质量85/75/60，均超目标时保留最小结果。可证明已洁净且符合规格的输入保留原字节，处理并发限制为2。
3. 先完成整批接纳与不可变对象持久提交，再发布用户消息；持久图片内容块仅保存完整 ImageAttachmentRef 及必要显示信息，不内嵌图片 base64、提供方 URL 或私有存储路径，也不用这些值代替内容身份。内容去重，读取验证摘要/长度/格式/尺寸，收紧写入限制不破坏既有历史。
4. 每种模型 route 按规格生成确定性图片缓存，保持持久附件引用不变，请求投影不回写历史；缓存可重建，相同转换合并，取消不影响其他等待者。完整 ImageAttachmentRef 在 Host 授权范围按摘要/长度/格式/尺寸读取，不要求它曾出现在当前 Session；B11 提供当前执行环境的只读图片路径，可在模型请求描述中使用。工具调用参数、结果文本及展示元数据允许记录该执行路径并持久化；本机文件系统下可为对象的绝对存储路径，仍须遵守现有授权与只读约束，不要求统一改为 attachment://。删除单个会话不自动清理全局图片对象。
5. 仅在图片处理路径按需加载 sharp@0.35.5，不能在启动时提前初始化重型模块。将 sharp 及对应平台的 libvips/native 资源加入现有打包与包内容审计的明确白名单，保留禁止无关原生模块检查；开发环境成功不代表安装后可用，处理能力失败应返回可修复错误。
6. 图片接纳与模型切换串行裁决，不支持 image 的模型明确拒绝，消息和队列均无半提交；历史、重启和后续请求均使用同一引用。通过现有入口或本次临时复现验收，不要求新建场景文件；自带格式与损坏夹具，直接验证真实模型请求投影，不依赖 P21/P23。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 四种格式、EXIF旋转、透明、动画首帧、细长图和超限输入覆盖真实归一化；尺寸、alpha、质量策略与稳定错误符合契约。
2. 一张图片失败使整条消息不发布，原草稿可修复重试；限额覆盖已有引用与新上传的合计。
3. 同字节去重，合法完整引用可跨会话复用且不扫描历史归属；重启可读，错误摘要/尺寸、截断或替换对象失败，收紧接纳限制不破坏已有对象。
4. 不同 provider 规格生成独立缓存但持久引用不变；清缓存可再生，非图像模型和切换竞态不接纳图片消息。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，实测添加、失败修复、发送、历史重开与队列图片；日志扫描须区分持久图片内容块与工具操作记录：前者保存完整引用，不内嵌图片 base64、提供方 URL 或私有存储路径；后者可包含实际使用的只读执行路径，包括本机绝对存储路径。核对模型请求投影未将路径或图片字节回写为持久图片内容块，不以工具记录出现该路径本身判失败。
6. 运行 pnpm package:desktop 与包内容审计，从安装包实际加载 sharp 并解码、归一化图片；覆盖目标平台资源存在及架构匹配，缺失或损坏时明确失败，不临时下载另一套图片引擎。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P22 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P22；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p22-review"></a>

#### 独立检验提示词 · P22

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P22：持久图片附件与请求规格化。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B04 持久 Inbox、排队、插话与输入回执；B06 崩溃尾部修复与未知工具结果；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 chat-image 与附件 UI 只接受 PNG/JPEG，默认最多四张、总量 1 MiB、4096 像素边长，已有准备凭据和草稿恢复。DSH 支持 PNG/JPEG/WebP/GIF，接纳前归一化、内容寻址持久化、历史校验读取与按模型 route 投影；本轮只负责图片，不要求外部 Skills 或高级预览。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
图片/草稿/流展示专项已精简，当前 task-submission.test.ts 只检查提交命令身份，不构成图片解码、缓存或模型投影覆盖。保留图片产品实现，按实际文件到 provider 请求链验证；不能因此恢复旧输入专项套件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/chat-image.ts
- apps/desktop/src/chat-service.ts
- apps/desktop/src/chat-ipc.ts
- apps/desktop/src/chat-preload.ts
- apps/desktop/src/pi-model.ts
- apps/renderer/src/chat-attachments.tsx
- apps/renderer/src/chat-attachment-state.ts
- apps/renderer/src/chat-input.tsx
- apps/renderer/src/task-submission.ts
- packages/shared/src/chat.ts
- packages/shared/src/models.ts
- apps/desktop/src/task-stream.ts
- apps/renderer/test/task-submission.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment/src/admission.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/src/normalization.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/src/request-image.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/tests/normalization-verification.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/tests/request-image-verification.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment-local/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/commands-queue-attachment.host.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment/src/types.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm/src/content.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/src/read-image.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/tests/read-image.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts

已裁决技术与边界：使用已明确批准的 sharp@0.35.5 实现 DSH 图片解码与归一化，保留 Electron/Node 文件能力；内容块通过 B07 结构化多模态协议接入现有 provider 适配。锁定目标平台原生包，不再采用 Pillow 替代路线。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 接入选择、粘贴、拖放、移除、上传状态与失败保留草稿；支持 PNG/JPEG/WebP/GIF，校验真实格式、尺寸与声明。默认源限制对齐 DSH：单图 50 MiB、每条20张/200 MiB、6400万像素、单边65535；取消当前固定四张与1 MiB限制。
2. 应用 EXIF 方向、移除元数据/色彩配置、转为单帧8位 sRGB/sRGBA；规格化总像素2048×2048、长边8192、目标4 MiB，透明图 WebP、不透明图 JPEG，质量85/75/60，均超目标时保留最小结果。可证明已洁净且符合规格的输入保留原字节，处理并发限制为2。
3. 先完成整批接纳与不可变对象持久提交，再发布用户消息；持久图片内容块仅保存完整 ImageAttachmentRef 及必要显示信息，不内嵌图片 base64、提供方 URL 或私有存储路径，也不用这些值代替内容身份。内容去重，读取验证摘要/长度/格式/尺寸，收紧写入限制不破坏既有历史。
4. 每种模型 route 按规格生成确定性图片缓存，保持持久附件引用不变，请求投影不回写历史；缓存可重建，相同转换合并，取消不影响其他等待者。完整 ImageAttachmentRef 在 Host 授权范围按摘要/长度/格式/尺寸读取，不要求它曾出现在当前 Session；B11 提供当前执行环境的只读图片路径，可在模型请求描述中使用。工具调用参数、结果文本及展示元数据允许记录该执行路径并持久化；本机文件系统下可为对象的绝对存储路径，仍须遵守现有授权与只读约束，不要求统一改为 attachment://。删除单个会话不自动清理全局图片对象。
5. 仅在图片处理路径按需加载 sharp@0.35.5，不能在启动时提前初始化重型模块。将 sharp 及对应平台的 libvips/native 资源加入现有打包与包内容审计的明确白名单，保留禁止无关原生模块检查；开发环境成功不代表安装后可用，处理能力失败应返回可修复错误。
6. 图片接纳与模型切换串行裁决，不支持 image 的模型明确拒绝，消息和队列均无半提交；历史、重启和后续请求均使用同一引用。通过现有入口或本次临时复现验收，不要求新建场景文件；自带格式与损坏夹具，直接验证真实模型请求投影，不依赖 P21/P23。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 四种格式、EXIF旋转、透明、动画首帧、细长图和超限输入覆盖真实归一化；尺寸、alpha、质量策略与稳定错误符合契约。
2. 一张图片失败使整条消息不发布，原草稿可修复重试；限额覆盖已有引用与新上传的合计。
3. 同字节去重，合法完整引用可跨会话复用且不扫描历史归属；重启可读，错误摘要/尺寸、截断或替换对象失败，收紧接纳限制不破坏已有对象。
4. 不同 provider 规格生成独立缓存但持久引用不变；清缓存可再生，非图像模型和切换竞态不接纳图片消息。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，实测添加、失败修复、发送、历史重开与队列图片；日志扫描须区分持久图片内容块与工具操作记录：前者保存完整引用，不内嵌图片 base64、提供方 URL 或私有存储路径；后者可包含实际使用的只读执行路径，包括本机绝对存储路径。核对模型请求投影未将路径或图片字节回写为持久图片内容块，不以工具记录出现该路径本身判失败。
6. 运行 pnpm package:desktop 与包内容审计，从安装包实际加载 sharp 并解码、归一化图片；覆盖目标平台资源存在及架构匹配，缺失或损坏时明确失败，不临时下载另一套图片引擎。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p23"></a>

### P23 · 文件资源的丰富格式只读预览

DSH 固定证据：[packages/client/ui-sidebar-documentpreview/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/README.md)；[packages/client/ui-sidebar-documentpreview/tests/html-pack.client.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/html-pack.client.spec.ts)；[packages/client/ui-sidebar-documentpreview/tests/excel-body.client.spec.tsx](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/excel-body.client.spec.tsx)；[packages/client/ui-sidebar-documentpreview/tests/office-cache.client.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/office-cache.client.spec.ts)；[packages/client/ui-sidebar-documentpreview/tests/pdf-document.client.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/pdf-document.client.spec.ts)；[packages/document/office-to-pdf/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/src/index.ts)；[packages/document/office-to-pdf/tests/provider.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/tests/provider.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P23：文件资源的丰富格式只读预览。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前资源面板可读分页文本与 PNG/JPEG，已有安全 Markdown、代码高亮和数学渲染；分析型成果预览由 B02 移除，B15 只提供路径文件基础预览。与 DSH 差距是 Markdown/代码、HTML、其他常见图片、PDF、电子表格和 Office 的统一只读查看、取消刷新及转换错误呈现。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前 markdown-target.test.ts 只校验导航目标，不渲染 Markdown、HTML 或 Office；workbench-electron.ts 没有预览场景。以自带少量格式文件进行本次真实预览，不恢复历史布局/分页套件，也不把各格式变成全组合测试。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/resource-workspace.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/src/resource-preload.ts
- apps/renderer/src/resource-content.tsx
- apps/renderer/src/resource-workspace.tsx
- apps/renderer/src/resource-state.ts
- apps/renderer/src/safe-markdown.tsx
- apps/renderer/src/markdown-code.tsx
- apps/renderer/src/markdown-navigation.tsx
- packages/shared/src/resource-workspace.ts
- apps/renderer/test/markdown-target.test.ts
- apps/server/test/workbench-electron.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/html-pack.client.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/excel-body.client.spec.tsx
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/office-cache.client.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/pdf-document.client.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/tests/provider.spec.ts

已裁决技术：只用既有 React Markdown/lowlight/KaTeX、PapaParse、Electron 原生 PDF 能力与 B10 Pillow/openpyxl/LOKit；不新增 PDF.js、FortuneSheet、ExcelJS、SheetJS、DOMPurify 等生产依赖，不将 DSH 前端栈原样迁入。

实现范围与接口：
1. 向 B15 有限预览槽注册格式处理器；Markdown/代码分页，二进制按明确上限完整读取；资源身份包含 Session 与完整路径。同名不同目录不能复用内容，已知不可预览二进制显示类型和系统打开入口，不强行当 UTF-8。
2. 复用 Markdown/代码渲染和安全相对链接；图片支持 WebP/GIF/SVG。HTML 默认静态 CSP，无 Node/bridge；按 DSH Coding Tools 开关显式允许交互预览时，使用 sandbox=allow-scripts 且不含 allow-same-origin 的 opaque iframe。仅受控打包直接相对 .js/.css 资产（单项4MiB、合计32MiB、64项，以固定源码为准），不开放任意网络或主窗口导航；保留源码查看。
3. PDF 使用已批准 Electron 原生查看能力提供页码、缩放和文字选择；doc/docx/ppt/pptx 经 B10 LOKit 按需转换临时 PDF，缓存键含来源版本和转换器版本，支持超时/取消/缺字库提示。预览不下载引擎、不修改或登记临时输出。
4. xlsx 用内置 openpyxl 提取只读值/缓存公式及字体、填充、边框、数字格式、富文本、合并、行列尺寸、隐藏和冻结等 DSH 展示信息；xls 经 LOKit 临时转换。CSV/TSV 使用现有或按原锁恢复的 PapaParse，保留引号、多行、前导零和原始字符串。React 视图提供工作表与公式栏，按来源样式展示，不重算或执行链接；未呈现的图表/绘图清晰提示。
5. 沿 B15 加入格式选择、重新加载、loading/error/取消，关闭或换版本后晚到结果不得更新视图，转换缓存只存应用临时目录。通过现有入口或本次临时复现验收，不要求新建场景文件；夹具自带，不等待 P22 或 Office 生成轮；无需为了预览重写整个资源工作台。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 独立夹具覆盖 Markdown/代码、HTML、PDF、Office、xlsx/xls/CSV/TSV 和 WebP/GIF/SVG；不可支持格式有明确提示及系统打开。
2. 静态 HTML/SVG 不执行代码；交互开关开启后本地相对脚本可在 opaque iframe 更新界面，但不能调用 bridge、读任意本机文件、获得同源权限或导航主窗口。资产越界/超限失败且可看源码。
3. CSV 前导零、公式样文本、多行字段不强制转换；XLSX 样式、合并、隐藏、冻结、尺寸与数字格式对照独立夹具可见；公式显示缓存/缺失状态，不偷做重算。
4. Office/PDF 可翻页缩放，原生 PDF 保留文字选择；超时、缺引擎、缺字库、源文件变化、关闭中转换均不显示旧结果或修改源文件。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，检查实际预览内容与隔离行为，不依赖任一 Office 生成 Skill，也不新增未批准依赖。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- UI 行为须通过真实 Electron 验证，优先复用 B01 迁移后的已有 workbench 场景或本次真实操作/临时复现。仅已有场景 P23 时运行 pnpm --filter @workspace/desktop test:workbench --scenario P23；没有该编号时选择实际存在的相关场景，不为编号单建文件。不要 mock 掉 main/preload/实际状态提交，不要求别的功能场景先跑。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p23-review"></a>

#### 独立检验提示词 · P23

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P23：文件资源的丰富格式只读预览。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前资源面板可读分页文本与 PNG/JPEG，已有安全 Markdown、代码高亮和数学渲染；分析型成果预览由 B02 移除，B15 只提供路径文件基础预览。与 DSH 差距是 Markdown/代码、HTML、其他常见图片、PDF、电子表格和 Office 的统一只读查看、取消刷新及转换错误呈现。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前 markdown-target.test.ts 只校验导航目标，不渲染 Markdown、HTML 或 Office；workbench-electron.ts 没有预览场景。以自带少量格式文件进行本次真实预览，不恢复历史布局/分页套件，也不把各格式变成全组合测试。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/resource-workspace.ts
- apps/desktop/src/resource-ipc.ts
- apps/desktop/src/resource-preload.ts
- apps/renderer/src/resource-content.tsx
- apps/renderer/src/resource-workspace.tsx
- apps/renderer/src/resource-state.ts
- apps/renderer/src/safe-markdown.tsx
- apps/renderer/src/markdown-code.tsx
- apps/renderer/src/markdown-navigation.tsx
- packages/shared/src/resource-workspace.ts
- apps/renderer/test/markdown-target.test.ts
- apps/server/test/workbench-electron.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/README.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/html-pack.client.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/excel-body.client.spec.tsx
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/office-cache.client.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-sidebar-documentpreview/tests/pdf-document.client.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/tests/provider.spec.ts

已裁决技术与边界：只用既有 React Markdown/lowlight/KaTeX、PapaParse、Electron 原生 PDF 能力与 B10 Pillow/openpyxl/LOKit；不新增 PDF.js、FortuneSheet、ExcelJS、SheetJS、DOMPurify 等生产依赖，不将 DSH 前端栈原样迁入。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 向 B15 有限预览槽注册格式处理器；Markdown/代码分页，二进制按明确上限完整读取；资源身份包含 Session 与完整路径。同名不同目录不能复用内容，已知不可预览二进制显示类型和系统打开入口，不强行当 UTF-8。
2. 复用 Markdown/代码渲染和安全相对链接；图片支持 WebP/GIF/SVG。HTML 默认静态 CSP，无 Node/bridge；按 DSH Coding Tools 开关显式允许交互预览时，使用 sandbox=allow-scripts 且不含 allow-same-origin 的 opaque iframe。仅受控打包直接相对 .js/.css 资产（单项4MiB、合计32MiB、64项，以固定源码为准），不开放任意网络或主窗口导航；保留源码查看。
3. PDF 使用已批准 Electron 原生查看能力提供页码、缩放和文字选择；doc/docx/ppt/pptx 经 B10 LOKit 按需转换临时 PDF，缓存键含来源版本和转换器版本，支持超时/取消/缺字库提示。预览不下载引擎、不修改或登记临时输出。
4. xlsx 用内置 openpyxl 提取只读值/缓存公式及字体、填充、边框、数字格式、富文本、合并、行列尺寸、隐藏和冻结等 DSH 展示信息；xls 经 LOKit 临时转换。CSV/TSV 使用现有或按原锁恢复的 PapaParse，保留引号、多行、前导零和原始字符串。React 视图提供工作表与公式栏，按来源样式展示，不重算或执行链接；未呈现的图表/绘图清晰提示。
5. 沿 B15 加入格式选择、重新加载、loading/error/取消，关闭或换版本后晚到结果不得更新视图，转换缓存只存应用临时目录。通过现有入口或本次临时复现验收，不要求新建场景文件；夹具自带，不等待 P22 或 Office 生成轮；无需为了预览重写整个资源工作台。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 独立夹具覆盖 Markdown/代码、HTML、PDF、Office、xlsx/xls/CSV/TSV 和 WebP/GIF/SVG；不可支持格式有明确提示及系统打开。
2. 静态 HTML/SVG 不执行代码；交互开关开启后本地相对脚本可在 opaque iframe 更新界面，但不能调用 bridge、读任意本机文件、获得同源权限或导航主窗口。资产越界/超限失败且可看源码。
3. CSV 前导零、公式样文本、多行字段不强制转换；XLSX 样式、合并、隐藏、冻结、尺寸与数字格式对照独立夹具可见；公式显示缓存/缺失状态，不偷做重算。
4. Office/PDF 可翻页缩放，原生 PDF 保留文字选择；超时、缺引擎、缺字库、源文件变化、关闭中转换均不显示旧结果或修改源文件。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，检查实际预览内容与隔离行为，不依赖任一 Office 生成 Skill，也不新增未批准依赖。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p24"></a>

### P24 · Word 文档生成、编辑与验证 Skill

DSH 固定证据：[packages/skill/skill-office/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/src/index.ts)；[packages/skill/skill-office/assets/office-docx/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-docx/SKILL.md)；[packages/skill/skill-office/assets/office-render/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md)；[packages/skill/skill-office/tests/docx-validation.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/docx-validation.e2e.ts)；[packages/skill/skill-office/tests/visual-intent-docx.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-docx.e2e.ts)；[packages/skill/skill-office/tests/progressive-loading.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/progressive-loading.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P24：Word 文档生成、编辑与验证 Skill。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 report-composition 是分析报告专用 Skill，输出内部报告结构，不能等同于真实可编辑 DOCX。B02 已去除该业务；本轮在基础内置 Skill catalog 中独立注册 Word 能力，使用 B10 固定 python-docx 与 LOKit，直接生成并验证文件，不依赖外部 Skill 发现或高级预览。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前分析成果测试不生成 DOCX，现存 workbench/storage 也没有 Word 或 LOKit 验收。直接复用基础运行时用最小真实文档完成结构和必要视觉验证，不保留分析报告测试作替代，也不要求新增 office-word 测试文件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/trusted-skills/report-composition/SKILL.md
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/artifact.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-docx/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/docx-validation.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-docx.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/progressive-loading.spec.ts

已裁决技术：仅注册随应用发布的 Word Skill 资产与必要参考，使用 B10 返回的绝对 Python/LOKit CLI 路径和固定 python-docx；不新增 python 包、不搜索系统 Python、不安装依赖。

实现范围与接口：
1. 将独立 Word Skill 注册到 B07 内置目录并打包，摘要用于匹配创建/编辑 docx，详细说明按需加载；通用入口与 Office 运行时能力由基础提供，不能导入 P10 外部 Skills 或 P23 预览实现，也不修改其他 Office 轮资产。
2. 指导 Agent 用 python-docx 创建真正可编辑的段落、标题、表格、页眉页脚与页码，保留用户内容层级；编辑已有文件优先精确修改 run/样式，避免 paragraph.text 重置全部格式。字体尤其东亚字体须使用可用字体，不伪造缺失字体存在。
3. 脚本和结果放在授权工作目录，默认新路径，只有用户明确要求才覆盖原文件；不写 runtime/skill 安装目录，不为普通编辑先展开全部 OOXML，不伪造修订痕迹。
4. 生成后以 python-docx 重开，检查内容、段落/表格和需要保留的结构；出现字段或布局能力限制时说明。用户明确要求视觉验收或任务重点为版式/间距/对齐时调用 B10 LOKit render 并查看页面，常规文字编辑不强制渲染。
5. 视觉检查前确认当前模型支持图片；否则只完成内容结构校验并如实报告视觉未完成，不偷偷切模型。检查用临时目录必须唯一且位于工作区，结束只删除自己的目录；空白渲染按 DSH 停止视觉重试，不能声称已验收布局。
6. 成功后仅通过 B15 present 登记实际 docx，可按用户要求同时提供 PDF；QA 图片和中间脚本默认不是交付物。通过现有入口或本次临时复现验收，不要求新建场景文件；以带明确视觉要求的任务自行生成、CLI 渲染并验收，不等待任何其他 P 轮。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 未安装系统 Python/Office 的测试环境使用随包运行时生成中文标题、正文、表格与页眉页脚的 DOCX，重开内容与结构正确。
2. 对已有混合样式段落做局部修改，未修改 run、表格及页眉页脚保持；默认输出新文件，源文件哈希不变。
3. 带视觉要求的场景由实际 LOKit CLI 渲染，页面可读取并核对表格截断、段落溢出和字体；普通文字任务不被无谓渲染阻断。
4. 打包后 catalog 可发现、按需加载并执行，缺运行时给出明确错误而不偷偷 pip/npm 安装。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，完成 Agent 调用、文件生成、结构检查、CLI 渲染和 present；P10/P23 不存在也通过。
6. 无图像能力或空白渲染时，保留可用 DOCX 并区分结构通过与视觉未完成；清理临时预览不触及同目录其他用户文件。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p24-review"></a>

#### 独立检验提示词 · P24

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P24：Word 文档生成、编辑与验证 Skill。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 report-composition 是分析报告专用 Skill，输出内部报告结构，不能等同于真实可编辑 DOCX。B02 已去除该业务；本轮在基础内置 Skill catalog 中独立注册 Word 能力，使用 B10 固定 python-docx 与 LOKit，直接生成并验证文件，不依赖外部 Skill 发现或高级预览。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前分析成果测试不生成 DOCX，现存 workbench/storage 也没有 Word 或 LOKit 验收。直接复用基础运行时用最小真实文档完成结构和必要视觉验证，不保留分析报告测试作替代，也不要求新增 office-word 测试文件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/trusted-skills/report-composition/SKILL.md
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/artifact.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-docx/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/docx-validation.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-docx.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/progressive-loading.spec.ts

已裁决技术与边界：仅注册随应用发布的 Word Skill 资产与必要参考，使用 B10 返回的绝对 Python/LOKit CLI 路径和固定 python-docx；不新增 python 包、不搜索系统 Python、不安装依赖。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 将独立 Word Skill 注册到 B07 内置目录并打包，摘要用于匹配创建/编辑 docx，详细说明按需加载；通用入口与 Office 运行时能力由基础提供，不能导入 P10 外部 Skills 或 P23 预览实现，也不修改其他 Office 轮资产。
2. 指导 Agent 用 python-docx 创建真正可编辑的段落、标题、表格、页眉页脚与页码，保留用户内容层级；编辑已有文件优先精确修改 run/样式，避免 paragraph.text 重置全部格式。字体尤其东亚字体须使用可用字体，不伪造缺失字体存在。
3. 脚本和结果放在授权工作目录，默认新路径，只有用户明确要求才覆盖原文件；不写 runtime/skill 安装目录，不为普通编辑先展开全部 OOXML，不伪造修订痕迹。
4. 生成后以 python-docx 重开，检查内容、段落/表格和需要保留的结构；出现字段或布局能力限制时说明。用户明确要求视觉验收或任务重点为版式/间距/对齐时调用 B10 LOKit render 并查看页面，常规文字编辑不强制渲染。
5. 视觉检查前确认当前模型支持图片；否则只完成内容结构校验并如实报告视觉未完成，不偷偷切模型。检查用临时目录必须唯一且位于工作区，结束只删除自己的目录；空白渲染按 DSH 停止视觉重试，不能声称已验收布局。
6. 成功后仅通过 B15 present 登记实际 docx，可按用户要求同时提供 PDF；QA 图片和中间脚本默认不是交付物。通过现有入口或本次临时复现验收，不要求新建场景文件；以带明确视觉要求的任务自行生成、CLI 渲染并验收，不等待任何其他 P 轮。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 未安装系统 Python/Office 的测试环境使用随包运行时生成中文标题、正文、表格与页眉页脚的 DOCX，重开内容与结构正确。
2. 对已有混合样式段落做局部修改，未修改 run、表格及页眉页脚保持；默认输出新文件，源文件哈希不变。
3. 带视觉要求的场景由实际 LOKit CLI 渲染，页面可读取并核对表格截断、段落溢出和字体；普通文字任务不被无谓渲染阻断。
4. 打包后 catalog 可发现、按需加载并执行，缺运行时给出明确错误而不偷偷 pip/npm 安装。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，完成 Agent 调用、文件生成、结构检查、CLI 渲染和 present；P10/P23 不存在也通过。
6. 无图像能力或空白渲染时，保留可用 DOCX 并区分结构通过与视觉未完成；清理临时预览不触及同目录其他用户文件。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p25"></a>

### P25 · Excel 工作簿生成、编辑与计算验证 Skill

DSH 固定证据：[packages/skill/skill-office/assets/office-xlsx/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-xlsx/SKILL.md)；[packages/skill/skill-office/assets/office-recalculate/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-recalculate/SKILL.md)；[packages/skill/skill-office/assets/office-render/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md)；[packages/skill/skill-office/tests/xlsx-validation.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/xlsx-validation.e2e.ts)；[packages/skill/skill-office/tests/visual-intent-xlsx.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-xlsx.e2e.ts)；[packages/skill/skill-office/tests/skill-office.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/skill-office.spec.ts)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P25：Excel 工作簿生成、编辑与计算验证 Skill。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
项目已有 CSV 分析与表格 artifact，但不是可保留公式、样式和工作表的 Excel 工作簿能力。B02 移除分析流程后，本轮以独立内置 Skill 提供真实 xlsx 创建、定点编辑及有需求时的公式重算；资源预览只是可选消费者，不成为生成验收的前提。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前 CSV/分析导出测试不覆盖 XLSX 编辑、公式重算或格式；无 Office 专项。用基础运行时和少量真实工作簿完成本轮结构、计算及适用视觉核验，不为每种单元格格式扩建测试矩阵。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/trusted-skills/csv-metrics/SKILL.md
- apps/desktop/src/dataset.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/artifact.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-xlsx/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-recalculate/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/xlsx-validation.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-xlsx.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/skill-office.spec.ts

已裁决技术：使用 B10 固定 openpyxl/XlsxWriter/pandas 与 LOKit，复用 B07 内置 Skill 目录；不新增 JS 表格编辑器或 Python 公式引擎，不依赖 P10/P23/P24。

实现范围与接口：
1. 注册独立 Excel Skill 及必要参考，覆盖新建 xlsx、修改已有工作簿、汇总公式和格式；仅改本轮资产与静态注册项，使用基础运行时定位、授权进程宿主和 present。
2. 已有工作簿用 openpyxl 且 data_only=False 读取编辑，优先保留公式、单元格类型、样式、工作表与命名范围；pandas 仅用于数据处理，不能用整表重写覆盖原工作簿；XlsxWriter 限于新建。
3. 明确文本标识符、前导零、数字、日期、布尔值与公式的写入语义；不将用户数据误判为公式。旧 xls/xlsb/xlsm 不靠改扩展名冒充 xlsx，超出库保真范围时给出限制并采用明确的新输出路径。
4. 重开校验工作表、关键单元格类型、公式与保留结构。openpyxl 不执行计算；只有用户要求结果或交付依赖新公式值时调用 B10 LOKit recalculate，并重新验证公式仍保留、缓存结果可读，失败不拿假结果替代。
5. 重算与渲染是不同操作，不能把渲染图片当作源工作簿缓存已刷新。检查图像前确认模型支持图片；只渲染请求涉及的表与区域，不擅改打印区域或缩放；空白渲染立即停止视觉重试，保留可用工作簿并准确报告检查范围。
6. 视觉/版式任务按 DSH 规则调用 CLI render，普通数据修改不强制渲染；最终用 B15 登记实际工作簿。通过现有入口或本次临时复现验收，不要求新建场景文件；自带含公式与格式的夹具，生成、重算、CLI 渲染直接验收，不等待其他 Office 轮。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 创建多工作表文件，中文、前导零标识符、日期、数字与公式以正确类型保存，重开后断言真实单元格。
2. 定点编辑保留其他单元格公式、格式和工作表；默认新文件，用户源文件哈希不变。
3. 真实 LOKit 重算更新依赖公式的可读结果，同时公式仍存在；缺引擎/错误公式不会被静态假值掩盖。
4. 视觉场景真实渲染工作表，检查分页与截断；原样数据场景只做结构检查，不强制做截图验收。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，在打包运行时中执行 Skill、重算、渲染和 present，关闭外部 Skills/高级预览仍可独立通过。
6. 验证公式缓存检查与渲染分离，图片不可读或渲染空白时停止视觉重试，已完成的数据检查及工作簿交付仍如实保留。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p25-review"></a>

#### 独立检验提示词 · P25

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P25：Excel 工作簿生成、编辑与计算验证 Skill。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
项目已有 CSV 分析与表格 artifact，但不是可保留公式、样式和工作表的 Excel 工作簿能力。B02 移除分析流程后，本轮以独立内置 Skill 提供真实 xlsx 创建、定点编辑及有需求时的公式重算；资源预览只是可选消费者，不成为生成验收的前提。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前 CSV/分析导出测试不覆盖 XLSX 编辑、公式重算或格式；无 Office 专项。用基础运行时和少量真实工作簿完成本轮结构、计算及适用视觉核验，不为每种单元格格式扩建测试矩阵。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/trusted-skills/csv-metrics/SKILL.md
- apps/desktop/src/dataset.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/artifact-export.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/artifact.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-xlsx/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-recalculate/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/xlsx-validation.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-xlsx.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/skill-office.spec.ts

已裁决技术与边界：使用 B10 固定 openpyxl/XlsxWriter/pandas 与 LOKit，复用 B07 内置 Skill 目录；不新增 JS 表格编辑器或 Python 公式引擎，不依赖 P10/P23/P24。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 注册独立 Excel Skill 及必要参考，覆盖新建 xlsx、修改已有工作簿、汇总公式和格式；仅改本轮资产与静态注册项，使用基础运行时定位、授权进程宿主和 present。
2. 已有工作簿用 openpyxl 且 data_only=False 读取编辑，优先保留公式、单元格类型、样式、工作表与命名范围；pandas 仅用于数据处理，不能用整表重写覆盖原工作簿；XlsxWriter 限于新建。
3. 明确文本标识符、前导零、数字、日期、布尔值与公式的写入语义；不将用户数据误判为公式。旧 xls/xlsb/xlsm 不靠改扩展名冒充 xlsx，超出库保真范围时给出限制并采用明确的新输出路径。
4. 重开校验工作表、关键单元格类型、公式与保留结构。openpyxl 不执行计算；只有用户要求结果或交付依赖新公式值时调用 B10 LOKit recalculate，并重新验证公式仍保留、缓存结果可读，失败不拿假结果替代。
5. 重算与渲染是不同操作，不能把渲染图片当作源工作簿缓存已刷新。检查图像前确认模型支持图片；只渲染请求涉及的表与区域，不擅改打印区域或缩放；空白渲染立即停止视觉重试，保留可用工作簿并准确报告检查范围。
6. 视觉/版式任务按 DSH 规则调用 CLI render，普通数据修改不强制渲染；最终用 B15 登记实际工作簿。通过现有入口或本次临时复现验收，不要求新建场景文件；自带含公式与格式的夹具，生成、重算、CLI 渲染直接验收，不等待其他 Office 轮。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 创建多工作表文件，中文、前导零标识符、日期、数字与公式以正确类型保存，重开后断言真实单元格。
2. 定点编辑保留其他单元格公式、格式和工作表；默认新文件，用户源文件哈希不变。
3. 真实 LOKit 重算更新依赖公式的可读结果，同时公式仍存在；缺引擎/错误公式不会被静态假值掩盖。
4. 视觉场景真实渲染工作表，检查分页与截断；原样数据场景只做结构检查，不强制做截图验收。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，在打包运行时中执行 Skill、重算、渲染和 present，关闭外部 Skills/高级预览仍可独立通过。
6. 验证公式缓存检查与渲染分离，图片不可读或渲染空白时停止视觉重试，已完成的数据检查及工作簿交付仍如实保留。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p26"></a>

### P26 · PowerPoint 生成、编辑与渲染验证 Skill

DSH 固定证据：[packages/skill/skill-office/assets/office-pptx/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-pptx/SKILL.md)；[packages/skill/skill-office/assets/office-render/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md)；[packages/skill/skill-office/tests/visual-intent-pptx.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-pptx.e2e.ts)；[packages/skill/skill-office/tests/render-tools.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/render-tools.e2e.ts)；[packages/skill/skill-office/tests/progressive-loading.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/progressive-loading.spec.ts)；[packages/skill/skill-office/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P26：PowerPoint 生成、编辑与渲染验证 Skill。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
当前项目没有真实 PPTX 生成与编辑链路，结构化报告或图表产物不能替代可编辑幻灯片。按 DSH 标准增加独立内置 Skill，借助基础固定 python-pptx 与 LOKit 实现从 Agent 调用到文件交付和视觉验证，不引入浏览器幻灯片产品或外部服务。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 PPTX/LOKit 专项，旧分析图表和报告测试不能证明可编辑幻灯片。以本次最小真实演示稿验证结构与渲染，直接使用基础文件能力，不要求恢复图表/工作台历史套件。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/artifact.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-pptx/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-pptx.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/render-tools.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/progressive-loading.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/README.md

已裁决技术：仅使用 B10 固定 python-pptx、Pillow 与 LOKit，沿 B07 内置 Skill 目录和 B12 进程宿主；不新增 pptxgenjs、商业渲染 API 或其他生产依赖。

实现范围与接口：
1. 注册独立 PowerPoint Skill，按创建/修改幻灯片请求加载细节；资产自包含且不引用 P24/P25 的实现，公共运行时说明只来自 B10，不要求 P10 外部 Skill 管理。
2. 使用 python-pptx 创建可编辑文字、表格、原生图表与本地图片，明确幻灯片尺寸、布局、文字与形状对齐；不要将整页截图冒充可编辑演示文稿，不引入未授权远端素材生成。
3. 编辑已有文件优先保留 run 格式、未涉及幻灯片与备注；对动画、SmartArt、特殊媒体等库无法安全编辑的元素说明范围，不能默默重建并丢失。脚本与新输出位于授权工作区，默认不覆盖源文件。
4. 生成后以 python-pptx 重开核对页数、标题、正文、备注、表格及原生图表嵌入数据；若任务重心是排版、视觉或明确要求验收，使用 B10 LOKit render 查看全部涉及页面并修复溢出、重叠、截断与对齐。
5. 视觉检查前确认当前模型支持图片；不支持时完成结构检查并报告视觉未完成，不自行换模型。按用户要求的页范围渲染，只有整稿审查才要求全部页面；临时预览目录唯一且只清理自身，空白渲染立即停止，不靠反复换参数冒充成功。
6. 通过 B15 present 登记 pptx，只有用户要求才额外提供 PDF，渲染图片默认留作 QA。通过现有入口或本次临时复现验收，不要求新建场景文件；自建小型图文/表格/图表演示稿并直接 CLI 渲染，无需 P23 预览或其他 Office 轮。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 在随包运行时生成含中文文本、图片、表格与原生图表的 PPTX，重开验证可编辑对象和图表工作簿数据。
2. 编辑其中一页不影响其他页内容、页数与备注；原文件保持不变，特殊元素不能被静默丢弃。
3. 视觉要求场景通过真实 CLI 渲染并检查所有页，超框文本、重叠和表格截断得到修正或明确失败。
4. 内置 catalog 和打包资产可发现并按需加载，缺运行时或转换失败保留已生成源文件，不自动安装其他工具。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，贯通 Skill、结构检查、CLI 渲染和 present，独立于 P10/P23/P24/P25。
6. 无图像模型、空白预览与缺字库有明确验证结果，不能以进程退出零替代视觉确认；QA 临时目录清理不影响源稿和交付文件。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p26-review"></a>

#### 独立检验提示词 · P26

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P26：PowerPoint 生成、编辑与渲染验证 Skill。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
当前项目没有真实 PPTX 生成与编辑链路，结构化报告或图表产物不能替代可编辑幻灯片。按 DSH 标准增加独立内置 Skill，借助基础固定 python-pptx 与 LOKit 实现从 Agent 调用到文件交付和视觉验证，不引入浏览器幻灯片产品或外部服务。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 PPTX/LOKit 专项，旧分析图表和报告测试不能证明可编辑幻灯片。以本次最小真实演示稿验证结构与渲染，直接使用基础文件能力，不要求恢复图表/工作台历史套件。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/src/pi-content-tools.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/test/capabilities.test.ts
- apps/desktop/test/artifact.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-pptx/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/visual-intent-pptx.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/render-tools.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/progressive-loading.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/README.md

已裁决技术与边界：仅使用 B10 固定 python-pptx、Pillow 与 LOKit，沿 B07 内置 Skill 目录和 B12 进程宿主；不新增 pptxgenjs、商业渲染 API 或其他生产依赖。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 注册独立 PowerPoint Skill，按创建/修改幻灯片请求加载细节；资产自包含且不引用 P24/P25 的实现，公共运行时说明只来自 B10，不要求 P10 外部 Skill 管理。
2. 使用 python-pptx 创建可编辑文字、表格、原生图表与本地图片，明确幻灯片尺寸、布局、文字与形状对齐；不要将整页截图冒充可编辑演示文稿，不引入未授权远端素材生成。
3. 编辑已有文件优先保留 run 格式、未涉及幻灯片与备注；对动画、SmartArt、特殊媒体等库无法安全编辑的元素说明范围，不能默默重建并丢失。脚本与新输出位于授权工作区，默认不覆盖源文件。
4. 生成后以 python-pptx 重开核对页数、标题、正文、备注、表格及原生图表嵌入数据；若任务重心是排版、视觉或明确要求验收，使用 B10 LOKit render 查看全部涉及页面并修复溢出、重叠、截断与对齐。
5. 视觉检查前确认当前模型支持图片；不支持时完成结构检查并报告视觉未完成，不自行换模型。按用户要求的页范围渲染，只有整稿审查才要求全部页面；临时预览目录唯一且只清理自身，空白渲染立即停止，不靠反复换参数冒充成功。
6. 通过 B15 present 登记 pptx，只有用户要求才额外提供 PDF，渲染图片默认留作 QA。通过现有入口或本次临时复现验收，不要求新建场景文件；自建小型图文/表格/图表演示稿并直接 CLI 渲染，无需 P23 预览或其他 Office 轮。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 在随包运行时生成含中文文本、图片、表格与原生图表的 PPTX，重开验证可编辑对象和图表工作簿数据。
2. 编辑其中一页不影响其他页内容、页数与备注；原文件保持不变，特殊元素不能被静默丢弃。
3. 视觉要求场景通过真实 CLI 渲染并检查所有页，超框文本、重叠和表格截断得到修正或明确失败。
4. 内置 catalog 和打包资产可发现并按需加载，缺运行时或转换失败保留已生成源文件，不自动安装其他工具。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，贯通 Skill、结构检查、CLI 渲染和 present，独立于 P10/P23/P24/P25。
6. 无图像模型、空白预览与缺字库有明确验证结果，不能以进程退出零替代视觉确认；QA 临时目录清理不影响源稿和交付文件。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

<a id="p27"></a>

### P27 · Office 转 PDF 导出与验证 Skill

DSH 固定证据：[packages/skill/skill-office/assets/office-export-pdf/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-export-pdf/SKILL.md)；[packages/skill/skill-office/assets/office-render/SKILL.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md)；[packages/skill/skill-office/assets/office/references/sidecar.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office/references/sidecar.md)；[packages/skill/skill-office/tests/render-tools.e2e.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/render-tools.e2e.ts)；[packages/document/office-to-pdf/src/index.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/src/index.ts)；[packages/document/office-to-pdf/tests/provider.spec.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/tests/provider.spec.ts)；[packages/document/office-to-pdf/README.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/README.md)。

#### 开发提示词

```text
你正在 TwilightHarness 仓库执行 P27：Office 转 PDF 导出与验证 Skill。只完成这一项可验收功能，包括必要的协议、执行路径、界面和行为验证；默认不新增测试。
执行约束：先阅读本轮代码、测试与 AGENTS.md，直接完成范围内的实现及验证。保留应用目录和 package name；共享类型/逻辑走 packages/shared 公开入口，UI 复用 packages/ui；保留 Pi/Electron/React/TypeBox 和仓库 pnpm，不升级核心依赖、不另造框架。只修改本轮必要范围，不恢复已移除的分析/邮箱/成品同步业务，不增加历史迁移兼容。已批准技术无需重复申请；新直接生产依赖或新架构需给具体方案请用户裁决。不要提交、推送、部署或生成逐轮报告文件。
起点：B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

当前证据与差距（编写时的定位，执行时须核对当前实现）：
现有 artifact-export 面向内部分析产物，不能替代真实 Office→PDF 导出。DSH 当前 office-export-pdf Skill 使用 LOKit 进行本地转换；本轮以此明确范围，提供可交付 PDF，不臆造通用 PDF OCR、编辑、拆分合并或新增未批准 PDF 库。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 Office 转 PDF 专项或安装包专项验收；一般构建及分析导出测试不能证明 PDF 转换成功。使用基础锁定运行时核验实际输出及必要视觉结果，已有包审计保持有效，不重建旧安装器测试。

必须阅读以下业务与测试路径；已按本次精简后的目录核对，执行时若基础改造已删除或迁移文件，按功能名和公开入口定位当前实现，不恢复退役测试、业务或旧数据：
- apps/desktop/src/artifact-export.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/test/artifact.test.ts
- apps/desktop/test/capabilities.test.ts

DSH 标准：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-export-pdf/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office/references/sidecar.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/render-tools.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/tests/provider.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/README.md

已裁决技术：仅使用 B10 已锁定的 Node/Python、Office 库与 LOKit CLI，不新增 reportlab、pypdf、pdfjs，也不调用系统 soffice/npx 或下载另一套引擎；PDF 基础查看不依赖 P23。

实现范围与接口：
1. 向 B07 注册独立 PDF 导出 Skill，按需加载转换与渲染说明；输入为现有受支持 Office 源文件。若用户要求从内容生成 PDF，可在本轮用基础 python-docx 生成最小源文档再转 PDF，不能要求先完成 P24 的 Skill。
2. 从 B10 获得绝对 Node 与 LOKit CLI 路径，使用 convert 的明确 input/output 参数，经 B12 进程宿主运行；输出为新的 .pdf，保留源文件，禁止直接依赖系统 PATH 下的未知 Office/Node。
3. 转换成功必须检查退出结果、实际输出存在、非空和 %PDF 文件标识，失败不能 present 不存在或零字节文件。格式、引擎缺失、字体与超时错误就近显示，保留可用源文件，不反复无变化重试或悄悄安装替代引擎。
4. 普通转换验证按 DSH 采用结果与文件检查，不为证明转换成功额外寻找阅读器或生成页面图；用户明确要求视觉验证或输出外观为重点时，另调用基础 render 路径并核对页面，不能把例行渲染变成所有 PDF 请求的门槛。
5. 保留工作簿原打印设置，只有用户要求才调整分页；转换可能与原生 Office 字体和分页不同，报告实际验证范围。视觉检查先确认模型图像能力；LOKit 可直接 render 最终 PDF，空白结果立即停止视觉重试，不能用重复转换调查失败预览。
6. 成功由 B15 present 登记实际 PDF，源 Office 是否交付按用户请求；QA 图片、临时缓存不自动作为成果。通过现有入口或本次临时复现验收，不要求新建场景文件；自带 Office 文件或自建最小源文档，直接真实转换及带视觉要求的 CLI 渲染，不依赖其他 P 轮。
修改归属：优先新增或复用本功能独立模块、schema 与 UI；测试仅按下述关键必要性规则改动，优先复用已有组织；共享 exports/注册/菜单仅做必要接线。不改其他功能的契约，不复制已有审批、队列、日志或资源管理器。当前存在等价实现时保留并证明等价。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

验收场景（逐项核验行为，不要求逐项新增测试）：
1. 自带 DOCX/XLSX/PPTX 夹具可通过固定 CLI 导出实际非空 PDF，文件头正确，源文件内容哈希保持不变。
2. 无需 P24/P25/P26 注册项也能从自带源文件完成转换；无系统 Python/Office 时依然使用基础打包运行时。
3. 不支持或损坏源文件、缺引擎、超时与零字节输出均明确失败，不发布伪 PDF，原始可用文档仍保留。
4. 普通导出只做必需验证；显式视觉任务真实 CLI 渲染后核对页数与内容，不引入未经批准的 PDF 读取库。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，贯通发现 Skill、真实转换、视觉场景、错误提示及 present，关闭 P10/P23 和其他 Office 轮仍可验收。
6. PDF 导出保持既有打印设置；图片模型不可用或空白渲染时只报告已完成的内容/转换检查，不安装阅读器或无限重试。

验证与交付：
- 定向验证优先运行 pnpm --filter @workspace/desktop test；仅涉及 Renderer 或协议时，再选择 pnpm --filter react-template test 或 pnpm --filter @workspace/contracts test。需要缩小范围可从上列仍存在且适用的 *.test.ts 选择真实文件；这些命令运行现有小套件，不等于覆盖本轮新功能。不预设新测试文件名，不为单轮编号造文件；基础轮若已移除相应旧业务/脚本，先核对当前 package.json 并选实际入口。只在模型/时钟/外部服务边界控制输入，真实持久化不能由内存夹具替代。
- 本轮列明的真实文件/重启行为必须验证，但不要求新增永久测试；若改动持久化或恢复契约，还运行 pnpm test:storage，不因仅调用已有存储接口就扩建无关故障矩阵。
- 最后从根目录依次运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build；检查最终 Diff，移除无关改动。涉及原生资源/安装路径时还运行 pnpm package:desktop 与现有包内容审计。
- 最终只简述改动、关键场景证据、检查结果和未验证项，并说明测试文件/用例增减及理由；无法运行的平台/付费服务明确说明，不把构建通过当端到端通过。无需新增总结文档，也不要提交或推送。
```

<a id="p27-review"></a>

#### 独立检验提示词 · P27

```text
你是独立检验 AI，正在验收 TwilightHarness 的 P27：Office 转 PDF 导出与验证 Skill。任务是判断这一轮是否按约定完成并可用，不是继续编写这项业务功能。
检验角色与权限：你没有参与这一轮开发。独立审查实际代码并验证用户可观察行为，开发 AI 的总结、截图和“已通过”声明只作为定位线索，不能作为你的通过依据。只检验这一轮，不顺手实施下一轮或扩展需求；没有新增测试本身不是缺陷。默认只读业务代码，不自动修复、不重构、不新增或升级依赖、不提交/推送/部署，也不生成额外验收文档。
保持已确认选择：保留 Pi/Electron/React/TypeBox、现有应用目录/package name 和仓库 pnpm；跨应用逻辑/类型使用 packages/shared 公开入口，UI 复用 packages/ui。不得恢复分析专用业务、邮箱强登录、成品云同步或新增旧数据迁移。只采用本轮已批准技术；发现未批准的新生产依赖或架构变化应报告，不能擅自裁决。

被检实现应使用的基线（用于核对，不是让你重新开发基础轮）：
B01–B15 全部验收后的固定基线。在独立工作目录执行；本轮不依赖、等待或导入任何其他并行功能轮，不要求复制公共前置提示词。
可用基础：B01 本机 Profile 入口与账号、云同步解耦；B03 连续 Session、Turn、Step 与请求生命周期；B07 通用工具注册、结构化结果和有界执行管线；B10 内置运行时与依赖资源供应；B11 工作区文件读取、搜索与受保护修改；B12 沙箱进程、Shell 与公共执行宿主；B15 DSH 路径文件登记与基础预览。这些服务必须是真实可用的基线能力。

调研时的原始差距（仅定位线索，当前是否已解决须独立核实）：
现有 artifact-export 面向内部分析产物，不能替代真实 Office→PDF 导出。DSH 当前 office-export-pdf Skill 使用 LOKit 进行本地转换；本轮以此明确范围，提供可交付 PDF，不臆造通用 PDF OCR、编辑、拆分合并或新增未批准 PDF 库。

当前测试证据与边界（按本次精简后核对，不外推覆盖）：
当前没有 Office 转 PDF 专项或安装包专项验收；一般构建及分析导出测试不能证明 PDF 转换成功。使用基础锁定运行时核验实际输出及必要视觉结果，已有包审计保持有效，不重建旧安装器测试。

必读业务与测试定位（已按本次精简后的目录核对；后续删除/迁移的文件按功能名定位当前实现，不恢复退役测试或代码）：
- apps/desktop/src/artifact-export.ts
- apps/desktop/src/artifact-publication.ts
- apps/desktop/src/trusted-skills.ts
- apps/desktop/src/skill-manifest.ts
- apps/desktop/scripts/skills.ts
- apps/desktop/src/pi-capabilities.ts
- apps/desktop/test/artifact.test.ts
- apps/desktop/test/capabilities.test.ts

DSH 固定检验依据：固定 0.2.2-alpha.2 / f3803c96974ad4a94195fb97e5c637e9c2a3afe3；只以该提交实现、装配和相关测试为准，不混入 master 更新。测试链接是阅读依据，不代表已经运行过上游测试。
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-export-pdf/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office-render/SKILL.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/assets/office/references/sidecar.md
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-office/tests/render-tools.e2e.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/src/index.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/tests/provider.spec.ts
- https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/document/office-to-pdf/README.md

已裁决技术与边界：仅使用 B10 已锁定的 Node/Python、Office 库与 LOKit CLI，不新增 reportlab、pypdf、pdfjs，也不调用系统 soffice/npx 或下载另一套引擎；PDF 基础查看不依赖 P23。

被检实现必须满足的范围与接口（验收标准，不是给你的开发指令）：
1. 向 B07 注册独立 PDF 导出 Skill，按需加载转换与渲染说明；输入为现有受支持 Office 源文件。若用户要求从内容生成 PDF，可在本轮用基础 python-docx 生成最小源文档再转 PDF，不能要求先完成 P24 的 Skill。
2. 从 B10 获得绝对 Node 与 LOKit CLI 路径，使用 convert 的明确 input/output 参数，经 B12 进程宿主运行；输出为新的 .pdf，保留源文件，禁止直接依赖系统 PATH 下的未知 Office/Node。
3. 转换成功必须检查退出结果、实际输出存在、非空和 %PDF 文件标识，失败不能 present 不存在或零字节文件。格式、引擎缺失、字体与超时错误就近显示，保留可用源文件，不反复无变化重试或悄悄安装替代引擎。
4. 普通转换验证按 DSH 采用结果与文件检查，不为证明转换成功额外寻找阅读器或生成页面图；用户明确要求视觉验证或输出外观为重点时，另调用基础 render 路径并核对页面，不能把例行渲染变成所有 PDF 请求的门槛。
5. 保留工作簿原打印设置，只有用户要求才调整分页；转换可能与原生 Office 字体和分页不同，报告实际验证范围。视觉检查先确认模型图像能力；LOKit 可直接 render 最终 PDF，空白结果立即停止视觉重试，不能用重复转换调查失败预览。
6. 成功由 B15 present 登记实际 PDF，源 Office 是否交付按用户请求；QA 图片、临时缓存不自动作为成果。通过现有入口或本次临时复现验收，不要求新建场景文件；自带 Office 文件或自建最小源文档，直接真实转换及带视觉要求的 CLI 渲染，不依赖其他 P 轮。

必须核对的用户可观察行为（不是要求逐项新增自动化测试）：
1. 自带 DOCX/XLSX/PPTX 夹具可通过固定 CLI 导出实际非空 PDF，文件头正确，源文件内容哈希保持不变。
2. 无需 P24/P25/P26 注册项也能从自带源文件完成转换；无系统 Python/Office 时依然使用基础打包运行时。
3. 不支持或损坏源文件、缺引擎、超时与零字节输出均明确失败，不发布伪 PDF，原始可用文档仍保留。
4. 普通导出只做必需验证；显式视觉任务真实 CLI 渲染后核对页数与内容，不引入未经批准的 PDF 读取库。
5. 通过实际存在的 workbench 场景或本次真实操作/临时复现，贯通发现 Skill、真实转换、视觉场景、错误提示及 present，关闭 P10/P23 和其他 Office 轮仍可验收。
6. PDF 导出保持既有打印设置；图片模型不可用或空白渲染时只报告已完成的内容/转换检查，不安装阅读器或无限重试。

测试克制（本轮硬性要求）：
- 默认不新增测试用例、测试文件、快照、夹具库或自动化场景。用户已精简删除的测试不属于待修复缺口，不按旧文档、旧统计或文件名恢复；保留的内存夹具不冒充真实持久化。只有特别必要且关键的功能点存在明确覆盖缺口，且最小自动化回归能防止具体重大问题时，才补最少测试；例如授权绕过、数据损坏/丢失、重复外部副作用或核心执行无法收敛。不能仅因属于核心模块、新增了功能或覆盖率偏低，就把整轮列为增测例外。
- 优先阅读并运行现有相关测试，必要时调整同一行为的已有断言；结合代码审查、真实操作和本次临时复现完成验收。本轮验收场景是行为检查清单，不是一条一条新增自动化用例的要求；普通 UI、配置映射、胶水代码及已覆盖路径不另加测试。临时脚本只服务本次核验，不入库、不加入 CI，也不搭建第二套测试框架。
- 确需新增时，先在回复中说明关键风险、现有覆盖为何不足及最小新增范围，再复用最近的现有测试组织。没有每轮必须新增测试的数量下限，不为轮次编号单建文件，不跨层重复断言同一行为，不穷举低价值组合，不机械复制 DSH 测试；参数化也不能用来隐藏组合膨胀。
- 不为减少数量删除仍有效的关键回归，不通过跳过、弱化断言或改测试迎合错误实现。新增/调整/删除均限本轮；最终说明测试文件与用例的增减及理由，无新增也正常交付。执行现有检查与新增测试是两回事，下面适用的检查仍须运行。

独立检验步骤：
1. 阅读 AGENTS.md，确认当前目录确为本轮交付物，记录可核对的交付版本/目录快照与工作区状态。开发会话仍在修改时改用独立副本，避免同时写同一目录。不要把调研时的旧现状当作本轮完成后的现状。
2. 有可信实施前基线时比较完整文件内容，包括新增、修改、删除以及相关配置/锁文件；排除 .git、node_modules 和生成物。先核实是否存在 Git HEAD，不能假设 git diff 能覆盖未跟踪文件；无 HEAD 时使用已有目录快照，无可比基线则明确“无法证明完整改动范围”，仍继续检查当前本轮功能，不擅自创建提交或猜测基线。
3. 逐项核对本段列明的实现标准和行为清单，沿实际入口→协议/preload→main/Runtime→工具/存储→界面检查相关链路。直接检查固定 DSH 源码与测试；来源不可访问时明确列出未核实项。查明空 handler、仅 UI 接线、未接入注册、错误回执、取消后晚到结果、权限绕过等与本轮相关的问题，不额外要求 DSH 未保证的语义。
4. 先阅读并运行实际存在的相关测试，再以真实文件、进程、持久化或 Electron 操作复现本轮关键行为。一次受控流程可以验证多个有关观察点，不把每条验收要求拆成新用例。只在模型、时钟、外部服务边界控制输入，不能 mock 掉被验收的队列、调度器、持久层或 main/preload 链路；不把编译通过当端到端通过。
5. 审查本轮测试改动是否必要：逐项确认新增用例对应的具体关键风险和既有覆盖缺口；重复、实现镜像、机械参数组合或只为编号建立的文件应列为维护问题。默认不写新测试；仅符合“测试克制”全部条件时，可补最少回归测试，允许修改范围仅为这些必要测试。先说明理由，单独列明检验阶段所加内容；不得借此修业务、扩大框架或掩盖原交付缺陷。
6. 从根目录依次独立运行 pnpm lint、pnpm typecheck、pnpm test、pnpm build，并报告实际结果。定向检查选择真实存在的入口；涉及持久化/恢复契约变化时运行 pnpm test:storage，涉及原生资源/安装路径时运行 pnpm package:desktop 与现有包内容审计。已有工作台场景可复用，不为命令缺少对应轮次编号而新增测试。平台、模型、网络或外部服务缺失须如实记为未验证；不得为验收自动触发付费调用、远端写入或用户实际应用数据清理，不使用用户真实文件做破坏性实验；清理/恢复行为仅用隔离临时目录内自行创建的夹具验证。
7. 若新增了特别必要的测试，先记录原交付的检验结果，再运行最小定向检查及受影响门禁，区分原交付与附加测试后的状态。否则不反复执行同一检查，也不为了报告测试数量而堆用例。已有等价能力通过验证即可，不要求额外 Diff。

最终只在回复中交付检验结论：
- 结论为“通过”“不通过”或“部分未验证”，并说明判断依据；关键目标缺失或实现错误应判不通过，关键证据缺失不能写全部通过。实现前基线缺失时单独说明改动范围结论的限制。
- 发现的问题按影响排序，给出具体文件/行号、可复现步骤、预期与实际、用户影响及最小修正方向；区分已复现的问题与待验证疑点，无问题就明确说明，不为凑问题提出无关改造。
- 简述亲自运行的命令及关键行为结果、未运行项及原因。不要转抄开发 AI 的结果冒充自己运行。
- 列出开发阶段可核实的测试文件/用例增减与必要性，以及本次检验另加的最少测试（通常为零）；无基线无法准确统计时明确未知。不能因零新增、未覆盖普通分支或覆盖率未提升而否决。
```

## 7. 非本期扩展与集成复核

### 7.1 可选接入范围

| 能力      | 后续独立立项前需要确定的事项                                  | 本文边界                                   |
| --------- | ------------------------------------------------------------- | ------------------------------------------ |
| SDK       | 对外协议、授权、Host 启动和 root/子树 wait 语义、语言发布载体 | 不把本机 IPC 宣称成 DSH SDK 兼容层         |
| ACP       | ACP 版本、标准客户端互操作和权限/交互映射                     | 不把工具调用包装成未经验证的 ACP 服务      |
| Webhook   | 监听地址、鉴权、事件规则与目标工作区、对外部署                | 不在退休的 Hono 账号服务上顺手开放远程执行 |
| LiveShare | Relay 部署、Owner/Viewer 权限、分享和撤销、受限 Fork          | 不把已移除的成品同步改名为 LiveShare       |

这些项目不属于当前 42 轮开发及其配套检验提示词。选择实施时另行确认新增技术与部署条件；本文件不暗示这些能力已经完成，也不把它们设为桌面功能的前置。

### 7.2 合并后的交互复核

以下是集成检查清单，不是需要按顺序执行的新功能轮。每个 P 在自己的固定基线上已经必须独立通过；相关轮合并后再验证这些交互行为，优先复用现有检查或本次操作，不据此另建一套组合测试；新增测试仍须满足特别必要且关键的规则：

- 请求重试与压缩：瞬时错误只进入请求重试，context overflow 只进入压缩；没有二者互调形成循环，取消可中断退避和压缩。
- Plan 与 Todo：批准计划进入后续执行边界，Todo 仍独立更新；关闭评审不隐式批准，原始历史不被删除。
- Goal、Schedule 与子代理：三者使用明确来源投递；普通 Stop、Goal disarm、日程保留和 child 回报各遵守自己的规则。
- Workflow 与 Jobs：前台取消和后台独立执行不混淆，Job 输出被消费后不重复唤醒；历史记录不复活执行栈。
- PTC、MCP、浏览器与 CUA：通过同一工具执行 gateway 取得当前授权并记账；Native 路径先独立可用，后来由 PTC 调用也不绕过审批。
- Skills、插件与内置 Office：外部目录发现不覆盖错误来源的同名定义；卸载只撤销所属注册，不能移除其他模块；Office Skill 无需安装外部 Skill 系统。
- Worktree、Forge 与变化摘要：普通 Git 目录可使用 Forge，创建 worktree 才改变其 Session cwd；变更展示不声称默认逐 Agent 隔离或完整副作用审计。
- 文件生成与预览：四种格式独立生成并校验实际文件；缺少丰富预览仍能通过基础登记打开，登记不冻结内容，文件改写/删除显示真实现状。

文档交付检查：42 个功能编号唯一，每轮配对开发与独立检验两个代码块，共 84 段；每段包含本轮目标、当前证据、本地定位、固定 DSH 来源、技术、实现范围、行为验收、测试克制和检查要求；不再强制每轮新增测试文件或自动化场景；当前本地定位与固定 DSH 来源已核对，已删测试不作为必读项或待恢复项，执行命令仍须对照当时 package scripts；P 轮仅引用基础能力；不使用旧版提交与已退役命令，不含待其他轮实现的空壳要求。后续 DSH 升级必须重新核查差异及用户取舍，不能直接把来源链接换成 master。
