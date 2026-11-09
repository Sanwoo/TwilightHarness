# DeepSeek Harness 业务流程分析（2026-10-29 更新版）

**本文以固定版本源码为标准，说明请求如何进入、Agent 如何执行、交互如何继续、结果如何交付，以及取消、并发和故障恢复的实际边界。九类用户可感知结果用于需求盘点，能力地图用于理解职责；二者都不是官方枚举。**

这 9 类是依据源码整理的产品观察维度，包含结果、过程、交互、持续对象与能力变化。**DeepSeek Harness 本身没有一个“用户输入只能产生以下几种业务输出”的官方枚举**：它以统一的 Agent 循环为中心，插件提供工具、审批、提问、后台任务、文件交付和界面展示；同一次输入可以组合出多种结果。

例如，用户说：

> 分析这个 Excel，修复数据处理脚本，再给我生成一份 PPT。

这次请求可能同时产生：分析文字、工具执行记录、代码 Diff、进度清单、PPT 文件，以及执行过程中必要的澄清或审批。用一个互斥的 `responseType` 很难准确表达它。

## 目录

- [本次分析的源码基线与阅读范围](#本次分析的源码基线与阅读范围)
- [本次更新摘要](#本次更新摘要)
- [八项源码行为基准](#八项源码行为基准)
- [一、一次执行可以产生哪些用户可感知结果？](#一一次执行可以产生哪些用户可感知结果)
- [二、业务流程、能力地图与事实来源](#二业务流程能力地图与事实来源)
- [三、源码里的“输出类型”和业务输出有什么区别？](#三源码里的输出类型和业务输出有什么区别)
- [四、所有普通任务共用的主执行流程](#四所有普通任务共用的主执行流程)
- [五、不同业务输出分别经过哪些具体流程？](#五不同业务输出分别经过哪些具体流程)
- [六、正常输出之外，必须覆盖哪些状态与异常流程？](#六正常输出之外必须覆盖哪些状态与异常流程)
- [七、输入控制、历史操作和接入协议也属于业务流程](#七输入控制历史操作和接入协议也属于业务流程)
- [八、Web、SDK 与 ACP 的接入差异](#八websdk-与-acp-的接入差异)
- [九、业务对象、状态与接入建模](#九业务对象状态与接入建模)
- [十、八项预期行为：确定规则、接入流程与验收基准](#十八项预期行为确定规则接入流程与验收基准)
- [十一、接入原则、验收矩阵与可选扩展](#十一接入原则验收矩阵与可选扩展)
- [附录：关键术语与阅读路径](#附录关键术语与阅读路径)

---

## 本次分析的源码基线与阅读范围

- **仓库：** [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)
- **源码版本：** `0.2.2-alpha.2`（预发布版本；以核查时的默认分支 `master` 为准）。
- **提交：** [f3803c96974ad4a94195fb97e5c637e9c2a3afe3](https://github.com/deepseek-ai/deepseek-harness/commit/f3803c96974ad4a94195fb97e5c637e9c2a3afe3)。
- **提交时间：** 2026 年 10 月 28 日 02:17:58（北京时间）。
- **本版复核日期：** 2026 年 10 月 29 日。
- **旧稿对比基线：** `0.2.1-rc.3`，提交 `22ddee3792402c3e70ec5f86a63c3e3e895a2f60`；[完整版本差异](https://github.com/deepseek-ai/deepseek-harness/compare/22ddee3792402c3e70ec5f86a63c3e3e895a2f60...f3803c96974ad4a94195fb97e5c637e9c2a3afe3)。

本文保留原稿的完整业务分析、八项行为基准及验收矩阵，按两次固定提交的实际差异更新正文。发布说明覆盖多次版本迭代，不能直接当作相对旧稿的新增清单；本次真实变更与原稿遗漏的既有机制分别标明。所有分析分类均不是官方枚举。

**核验方式与范围：**获取当前完整源码与旧稿固定提交，逐项比较原稿引用文件，复核变更实现及相关现有测试断言；重点覆盖 Session 读写／订阅／等待、PTC、输入回显、图片读取、Skill／preset、插件管理、worktree／Forge、LiveShare、CUA 授权，以及原有取消、持久化和异步任务边界。未变化的模块通过版本差异核对保留原有结论。未逐行审阅整个仓库，未启动项目或执行测试；文中的测试链接是阅读过的静态证据，验收场景不是本次已执行的测试报告。

文中“当前”“默认”“已有”均指上述提交及所注明的装配。不同 Profile、Agent preset、provider、配置和平台可能改变可用能力；不能把 Standard 的能力清单套到全部入口。

全文区分三种口径：

| 标记 | 含义 |
|---|---|
| **源码行为** | 固定版本的代码、默认装配或明确配置分支，附近附源码依据 |
| **接入约定／建模建议** | 调用方应如何展示、关联、继续、交接与恢复；不新增官方运行保证 |
| **另行扩展** | 不可变产物版本、严格并发幂等、可靠离线交接、自动改派、资源独占等需要自己实现的能力 |

**阅读建议：**先读第一至四章理解整体；按需读第五至八章定位功能与入口；实现取消、恢复、调度和协作前细读第十章；用第十一章检查产品能力与尚缺的保证。

源码基准：[包版本](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/package.json)、[官方架构与装配说明](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/architecture.md)。

## 本次更新摘要

以下“新增／调整”均以旧稿的 `22ddee3` 为起点核对，而非直接摘录累计发布说明。

| 更新项 | 本版已确认的变化 | 正文位置 |
|---|---|---|
| Session API | 分别读取／订阅事件、投影与运行状态；新增 Web 等待接口；`follow` 激活改为显式选择 | 7.5—7.6、8、10.4 |
| 输入与图片 | Host 确认受理后才显示消息并清空草稿；历史图片读取改传完整引用，取消逐 Session 引用归属扫描 | 7.4、10.3 |
| PTC | 新增 `vm-script`；程序语法与跨调用内存保持分开；运行中调用方取消使用 `ABORTED` | 5.5、6.3 |
| Worktree／Forge | 增加新会话 worktree 选项、缺失检出恢复、PR 绑定／状态／Diff 与操作界面；自动名称变化 | 5.9、10.8 |
| LiveShare | 从协议层扩展为 Owner／Viewer／Gateway／分享界面与受限执行实现；仍属可选实验能力 | 5.10 |
| 桌面 CUA | 授权落入 Profile 级存储；Bundle ID 为主要应用身份，撤销与单次操作增加跨进程协调 | 5.8、10.8 |
| 插件管理 | 按 Host 平台校验 bundle，增加关联操作诊断；失败与磁盘改变仍需分开判断 | 5.7 |
| Skill／委派／Goal | Skill 部分发现失败时保留可用目录；修复 preset 切换后的委派工具可见性；放宽无关可选参数处理 | 5.6、7.2 |
| 模型目录 | 首次使用后自动刷新模型列表与角标，刷新失败保留当前凭据范围内的最近成功结果 | 5.7 |

**原有行为补充：**SDK 的问答／审批能力、`sdk-minimal` 检查点、小体积 Job 完成通知、插话解除 `job_output` 等待、外部 `subagent_oar`，在旧稿源码基线中已经存在。本版补全其边界，不把它们标成这次新引入。

**八项基准的主结论保留：**Stop 的范围、队列恢复、SDK 答案归属、Schedule 投递、委派权限及 TeamTask 改派没有被本次升级整体改变。B8 补入新的 worktree 与 CUA 协调机制；这些机制仍不提供默认逐 Agent 工作区隔离或完整桌面任务独占。

## 八项源码行为基准

| 编号 | 场景 | 采用的确定规则 | 详细定义 |
|---|---|---|---|
| B1 | 用户 Stop，子 Agent／后台 Workflow 是否继续 | Stop 取消目标 Session 当前执行；核心保留普通未消费输入，插件仍可撤回自有自动消息。已受理的普通本地子 Agent、后台 Job／Workflow 默认继续；前台 Workflow 随当前取消信号停止 | [第 10.1 节](#101-b1stop-的范围及队列保留) |
| B2 | Stop 后能否被回报再次唤醒 | 可以。普通子 Agent 回报可启动新 Turn；Job 完成通知按到达时 owner 状态及配置选择 followup 或 inject | [第 10.2 节](#102-b2stop-后的子任务回报与再次唤醒) |
| B3 | accepted 后 Host 崩溃，是否重投 | 以恢复后的 Inbox 和完整相关日志为准。恢复不自动重跑，同 ID 去重重试也不等于唤醒；未知副作用先核对 | [第 10.3 节](#103-b3accepted-后崩溃如何确定是否继续或重投) |
| B4 | SDK finalResponse 属于哪项任务 | 它是从本次入队回执到 root 下一次 idle 的观察区间内，最后一条 assistant 消息的正文；结果按实际 Session／Turn／Step／消息来源归属 | [第 10.4 节](#104-b4sdk-finalresponse-的结果归属) |
| B5 | Schedule 投递失败、退出或休眠 | 依赖 Host。失败无独立重试 timer，后续扫描可再投；周期补最新一次；receipt 只证明持久投递，仍可能重复 | [第 10.5 节](#105-b5schedule-失败host-退出与机器休眠) |
| B6 | 子 Agent 需要额外授权、父不在线 | 子 Agent 使用委派时捕获的权限；交回仍在线的原父 Agent。不存在可靠的父离线邮箱或自动重投保证 | [第 10.6 节](#106-b6子-agent-的额外授权与父节点不可用) |
| B7 | 队友失败后谁释放、改派任务 | owner 或 Lead 可 release，只有 Lead 可 reassign，均校验 revision。失败不自动释放，改派不自动停止旧执行或启动新执行 | [第 10.7 节](#107-b7队友失败后的任务释放与改派) |
| B8 | 共享目录、桌面如何归属和协调 | 默认共享，writeScopes 为提示；变更摘要不是完整逐 Agent 审计。桌面有单操作排队及应用授权／撤销协调，整段桌面流程仍由调用方协调 | [第 10.8 节](#108-b8共享目录变更归属与桌面占用) |

这八项共同约束后面的正常流程、异常流程和接入方案。第十章给出精确边界、源码定位和验收场景。

---

## 一、一次执行可以产生哪些用户可感知结果？

### 1. 九类可组合的结果、过程与交互视图

| 类别 | 用户看到或得到什么 | 对应的 Harness 流程 | 主要源码模块 |
|---|---|---|---|
| **① 对话内容** | 解释、建议、分析报告、Markdown、代码片段、JSON 文本 | 输入入队 → 模型请求 → assistant 内容 → 本轮结束或继续调用工具 | `agent-loop`、`llm`、`ui-chat` |
| **② 过程与执行记录** | 思考展示、正在读取文件、命令输出、搜索结果、工具成功或失败 | 模型提出工具调用 → 工具管道 → 结果提交 → 模型继续处理 | `tools`、各工具插件、工具展示器 |
| **③ 文件与媒体交付物** | Word、Excel、PPT、PDF、图片、HTML、压缩包等实际文件 | Skill／工具生成文件 → 另行检查内容质量 → `present` 校验路径并登记 → 界面展示和打开 | `tool-present`、`ui-deliverables`、文件预览 |
| **④ 工作区或外部系统的变化** | 源码被修改、文件被整理、外部服务状态改变 | 文件／Shell／MCP／浏览器等工具执行 → 保存操作结果 → 展示变更或回执 | `tool-fs`、Shell、MCP、`workspace-changes` 等 |
| **⑤ 计划与进度对象** | 待审核计划、执行清单、步骤状态 | 计划模式 → `exit_plan_mode` 评审；执行阶段通过 `todo_write` 更新清单 | `plan-mode`、`tool-todo` |
| **⑥ 请求用户补充信息或作出选择** | 单选、多选、自由回答、需要确认的业务决定 | `ask_user_question` → 等待答案 → 答案回到执行链 | `tool-ask-user`、`user-questions` |
| **⑦ 请求用户授权** | 某条命令需要扩大权限、某项操作需要批准 | 受保护操作 → 审批请求 → 用户决定 → 执行或拒绝 | `user-approval`、`sandbox`、权限预设 |
| **⑧ 后台、协作或持续任务对象** | Job ID、子 Agent、Workflow 运行、团队任务、长期目标、定时任务记录及后续结果 | 创建任务对象 → 执行／等待／调度 → 通知或新输入 → 主 Agent 继续处理 | `jobs`、`subagent`、`workflow`、`goal`、`schedule`、Agent Teams |
| **⑨ 运行环境与应用能力变化** | 安装了插件、增加了工具或 Skill、出现新界面、配置发生变化 | 检查运行时 → 创建或安装插件 → 修改 Profile → 热加载或提示重启 | `plugin-manager`、`tool-cordis`、Agent presets、Creator 模式 |

这些类别对应的底层事实，分别保存在消息、工具结果、领域事件和插件状态中。比如，交付文件使用 `deliverables/presented`；工作区变更使用 `workspace/changes`；插件管理返回实际应用状态。它们没有统一收敛成一个“最终答案对象”。  
源码：[核心消息与事件](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts)、[文件交付](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/index.ts)、[插件管理](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/tools.ts)。

第 ② 类中的 reasoning 是模型内容，不构成实际操作已发生的证据；工具成功也仅表示该工具按其契约返回，不能单独证明文件质量、外部业务结果或整个目标完成。

**接入建议：将这些视图设计成可组合的构件。**一次任务可以包含一段正文、三个文件、两项代码变更和一个后台任务，而不必强行选择唯一类型。

### 2. 动作、变化、未变化与结果未知要分别表达

下面是**接入建模用语**，不是 DSH 新增的统一状态枚举。

| 概念 | 应表达的事实 | 示例与判断边界 |
|---|---|---|
| **Action：动作** | 发起了某个调用或执行行为 | 读取文件、运行命令、请求外部 API；只读动作也属于执行记录 |
| **Effect：已确认变化** | 有证据证明某项状态发生变化 | 文件写入得到相应结果、外部服务返回可核对的操作回执 |
| **No-op：已确认没有变化** | 按工具或业务契约确认本次不需要改变状态 | 相同配置更新、没有待处理项目；仅凭“没看到 Diff”不能判定 no-op |
| **Unknown：结果未知** | 已有记录不足以判断副作用是否发生 | 调用记录已写入但结果缺失、外部动作完成后连接中断；先核对实际状态 |

“工具成功”说明它按自身契约返回；“模型说完成”是模型内容；“文件已登记”是交付事实。它们都不能自动替代“整个业务目标已完成”。工具结果可用于佐证变化，但没有覆盖全部写入路径的摘要不能证明没有变化。

九类视图不要求互斥，也不是穷尽全部协议响应。命令结果、拒绝／取消和会话管理在第六至八章描述；定时投递回执见第 5.6 节和第 10.5 节。生成 PPT 不必创建 Job 或子 Agent；是否出现持续任务对象取决于实际执行路径。

源码：[工具结果契约](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/contracts.ts)、[未知工具结果](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/repair.ts#L14-L39)、[工作区捕获范围](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/recorder.ts)。

---

## 二、业务流程、能力地图与事实来源

下图把输入、执行循环、领域对象和展示投影连接起来。它们分别承担不同职责，工具及后台消息可能再次进入循环。

```mermaid
flowchart TD
    A["真人输入、系统触发或回报"] --> B{"入口与准入"}
    B --> C["已注册命令"]
    B --> D["附件校验与 Inbox"]
    D --> E["Session 内的 Turn 与 Step"]
    E --> F{"本步处理"}
    F --> G["模型内容与工具执行"]
    F --> H["问答、评审与审批"]
    H --> G
    G --> I["提交消息、工具结果与领域事件"]
    I --> J["正文、文件与变更展示"]
    G --> K["Job、子 Agent 与 Workflow"]
    G --> L["Goal、Schedule 与 Team task"]
    K --> I
    L --> I
    K --> M["后续消息与新的唤醒"]
    L --> M
    M --> D
    I --> N{"继续条件"}
    N -->|"下一步"| E
    N -->|"结束本轮"| O["turn/end 与运行状态投影"]
```

这张图描述业务关系，不规定全部分支的严格先后，也不承诺所有分支默认启用。领域对象可以在工具执行过程中创建／更新，并产生相应事件；不能理解为先提交工具结果，再启动全部后台工作。实际能力取决于 Profile、Agent 预设、插件、工具激活条件和模型能力。Job、Goal、Schedule、Team task 各自有独立生命周期，不能统一压成“当前回复是否完成”。

### 1. 六个观察面：帮助阅读，不代表六个固定服务层

这张地图用于解释职责；源码实际采用 Cordis 插件组合。一个业务流程会经过多个观察面，同一个插件也可能参与多个环节，不能将表格理解成严格的调用顺序或必须拆出的六个进程。

| 观察面 | 主要问题 | 对应概念 |
|---|---|---|
| **接入** | 谁以什么协议提交输入或控制请求？ | Web／Desktop、SDK、ACP、命令、Webhook、Schedule |
| **执行** | 当前处理到哪一轮、哪一步，是否继续？ | Session、Turn、Step、attempt、Inbox、重试、取消、压缩 |
| **能力** | 可以使用哪些工具、策略与运行环境？ | Tools、MCP、Skills、Sandbox、Approval、PTC、preset |
| **业务对象** | 什么对象会持续存在并改变状态？ | 交付登记、Job、子会话、Workflow run、Goal、Schedule、TeamTask |
| **运行管理** | 谁控制权限、配置、持久化和故障边界？ | 权限策略、Profile、插件应用结果、检查点、遥测 |
| **呈现** | 用户怎样看到事实并作出回应？ | 对话、工具卡、交付物、变更摘要、问题、审批、通知 |

### 2. 十个能力域：按职责定位源码

此处的“域”是分析分类，不是官方目录或强制拆分方案。租户、计费和企业配额不列为现成通用能力。

| 能力域 | 当前职责 | 主要源码位置 |
|---|---|---|
| 接入与工作区 | 协议准入、工作区与会话管理、外部触发 | `api/session-controller`、`workspace`、`sdk`、`acp`、Webhook |
| 会话与上下文 | Session 事件、历史投影、输入队列、上下文装配与压缩 | `core/session`、`core/agent-loop`、`session`、`context`、`compaction` |
| 模型与请求 | provider、模型选择、流、调用配置与请求重试 | `llm` |
| 工具与执行 | schema、策略检查、批次调度、工具执行及 PTC | `core/tools`、`fs`、`shell`、`ptc-runtime`、`mcp` |
| 交互与审批 | 业务问答、计划评审、操作授权、可选行动卡 | `interaction`、`plan`、`experimental/action-cards` |
| 文件交付与变化展示 | 已有文件登记、预览、工作区变化摘要 | `deliverables`、相应 client 插件 |
| 长时工作与协作 | Job、子 Agent、Workflow、Goal、Schedule、实验性 Teams | `jobs`、`subagent`、`workflow`、`goal`、`schedule`、`experimental/agent-team` |
| 能力组合与扩展 | 插件安装和应用、Skill、preset、MCP 能力发现 | `boot/plugin-manager`、`skill`、`preset`、`mcp` |
| 策略与运行管理 | 沙箱、授权、执行限制、持久化检查点、配置与遥测 | `sandbox`、`guard`、`session`、`settings`、相关遥测插件 |
| 呈现与控制 | 从事件及服务投影展示状态，发出控制和人工答复 | `client`、`host`、Web 控制协议 |

源码：[官方架构](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/architecture.md)、[包组与职责](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/README.md)。

### 3. 业务规则的拥有者、持久事实和执行资源是不同维度

**Session 事件日志不等于聊天消息表。**模型历史由其中的相关事件派生；日志还可保存 Inbox、Goal、交付登记、Job 历史和其他领域事件。“模型可见的内容必须可从日志重建”，不意味着“日志只保存模型可见内容”。

| 对象或数据 | 谁负责规则 | 事实或资源在哪里 | 恢复边界 |
|---|---|---|---|
| Session／Turn／Step | Session 服务与 Agent Loop | Session header、追加事件及持久化 provider | 还原历史与边界，不复活原执行栈 |
| pending Inbox | Agent Loop | `agent/inbox/spliced` 的持久投影 | 已落盘队列可恢复；恢复本身不唤醒 |
| 工具调用 | Tools 服务与具体工具 | `tool/call`、`tool/result`、运行时执行上下文 | 不完整记录只能给出未开始或结果未知等判断 |
| 文件交付 | `tool-present` 与展示服务 | Session 的 `deliverables/presented`；文件字节在文件系统 | 登记事件不保存不可变文件内容 |
| 工作区摘要 | `workspace-changes` recorder | 日志保存摘要出现事实；比较数据保存在当前 Host 的 Session 生命周期内 | 单靠历史事件不能重建所有比较文件 |
| Job | Jobs 服务与 producer | 注册表、输出缓冲等运行时状态，加会话历史事件 | 历史记录不恢复已丢失的进程或异步执行 |
| Goal | Goal 服务与 round driver | `goal/change` 在 Session 日志；activation 属于当前运行时 | 持久 phase 与是否自动推进分开恢复 |
| Schedule | Schedule 服务 | 独立 schedule storage domain 的 tasks 表及 delivery records；被投递输入进入目标 Session | 投递确认与执行结果是两个事实 |
| TeamTask | Team 服务与 Lead／owner 的显式操作 | Lead Session 的 team/member、team/task 记录与 revision；成员执行另有会话 | 改任务记录不原子地停止或启动 worker |

因此，业务服务拥有规则、Session 保存一部分领域事实、文件系统或进程持有执行资源，可以同时成立。没有必要为了“独立领域对象”强行复制一套彼此冲突的事实源。

源码：[Inbox 投影](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts)、[Goal 写入 Session](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/index.ts#L607-L624)、[交付登记](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/index.ts#L101-L108)、[摘要生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/types.ts#L78-L106)、[Schedule 投递](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/runtime.ts#L122-L144)、[独立 schedule 存储](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/storage.ts#L36-L60)、[Lead Session 团队事件](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/types.ts#L227-L242)。

### 4. 业务流程目录

下表用于快速定位完整流程。“完成依据”要按对应对象解释，不提供一个统一 success 字段。

| 流程 | 触发／人工关口 | 完成依据与边界 | 详细章节 |
|---|---|---|---|
| 对话与研究 | 普通输入或系统输入；可能提问 | Turn 结束原因与正文／资料质量分别判断 | 4、5.1、6 |
| 文件修改与外部操作 | 工具调用；可能审批 | 工具结果、实际变化、外部回执；可存在未知结果 | 5.2、6.5、10.8 |
| 文档交付 | 生成文件后调用 present | 登记已有路径；不内置内容验收或历史版本 | 5.2 |
| 计划评审 | 进入计划模式后提交方案 | 批准、继续规划、关闭评审、通道不可用各自处理 | 5.3 |
| 业务问答与授权 | 缺信息或操作需要授权 | 两类不同的决定，不能相互替代 | 5.4、10.6 |
| 后台 Job | 工具创建异步工作 | 注册、输出、取消请求与 producer／注册表终态分别观察 | 5.6、10.2 |
| 子 Agent 与 Workflow | 委派或脚本编排 | 子会话结果、前后台取消范围、回报送达独立判断 | 5.6、10.1、10.6 |
| TeamTask 协作 | Lead／成员显式任务操作 | 任务状态和 revision；不会自动执行或自动改派 | 5.6、10.7 |
| 长期 Goal | 创建、resume、自动 continuation | phase 与 activation；Turn 完成不等于 Goal complete | 5.6、10.1 |
| 定时投递 | 持久日程到期 | receipt 仅确认输入投递；执行和外部结果另查 | 5.6、10.5 |
| 能力变更 | 安装／启用／移除插件 | changed、application、stage 和诊断分别保留 | 5.7 |
| 历史、恢复与接入控制 | 命令、重连、恢复、Fork、队列编辑 | snapshot、历史边界、控制回执和实际执行分别处理 | 6—8、10.3—10.4 |

---

## 三、源码里的“输出类型”和业务输出有什么区别？

规划接入数据结构时，需要先区分模型内容、执行事实和业务投影。

### 1. 模型直接返回的主要内容：3 种

当前 DeepSeek adapter 将模型响应转换成：

| 模型响应内容 | 含义 | 后续处理 |
|---|---|---|
| `text` | 模型输出的正文 | 展示给用户，可能是过程说明，也可能是最后回答 |
| `reasoning` | 模型返回的思考内容 | 单独记录和展示 |
| `tool-call` | 模型希望调用一个工具 | 进入工具执行管道 |

因此：

> “模型生成 PPT”在底层通常表现为模型输出工具调用，由工具生成文件，再由交付插件登记文件。

源码：[DeepSeek 响应转换](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/src/translate.ts#L44-L76)。

### 2. Harness 的内容块：当前定义了 7 种

这 7 种包含输入附件和内部能力变化，**不能全部解释为“助手能生成的七种答案”**。

| `ContentBlock` | 主要用途 | 规划时需要注意 |
|---|---|---|
| `text` | 正文、指令、工具反馈等文本 | 最通用的内容载体 |
| `reasoning` | 模型思考内容 | 不代表任务完成 |
| `image` | 图片附件与图像内容 | 当前生产 adapter 的 assistant 原生输出仍是文本模态；不能据此推导出内置生图能力 |
| `file` | 用户上传的原始文件引用 | 发给模型前转换成名称、大小和只读副本路径等句柄文本；无法解析可读路径时明确报告限制，不代表已读内容 |
| `tool-call` | 模型请求执行工具 | 包含调用 ID、名称和原始 JSON 参数 |
| `tool-addition` | developer 消息中的工具新增记录 | 用于动态工具集合变化 |
| `tool-removal` | developer 消息中的工具移除记录 | 同样属于运行时能力管理 |

`ContentBlockMap` 还允许扩展。消息角色则是另一套概念：`system / developer / user / assistant / tool`。

尤其需要注意：**`role: user` 不一定来自真人**。定时任务、子 Agent 消息、运行环境上下文等，也可能以 user-role 消息进入模型；真实来源通过 `source.kind` 区分。  
源码：[内容块定义](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm/src/types.ts#L68-L172)、[消息角色与来源](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm/src/message.ts#L39-L196)。

### 3. 工具结果也有不同表示，不能直接混用

同一次工具执行，在源码中会产生不同用途的数据：

| 表示 | 用途 |
|---|---|
| **`value`** | 工具返回的规范化 JSON，供执行器、PTC 程序等使用 |
| **`content`** | 给模型看的内容块，可以包含文本、图片等 |
| **`meta`** | 给界面展示和重放使用的元数据 |
| **执行结果字段** | `isError`、结构化错误、附加上下文、是否请求结束当前轮次等 |

一个很容易忽略的细节是：

**通用的 `ToolExecutionSuccess.value` 不会自动完整保存进持久化 `tool/result`。**持久事件主要保存模型结果消息、错误信息和 `meta`。

如果接入业务以后需要稳定读取“生成报告的结构化结果”“订单操作回执”“数据库修改结果”，应该设计明确的领域事件或持久记录，不能假定工具运行时的 JSON 一定可以从历史日志完整恢复。  
源码：[工具输出与执行结果契约](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/contracts.ts)、[工具结果写入会话](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts#L236-L284)。

---

## 四、所有普通任务共用的主执行流程

DeepSeek Harness 的核心组织层次是：

**Session → 多个 Turn → 每个 Turn 多个 Step → 每个 Step 一个或多个模型请求尝试。**

一个 Step 中，模型还可以请求多个工具调用。模型重试仍然可以留在同一个 Step 内，不必被误建模成一次新的用户任务。一个 Turn 可以因 pre-step 拒绝、取消等原因没有任何 Step，也可能包含后续 steer／inject 带入的多条输入；因此输入、Turn、业务目标之间不是严格一一对应。  
源码：[Agent 主循环](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L327-L609)。

```mermaid
flowchart TD
    A["普通 prompt 或可唤醒系统消息"] --> B["准入并追加 Inbox"]
    B --> C["启动或唤醒驱动"]
    C --> D["记录 turn/start"]
    D --> E{"claim 输入与 pre-step 准入"}
    E -->|"拒绝、取消或无须 Step"| Z["记录本轮结束原因"]
    E -->|"通过且仍需 Step"| F["记录 step/start 与 user/message"]
    F --> G["模型请求前持久化检查点"]
    G --> H["模型响应"]
    H --> I{"实际有效工具调用"}
    I -->|"有"| J["工具检查点、执行与结果"]
    J --> K{"后续步骤"}
    I -->|"无"| K
    K -->|"工具后续或新上下文"| E
    K -->|"可以结束"| Z
    Z --> L{"当前驱动允许继续"}
    L -->|"走到续跑边界且仍有排队工作"| D
    L -->|"提前退出或无待处理工作"| M["驱动收敛"]
    M --> N{"新的唤醒已锁存"}
    N -->|"有且 Inbox 仍待处理"| C
    N -->|"无"| O["保持静置，等待未来唤醒"]
```

pre-step 拒绝或首个 Step 前接受的输入为空时，也会提前收敛，不因仍有 next-turn 队列就自动走到下一轮。图中的持久化检查点来自标准 base 装配的 checkpoint 插件。prompt 的 accepted 回执不等待这些检查点；模型前、顶层工具前的 flush 与最终业务结果是不同事实。取消前就存在的旧 Inbox 不会仅因保留而在取消后自行重启；新的 waking 输入可以启动新 Turn。

---

这里有六个直接影响业务设计的细节。

### ① 输入先入 Inbox，接收、持久化与执行要分开

普通 Web prompt 返回 `{ accepted: true }`，表示通过准入并交给 Agent。入口同步追加 Inbox 事件，但**不等待 Session flush**。标准 checkpoint 插件在 pre-step、模型请求前和顶层工具执行前建立持久化边界；`turn/end`、`whenIdle()` 本身不承诺末尾事件已经 flush。

Web `requestId` 的去重范围是当前 Inbox 和历史 `user/message.source.rpcId`。它可以处理已观察到的顺序重试，但没有永久接收账本，也没有已确认的首次并发严格幂等保证。claim 已落盘而 user/message 尚未产生时，原 ID 可能已不在这两个查询范围内。

接入方应按第 10.3 节的恢复事实表决定继续或重投，不能用“曾返回 accepted”推导“重启后保证执行一次”。

源码：[Web 准入](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L304-L350)、[去重范围](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L542-L553)、[持久化检查点](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/session/session-checkpoint-policy/src/index.ts#L29-L82)。

---

### ② 模型看到的上下文，会先成为可追踪的会话事实

系统指令、用户输入、插件注入的上下文、运行环境快照、请求配置等，按各自规则进入 Session，再生成模型请求。

这让“模型为什么这样执行”能够从记录重建，而不只是依赖一个无法还原的临时 prompt。  
源码：[运行上下文提交](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/runtime-context.ts#L57-L167)。

模型和工具集合也在 Step 边界固定：本步先确定模型选择并解析可用工具，再组装提示词和执行 pre-step；同一 Step 的请求重试沿用该选择。条件工具的可见声明、PTC 绑定和执行准入保持一致，不能仅在 UI 隐藏工具而仍允许执行。该机制在旧稿源码基线已存在。

源码：[模型与工具快照](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L283-L320)、[条件工具准入](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/index.ts#L244-L297)。

### ③ 是否执行工具，取决于实际 `tool-call` 内容

核心循环会检查响应中实际存在的工具调用块，不能只根据模型的 `FinishReason` 判断。

### ④ 工具执行完通常会再次请求模型

工具输出只是事实和执行反馈。模型通常还要解释结果、决定下一步，或者生成最后回答。

### ⑤ 一条 assistant 消息不是可靠的“最终回答标记”

**核心 `AssistantMessage` 没有 `final: true` 或 `commentary/final` 通道字段。**

Web UI 在收到 `turn/end` 后，从已提交的 assistant 消息中找到最后一条带非空正文的消息，作为收尾展示。Headless 的 JSON 输出另有外层 `final` 事件，那属于接入层投影。

因此接入前端不能看到一段 assistant 文本就立即显示“任务已完成”。  
源码：[Web 收尾展示](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-chat/src/client/conversation-nodes/turn-tail.ts#L58-L99)、[Headless JSON 投影](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/headless/src/json-stream.ts)。

### ⑥ 一次自然结束后，Agent 仍可能被后续消息再次唤醒

后台任务完成、子 Agent 回报、定时任务到期、新用户输入，都可能启动后续处理。普通 Stop 也不建立永久暂停状态。`idle` 是核心运行状态投影：维护任务期间同样可能为 idle，Inbox 中也可能仍有未处理消息。要等待当前活动收敛应使用 `whenIdle()` 等对应等待接口，而不能仅轮询 status；等待完成仍不代表所有 Job 或业务目标完成。详见第 10.1 节、第 10.2 节和第 10.4 节。

### 一个端到端例子：分析 Excel、修复脚本并生成 PPT

下表是**对现有能力的示例组合**，不表示模型每次必定选择相同工具或顺序，也不要求创建子 Agent 或后台 Job。

| 阶段 | 可能发生的实际流程 | 应分别记录的事实 |
|---|---|---|
| 提交 | 先上传素材，再提交带有效附件引用的 prompt | 上传字节、准入结果、requestId、Inbox 入队 |
| 准备 | 领取输入，加载上下文、Skill 和有效工具集合 | Turn／Step、被接受的输入、模型配置 |
| 澄清 | 有必要时询问报告受众或分析口径 | 问题与答复；业务答复不能充当权限批准 |
| 执行 | 读表、改脚本、运行验证、生成 PPT | 各工具调用和结果、已确认变化、失败或未知结果 |
| 可选并行 | 明确需要时委派子 Agent 或开启后台工作 | child Session／Job 及其独立生命周期 |
| 交付 | 检查文件内容与排版，再调用 present | 文件检查结论与路径登记；登记本身不验证内容 |
| 收尾 | 模型整理说明，本轮产生 turn/end | 正文、轮次结束原因、交付与业务结果分别展示 |
| 后续 | 子任务回报、用户追问或恢复流程再次进入循环 | 新输入来源、新 Turn 和已有结果之间的关系 |

实现中可以增加自己的业务任务标识来关联这些记录，但 DSH 不会因这个例子自动提供一个包含全部结果、严格一一对应原始 prompt 的原生“最终任务对象”。

---

## 五、不同业务输出分别经过哪些具体流程？

### 5.1 对话、解释、研究报告

#### 直接回答

> 用户输入 → 上下文准备 → 模型返回正文 → 没有工具调用及待处理下一步输入 → 结束本轮。

#### 需要资料的回答

> 用户输入 → `web_search / web_fetch` 或文件读取 → 工具返回资料 → 模型分析 → 可能继续检索 → 带来源的回答。

搜索与抓取返回的结果，同时可以有：

- 给模型看的正文；
- 给用户展示的来源列表、URL、抓取状态；
- 保存在 `meta` 中、用于回放的展示信息。

这意味着“研究报告”和“直接聊天”通常共用同一个循环，只是前者使用了更多工具。  
源码：[搜索工具](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/search.ts)、[网页抓取工具](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/web/tool-web/src/fetch.ts)。

---

### 5.2 修改代码、操作文件与生成交付物

这三种操作经常一起出现，但需要分开记录。

#### A. 修改已有代码或文件

> 查找文件 → 读取内容 → `edit / write` → 文件观察与版本检查 → 实际写入 → 工具结果 → 验证命令 → 变更展示。

默认文件观察策略要求在覆盖或编辑已有文件前掌握它的内容与版本。文件被其他操作改动后，工具可以拒绝基于过时状态写入，模型需要重新读取再处理。

该保护来自可组合的文件观察策略，适用于其覆盖的文件工具路径；它不是整个工作区的全局锁，也不自动覆盖 Shell、MCP 或 PTC 直接 Node 写文件。多个 Agent 共享目录时，仍需分配写入范围或显式隔离，冲突后重新读取并判断合并方式。详见第 10.8 节。  
源码：[write](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/src/write.ts)、[edit](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/tool-fs/src/edit.ts)。

#### B. 生成文档、表格、PPT 等文件

> 根据任务加载 Skill → 读取素材 → 使用 Python／Node／命令或其他工具生成文件 → 检查结果 → 调用 `present`。

**`present` 的职责非常具体：声明已有文件是本轮交付物。**

它会检查路径、文件存在性和普通文件类型；在工具结果被判定成功的 `tools/result` 通知中登记 `deliverables/presented`，持久落盘仍取决于 Session flush。这些检查不验证文档内容、公式、排版或业务正确性，质量检查需要生成流程另行完成。它本身：

- 不负责制作 PPT；
- 不复制文件；
- 不把文件内容保存成一个不可变历史版本。

用户之后打开的是对应路径的当前文件。如果接入产品需要“每轮结果都有独立历史版本”，需要在自己的产物存储层实现。Host 也可能等本轮结束后才展示 present 文件；若用户必须先看文件再回答阻塞问题，应在提问前提供可打开的文件链接，不能依赖 present 已经可见。  
源码：[present 实现](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/index.ts#L35-L110)、[交付物事件](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/tool-present/src/types.ts)。

#### C. 展示本轮代码变化

`workspace-changes` 为符合条件的顶层 Session，在轮次周围记录 Git 快照和文件工具修改前后的捕获，生成变化摘要和 Diff。它明确排除 subagent／delegated Session；没有 Git 仓库或 Git 不可用时主要依赖文件工具捕获，纯 Shell／Node 修改可能不出现在摘要中。Git 快照反映工作树在一段时间内的变化，也不能据此判定每一行一定由当前 Agent 写入。

需要特别区分两种数据：

- 某次文件工具结果中的 Diff 元数据，可以随工具结果持久化；
- `workspace/changes` 事件本身只登记轮次，逐轮摘要和比较数据由当前 Host 保管，在对应 Session dispose 时清理，Host 不必退出。

**这套展示能力不能直接当作完整逐 Agent 变更审计或通用的一键回滚系统。**普通会话 Fork 也不会自动还原文件或外部系统。需要准确变更归属时，应结合工具记录、明确写入范围、独立工作目录和 Git 提交；这些是接入约定或另行扩展。详见第 10.8 节。  
源码：[变化摘要类型与存活期](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/types.ts)、[逐轮记录器](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/recorder.ts)。

---

### 5.3 计划与执行清单

#### Plan mode：先形成方案，再进入执行

实际流程是：

> 进入计划模式 → 调研与只读探索 → `exit_plan_mode` 提交完整计划 → 用户评审 → 根据结果继续。

用户评审有不同分支：

| 用户操作 | 源码行为 |
|---|---|
| 批准计划 | 在后续接受的 Step 边界退出计划模式 |
| 继续规划、给出修改意见 | 把反馈交回模型，继续修改计划 |
| 关闭本次评审 | 请求结束当前轮次，计划模式仍然保持 |
| 没有可用的问答通道 | 返回错误，不能假定已经批准 |

继续规划／自由反馈在工具实现中可以作为错误结果交回模型，属于评审反馈，不应自动显示为整个任务失败。用户还可以通过 `/plan off` 明确退出模式，不能把 `exit_plan_mode` 评审理解为唯一出口。

**计划模式与文件系统权限是两个独立维度。**进入计划模式不会自动等价于切换到 OS 层的只读沙箱；源码主要通过模式状态和模型指令约束计划行为，具体权限仍由沙箱、审批和工具执行层决定。  
源码：[计划评审与模式切换](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/src/index.ts#L235-L365)。

#### Todo：执行过程中的清单

`todo_write` 接收一份完整清单，状态为：

- `pending`
- `in_progress`
- `completed`

它没有稳定的项目任务 ID、依赖图和调度器。上一轮结束后清单保留展示，**下一轮 `turn/start` 会清空对应投影**。

所以，如果接入项目需要跨天任务、任务依赖、指派负责人、自动重试，不能直接把 Todo 当作这些功能的底层实体。  
源码：[Todo 更新与轮次生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/todo/tool-todo/src/index.ts#L118-L210)。

---

### 5.4 澄清问题与权限审批

这两者在用户看来都是“需要我点一下”，但业务含义完全不同。

#### A. 澄清问题：补足任务信息

例如：

> “这份报告面向管理层还是研发团队？”

对应：

> `ask_user_question` → `userQuestions` 服务 → 问题 UI → 用户回答 → 工具结果 → 模型继续。

标准 Web 的 `standard / cordis / ptc` 预设，使用的是默认 **legacy 等待模式**。

另有显式配置的 timed 模式：

1. 等待一段时间。
2. 超时后返回 `pending`。
3. 模型可以继续处理不依赖答案的部分。
4. 用户稍后回答时，答案成为新的 `user-question-reply` 消息，通过 steer 回到执行链。

**超时不代表用户选择了默认项，更不代表授予权限。**用户提交的某个答案若 `selected` 为空且没有 `custom`，表示跳过该题；当前工具指引明确要求继续处理，不重复追问同一题，也不能将跳过视为授权。timed 的 `pending` 则表示尚未收到答卷，仍可迟到回答。这两种情况需要分别展示。

此外，当前仍被其他 Agent 持有的子 Agent 不能直接调用最终用户的问答通道；需要把未决问题交回父 Agent。判断依据是当前运行时所有权，不只是历史 lineage：带子 Agent 历史的 Session 若后来独立恢复为 runtime root，可以正常询问用户。父 Agent 不在线时，交接不具有自动离线送达保证，详见第 10.6 节。  
源码：[问答工具配置](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/index.ts)、[timed 问答](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/tool-ask-user/src/timed.ts)、[问答服务与调用者限制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/src/index.ts)。

#### B. 权限审批：决定某次操作能否执行

例如：

> “这条命令需要访问工作区之外的文件，是否允许？”

对应：

> 操作提出授权需求 → `approval/asked` → 审批者处理 → `approval/decided` → 执行或拒绝。

当前审批结果有四种：

| 结果 | 含义 |
|---|---|
| `allowed-once` | 批准这一次操作 |
| `rejected` | 明确拒绝 |
| `cancelled` | 请求被取消 |
| `unavailable` | 没有可用审批通道或无法得到有效决定 |

一次扩大权限的批准，只作用于该次调用，不会自动改变会话长期权限模式，也不会自动传给子 Agent。拒绝、取消和不可用都不能当作批准。本地委派在创建时捕获父 Session 的显式 sandbox override，并在装配审批服务时为 child 写入 never 策略；后续明确针对 child 的策略变更可以覆盖它，但父权限变化不会自动同步。详见第 10.6 节。

因此接入项目至少应该保留两种不同的交互对象：**业务问题**和**操作授权**。计划评审可以复用问答基础设施，但也应有专门的业务语义。  
源码：[审批结果定义](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/types.ts)、[扩大权限的执行检查](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sandbox/sandbox/src/escalation.ts)。

---

### 5.5 工具执行：Native 与 PTC

两种方式的差别既涉及模型如何表达操作，也涉及执行和审计范围。

| 方式 | 模型提交什么 | 实际执行路径 | 返回给模型的内容 |
|---|---|---|---|
| **Native** | 直接调用 read、bash 等工具 | 统一工具执行管道 | 各工具的模型内容投影 |
| **PTC 中的 tools 调用** | run_code 内调用 `tools.<name>()` | 内层工具仍走统一管道 | 程序筛选、聚合后的输出及按规则附加的内容 |
| **PTC 中的原生 Node 操作** | run_code 内 import Node API 并执行 | 当前 Node runtime 的进程与沙箱策略 | 程序显式输出；不自动生成逐项 fs 工具事件 |

公共工具管道包含参数验证、执行前策略、guard、必要审批、实际执行、输出验证、执行后处理和结果提交。PTC 程序可以取得规范化 JSON，先筛选、聚合再返回，不会自动把每个子工具的全部结果灌入模型上下文。

**标准 base 使用的 Node PTC 不是只能调用 tools 的解释器。**它允许通过 `await import(...)` 使用 Node API，直接文件访问受执行沙箱策略约束。直接文件、网络、子进程操作不会自动变成对应的独立 Harness 工具调用；不能据“所有操作都走工具管道”推导完整逐项审计或文件观察保护。

工具的并发安全声明和独占屏障约束的是相应执行批次，不等于跨 Session、跨进程、跨桌面的全局互斥。PTC 程序中的原生异步操作也不能因此自动得到完整资源隔离。

源码：[统一工具管道](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/pipeline.ts)、[批次调度](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts)、[Node PTC 能力](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/index.ts)、[Node 直接操作边界](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/README.md)。

---

#### Node PTC：程序语法与内存保持是两项配置

当前 Node provider 有三种执行模式；`vm-script` 是本次新增。配置对应的实际行为如下：

| 配置 | 模型程序的写法 | 跨调用内存 |
|---|---|---|
| `executionMode: per-call`（默认） | async 函数体，可用 `await` 和 `return` | 每次新进程，不保留 |
| `executionMode: persistent-in-memory` | REPL；支持顶层声明／await，使用末尾表达式或 console 输出 | 按 live Agent／stateOwner 尽力保留 |
| `executionMode: vm-script`，`scriptPersistence: false`（Script 默认） | VM Script；支持顶层声明／await、动态 import、末尾表达式 | 每次新进程和新 context |
| `executionMode: vm-script`，`scriptPersistence: true` | 同一 Script 语法 | 按 stateOwner 复用进程与 context |

REPL／Script 不支持顶层 `return`；Script 不支持静态 import／export 和顶层 `using`，动态导入及块内资源管理按实现支持。`programFormat` 表示语法，`retainsState` 表示是否保留内存；不能再用“是不是 REPL”推断后者。`scriptPersistence` 只用于 `vm-script`。

**内存保持不是任务持久化。**Host 重启、Agent 销毁、取消、超时或进程失败可以清空变量；恢复 Session 不会恢复这些变量或未完成 Promise。一次性升权在独立临时环境中执行，不能读取原保留环境的变量，也不向它写回新声明。VM context 本身不建立额外权限隔离；直接 Node 操作仍受进程沙箱约束。失败与取消不回滚已发生的文件或外部变化。

#### `run_code` 的取消结果需要单独识别

运行中，若调用方信号已取消且 runtime 返回 abort，当前版本将工具结果记为 `AbortError / ABORTED`；不是一律 `CODE_RUN_FAILED`。尚未派发就取消仍可为 `ABORTED_BEFORE_DISPATCH`；超时、清理失败或没有调用方取消的 runtime-local abort 仍归 `CODE_RUN_FAILED`。Agent 的取消原因另在 `turn/end` 中记录。历史日志不会重写，旧版取消记录仍须兼容读取。

源码：[Node 配置](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/config.ts)、[执行模式与状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/src/execution.ts#L143-L178)、[Node PTC 使用说明](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/README.md)、[取消分类](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tool-executor-ptc/src/ptc.ts#L694-L711)、[取消迁移说明](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/ptc-caller-cancellation/guide.zh.md)。

---

### 5.6 后台任务、多 Agent、Workflow、长期目标、定时任务

这些机制承担不同的执行与持续推进职责，生命周期必须分开理解。

#### 先用一张表区分它们

| 机制 | 典型需求 | 启动后先得到什么 | 后续如何推进 |
|---|---|---|---|
| **Job** | 跑一个耗时命令、后台处理一批文件 | Job ID | 查看输出、等待、取消，或接收完成通知 |
| **Subagent** | 分给另一个 Agent 独立分析或实现 | 子 Agent 身份／激活回执 | 子 Agent 运行，主动发消息或在结束后回报 |
| **Workflow** | 对很多对象执行多阶段、多 Agent 编排 | 前台聚合结果，或后台 Job／Run ID | JavaScript 脚本控制并行、流水线和聚合 |
| **Agent Teams** | 多个长期存在的队友共同处理任务板 | 队友记录、消息回执、任务记录 | 成员通信、认领任务、更新依赖与完成状态 |
| **Goal** | 持续推进一个目标，允许经历多轮对话 | 持久目标状态 | Goal driver 按条件自动启动下一轮 |
| **Schedule** | 明天提醒、每周生成报告 | 持久日程记录 | 到点把 prompt 投递到原会话，重新进入 Agent 循环 |

#### A. Job：后台执行资源

典型流程：

> `bash` 或 `workflow` 创建后台工作 → 返回 Job ID → 工作继续执行 → 完成 → 通知拥有它的 Agent。

管理工具是：

- `job_list`
- `job_output`
- `job_kill`

`job_output` 可以增量读输出，也可以等待；**等待超时不等于后台工作被取消**。`job_kill` 受理取消后通常先进入 stopping；最终记录通常依据 producer 的完成信号结算为 completed、killed 或 failed，竞态中也可能已先完成。异常 teardown 可以只将注册记录强制记为 failed，不能据此断定底层资源或外部副作用已经停止；请求受理也不能直接显示为 killed。接入方应保留 cause、producerReported 和诊断；即使 producerReported 为 true，也不是资源已释放的通用认证。源码：[Job 结算事实](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs/src/types.ts#L39-L48)、[teardown 强制失败](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/src/index.ts#L689-L711)。默认完成通知在 owner idle 时可 followup 唤醒，在 owner running 时使用不唤醒的 inject；quiet、唤醒预算、已消费结果和 teardown 会改变通知分支。详见第 10.2 节。

**结果通知与等待补充（旧基线已有）：**小体积完成通知可以直接携带尚未消费的输出；默认上限 `inlineOutputBytes=2048` 按整条通知的 UTF-8 字节数计算，并受 producer 输出限制约束。`job_output` 可以撤回仍 pending 的重复完成通知并取回已暂存输出，不能把“没有第二条通知”理解为没有完成。

`job_output(wait:true)` 等待期间，真人 `source.kind=user` 的 next-step 输入可以提前解除这次等待，返回当前输出和 Job 状态；后台工作继续。next-turn 排队和其他来源上下文不等同于这一触发，也不能将此规则推广到所有子 Agent 等待接口。

源码：[Job 通知与输出消费](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts#L260-L282)、[真人插话解除等待](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts#L458-L535)。

Job 是统一的后台生命周期容器，可以承载子进程、Workflow 等异步 producer，不等同于操作系统进程。Job registry 和输出缓冲主要是进程内状态。虽然会话里记录 `job/registered`、`job/settled`，但重启后不能据这些日志恢复一个已经丢失的操作系统进程。  
源码：[Job 生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/src/index.ts)、[Job 控制与完成通知](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts)。

#### B. Subagent：独立执行上下文

两种主要本地方式：

- **`subagent`：** fresh context，不复制父对话历史。
- **`subagent_fork`：** 继承父会话已完成轮次的历史前缀。

这里的 fork 子 Agent，不会复制父 Agent 当前尚未完成的那一轮。它与 Web 中按指定历史位置分叉普通会话的规则也不同。

调用 `subagent` 首先返回激活回执，之后结果通过两条路径回来：

1. 子 Agent 主动 `send_message`；
2. 运行时发送子 Agent 收敛结束的通知，携带结束原因、结尾结果或诊断。

父 Agent 不会自动收到子 Agent 的全部思考和工具历史。子 Agent 的完整历史属于其独立 Session。已经受理的普通本地子 Agent 不会因父 Agent 的普通 Stop 自动取消；结果向原 live parent 回传，父不在线时不保证离线保存后重送。delivery 为 caller 的调用不再另发父节点收敛通知。详见第 10.1 节、第 10.2 节和第 10.6 节。

本地可续聊子 Agent 结束并卸载后，后续消息可以从持久会话冷恢复；这属于重新启动后续执行，不是恢复上一次模型请求的中间机器状态。  
源码：[spawn](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent-spawn-in-process/src/index.ts)、[fork](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent-fork-in-process/src/index.ts)、[回流消息](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/continuation-messages.ts)。

#### 本地委派的 preset 与工具限制

当前委派工具注册由 preset revision 共享，Agent 切换 preset 通过作用域继承选择工具，修复往返切换后委派工具暂时缺失。当前 Agent 的工具限制及历史 `toolFilter` 同时约束模型声明、执行和委派提示词，不应影响共享同一 preset 的其他 Agent。子 Agent preset 的存在性和可加载性延迟到真正委派时解析；选中目标缺失时本次工具报错且不启动 child，不能把候选 ID 出现在 schema 中当作已验证可用。

子 Agent 已成功主动向父 `send_message` 后，若没有新的输入或工具调用，自动收尾通知可以省略重复的 closing text；终态仍会回报。这项减少重复机制在旧基线已经存在。

源码：[委派工具注册与作用域](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/tool-subagent/src/index.ts#L334-L388)、[preset 调用时选择](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/tool-subagent/src/preset-selection.ts)、[子 Agent 收尾通知](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/continuation-messages.ts#L132-L172)。

#### 外部 `subagent_oar`：独立的一次性调用

这是原稿遗漏的既有可选实验能力。部署者配置 runtime 别名后，模型可把任务交给本地 Codex／Claude 等原生 CLI：返回 child ID，随后送回最终正文或失败诊断。它不创建 DSH child Session，不提供 DSH continuation／resume，也不把原生 CLI 的完整工具轨迹映射成 DSH 子会话日志。

原生 CLI 需另行安装、认证并能被 Host 找到；其权限和进程生命周期按对应 provider／OAR 契约处理，不套用本地 DSH child 的 sandbox 快照及审批规则，也没有原生审批自动转接到 DSH UI 的保证。取消不回滚外部动作。

源码：[OAR 工具](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-subagent-oar/src/index.ts#L35-L99)、[外部执行与边界](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/subagent-oar/README.md)。

#### C. Workflow：脚本控制的编排

`workflow` 的主要编排接口是：

| 接口 | 用途 |
|---|---|
| `agent()` | 等待一个子 Agent 的最终文本或经过 schema 验证的结果 |
| `parallel()` | 并行执行一组任务，并等待这一组结果 |
| `pipeline()` | 每个输入对象独立经过多个阶段 |
| `phase()` | 标记进度阶段 |
| `log()` | 记录进度说明 |

这里的 Workflow 脚本运行在专门的受限编排环境中，不直接提供文件系统、网络、定时器或 Node.js API；实际工作由 `agent()` 委派的 Agent 承担。它与 `run_code` 的 Node PTC 环境不同。源码：[Workflow 脚本契约](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts#L158-L166)。

这里有两个重要边界：

- 普通成员失败可以作为 `null` 返回，由脚本决定如何聚合；Workflow 正常结束不保证每个成员都成功。
- 脚本、参数、基础设施、执行限制等致命错误，会终止整个 Workflow。

前台 Workflow 绑定当前工具执行的取消信号，父当前执行取消会使它收敛；后台 Workflow 复用 Jobs，不绑定启动它的工具 Step 信号，所以普通 Stop 后默认继续，需要单独取消该 Job 或由 owner teardown 处理。其生命周期事件可以保存，但正在运行的 JavaScript、Promise 和执行现场不会因为有日志就自动恢复。  
源码：[Workflow 工具与前后台分支](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts)、[编排运行时](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow-ptc/src/runtime.ts)。

#### D. Agent Teams：持久队友和共享任务板

这是实验性能力，包含：

- Lead 与命名队友；
- 队友之间发消息；
- 等待成员或任务状态变化；
- 共享任务板；
- 任务依赖、认领、修改、完成；
- revision 比较更新，防止覆盖别人的新状态。

**任务 ready 不会自动启动一个 Agent 去执行它。**模型仍需要认领、通知、执行和更新任务。

成员运行出错、结束或 inactive 都不会自动释放任务。owner 或 Lead 可以 release，只有 Lead 可以 reassign；这些操作受 revision 校验约束，且只更新任务板，不停止旧 worker、不自动唤醒接手者。Lead 需显式协调执行与任务记录，详见第 10.7 节。

`writeScopes` 提供重叠写入警告，但不阻止重叠 claim、越界写入，也不建立目录隔离。多 Agent 并行编码仍需明确写入范围；worktree 属于可选的显式工具，详见第 10.8 节。  
源码：[Team 工具](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/src/index.ts)、[任务板状态与约束](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/task-board.ts)。

#### E. Goal：跨轮持续推进

Goal 有两组独立状态：

| 状态维度 | 当前值 |
|---|---|
| 持久业务阶段 | `active / paused / blocked / complete` |
| 当前进程是否允许自动推进 | `armed / disarmed` |

因此，一个持久状态为 active 的目标，在恢复后也可能不会自动继续运行。

实际推进是：

> Goal active 且 armed → owner 空闲且受跟踪的后代执行等条件满足 → 生成 Goal continuation 消息 → `followup` → 新 Turn。

这里的等待条件不能扩大成“等所有后台 Job 完成”。Goal driver 并不以整个 Job registry 为统一完成屏障。

恢复或分叉后会停止自动推进，需要明确重新启用；轮数限制、错误和输出上限也会影响后续运行。Stop 正在执行／已认领的自动 Goal round 时，driver 在 idle 时仅对仍匹配目标 ID、revision 且保持 active + armed 的 Goal 执行 pause；期间已有明确变更时不以旧回调覆盖。Stop 普通用户 Turn 时，Goal 可仍为 active，但 disarmed。普通后续消息不自动等价于 Goal resume。详见第 10.1 节。

恢复入口还要按持久 phase 区分：模型 `update_goal(action=resume)` 不能自行恢复持久 `phase=paused` 的 Goal（也包括 Stop 自动轮次后得到的暂停），返回 `GOAL_TOOL_RESUME_PAUSED`，需用户通过 Host／UI／命令入口恢复；直接真人请求可以允许工具重新启用恢复出的 `active + disarmed`。本次只调整工具参数容忍度：忽略与所选 action 无关但类型合法的可选字段；`edit` 的有效字段、`blocked` 的非空理由、权限与 revision 校验仍然生效。

源码：[Goal 操作与恢复限制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/tool-goal/src/index.ts#L255-L321)。

**Goal 完成需要目标状态的变更，不能用 `turn/end: completed` 替代。**  
源码：[Goal 类型](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/types.ts)、[Goal 自动轮次驱动](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/src/index.ts)。

#### F. Schedule：未来的输入投递

支持的时间规则包括：

`after / at / every / daily / weekly / cron`。

当前四个日程工具 `schedule_create / schedule_list / schedule_delete / schedule_update` 会拒绝 delegation depth 大于 0 的调用会话，返回 `subagent_session`。需要由有效委派深度为 0 的调用会话办理。有效深度取持久 Session header 与 runtime 配置中的较大值，runtime 不能降低已记录的深度；不能套用问答服务“恢复为当前 runtime root 后可提问”的所有权规则。源码：[日程工具调用者限制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/tool-schedule/src/index.ts#L228-L237)、[有效委派深度](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/depth.ts#L18-L35)。

实际流程是：

> 保存日程 → Host 检查到期 → 找到或恢复原会话 → followup 追加 Inbox 并唤醒 → flush 确认 Session 持久化 → 保存送达回执并推进日程。

Agent 执行可以在 followup 后就开始，与后续持久化、回执提交重叠，不能画成“回执保存成功才允许模型执行”的严格串行链。

**日程的 delivery receipt 证明这次输入持久投递已被确认，不证明模型或外部动作成功；没有新 receipt 也不能证明输入从未入队或执行。**

当前实现还处理了这些情况：

- Host 重启后补送过期任务；
- 周期积压合并为最新一次应执行的触发；
- 某些崩溃边界可能重复投递；
- 删除日程无法撤回已经进入 Inbox 的消息；
- 失败任务没有独立退避重试 timer，但后续 service 启动、有效管理修改、provider 就绪或其他任务 timer 触发的新扫描，可能重新投递它；
- 真正退出 Host 后不运行调度，休眠期间也不保证准点执行；恢复运行后的下一次扫描按当前时间处理。

因此不能把失败写成“永不再试”，也不能承诺“持续自动重试直到成功”。详见第 10.5 节。

所以，“每周发一次报告”如果涉及外部发送，外部业务仍应记录发送标识和实际结果，不能只凭 schedule receipt 判断报告已发送。  
源码：[Schedule 投递链](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/runtime.ts#L90-L166)、[验证回执不代表执行的测试](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/delivery.spec.ts)。

---

### 5.7 Creator 与插件安装：运行能力的变化

例如：

> “给我的 Harness 增加一个番茄钟面板。”

Creator 对应的流程大致为：

1. 加载插件开发 Skill。
2. 用 `cordis_inspect_list / cordis_inspect_query` 检查真实 API、配置和界面插槽。
3. 编写插件文件。
4. 调用 `plugin_manager` 安装或启用。
5. 校验依赖、版本与需要批准的安装脚本。
6. 修改 Profile 配置。
7. 热加载应用变化，或者返回需要重启等结果。

插件管理结果至少要保留三个独立维度：`changed` 表示被跟踪的磁盘配置是否改变；`application` 表示应用结果；`stage` 表示最后尝试 install／enable／remove 的哪一步。还需保留 error、packageResult 和 pendingBuilds 等诊断。

`application` 的取值如下：

| `application` | 含义 |
|---|---|
| `applied` | 已生效 |
| `overridden` | 已保存，但被更高优先级配置覆盖 |
| `restart-required` | 需要重启才能生效 |
| `failed` | 操作失败 |
| `cancelled` | 安装取消并完成对应恢复处理 |

特别地，`application: failed` 仍可能伴随 `changed: true`，不能推断“失败就什么也没改”。安装脚本的 approvedBuilds 是配置中的脚本许可，与某一次沙箱操作的 allowed-once 不属于同一授权对象。

源码：[独立结果维度](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/types.ts#L154-L176)、[失败后仍比较磁盘状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/index.ts)。

此外，Profile 级插件变更会影响同一 Profile 中的其他会话。接入项目如果加入多用户或多个隔离工作环境，应明确插件安装的作用范围。  
源码：[Creator 预设](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/web-app/presets/cordis.patch.yml)、[运行时检查工具](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/extensions/tool-cordis/src/index.ts)、[插件管理与结果状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/tools.ts)。

---

#### 本版新增的 Host 平台检查与操作诊断

bundle 可以用 `dsh.bundle.platforms` 声明支持的宿主操作系统。检查针对运行 DSH 的 Host，不是浏览器设备；不支持时返回 `unsupported-platform`，且不会自动使该 bundle 生效。包管理安装和激活是两个阶段：不支持的平台仍可能已安装依赖，但 bundle 选择未改变。因此错误回执仍不能作为“没有任何磁盘变化”的证明。

插件管理新增 `plugin-manager/operation` 诊断事件，用同一个操作 ID 关联 `started / settled / unknown`。`settled` 带实际 `application`、`changed` 与错误码；`unknown` 或只有开始记录时不能推断最终应用结果。这是有界诊断信息的来源，不是新增完整业务审计或自动回滚保证。

源码：[平台准入](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/app-boot/src/bundle-platform.ts)、[安装与激活分离](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/operations.ts#L531-L544)、[关联操作诊断](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/types.ts#L385-L428)。

#### 模型目录变化不等于切换当前模型

DeepSeek account／API key 的模型目录首次使用后按 `modelsMaxAgeMs` 自动刷新，默认十分钟；设为 `0` 时不安排自动 timer，改为访问时刷新。刷新失败保留当前凭据／端点范围内最近成功的目录和角标，成功刷新可移除旧角标并通知已打开的选择器。角标只是展示元数据，不是权限授予、能力保证或切换当前 Session 模型的指令。

源码：[模型目录缓存](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-deepseek/src/listing-cache.ts)、[模型目录升级说明](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.4/model-listing-refresh/guide.zh.md)。

---

### 5.8 还需要纳入总图的扩展流程

| 能力 | 业务流程 | 当前边界 |
|---|---|---|
| **MCP** | 连接服务 → 发现工具／资源 → 注册能力 → 调用 → 结果转换 | 不是所有上游多模态内容都能直接展示；当前不支持必须使用 MCP task execution 的工具 |
| **浏览器操作** | 选择 provider → 获取页面状态 → 执行动作 → 再观察 | 提供者位于实验能力中，需显式组合 |
| **桌面 CUA** | 选择应用 → 校验或取得应用授权 → 观察窗口／截图 → 输入或操作 → 验证 | 官方原生 bundle 挂载 macOS；Profile 保存授权，Bundle ID 为主要身份；有单操作与撤销协调，完整流程仍不独占，见 10.8 |
| **语音输入** | 录音 → 本地识别 → 插入草稿 → 用户提交 | 不会自动提交 Agent，也不能由此推导出语音输出能力 |
| **Webhook** | 验证外部事件 → 匹配规则 → 创建工作区会话 → 投递 prompt | HTTP 接收成功不表示 Agent 已完成；delivery ID 也不是内置去重保证 |
| **可选行动卡** | 模型提出建议 → 用户点击 → 后台执行 → 保存决定与结果 | 与阻塞提问不同；`propose_action` 本身不执行建议动作 |
| **Worktree／Forge** | 显式选择隔离检出 → 会话执行 → PR 绑定、状态与 Diff → 显式评审或合并 | 新增可选实验组合，不默认为每个 Agent 隔离；详见 5.9 |
| **LiveShare** | 启用并连接共享服务 → 分享 Session → Viewer 受限交互或 Fork | 已有实际 Host／Viewer 实现，仍需外部 Relay，非默认启用；详见 5.10 |

行动卡中的个性化页面插件有专用 `undo/restore`；这类撤销针对具体插件安装操作，不构成任意文件修改或外部操作的通用回滚能力。  
源码：[实验能力目录](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/README.md)、[MCP 结果处理](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/mcp/mcp-client/src/tools.ts)、[行动卡](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/action-cards/src/index.ts)、[LiveShare 当前实现](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/liveshare/README.md)。

---

### 5.9 Worktree 与 Forge：会话工作区和变更请求

当前新增的“变更请求与工作树”实验组合，将会话检出、代码变化和 PR 状态连起来。它与已有的模型 `create_worktree` 工具是不同入口；两者都需要显式启用，普通 Session 和本地 child 仍默认沿用已有 cwd。

#### A. 新会话选择 worktree

在满足 Git 与写入策略的工作区中，用户可在第一条消息前勾选 worktree。消息先受理到 Session，创建流程通过 maintenance 暂留输入，创建分支和检出、切换 cwd 后再放行。卡片显示准备／检出进度。这里可以出现 **AgentStatus=idle，但仍有维护工作和等待消息**。

| 情况 | 实际后续 |
|---|---|
| 创建成功 | 发布工作目录上下文，然后执行已受理输入 |
| 创建失败或卡片“取消” | 终止此次创建尝试，保留等待输入及请求；可重试，或选择“不使用工作树”撤回请求，在当前 cwd／检出继续 |
| 重试 | 使用新的自动分支名再创建；旧尝试可能留下的分支／目录不自动删除 |
| Agent 已有其他执行或维护活动 | 不采用同一收件箱暂留路径；首步有 pre-step 兜底，创建失败可以结束该 Turn |

默认自动名称改为 `dsh-<Session UUID 前八位>-<四位随机值>`；无 UUID 时使用随机后缀。接入方应使用返回的 `path / branch / baseCommit / repositoryRoot`，不要依赖旧的 `worktree-<完整 UUID>` 规律。新检出从所选本地提交／分支／标签产生，未提交修改不会自动复制，也不自动 fetch。

#### B. 检出被删除之后

插件能识别它创建的 worktree 缺失，暂留相应新输入，并提供“恢复工作树”或“在项目目录继续”。恢复优先检出现有分支；分支也丢失时从记录的 `baseCommit` 重建。**被删除目录中从未提交的修改无法因此恢复。**已有目录或未完成恢复的残留不能仅凭“目录存在”判定可继续；要核对检出身份。状态检查失败与已有活动等路径不保证同样暂留，不能把 UI 的正常等待流程写成所有情况下的强制拦截。

#### C. Session 与 PR 的关系

`forge-session` 从支持的 Shell 命令和结果识别 PR 创建／引用，以及推送分支；也可显式 track／dismiss。绑定记录持久化到所属 Session，可随 Fork／恢复携带；轮询状态和界面展示是另一个层次。子 Agent 绑定留在其自己的 Session，不自动汇总到父。

面板提供本地不同范围的 Diff、PR 检查与评审状态、标记为可评审以及显式合并。当前随 bundle 的提供方是 GitHub，状态和操作依赖 Host 上可用且已认证的 `gh`。合并携带用户查看时的 head 提交；head 已变化时拒绝旧确认。界面“创建变更请求”是向 Agent 发送一条任务消息，不等于 PR 已创建。

识别只覆盖约定的命令／结果形态；后台命令后续输出、任意脚本、其他平台和失败的分支查找不构成完整自动绑定保证。PR 状态、文件 Diff、Session 执行和实际合并结果应分别记录。面板不自动删除检出、合并子 Agent 成果或提供整个工作区回滚。

源码：[Forge 组合与默认关闭](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-bundle/README.md)、[会话暂留及创建](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-forge/src/worktree.ts#L443-L570)、[worktree 恢复](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/src/index.ts#L130-L155)、[变更请求绑定](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/forge-session/src/index.ts)、[面板行为与限制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/client-ui-forge/README.md)。

---

### 5.10 LiveShare：共享 Session 的受限交互

原稿“只有协议定义”的判断已经过时。当前仓库已有 Owner Host、Viewer、分享管理界面、Relay gateway、权限检查、受限执行和 Fork 记录实现。该包仍是**需要显式启用的实验能力**；默认 Profile 不启用，并且需要另行部署且协议版本匹配的 Liveshare／Relay 服务。仓库内的 gateway 不等于已经提供完整共享服务器、身份后端和部署设施。

#### 实际业务流程

1. Owner 启用组合、连接共享服务并完成身份验证。
2. 选择 Session，授予 `view` 或 `write`，另行决定是否允许 Fork 及暴露哪些可选插件端点。
3. Relay 认证 Viewer；Owner Gateway 再检查调用者、分享、目标和权限范围。
4. Viewer 向源 Session 或自己获准的 Fork 提交输入；pre-step 再核对授权，之后才进入模型执行。
5. Viewer 输入参与的轮次使用限定工具和目录范围；结果通过共享通道展示。

| 权限或操作 | 当前含义 |
|---|---|
| `view` | 可以向共享 Session 提问、提交输入和 Stop；执行工具面以读取／检索／交付等允许项为主 |
| `write` | 同样可以交互和 Stop，并额外允许受授予目录约束的 `edit / write` |
| Fork 开关 | 与 view／write 独立；允许按已完成历史前缀创建 Viewer 所有的 Fork |
| 附件 | 按目标可见性和准入规则处理，不要求 write 或 Fork 开关 |
| 会话管理 | Viewer 不因此获得 Host 设置或凭据管理权；不能重命名源 Session，可以重命名自己的 Fork |
| 插件端点 | 必须同时有当前插件声明和 Owner 对本分享的明确选择，声明本身不授予访问 |

**`view` 不是只能旁观聊天记录的权限。**它也能触发模型执行；其 Stop 可以停止源 Session 当前的 Owner 轮次。这应在接入产品的权限文案中明确。

默认共享通道中的交互式提问与审批仍由 Owner Host 处理。Viewer 能提交输入和 Stop，不意味着它可以替 Owner 回答交互问题或批准操作。

Owner 自己开始的轮次最初保有 Owner 工具；一旦 Viewer 插话进入该轮后续步骤，运行范围会收窄。Owner 再插话不会把已经受限的轮次重新放宽。已排队的 Viewer 输入也不能仅凭入队时的授权永久通行，执行前需要再检查。

Fork 记录绑定分享、Viewer 与源会话，Viewer 可见源会话及自己的 Fork。Fork 创建和登记存在各自的恢复边界，不能推导为无重复、无孤儿记录的原子业务事务。停止、撤销或到期也不会回滚已完成写入。Host／Relay 可用性、授权、输入受理、执行结果与恢复状态应分别建模，不能将本实现写成默认开箱可用的多租户协作平台。

源码：[LiveShare 组合、部署与限制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/liveshare/README.md)、[Viewer 访问策略](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/liveshare/src/host/viewer-access-policy.ts#L111-L179)、[源会话提问与 Stop](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/liveshare/src/host/viewer-access-policy.ts#L306-L322)、[受限工具集合](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/liveshare/src/host/shared-tools.ts#L153-L184)、[轮次权限收窄](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/liveshare/src/host/share-host.ts#L266-L305)、[执行前授权复核](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/liveshare/src/host/share-host.ts#L452-L476)。

---

## 六、正常输出之外，必须覆盖哪些状态与异常流程？

### 1. 核心 Agent 状态只有两种

源码原生的 `AgentStatus` 是：

- `idle`
- `running`

等待用户回答、等待审批，都可能仍然是 running。还有一个相反方向的边界：maintenance 期间 status 可以是 idle，但内部 activityDone 尚未结束。因此 idle 不能统一解释为“没有任何活动、没有待处理输入、可以随意开始新操作”。`whenIdle()` 等待当前活动及其替换活动收敛，仍不检查所有领域对象是否完成。

如果接入界面要显示“思考中、执行中、等待用户、等待授权、重试中、停止中”，这些应当是**根据领域事件推导出的活动阶段**，不要误认为 DeepSeek 核心已经提供了同名状态枚举。  
源码：[AgentStatus](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent/src/runtime-types.ts#L128-L150)。

### 2. 本轮结束原因当前定义了 7 种

| `TurnEndReason` | 意义 | 接入产品应该如何解释 |
|---|---|---|
| `completed` | 本轮正常结束 | 本轮执行结束；业务目标是否完成另判断 |
| `aborted` | 活动被取消 | 展示取消原因，保留已发生的结果 |
| `blocked` | pre-step 拒绝进入执行 | 显示阻碍；不是“正在等审批”的同义词 |
| `error` | 无法恢复的错误 | 展示结构化错误与后续处理入口 |
| `max-tokens` | 本轮至少一个 Step 达到输出上限 | 展示截断；不能标成完整成功 |
| `interrupted` | 恢复时补齐崩溃遗留的开放轮次 | 展示上次执行意外中断 |
| `forked` | 分叉截点落在开放轮次中，构建子历史时补齐 | 属于历史分叉语义 |

`interrupted` 和 `forked` 不是普通实时循环自然发出的结束原因。

另外，达到输出上限的响应中，工具调用不会被执行；不能根据一段未完整输出的工具参数开始操作。  
源码：[结束原因定义](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts#L193-L238)、[响应处理](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L499-L597)。

### 3. 工具失败与整轮失败要分开

普通工具失败通常会成为 `isError: true` 的工具结果，然后交给模型：

> 执行失败 → 读取错误 → 调整参数或采取其他允许的方式 → 继续任务。

整个 Turn 仍可能正常完成，例如模型成功解释了无法完成的原因，或者修正了错误后完成任务。

所以不能把任意一个失败工具卡，直接映射成任务总状态 failed。`run_code` 的调用方取消另按第 5.5 节区分 `ABORTED`、派发前取消与真实执行失败；它们不应共用一个“程序错误”分类。

### 4. 压缩与重试是独立流程

源码里至少要区分：

| 情况 | 发生什么 |
|---|---|
| 普通模型请求失败 | 按重试策略退避，仍属于同一 Step 的后续 attempt |
| 上下文压力过大 | 尝试工具结果裁剪或摘要压缩 |
| 切换到容量较小的模型 | 针对新模型做容量检查和必要压缩 |
| Provider 报上下文溢出 | 尝试缩减模型可见上下文后重试 |
| 图片预算超限 | 对旧图片做 offload，以占位和句柄代替图像字节 |
| 用户 `/compact` | 进入维护流程，完成压缩后再处理排队输入 |

压缩替换的是**模型可见的历史视图**，原始追加日志仍然保留。  
源码：[请求重试](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm-retry/src/index.ts)、[压缩入口](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/index.ts)、[压缩提交](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/compaction/compaction-basic/src/region.ts#L471-L520)。

### 5. 崩溃恢复必须保留“结果未知”

源码明确区分两类情况：

| 崩溃前的记录 | 恢复后含义 |
|---|---|
| 模型提出工具调用，但没有记录工具开始 | `TOOL_NOT_STARTED` |
| 已记录 `tool/call`，但没有持久化 `tool/result`；执行体或外部动作是否发生仍可能未知 | `TOOL_OUTCOME_UNKNOWN` |

第二种尤其重要。

如果工具负责发送邮件、上传文件、创建订单或修改数据库，进程在结果持久化前崩溃，外部操作可能已经成功，也可能尚未真正开始。自动重新执行可能造成重复副作用。

接入业务应在恢复时先查询外部状态、利用已有幂等标识或取得明确决定，再确定是否重试。恢复重建的是日志和中断边界，不是旧模型请求、Promise、Workflow 或操作系统进程的执行现场。恢复出的 pending Inbox 默认静置，新的可唤醒输入才会继续驱动。

还应区分 crash 与正常 dispose：正常销毁可明确取消并持久记录未消费的队列项，不能把所有退出都解释成“未处理工作必定保留”。Fork 中的 TOOL_NOT_STARTED 也只说明继承前缀没有开始记录，父分支可能已在截点之后执行，不能据此盲目重复。输入恢复的完整决策见 第 10.3 节。  
源码：[会话修复逻辑](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/repair.ts#L14-L97)。

---

## 七、输入控制、历史操作和接入协议也属于业务流程

### 1. 执行中追加消息：三个核心语义

| 核心方法 | 放入哪里 | 是否唤醒空闲 Agent | 用途 |
|---|---|---:|---|
| `followup()` | 下一 Turn | 是 | 普通新输入、未来任务 |
| `steer()` | 下一 Step | 是 | 执行过程中的补充或纠正 |
| `inject()` | 下一 Step | 否 | 插件追加上下文 |

**Steer 不会改写已经发出去的模型请求。**它是在后续允许接收的 Step 边界生效。上表描述正常投递目标：若新的 waking 输入在当前执行已 abort、尚未收敛时到达，followup／steer 都会改投 next-turn 并锁存唤醒；等取消收敛后启动新 Turn。inject 不锁存唤醒。

Web Stop 的 keepInbox 保留核心队列中尚未 claim 的普通输入；插件仍可撤回其自有自动消息，例如 Goal driver 的 queued round。已经 claim 的输入不会被自动放回。保留队列本身不使被取消的驱动重启。核心取消方法还有其他参数组合，因此“停止当前执行”“清空排队输入”“取消相关后台工作”“暂停自动触发”必须按各自控制入口实现，不能视为同一个 Stop 已经完成。  
源码：[输入与取消方法](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L170-L197)、[Web 控制入口](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L379-L477)。

### 2. 命令、Skill 与普通消息要正确分流

- 已注册命令：进入命令 handler，记录 `command/run`、`command/done`。
- 显式 Skill 调用：仍可作为普通 prompt 文本发送，在 pre-step 加载 Skill 指令。
- 普通自然语言：进入 Agent 推理循环。

不能只凭“字符串以 `/` 开头”判断是否绕过模型。命令 handler 自己也可能触发模型工作，例如压缩。命令回执与 command/done 记录也不自带强制 flush；需要独立持久确认时仍按持久化契约处理。  
源码：[命令执行](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/commands/src/index.ts#L332-L430)、[Skill 调用识别](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/src/index.ts)。

#### Skill 目录不完整时继续使用已确认的能力

当前文件系统 Skill provider 按根目录独立发现。某个根读取失败时记录警告、跳过该根，保留其他根发现的 Skill，并将观察标为不完整；请求取消仍传播，不当作普通发现失败吞掉。模型收到的是带 `incomplete` 标记的当前目录，替换旧目录；缺失项不能继续按旧目录假定存在。较高优先级来源不可用时，同名的较低优先级定义可能成为当前可用项，下次查找会重试发现。

因此应区分“没有已确认可用 Skill”和“完整扫描后没有 Skill”。Skill 摘要也不等于完整指令，实际执行仍须加载选中的 Skill 内容。

源码：[逐根发现与错误处理](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/skill-filesystem/src/index.ts#L179-L213)、[不完整目录的模型记录](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/skill/tool-skill/src/index.ts#L226-L331)。

### 3. 历史管理至少包含这些动作

需求清单还应覆盖：

- 新建与恢复会话；
- 历史分页；
- 标题修改与置顶；
- 会话归档与取消归档；
- 导出；
- 引用另一会话；
- 从历史位置 Fork；
- 断线重连；
- 尚未消费的队列条目编辑、删除和转为 steer。

引用另一会话、恢复原会话、Fork 成新会话，是三个不同流程。普通 Fork 复制历史，不撤销文件系统或外部副作用。

另外，当前基础配置中全文会话搜索默认关闭；标题检索、精确历史读取和全文检索也应分开设计。  
源码：[会话控制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts)、[工作区会话归档](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workspace/workspace/src/index.ts)、[基础配置](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/base/cordis.patch.yml)。

---

### 4. staged 附件上传与输入提交分为两阶段

采用 staged receipt 的 Web 文件／图片上传，先持久保存字节并取得 Session 所有的 receipt；prompt 再解析 receipt、验证图片能力和预算，成功后才绑定并入 Inbox。因此“上传成功”可以与“输入准入失败”同时成立。

staged receipt 保存在进程内 WeakMap，Host 重启后不能凭旧 receipt 自动恢复未提交附件；未入队的发送需要重新准备有效 receipt。已经入队的消息保存的是持久附件引用，不应因为旧 receipt 消失就把整条输入重新上传并重复发送。

Web prompt 也支持内联编码图片，在准入过程中直接转换为持久附件引用，因此不是所有图片输入都必须先调用独立上传接口。文件内容块交给模型时使用句柄；如果当前执行环境无法提供可读路径，应说明限制，不能宣称已经读取。源码：[内联图片准入](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/attachment/attachment/src/index.ts#L125-L155)、[文件句柄与不可访问分支](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/llm/llm/src/content.ts#L143-L158)。

源码：[上传与 receipt 生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/file-upload/src/index.ts#L61-L223)、[附件准入](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L304-L350)。

#### 当前 Web 的发送回显以 Host 受理为准

普通发送进入 `sending` 后，编辑器和附件暂时只读。收到 prompt 受理回执，或先观察到同 `requestId` 的 Inbox 记录，才展示已受理消息并清空草稿；失败时保留草稿、引用与附件。已有 Inbox 证据后，较迟失败的回执不应把同一输入重新视为未受理。队列取消、转 steer 和历史接管时，要撤回或替换对应的本地回显。

这是客户端显示／所有权时机的改变，**没有把 accepted 提升为持久化或执行完成保证**。聊天回显仍是临时投影，应以 Session 日志和队列事实接管。

源码：[发送状态机](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-conversation/src/client/input/machine.ts#L131-L216)、[回执或 Inbox 确认](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/client/ui-conversation/src/client/service.ts#L215-L316)。

#### 历史图片读取使用完整引用

`session/attachment` 的请求已由 `{ sessionId, attachmentId }` 改为 `{ sessionId, attachment: ImageAttachmentRef }`。Host 直接校验引用对应的 ID、格式、字节数及尺寸后返回字节，不再扫描 Session 日志确认这张图片属于该 Session，也不检查该 Session 本身存在。`name / originalDimensions` 是调用方携带的显示信息，不参与字节真实性校验。

连接身份与 Gateway 的调用权限检查仍然存在，但该路径上的 `sessionId` 是权限作用域，**不是逐会话图片归属隔离保证**。若产品要求不同会话／用户的图片隔离，需要另外实现授权与存储边界；官方迁移指引给出的强隔离路径是独立 Host 与各自 `DSH_HOME`。这项改动不改变 staged upload receipt 的 Session 归属和准入规则。

源码：[图片读取请求](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/types.ts#L335-L348)、[图片读取实现](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L358-L382)、[图片接口迁移](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/attachment-read-access/guide.zh.md)。

### 5. 断线重连以新的 snapshot 为起点

Web `session/follow` 仍没有“从客户端任意旧 cursor 重放”的请求参数。重连时取得新的 opening snapshot，包含历史页、投影、cursor；请求 assistant stream 时还包含当前 Host 中活动 attempt 的基线，然后跟随基线之后的事件。

**本版的 follow 默认被动观察。**只有显式 `activate: true` 才请求后台恢复冷普通 Agent，官方 Web Client 已传入该选项。激活在 opening 计算完成后后台启动，拿到 snapshot 不代表 Agent 已恢复就绪，也不会把静置 Inbox 自动跑起来；委派 Session 不走这条普通 Agent 激活路径。因此读取、激活与继续执行输入仍是三个动作。

已结算的 `assistant/message` 和 `assistant/attempt` 保存紧凑 stream；不能把所有 stream 都解释为内存临时数据。尚未结算的活动流依赖 live Host，Host 崩溃后按日志修复，不能宣称旧 attempt 无缝继续。重连也不自动授权 prompt 重投。

源码：[follow 与显式激活](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/web/controller.ts#L26-L77)、[官方 Client 激活参数](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/client/transport.ts#L172-L185)、[follow 升级说明](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/session-follow-activation/guide.zh.md)、[持久 stream 事件](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts#L340-L363)。

### 6. 事件、投影、状态与等待分别读取

当前 Session Controller 将观察接口拆开。下表用 `session/方法` 表示 Web／Typert Remote 接口；它们不是 SDK JSON-RPC 请求列表的自动扩展。

| 接口 | 返回什么／做什么 | 需要保留的边界 |
|---|---|---|
| `session/events` | 分页读取事件；`throughSeq` 可省略；返回实际读到的 `cursor` | `session/page` 保留为弃用别名；分页时用固定 throughSeq 保持边界 |
| `session/observeEvent` | 先 `ready`，再后续事件 | 没有初始历史，不激活 Agent；ready 不证明 Session 存在，也不代表补齐旧 cursor 之后的历史 |
| `session/projections` | 单独读取投影快照 | 快照有自己的 seq／可用性语义 |
| `session/observeProjections` | 先 `ready`，再按 key 替换投影值 | 不含初始 baseline；多个 key 可共享同一 seq，不能全局只保留一项 |
| `session/state` | 读取 `cursor / active / running / queue / pendingInput` | 是被动状态，不启动模型 |
| `session/observeState` | 先完整状态，再合并推送完整替换状态 | 是运行视图，不是逐事件审计流 |
| `session/wait` | 等待 idle、需要输入或超时，返回状态和有界 assistant 消息 | 默认 30 秒，仅等待目标 Agent；不是 SDK 同名方法 |

`active` 表示当前有 live Agent。冷会话可以是 `active=false, running=false, queue=null`；**null 表示没有 live queue 可读，不能解释为持久 Inbox 为空**。未消费持久输入应另查 Inbox 投影。

`pendingInput` 采样 Gateway 当前未完成的 Remote 请求，分类为 `approval / question / other`，不代表所有历史未决业务对象。仅待答 Remote 请求变化不会单独触发 `observeState`；`wait` 另按一秒周期采样，不能把状态流当作每次交互变化的完备事件源。

#### Web 等待的结果不等于任务完成

Web `session/wait` 返回 `{ reason, state, output }`：

- `reason` 为 `idle / input-required / timeout`，有待答输入时可以优先返回 input-required。
- 目标 live Agent 表面 idle 时还要等其 `whenIdle()`；不因此等待所有子 Agent、Job、Goal 或 Schedule。
- 取消观察或到达等待时限不会取消 Agent。超时时已有状态则返回 timeout 及最后状态；一个状态都未取得时可以抛出 `session/wait-timeout`。
- `output` 取 `(afterSeq, state.cursor]` 范围内已提交的 assistant 消息，新到旧排序，受数量限制并给出 `truncated`。省略 afterSeq 不自动锁定最新 prompt；结果也不是该 prompt 的因果答案。

**接入建议：**官方 Web 的组合恢复继续使用 follow。自行组合独立接口时，先建立订阅并等 ready，暂存增量，再读快照／cursor，按事件或每个投影 key 合并未覆盖变化；这是一项调用方协调，不意味着多个接口新增了跨请求原子快照保证。

源码：[公开接口](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/index.ts#L521-L619)、[事件与投影读写契约](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/types.ts#L467-L661)、[历史与输出窗口](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/history/controller.ts)、[状态与等待](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/state/controller.ts)、[状态测试](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/state-controller.host.spec.ts)、[订阅与分页测试](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/tests/history-controller.host.spec.ts)。

---

## 八、Web、SDK 与 ACP 的接入差异

各入口公开的控制、流式和交互能力不同，接入方案必须逐项核对。

| 能力 | Web / Desktop | TypeScript / Python SDK | ACP |
|---|---|---|---|
| Prompt 接收结果 | `{ accepted: true }` | `{ messageId }` | 完成处理后返回结束原因 |
| 忙碌时追加 | queue、steer | followup 排队 | 同一会话只允许一个 inflight prompt |
| 实时逐块流 | 有专门的 assistant stream | 当前协议主要转发已提交事件 | 当前桥接主要投影已提交 assistant 消息 |
| 结构化问答 | 完整问题 UI | 普通 SDK Profile 已组合工具；TS 接入 `onUserQuestion` 并协商能力，其他客户端接反向 handler | 没有对应的原生问答桥 |
| 权限审批 | 有 UI | 可选择 `approvalRequests:true` 并处理反向 `approval/request` | 通过权限请求 |
| 单会话取消 | 有 | 当前公开请求列表没有对应方法 | 有 |
| 历史分页／重连 | follow 组合流；另有事件／投影／状态读与订阅；不是任意旧 cursor 重放 | 没有与 Web 相同的完整接口 | 不等于 Web 的实时流恢复 |
| 等待接口 | 新 Remote `session/wait` 返回 reason／state／output，只观察目标 Agent | JSON-RPC `session/wait` 仍返回 `{}`，等待 root 与受管理后代稳定收敛 | prompt 自身按该协议返回停止原因 |
| Fork 与队列编辑 | 有对应控制能力 | 当前公开协议未提供同等接口 | 当前公开能力未提供同等接口 |

源码：[Web 控制与流协议](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/types.ts)、[SDK 请求与通知列表](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/protocol/src/types.ts#L167-L208)、[ACP 会话处理](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/acp/acp/src/session.ts)。

### 先区分 Profile 组合和公开协议

普通 SDK Profile 已经组合工作区、Schedule、时间上下文、问答工具、文件交付及本地文件引用，并且无需启动 Web 服务；`sdk-minimal` 也已组合会话检查点。这些能力在旧稿源码基线中就存在。**后端具备工具能力，不意味着 SDK 自动拥有 Web 的全部流、控制与重连接口。**

TypeScript 客户端设置 `onUserQuestion` 后协商反向问答；审批需要选择相应能力并响应反向请求。未接入人工回答通道时，不应假定工具可以自动获得用户决定。本地 child 的问答／升权仍遵守父交接规则，不能从 SDK 存在 handler 推导所有 child 都可直接询问用户。

源码：[普通 SDK 装配](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/sdk-app/cordis.patch.yml#L43-L74)、[minimal 检查点](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/sdk-minimal/cordis.patch.yml#L172-L179)、[SDK 问答选项](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/src/types.ts)、[SDK 公开与反向协议](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/protocol/src/types.ts)。

### SDK 的完成与答案归属

当前 TS／Python 高层 `.run()` 先订阅 Session tree、发送输入，再从包含自己 messageId 的 Inbox receipt 开始收集，遇到 root 下一次 idle 就返回。该区间可能包含别的输入、子 Agent 回报或多轮执行，**不是一条 prompt 的因果结果边界**。

`finalResponse` 取该区间最后一条 root assistant/message 的 text 拼接；若最后消息只有工具调用，可以是空字符串。它与 Web 回找最后一条非空正文的 turn-tail 规则不同。完整结果应按实际 Session／Turn／Step／message.id／seq 归属，详见第 10.4 节。

底层 **SDK JSON-RPC `session/wait`** 会等待 root、受管理的后代执行和相关状态稳定；它允许存在静置 Inbox，也不等待所有后台 Job、未来 Schedule 或整个 Goal。持久化 Turn 可能已经以 error 结束，wait 仍成功返回，因此等待完成不是业务成功。

复刻桌面体验时，应逐项适配流、steer、cancel、问答、审批和恢复能力，不能只接一个 SDK run 就假设覆盖官方 Web。

源码：[TS run](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/src/api.ts#L210-L257)、[finalResponse](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/src/api.ts#L333-L347)、[服务端 wait](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/server/src/server.ts#L297-L320)、[Turn 错误后的 wait 测试](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/server/tests/wait.spec.ts#L182-L190)。

---

## 九、业务对象、状态与接入建模

本章先给出接入对象建议，再列出原生状态与派生展示的边界。建议对象名称不等于源码已经提供同名数据库 schema，也不要求为每个对象另建一张表。

### 1. 建议保留的独立业务对象

| 业务对象 | 应承担的职责 |
|---|---|
| **Session** | 工作区、历史、模型与预设选择、归档、恢复、分叉 |
| **Turn / Step / Attempt** | 一轮执行、模型步骤、请求重试、结束原因 |
| **Tool invocation** | 调用身份、参数、审批、运行结果、失败与未知结果 |
| **Interaction** | 澄清问题、计划评审、权限审批、答复与失效 |
| **Artifact** | 实际文件、交付记录、预览、下载、历史版本策略 |
| **Workspace change** | 文件变化、Diff、验证结果、是否支持撤销 |
| **Job / Agent run / Workflow run** | 后台执行、子任务关系、进度、通知、取消和恢复能力 |
| **Goal / Schedule / Team task** | 长期目标、未来触发、共享任务板，各自独立状态 |
| **Capability / Plugin** | 工具与 Skill 可用性、安装、启停、版本、配置与生效范围 |
| **Worktree / Change request binding** | 会话检出、基准提交、恢复请求、PR 绑定与外部状态；不等同于逐轮变更摘要 |
| **Share / Viewer / Fork ownership** | 分享权限、身份、独立 Fork 开关、访问与撤销；不等同于静态文件链接 |

接入方可以让这些对象都关联 `sessionId`、轮次、调用身份和父子关系，但不要用一张聊天消息表承担所有职责。

### 2. 原生状态、事件事实与产品派生状态

下表用于防止把目标产品状态机直接写成 DSH 枚举。完整迁移条件见对应功能章节及源码。

| 对象 | 当前原生状态或事实 | 不应自动推导的能力 |
|---|---|---|
| Agent | `idle / running`；maintenance 等内部活动需另看等待接口 | idle 不等于所有关联工作完成 |
| Turn | `completed / aborted / blocked / error / max-tokens / interrupted / forked` | completed 不等于业务任务成功 |
| Tool invocation | 工具请求、`tool/call`、`tool/result` 与错误／恢复信息 | tool/call 不证明执行体或外部副作用已经发生 |
| Plan | `active` 与 `pending` 等计划投影；评审结果推动后续步骤 | 批准计划不等于授予某次操作的权限 |
| Todo | `pending / in_progress / completed`；下一 turn/start 清空投影 | 不是跨轮项目任务或自动调度器 |
| Timed Question | timed 未决问题投影可处于 `open / continued`，工具超时可返回 `pending`；legacy 不采用相同待答投影 | pending 不等于 expired，更不等于默认答案 |
| Approval | 结果为 `allowed-once / rejected / cancelled / unavailable`；策略另有 `ask / never` | 一次批准不自动修改长期权限 |
| Deliverable | 路径和 `deliverables/presented` 登记事实 | 没有统一 created→presented→superseded 产物版本状态机 |
| Job | `running / stopping / completed / killed / failed` | registered、settled 是事件语汇；没有原生通用 lost 状态 |
| Subagent result | 核心 stopReason 为 `completed / aborted / error / max-tokens / refusal`，允许扩展 | 结束原因不等于 Team member 的 phase |
| Workflow run | stopReason 为 `completed / cancelled / error` | partial 是可能的业务聚合判断，不是原生 stopReason |
| Team member | 持久 phase 为 `provisioning / active / failed`；运行视图另行定义 | failed 不能表示任意成员业务 Turn 失败 |
| Goal | 持久 phase 为 `active / paused / blocked / complete`；运行时 activation 为 `armed / disarmed` | active 不等于当前允许自动推进 |
| Schedule | 任务 `active / inactive`，另有投递历史 | executed、外部成功或通用 delivery_failed 不是这张状态表自带的终态 |
| TeamTask | `pending / in_progress / completed / deleted`；ready 是可认领性投影 | ready 不会自动派出 worker，blocked 不应冒充原生 task status |
| Plugin change | `changed`、`application`、`stage` 相互独立 | failed 不表示磁盘完全没改，installed 不等于已应用 |
| ActionCard | kind 自定义阶段；共享 dismissed，部分阶段从日志派生 | 不套用 Question 的统一待答／回答状态机 |

`waiting-question`、`waiting-approval`、`stopping` 等可以是接入方派生的活动阶段；业务 `unknown`、进程 `lost`、交互 `expired`、版本 `superseded` 可以按需求新增，但必须明确事实依据、触发规则及持久位置，不能写成核心已经提供的通用枚举。

源码：[Agent 状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent/src/runtime-types.ts)、[Turn 结束原因](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts#L206-L238)、[计划投影与评审](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/plan/plan-mode/src/index.ts)、[问答类型](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/src/types.ts)、[审批结果](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/types.ts)、[审批策略](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/index.ts#L58-L71)、[Goal 状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal/src/types.ts)、[Schedule 持久记录](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/storage.ts)、[Job 状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs/src/view.ts#L14-L19)、[子 Agent 结束原因](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/types.ts#L229-L247)、[Workflow 结束原因](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/workflow/src/types.ts#L57-L76)、[TeamTask 状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/types.ts)、[行动卡类型](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/action-cards/src/types.ts)。

### 3. 展示状态建议拆成四层

| 层次 | 回答的问题 |
|---|---|
| **运行状态** | 核心投影是 idle 还是 running；维护活动和待处理 Inbox 另行判断 |
| **活动阶段** | 正在生成、执行工具、等回答、等审批、重试还是停止？ |
| **本轮结果** | 这一轮正常结束、取消、失败、截断还是崩溃中断？ |
| **业务结果** | 文件是否交付、外部动作是否成功、目标是否完成、日程是否只完成投递？ |

这样才能准确表达：

- Agent 空闲，但后台 Job 仍在运行；
- 本轮正常结束，但 Goal 仍未完成；
- 工具报错，但模型修正后完成了任务；
- 日程已投递，但报告尚未生成；
- 文件已经创建，但交付登记失败；
- 操作已经开始，崩溃后结果未知。

### 4. 前端状态以已提交事实为准，活动流用于过程展示

| 数据 | 生命周期与用途 |
|---|---|
| 用户消息、工具结果、轮次结束、领域事件 | 进入追加日志；是否已持久落盘取决于 flush 边界 |
| assistant/message 或 assistant/attempt 的紧凑 stream | attempt 结算后随事件保存；支持相应历史重建 |
| 当前尚未结算的 attempt 增量流 | live Host 提供活动基线与后续块；不能替代提交事实 |
| workspace-changes 的逐轮比较数据 | 由 Host recorder 管理，不能仅凭领域事件还原完整比较文件 |
| staged upload receipt、Job registry、运行中的 Promise | 主要属于当前进程或活动生命周期；历史记录不等于执行现场 |

重连按新的 opening snapshot 对齐事实，再接当前活动流；崩溃恢复按日志修复并保留结果未知。完成条件读取 TurnEndReason 和相应领域状态，不能只看 token 停止、一个 finalResponse 字符串或一次 wait 返回。

源码：[会话与 stream 契约](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts#L285-L363)、[历史与 follow](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/web/controller.ts)。

---

当前新增的 Forge／LiveShare 及 CUA 持久授权分别有自己的组合与事实来源。源码中存在相关包，或 CLI 将其随包分发，不代表当前 Profile 已经启用。

### 5. 按实际预设确定功能基线

以下仅概括该提交随 Web 提供的预设；插件可用性仍以最终配置为准：

| 预设 | 主要定位 |
|---|---|
| **Standard** | 原生工具调用，包含常用文件、Shell、Web、问答、委派、Workflow、Schedule 等组合 |
| **PTC** | 通过 `run_code` 程序化调用工具；同时禁用 `workflow-ptc` 引擎和 `tool-workflow` 工具 |
| **Creator / cordis** | 在常用能力上增加运行时检查与插件开发相关能力 |
| **Minimal** | 持久 Shell、图片读取等精简组合；不能套用 Standard 的完整功能清单 |

在这个提交中，Schedule 已经位于非 experimental 的业务包，并在 Standard／Creator／PTC 预设中启用；Agent Teams、Auto review、原生 CUA、语音等则要按各自可选装配核对。

源码：[Standard](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/web-app/presets/standard.patch.yml)、[PTC](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/web-app/presets/ptc.patch.yml)、[Creator](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/web-app/presets/cordis.patch.yml)、[Minimal](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/bundle/web-app/presets/minimal.patch.yml)。

采用上述拆分后，“生成 PPT”“研究资料”“修复代码”“操作桌面”可以通过工具与 Skill 接入共同执行循环；各自的业务成功、交付和恢复仍按对应领域对象判断。以下八项规则给出这些模块必须共同遵守的具体边界。

---

## 十、八项预期行为：确定规则、接入流程与验收基准

**本章导航**

- [10.1 B1：Stop 的范围及队列保留](#101-b1stop-的范围及队列保留)
- [10.2 B2：Stop 后的子任务回报与再次唤醒](#102-b2stop-后的子任务回报与再次唤醒)
- [10.3 B3：accepted 后崩溃，如何确定是否继续或重投](#103-b3accepted-后崩溃如何确定是否继续或重投)
- [10.4 B4：SDK finalResponse 的结果归属](#104-b4sdk-finalresponse-的结果归属)
- [10.5 B5：Schedule 失败、Host 退出与机器休眠](#105-b5schedule-失败host-退出与机器休眠)
- [10.6 B6：子 Agent 的额外授权与父节点不可用](#106-b6子-agent-的额外授权与父节点不可用)
- [10.7 B7：队友失败后的任务释放与改派](#107-b7队友失败后的任务释放与改派)
- [10.8 B8：共享目录、变更归属与桌面占用](#108-b8共享目录变更归属与桌面占用)

本章是全文的详细行为契约。表格中的“接入约定”用于指导基于此版本的实现；不表示官方已经替调用方完成该自动化。验收场景描述应验证的结果，不表示本次执行过测试。

### 10.1 B1：Stop 的范围及队列保留

**确定规则：普通 Web Stop 取消目标 Session 当前执行，不自动取消全部关联工作，也不建立持续暂停状态。**

Web 调用 `agent.cancel({ kind: 'user' }, { keepInbox: true })` 后返回 accepted。取消通过信号传播，需要实际执行观察并收敛；前端可以派生“正在停止”，但核心没有名为 stopping 的 AgentStatus。若请求处理时仍有未结束的活动 Turn，且它观察到取消，则记录 aborted；若 Agent 已 idle 或旧 Turn 已先结束，cancel 仍可 accepted，但不制造新的 aborted Turn。取消不撤销已经发生的文件写入或外部副作用。如果取消收敛时新 Turn 已被唤醒，则“原 Turn 已取消”和“当前 Agent running”可以同时成立。

| 关联对象 | 普通 Stop 的效果 |
|---|---|
| 当前模型请求、遵守当前信号的工具 | 收到取消信号，按各自实现收敛；回执不是所有副作用已停的屏障 |
| 前台 Workflow | 绑定当前 exec.signal，取消该 Workflow |
| 已受理的普通本地 Subagent | 独立继续；不因父普通 Stop 自动级联取消 |
| 后台 Workflow／后台 Job | 默认继续；使用独立 Job 控制或 owner teardown 处理 |
| 尚未完成受理的子 Agent 创建 | 调用者信号仍可能中断创建并回收未发布资源 |
| 尚未 claim 的普通 Inbox 输入 | 核心保留；插件可撤回自有自动消息。旧队列本身不会立即重启被取消的驱动 |
| 已经 claim 的输入 | 不会因为 keepInbox 自动放回队列 |
| 持久 Schedule | 普通 Stop 不删除日程，未来投递仍可能唤醒 |

Goal 还需要区分取消了哪类 Turn：

| 情况 | Goal 变化 |
|---|---|
| 取消正在执行／已认领的自动 Goal round | 收敛到 idle 后，仅对目标 ID、revision 仍匹配且保持 active + armed 的 Goal 执行 pause；正常得到 paused + disarmed |
| 取消普通用户 Turn，Goal 等待以后自动推进 | 可保留 durable active，但 disarmed |
| 旧取消回调前已经发生明确 resume | 通过 revision 防止旧回调重新暂停新状态 |
| 会话恢复或 Fork | 自动推进默认 disarmed，需要明确 resume |

Goal driver 对仍 queued 的自动 reservation 可主动移除，这与核心 keepInbox 保留普通输入并不冲突。应以实际 Goal phase／activation 与完整 Inbox 投影为准。源码：[自动 round 收敛及撤回](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/src/index.ts#L274-L300)、[Stop 普通轮次时撤回 Goal 消息](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/tests/goal-round-driver.spec.ts#L314-L332)。

**接入约定：**Stop 按钮显示为“停止当前执行”。相关子 Agent、Job 和日程继续展示自己的状态。若另外提供“取消全部相关工作”或“暂停所有自动唤醒”，必须明确组合各领域控制入口；它们不是普通 Stop 的别名。发送普通继续消息也不自动等价于 Goal resume。

**验收基准：**

1. 先阻塞一个活动 Turn，再发送 Stop；accepted 不作为取消完成屏障，最终观察该 Turn 的 aborted 及执行收敛，不固定控制回执与事件的客户端到达顺序。
2. Stop 前排队的普通输入保留但不自行开跑；Goal 等插件可撤回自有自动消息。新 followup／steer 到达后可以启动后续 Turn。
3. 父 Stop 时普通子 Agent、后台 Job／Workflow 继续，前台 Workflow 随信号停止。
4. 分别取消自动 Goal round 和普通用户 Turn，验证 paused/disarmed 与 active/disarmed 的差异。
5. 子 Agent 的后代不会因普通成员 interrupt 自动全部终止。

源码：[Web Stop](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L459-L477)、[cancel 与唤醒](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L170-L279)、[后台 Workflow](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts#L248-L310)、[前台取消信号](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts#L436-L451)、[Goal 收敛与 revision](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/src/index.ts#L274-L358)。

现有测试参考：[保留队列及取消窗口](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/cancel.spec.ts#L167-L244)、[已发布后代不随成员中断](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/continuation.spec.ts#L3986-L4021)。

### 10.2 B2：Stop 后的子任务回报与再次唤醒

**确定规则：允许产生新的 Turn；原 Turn 的取消结果保持不变。普通子 Agent 回报与 Job 完成通知的投递策略不同。**

普通子 Agent 的主动父消息和默认收敛通知，要求原来的父 Agent 实例仍然在线。父 idle 时使用可唤醒投递；父 running 时走 steer。当前执行已经 abort 但尚未 idle 时，新的 waking 输入会被核心改投 next-turn，并锁存 wakeRequested，取消收敛后启动下一 Turn。因此，不能把取消收敛窗口视为必然丢失后续唤醒的窗口。

Job／后台 Workflow 的未消费完成通知默认采用 completionDelivery=wakeup，但 owner 仍 running 时使用 inject，和普通子 Agent 的 steer 不同。Job 通知按 owner Session ID 查询当前 live Agent；普通子 Agent 父回报还要求原父对象身份相同，不能将两者都理解成“必须原 owner 实例仍在”。

| 回报到达时的情况 | 普通子 Agent 回报 | Job／后台 Workflow 完成通知 |
|---|---|---|
| 父／owner 正常 running | steer，在后续允许的 Step 处理 | inject，加入上下文，不独立要求唤醒 |
| 已 abort，尚未 idle | waking 输入改投 next-turn，锁存后续唤醒 | owner 仍 running，因此 inject；可能在 Stop 后静置 |
| 已 idle | 主动消息使用 steer，也可唤醒；自动收敛通知使用 followup | 默认 followup；quiet 或唤醒预算耗尽则 inject |
| 正在 teardown | 自动收敛通知可降为 inject | teardown 结算不投递 owner 完成通知 |
| 目标接收者不可用 | 原父实例已消失或被替换时，自动通知可丢弃；主动发送报 PARENT_UNAVAILABLE | 完成时按 owner Session ID 找不到 live Agent 则不投递；不保证恢复后补送 |
| 结果由调用者直接取得 | delivery=caller 时不另发父收敛通知 | 已被等待／收集的结果抑制重复完成通知 |

Job 连续唤醒次数的限制是可选配置，当前默认未设上限。模型调用 job_kill 与用户通过 UI 取消 Job 的通知规则也不同：前者会抑制模型已经处理过的重复通知，后者仍可能通知 owner。Job cancel 通常先产生 stopping／requested，再据 producer 完成信号结算；异常 teardown 的强制 failed 只关闭注册记录，不构成底层资源已停止的证明。

**接入约定：**收到后续回报时，新 Turn 应显示对应来源，例如“子任务完成后的处理”。不要把它显示为旧 Turn 取消失效，也不要把 Job 的 inject 当作必然再次启动模型。需要长期静默暂停时，应另建统一的自动唤醒控制，而不能只隐藏前端流。

**验收基准：**

1. 父 Stop 已 idle 后收到子 Agent 结果，旧 Turn 保持 aborted，新 Turn 处理回报。
2. 相同回报发生在 abort-to-idle 窗口，仍能在收敛后启动新 Turn。
3. Job 在该窗口完成时走 inject，没有额外唤醒；若等到 idle 后才完成，默认 followup 会唤醒。
4. quiet 配置或预算耗尽时，idle owner 不因 Job 完成而醒来。
5. 原父消失后，主动发送失败与自动通知未送达都不能显示成可靠离线交接成功。

源码：[自动收敛回报](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts#L1206-L1224)、[向父发送](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts#L1302-L1341)、[取消窗口的唤醒锁存](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L170-L250)、[Job 通知配置](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts#L35-L73)、[通知与去重分支](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts#L370-L429)、[请求取消](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/jobs-local/src/index.ts#L484-L493)。

### 10.3 B3：accepted 后崩溃，如何确定是否继续或重投

**确定规则：先恢复权威事实，再决定继续或重新提交。不能根据 accepted 自动重放，也不能在最近历史页找不到消息时自动重投。**

#### 接收链中的五个不同事实

| 事实 | 真实含义 |
|---|---|
| accepted | 通过准入并交给 Agent；普通 Web 入口未等待 flush |
| Inbox append | 进入当前 Session 日志模型；随后需 flush 才形成持久化屏障 |
| claim | 从 pending 列表取出；对应移除写入 Inbox splice 日志，尚不等于进入模型上下文 |
| user/message | 输入已进入接受的 Step 和模型可见会话表面 |
| turn/end | 轮次收敛及原因；不证明整个业务目标成功或末尾事件已 flush |

实际顺序包含 **claim → 异步准备／pre-step checkpoint → user/message**。因此存在“输入已经被持久移出 Inbox，但尚无 user/message”的崩溃窗口。恢复时不能只查询当前队列和 user/message 就推断此前从未受理。

这里的 claim 通知本身是 live 事件；历史判断依赖重放持久 Inbox splice、移除 outcome 及相关 Turn 事件。不要额外假设源码有一张永久 claim 回执表。

#### 恢复后的决策表

| 恢复事实 | 确定的接入行为 |
|---|---|
| 当前 Inbox 仍有同 requestId 的消息 | 显示已接收、待继续；不增加重复条目 |
| 对上一行用同 requestId 顺序重试 | 原生去重返回 accepted，但没有新的唤醒动作；不能当作“继续执行” |
| 历史 user/message 已有该 requestId | 恢复对应 Turn 和已有结果；不从头重跑原 prompt |
| 已有 Turn 被补为 interrupted | 显示执行中断；新的继续输入开启后续执行，不恢复旧执行栈 |
| 旧 Inbox 有插入及非取消移除，当前不 pending，也无 user/message | 识别已受理但未准入／中断，结合 Turn 原因处理；不能当成从未收到自动重投 |
| splice 带 outcome=canceled、inserted 为空，且完整后续记录没有对应替换、重新入队或已提交输入 | 按已取消／丢弃的队列工作处理；再次提交属于新的决定 |
| splice 带 outcome=canceled，但同时有 inserted 或后续重新入队 | 完整重放编辑／转 steer 后的状态；不能只凭 canceled 判断整个输入或业务已取消 |
| 完整相关历史和 Inbox 均无该 ID | 可以提供顺序重新提交；仍不承诺严格 exactly-once |
| 仅最近一页历史找不到 | 状态证据不足，继续查找或显示待确认；不自动重投 |
| 工具结果为 TOOL_OUTCOME_UNKNOWN | 先核对文件或外部系统的实际状态，再决定是否重试有副作用操作 |

`outcome=canceled` 表示旧队列条目的移除；编辑和转 steer 也可能产生它。恢复时必须结合 inserted、输入身份和后续 splice／user-message 完整判断。源码：[替换与移除](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts#L139-L172)、[Web 编辑与转 steer](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L433-L451)、[替换不等于丢弃工作](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent/src/consumed-work.ts#L83-L90)。

恢复出的 pending Inbox 默认静置。新的 followup／steer 或有效系统触发才能启动驱动，届时按原队列规则处理旧输入及新增输入。恢复会话、恢复待处理队列、继续执行是三个不同动作。

#### requestId 的实际保证

源码去重只覆盖当前 Inbox 和历史 user/message。匹配只检查 requestId，不比较本次 content 或 mode；同 ID 命中仅承认已有接收，不证明本次改过的内容被重新准入，也不再次入队或唤醒。修改输入应使用新 ID，或显式编辑尚未消费的队列项。被 claim 或取消、又未留下 user/message 的 ID 不一定继续命中。两个首次并发的同 ID 请求还可能同时越过前置检查，经过 await 后分别入队；这是从检查与 await 的位置确认的**静态风险窗口，本次未运行复现**。不能把当前实现写成严格并发幂等提交服务。

附件也按恢复事实区分：已入队消息使用持久附件引用；尚未提交、只持有旧 staged receipt 的输入，在重启后需要重新准备有效 receipt。普通断线重连先安装 snapshot，不自动重发输入。当前 Web 延迟到 Host 受理后才回显，也没有改变这里的 flush、claim 和去重边界。

**验收基准：**

1. accepted 后、下一个 checkpoint 前杀 Host，恢复后以真实日志为准。
2. 已 flush 的 pending 输入恢复后无模型请求；同 ID 重试不重复入队，也不唤醒。
3. 新的继续消息能唤醒恢复队列；不把原条目悄悄复制成第二条。
4. claim 已持久化而 user/message 尚未出现时崩溃，正确显示中断／未准入。
5. 工具副作用已发生而结果未持久化时，保留未知，不自动整单重跑。
6. 正常 dispose 的队列取消与硬崩溃恢复分别验证，不能合并成一个测试。

源码：[准入与 accepted](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L304-L350)、[去重查询](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts#L542-L553)、[claim](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts#L102-L112)、[持久 Inbox splice](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts#L215-L230)、[claim 与 pre-step](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L283-L307)、[user/message 提交](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts#L463-L472)、[恢复与中断修复](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/index.ts#L785-L827)、[未知工具结果](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/repair.ts#L14-L97)。

现有测试参考：[恢复 Inbox 保持静置](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/tests/resume.spec.ts#L1014-L1041)、[恢复后需新 prompt](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/server/tests/resume.spec.ts#L149-L215)、[模型与工具硬崩溃边界](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/session/session-checkpoint-policy/tests/crash-recovery.e2e.ts#L92-L118)。

### 10.4 B4：SDK finalResponse 的结果归属

**确定规则：finalResponse 是一次 Session 观察区间的便利文本投影。归属以实际生成该消息的执行身份为准，不直接绑定为触发 run(input) 的唯一答案。**

TypeScript／Python run 的观察顺序为：

1. 订阅 Session tree，发送 prompt，得到 messageId。
2. 忽略本次 messageId 的 Inbox receipt 之前的通知。
3. 收集从该 receipt 到 root 下一次 idle 的区间。
4. events 只保存 root 的 Session 事件，notifications 可以包含子树通知。
5. 从 events 中最后一条 assistant/message 拼接 text，形成 finalResponse。

这段区间可能包含其他 steer、queued 输入、子任务回报以及多个 Turn。最后一条 assistant 消息若只有 tool-call，finalResponse 可以为空；它没有 Web turn-tail 的“向前找最后非空正文”行为。收到 root idle 通知时，子 Agent 或后台 Job 仍可能运行；这条通知也不是稳定空闲屏障。核心可以先发 idle 再立即响应已锁存的唤醒，因此 run 返回时 root 自己也可能已经再次 running。

**接入约定：**界面和后端按以下实际身份记录来源，不另行假设存在统一的原生 businessTaskId。

| 身份 | 用途 |
|---|---|
| sessionId | 所属会话和执行日志 |
| requestId | Web 提交对齐与有限去重，不是最终答案 ID |
| 输入 message.id | 触发输入的身份，和输出身份分别保留 |
| turn / step | 持久日志中的实际轮次和步骤位置 |
| live attemptId | 仅在当前 Agent 生命周期内关联实时流帧，不作为跨恢复唯一键 |
| sessionId + event.seq | 定位结算后的持久 assistant/message 或 assistant/attempt |
| assistant message.id / event.seq | finalResponse 的实际来源消息与日志位置 |
| callId | 工具调用与结果配对 |
| child Session 与父子关系 | 委派结果的来源，不把子历史无来源地拼入 root 答案 |

live attemptId 由 Session ID 和内存计数器组成，Agent 恢复后计数器会重启；结算后的持久 assistant/message／assistant/attempt 不保存这个 ID。历史结果使用 Session 与事件 seq 定位。源码：[attemptId 的生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/assistant-stream.ts#L23-L45)、[持久结算事件](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts#L349-L363)。

一个 Turn 可包含多条输入；某条输入也可能促成后续多个 Turn。若产品确实需要跨 Turn 的业务任务关联，应另行设计并明确记录映射，不把 SDK 的区间摘要冒充已存在的因果映射。

SDK JSON-RPC `session/wait` 等待 root 与受管理的后代执行收敛，并检查状态与 seq 稳定；它允许静置 Inbox，且不以所有 Job、Schedule 或 Goal 完成为条件。已有 durable error Turn 也可使 wait 正常返回。使用 wait 后仍需读取 TurnEndReason 和领域结果；若立即从存储读取末尾日志，还需要相应 flush。

**验收基准：**

1. run(A) 期间插入 steer B 或排队 C，按实际 Turn 展示结果，不能强行全部标为 A 的答案。
2. root idle、子 Agent 尚在运行时，run 可以结束，界面仍保留子任务运行状态。
3. wait 返回但 TurnEndReason=error，显示轮次错误而非任务成功。
4. 最后一条 assistant 无 text 时，允许空 finalResponse；完整事件仍可用于展示工具及交付物。

源码：[run 区间](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/src/api.ts#L210-L257)、[最终文本选择](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/src/api.ts#L326-L347)、[区间契约](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/README.md)、[wait 收敛条件](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/server/src/server.ts#L297-L320)、[轮次与 flush 边界](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/types.ts#L285-L303)。

现有测试参考：[root events 与 child notifications](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/tests/sdk-client.spec.ts#L272-L289)、[静置 Inbox 与 wait](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/server/tests/wait.spec.ts#L43-L88)、[durable error 仍可 wait 返回](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/server/tests/wait.spec.ts#L182-L190)。

**与本版新增接口区分：**上面是 SDK JSON-RPC 的 `session/wait`。Web／Typert Remote 的同名方法只观察目标 Session，返回 reason／state／有界 output；它不沿用 SDK 的受管理后代等待契约。两种接口都不能替代业务成功判断，详见第 7.6 节。

### 10.5 B5：Schedule 失败、Host 退出与机器休眠

**确定规则：Schedule 是依赖 Host 的持久日程投递机制。投递失败没有独立重试定时器，但以后一次有效扫描可能再次投递；它不保证任务或外部操作恰好成功一次。**

#### 投递与回执

扫描读取 active 且已到期的记录，找到或恢复原 Agent，followup 入队并唤醒；随后等待 Session flush，最后提交 delivery receipt，并将一次性任务置 inactive，或推进周期任务的下一时间。

这两个持久写入不是一个事务。模型处理可以在 followup 之后开始；若 Session 已接受消息，而 flush 或日程表提交失败，当前记录可能仍 active、旧 scheduledAt 仍保留。故“没有新 receipt”不意味着“消息肯定没有执行”。

| 事实 | 应展示的含义 |
|---|---|
| active + 已过 scheduledAt + 没有新的确认回执 | 仍待调度确认／可能投递未确认；不能仅据此推断执行不存在 |
| 新 delivery receipt 已保存 | 这次输入持久投递已确认 |
| 相应 Turn error / aborted | 执行失败／取消，与投递事实独立 |
| 外部报告发送或数据库动作已有业务回执 | 该外部动作的实际结果，需独立读取 |

源码没有通用的持久 delivery_failed 状态；失败记录主要通过日志报告。表中的“投递未确认”等是接入方展示语义，不是新增的原生状态枚举。

#### 失败后什么时候重试

一次 drive 的 failed 集合只存在于该次扫描中。失败项被排除在本次安排的下一 timer 之外，但下一次 drive 会重新读取仍 active 的过期记录。

| 事件 | 是否可能触发新扫描 |
|---|---|
| Schedule service／Host 启动，activation provider 就绪 | 是 |
| 成功创建或删除日程 | 是 |
| 成功更新且确有实际变化 | 是 |
| 其他任务的 timer 到期 | 是 |
| 归档等流程调用 workspace/session-stop，并成功清理 active 日程记录 | 是 |
| 仅 list／catalog／history | 否 |
| no-op update，或仅 deleteInactive | 不属于上述重新驱动入口 |
| 管理修改未成功提交 | 不能据此保证重试被触发 |

因此，一条单独失败的任务在没有其他驱动事件时，单纯经过一天也可能仍不重试；同批其他成功任务的下次 timer 却可能把此前失败项重新带入扫描。两种结果都符合当前设计。

#### 退出、休眠与积压

| 场景 | 采用的行为 |
|---|---|
| 只关闭界面，Host 仍在运行 | 调度可以继续，具体取决于应用是否保持宿主 |
| 真正退出 Host | timer 不再执行；正常停止会停止新调度并等待已受理投递收敛 |
| Host 重启 | 加载持久日程并重新扫描过期记录 |
| 机器休眠 | 不保证休眠期间执行，不提供唤醒机器的承诺 |
| 恢复运行 | 下一次 drive 按当前时间处理；源码未提供独立 OS resume 钩子，不承诺恢复瞬间触发 |
| 多个周期被错过 | 补当前最新应发生的一次，然后推进未来时间，不逐条补齐全部历史周期 |

同一 Session 的到期周期任务可以合并为一条输入，各自保存 receipt。重新投递会产生新的 messageId，不能只靠 messageId 判断同一 occurrence 没有重复。

**接入约定：**分别展示日程状态、投递确认、Turn 结果和真实业务结果。若外部发送必须防重，可在应用层以 scheduleId + occurrenceAt 等稳定业务身份建立幂等执行记录；这是增强能力，不是现有 Schedule 自带的保证。需要应用退出后仍准点执行，也必须另行安排持续后台宿主或外部调度。

**验收基准：**

1. 唯一到期任务投递失败后保留 active；没有其他触发时不凭时间经过自动重试。
2. 另一个任务 timer 或一次有效创建／更新触发扫描，失败项可重新投递。
3. Session flush 后模拟日程记录提交失败，后续扫描允许重复，不宣称 exactly-once。
4. 停机跨多个周期，重启按最新 occurrence 补投。
5. receipt 已有而 Turn error，界面显示“已投递、执行失败”。
6. 删除日程不能撤回原来已经进入 Inbox 的消息。

源码：[扫描、投递、提交与 timer](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/runtime.ts#L75-L166)、[启动与 provider 就绪](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/index.ts#L133-L191)、[创建触发扫描](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/index.ts#L279-L289)、[删除与更新触发](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/index.ts#L354-L425)、[active 记录清理](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/index.ts#L484-L521)。

现有测试参考：[单项失败不设重试 timer](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/plugin.spec.ts#L428-L448)、[后续 timer 重新投递失败项](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/tests/runtime.spec.ts#L161-L181)。

### 10.6 B6：子 Agent 的额外授权与父节点不可用

**确定规则：本地委派捕获当时的权限；新增授权或用户决定交回仍在线的父 Agent。交接失败不能算作可靠排队成功。**

#### 权限范围

创建本地 child 时，在第一次异步等待前捕获父 Session 的显式 sandbox override，以及适用的 Auto／Full preset 身份；不复制一次性授权。没有显式 override 时使用相应部署默认值。装配 approval 服务时，child 的审批策略写为 never，新增升权请求可在调用 answerer 前被拒绝。

父 Agent 之后修改权限，不会自动改变现有 child；给旧 child 续聊或冷恢复，也不是重新捕获父权限。源码允许后来明确针对 child 写入策略事件覆盖委派策略，因此 never 不是永久不可变的类型约束，但这不意味着 child 可以自行批准权限。

当前受其他 Agent 持有的 child 不能直接使用最终用户问答通道；问题应交回父 Agent。权限审批、业务问答、计划评审仍是不同交互，不能用其中一个回答替代另一个批准。

#### 交接与不可用

| 情况 | 源码结果 |
|---|---|
| 原父 Agent 仍是同一个 live 实例 | 可主动发送；按其 running／idle 状态投递 |
| 原父已销毁、同 ID 已换实例或投递拒绝 | 主动发送返回 PARENT_UNAVAILABLE |
| 自动收敛时原父已不存在 | 通知可以直接丢弃，不阻止 child 自身收敛 |
| child 持久历史仍存在 | 可用于恢复与检查，不等于有保证送达父的离线邮箱 |
| 已投递通知后来因父正常 dispose 被取消 | 历史可保留，恢复后不一定仍是待消费消息 |

Agent Inbox 本身有持久插入和取消日志。缺少的是父离线时可靠的 outbox、确认及自动重发机制，不能笼统写成“所有 Inbox 都不持久”。

**接入约定：**

1. child 报告阻塞原因、所需决定、已完成工作、已经发生或结果未知的副作用；停止依赖新增决定的操作。
2. live parent 负责询问用户或完成需要授权的具体操作，再给 child 可继续使用的信息。
3. 需要更改 child 权限时，使用明确授权的会话策略变更或新的委派；父的 allowed-once 不自动传播。
4. 父不可用时标记交接未送达；父恢复后读取 child 历史、核对副作用，再显式恢复交接或重新分配。

“等待父处理／交接未送达”属于产品层状态，源码没有完整自动交接恢复状态机。这套规则主要针对 DSH 本地可续聊委派；外部 ACP／SDK／Codex／Claude 等 provider 需按各自一次性调用和权限契约核对。

**验收基准：**

1. 创建 child 的异步期间提升父权限，child 仍使用创建前捕获的权限。
2. child 请求额外授权，即使 answerer 本可批准，也可被 never 策略先拒绝。
3. 只改变父权限后给旧 child 续聊，旧 child 权限不自动升级。
4. 父被销毁或替换后向父发送，返回未送达，不宣称稍后保证补送。
5. 后来明确变更 child 策略时，以 child 自身最新事件为准，而不是把 never 写成永久常量。

源码：[委派权限捕获与覆盖](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/child-agent.ts#L220-L278)、[问答调用者限制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/src/index.ts#L276-L300)、[显式策略变更](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-approval/src/index.ts#L204-L220)、[父节点身份和投递](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts#L1205-L1224)、[父不可用及冷恢复](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts#L1302-L1403)。

现有测试参考：[权限快照及审批拒绝](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/activation-policy.spec.ts#L238-L317)、[注销与通知取消／丢弃](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/tests/continuation.spec.ts#L3422-L3475)。

### 10.7 B7：队友失败后的任务释放与改派

**确定规则：任务板保持最后一次显式提交的状态，由 owner 或 Lead 恢复；不存在默认的 worker 失败自动重派。**

Member 的 provisioning／active／failed 与 Task 的 pending／in_progress／completed／deleted 是两套状态。member 的 failed 指创建失败，不能直接用于表示任意业务执行失败；inactive 也不等于任务成功。某个 Turn error、Agent idle 或中断，不会自动给任务添加 failed 状态、释放 owner 或重试。

| 操作 | 权限 | 前置条件 | 任务记录结果 |
|---|---|---|---|
| claim | 可认领成员 | pending、依赖 ready、没有其他 owner | in_progress，owner 为调用者 |
| release | 当前 owner 或 Lead | in_progress | pending，清除 owner |
| reassign 到另一成员 | 仅 Lead | pending 或 in_progress、依赖 ready、目标为有效 active roster 成员 | in_progress，owner 改为目标 |
| reassign 不指定 owner | 仅 Lead | pending 或 in_progress | pending，清除 owner |
| complete | 当前 owner 或 Lead | in_progress | completed |
| reopen | 当前 owner 或 Lead | completed | pending，清除 owner |

以上变更必须匹配 expectedRevision，提交后 revision 增加。此处的 active roster 成员不要求当下正在运行。ready／claim／reassign 都不自动启动对应工作。

**改派只修改任务记录。**它没有停止旧 worker、清理旧 Inbox、取消旧 Job 或唤醒新 worker 的原子动作。interrupt_agent 也只是请求中断并保留队列，其返回状态不是“所有副作用已停止”的确认。

**接入约定：**

1. Lead 或 owner 根据错误、超时或回报识别剩余工作；不要把 idle 自动当作失败。
2. 核对旧 worker 是否仍运行、是否有排队输入／后台操作，以及哪些文件或外部动作已经改变。
3. 需要终止旧执行时，显式中断并核实其收敛；必要时另外处理队列和独立后台工作。
4. 读取最新任务 revision，owner 可 release；Lead 可直接 release／reassign。
5. 明确给接手者发送任务、已有结果、未知结果和剩余范围；接手者读取当前文件再继续。
6. 收到 stale revision 后重新读取和判断，不能盲目重放旧更新。任务完成由 owner 或 Lead 明确提交。

自动失联检测、超时释放、自动换人、旧 worker 写入隔离和重试预算均属另行扩展；当前任务板的 revision 只能保护任务记录本身，不能隔离文件或外部副作用。

**验收基准：**

1. worker 的 Turn error 后，任务仍维持已有 in_progress／owner。
2. owner release 后变 pending 且无 owner；Lead 可在旧 owner 无法继续时改派。
3. 普通成员尝试 reassign 被拒绝，旧 revision 更新被拒绝。
4. reassign 不会自动取消旧 Agent，也不会自动启动新 Agent。
5. completed 不能直接 reassign，先按授权 reopen；blocked 任务不能强行指派为 ready。

源码：[成员与任务状态](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/types.ts#L44-L83)、[任务变更与 revision](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/task-board.ts#L105-L209)、[中断的边界](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/roster.ts#L181-L197)、[团队模型指引](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-agent-team/src/index.ts#L35-L43)。

现有测试参考：[claim、权限、revision、release](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/team.spec.ts#L612-L681)、[Lead reassign](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/team.spec.ts#L760-L787)、[取消 owner 与依赖约束](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/team.spec.ts#L815-L865)。

### 10.8 B8：共享目录、变更归属与桌面占用

**确定规则：默认共享资源；文件观察与单操作排队提供局部保护，完整任务的隔离、归属和交接仍由调用方协调。**

#### 文件与工作目录

本地 child 默认继承父 cwd，可显式指定另一个 cwd，但不会默认给每个 Agent 建立独立 branch／worktree。Team writeScopes 计算范围重叠提示，不是强制文件锁，也不阻止重叠 claim 或范围外写入。

文件观察策略对其覆盖的 fs 调用执行已读版本检查或 createIfAbsent，可以拒绝过时写入；缺少该插件或通过其他写入路径时，不自动得到同样保护。它不提供跨文件事务，也不是跨整个工作步骤的排他租约。

可选的 `create_worktree` 工具会为**当前调用 Session**创建并切入 branch／worktree；新 Forge 组合另提供“新会话使用 worktree”的显式界面入口和缺失检出恢复。两种入口默认不自动启用，也不为每个 child 自动分配检出。从本地 commit 创建时，原目录 staged、unstaged、untracked 等未提交内容不会自动复制。恢复只依据已有分支或记录的 baseCommit，不能找回已删除的未提交内容。创建、恢复、回到源项目、合并与清理是不同操作，详见第 5.9 节。

**接入约定：**并发写任务先分配明确范围；重叠任务显式串行或配置独立 worktree。发现版本冲突后重新读取并决定合并，不强行覆盖。使用 worktree 时另外安排未提交素材传递、结果合并和清理。

#### 变化归属与审计

| 记录 | 能证明什么 | 不能据此推导什么 |
|---|---|---|
| 某次文件工具的调用／结果／Diff | 该调用记录的改动及结果 | 此后文件没有再被其他人改变 |
| 顶层 workspace-changes 摘要 | 该轮时间范围及已捕获文件的变化 | 每一行都由这个 Agent 独立产生 |
| Git 前后快照 | 工作树在两个边界的差异 | 对并发 writer 的完整身份归属 |
| child Session 的工具历史 | child 已记录的执行行为 | 独立完整的 workspace-changes 摘要或任意直接 Node 写入审计 |

workspace-changes 明确排除 delegated／subagent Session；root 的 Git 快照仍可能间接包含共享目录里 child 或外部程序的修改。无 Git 时纯 Shell 改动可能没有摘要。PTC 原生 Node 操作只在外层 run_code 中被观察，不自动转成逐项 fs 变更事件。

**接入约定：**聊天按 Session／Turn／callId 保留可证明的来源。需要精确代码责任归属时，使用明确写入分工、隔离目录和提交记录；需要完整审计时另加可覆盖全部写入路径的机制。不可将现有摘要直接用作逐 Agent 审计、冲突解决或一键回滚。

#### 桌面授权与操作的边界

| 层次 | 现有保证 |
|---|---|
| computer-use provider 注册 | 单个 service instance 只允许一个 provider |
| macOS native helper | 一个 helper 进程内，单次 desktop operation 持有 scheduler slot 并排队 |
| 同 Profile 的 CUA 应用操作／撤销 | 通过按应用身份的文件锁协调单次 native dispatch 与撤销；包含同 Profile 的不同 Host 进程，不是整段任务租约 |
| 完整“观察 → 多次输入 → 验证”流程 | 没有跨 Session、跨 DSH 进程或对人类操作的持续独占保证 |

单次操作执行完就释放相应 slot／应用锁，下个操作可能来自另一个 Agent。不同应用、Profile 和用户操作仍可改变桌面；多个 Session 不拥有各自独立的物理桌面。因此按应用协调撤销不等于把“截图 → 点击 → 输入 → 验证”整个序列锁给一个 Agent。

#### CUA 授权身份和持久化

当前授权保存在 Profile 级存储域，包含应用级“始终允许”、按 Session 的允许／拒绝／重新询问决定及撤销 revision。恢复同一 Session 可以复用相应决定，但必须重新取得原生应用 handle；撤销会让旧 handle 失效并协调已受理操作。“允许再次询问”只清除拒绝状态，不等于重新授予权限。没有 Profile／存储能力的组合不能承诺同样的跨重启授权。

macOS 优先用**区分大小写的 Bundle ID**识别应用；同 Bundle ID 的不同安装路径、版本及副本共享相关授权，不依据签名确认发布者。没有 Bundle ID 时使用规范化可执行路径，同路径替换仍沿用身份。旧的路径／签名身份不会自动匹配新身份，应按升级指引重新授权；这些是应用访问授权规则，不是文件系统 sandbox 或普通工具 allowed-once 的替代。

源码：[Profile 授权存储和应用锁](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/src/permission-store.ts)、[授权、撤销与执行校验](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua/src/application-access.ts#L85-L252)、[macOS 应用身份](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/Sources/CuaNative/ApplicationAuthorization.swift)、[授权迁移](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/cua-bundle-id-consent/guide.zh.md)。

**接入约定：**Lead 明确指定当前桌面操作者，其他 Agent 并行做不占桌面的工作。交接前确认旧操作收敛，接手者重新观察页面／窗口后再动作。对成功与否不明确的输入，先检查结果再决定重试。若需要技术上强制独占，需另建覆盖完整流程的队列、租约和接管协议；provider 注册槽位及 native scheduler 都不能代替它。

**验收基准：**

1. 默认创建两个本地 child，确认可以共享 cwd，不假设各有独立工作区。
2. writeScopes 重叠产生提示，但不是自动拒绝 claim 或文件写入。
3. 相同旧版本的 guarded write 发生冲突时，一方被拒绝；不把此结果推广到所有 Shell／Node writer。
4. 非 Git 目录中的纯 Shell 修改允许无 workspace-changes 摘要；不能据摘要为空判定未修改。
5. 显式创建 worktree 后验证未提交修改未自动复制，且仍需独立合并。
6. 两个 Agent 的 native 单次桌面调用可串行，但完整动作序列仍可能交错；流程交接后必须重新观察。

源码：[默认工作目录](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/child-agent.ts#L136-L146)、[writeScopes 提示](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/task-view.ts#L29-L60)、[文件版本保护](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-observation-policy/src/index.ts#L61-L87)、[可选 worktree 的默认与边界](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/tool-worktree/README.md)、[创建来源与生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/worktree/README.md)、[排除委派 Session](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/index.ts#L59-L61)、[无 Git 的捕获范围](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/src/recorder.ts#L96-L105)、[共享桌面与调用方协调](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/computer-use/computer-use/README.md#L77-L80)、[helper 单操作队列](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/Sources/CuaNative/RequestScheduler.swift#L1-L47)、[RPC 调度入口](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/cua-macos/native/Sources/CuaNative/RequestCoordinator.swift#L103-L106)。

现有测试参考：[并发 guarded write](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/fs/fs-local/tests/filesystem.spec.ts#L687-L698)、[范围重叠提示](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/tests/team.spec.ts#L875-L889)、[非 Git 的纯 Shell 修改边界](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/deliverables/workspace-changes/tests/plugin.spec.ts#L334-L365)、[provider 注册而非桌面锁](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/computer-use/computer-use/tests/registry.spec.ts#L9-L28)。

---

## 十一、接入原则、验收矩阵与可选扩展

实现时沿用上述八项基准，并保留以下独立事实，避免把它们压成一个 success／failed：

| 需要分别保留的事实 | 业务意义 |
|---|---|
| 接收、持久化、claim、user/message | 输入是否收到、是否存下、是否被领取、是否进入执行 |
| 当前 Agent 状态、活动等待、Inbox | 运行投影、维护／收敛、静置待处理各自可独立存在 |
| Turn 结束原因、Job／Goal／Team 状态 | 当前轮次结束不代表关联业务对象结束 |
| 取消请求、实际终态、新 Turn | 原执行取消与后续重新唤醒能够同时成立 |
| 日程 active、delivery receipt、外部结果 | 未来触发、持久投递和真实业务动作成功需要分别判断 |
| 权限快照、一次性批准、显式策略变化 | 委派权限、特定操作批准和长期能力变化不能互相替代 |
| 任务 owner、worker 活动、写入范围 | 改派记录不构成停止旧执行或隔离资源 |
| 工具记录、交付物、工作区摘要 | 执行、对用户交付和变更展示各自证明有限事实 |

本文没有把可靠离线邮箱、严格 exactly-once、自动 worker 故障转移、默认 worktree 隔离或全流程桌面独占写成 DeepSeek 已有功能。以后若新增这些能力，应独立定义持久状态、触发规则和验收标准，不改变本文对固定源码版本的描述。

### 1. 按对象验收，不用一个完成标志覆盖所有业务

下表是**接入验收问题**，不是对所有能力的现成保证。“恢复”可以是恢复记录、重新观察或明确继续，不一定是重放上次动作。

| 能力 | 必须能表达什么 | 取消／继续怎样处理 | 恢复／追溯应核对什么 |
|---|---|---|---|
| 对话与工具 | 流、已提交消息、调用／结果、Turn 原因 | Stop 的当前执行范围；新输入的 queue／steer 语义 | 日志与活动流分开；未知工具结果不能伪装失败后可重试 |
| 输入准入 | requestId、入队、claim、user/message | 队列编辑、删除与取消执行是不同动作 | 同 ID 去重范围与内容不比较；恢复 pending 不自动唤醒 |
| 文件交付 | 实际路径、登记记录、内容检查结论 | 已发生文件写入不因 Stop 撤销 | 当前路径内容可能改变；历史版本需另外实现 |
| 文件变化／外部动作 | 工具证据、摘要与外部回执 | 不把“停止”解释为回滚 | 摘要覆盖范围、外部核对与幂等能力；缺证据时保留 unknown |
| 计划与 Todo | 评审分支和本轮清单 | 关闭评审保持计划模式；下一轮重建 Todo | 计划与审批不同；Todo 不承担跨轮调度 |
| 业务问答 | legacy／timed、未决问题、迟到回答 | timed pending 可继续不依赖答案的工作 | 不自动选默认项；当前所有权与父交接可用性 |
| 操作授权 | 四种结果与实际权限对象 | allowed-once 只批准该次操作 | 子权限快照、显式策略变更和一次性授权分开 |
| Job | 注册、输出、stopping 与结算记录 | 单独取消 Job；不把请求接受当 killed | 进程内资源与历史分开；强制 failed 不证明资源释放 |
| 子 Agent／Workflow | child 身份、结果来源、前后台运行 | 普通父 Stop、明确 interrupt、dispose 和 Job kill 分开 | 冷恢复是后续执行；离线父通知没有可靠补投保证 |
| TeamTask | owner、revision、依赖、task 与 member 状态 | release／reassign 的权限及实际执行协调 | 改派不自动停旧 worker 或启动新 worker |
| Goal | phase、activation、revision、自动轮次 | Stop 对普通轮次与自动轮次不同；queued reservation 可撤回 | 恢复后 disarmed；明确 resume，不能由普通消息冒充 |
| Schedule | active／inactive、投递回执、实际执行结果 | 普通 Stop 不删除日程；归档等另有清理流程 | 失败扫描、停机补投、重复窗口、child 工具限制 |
| 插件／能力 | changed、application、stage、诊断 | 是否需要重启、是否被覆盖、是否已产生配置变更 | Profile 影响范围；失败不能当作完全回滚 |
| 桌面与共享文件 | 当前执行者、写入范围、可证明的改动 | 操作前后观察，显式交接 | helper 和应用级单操作协调不提供整段流程独占 |
| 接入与重连 | Web／SDK／ACP 各自回执和能力；分离的日志／投影／状态 | SDK run、whenIdle、SDK wait 与 Web wait 分别使用 | 新 snapshot 对齐；不凭断线或空 finalResponse 重投任务 |
| Worktree／Forge | 请求、检出、PR 绑定、外部状态与 Diff | 创建停止、撤回请求、恢复及回到源目录分别处理 | 不恢复未提交内容；按确认 head 合并，不自动清理或归并 child |
| LiveShare | 身份、view／write、Fork、共享目标和授权范围 | view 也可提问及 Stop；撤销后重新检查排队输入 | 默认不启用，依赖外部 Relay；既有写入不自动回滚 |

第十章的八组场景用于验证取消、恢复、答案归属、调度、授权、改派与共享资源。各节给出的现有测试链接只作为静态证据；实现接入后，应在所选 Profile 和平台上运行相应场景再作产品承诺。

### 2. 源码已经提供什么，产品可能还需增加什么

以下是**按真实需求选用的扩展**，不是接入 Harness 必须一次实现的全套平台。

| 现有边界 | 何时需要扩展 | 可能的实现方向 |
|---|---|---|
| present 登记当前文件路径 | 要保留每次报告的不可变历史 | 独立版本文件或对象存储，稳定产物 ID、内容校验与交付记录 |
| requestId 只有有限去重 | 要严格处理并发重试和接收确认 | 持久提交账本、原子准入及明确的重试／继续协议 |
| 外部副作用可能结果未知 | 发送、下单、改库等不能重复 | 使用外部系统支持的幂等键，或业务操作记录与对账；单加一个 ID 不自动形成 exactly-once |
| Job／Workflow 执行现场在运行时 | 要跨进程恢复长任务 | 可恢复任务模型、持久进度、监督和启动对账；不能只重放原 Promise |
| 子 Agent 回报依赖在线接收者 | 要可靠离线交接 | outbox、确认、去重、重投及状态对账 |
| TeamTask 改派只更新任务板 | 要自动故障转移 | 失联检测、重试预算、执行者协调和必要的写入隔离 |
| 共享目录和桌面仅有局部保护 | 多 Agent 必须隔离资源 | 明确写入范围、按需 worktree；完整桌面流程的队列／租约和接管 |
| Plugin 作用于 Profile | 要给不同用户或工作区隔离插件 | 自己定义组合与管理作用域，核对共享配置的影响 |
| 交互没有统一的强制 expiry | 产品要求明确过期和重新发起 | 分对象定义超时、迟到答复与取消；审批超时不转成同意 |
| 核心结果没有统一业务任务 ID | 要跨 Turn 汇总一个业务任务 | 记录业务 ID 到输入、Turn、工具、子任务、交付的明确映射 |

本地单用户桌面应用不必因此引入多租户、计费或完整治理平台。优先实现真实用例需要的控制与恢复语义，再增加持续运营能力。

---

### 3. 本次更新后新增的重点验收场景

这些是接入后的验收建议，本次未执行：

| 场景 | 应验证的结果 |
|---|---|
| 被动 follow／state／events 读取冷 Session | 不因读取而执行 pending 输入；activate 与继续输入分别验证 |
| 拆分事件／投影订阅 | ready 不冒充 baseline；同 seq 的不同投影 key 不丢失 |
| Web wait 与 SDK wait | 分别验证等待范围；Web 超时／取消等待不停止 Agent；input-required 不误记为完成 |
| 发送失败与受理回显 | 未受理保留草稿／引用／附件；Inbox 先到时正确接受，不重复投递 |
| 图片读取迁移 | 使用完整引用；校验不符拒绝；不假定 sessionId 自动形成图片归属隔离 |
| PTC Script 与取消 | 分别验证语法、持久内存开关、重启清空、ABORTED 与执行失败分类 |
| preset 与 Skill | preset 往返后委派工具可用；受限工具不执行；一个 Skill 根故障不隐藏其他可用根 |
| Worktree／Forge | 创建失败保留等待、显式重试／撤回；缺失检出恢复不复原未提交内容；head 变化拒绝旧合并确认 |
| LiveShare | view 可提问／Stop，但不拥有 write 工具；Fork 独立；Viewer 插话收窄轮次权限；撤销在 pre-step 再核验 |
| CUA 与插件 | 同 Profile 授权和撤销生效；旧身份重新授权；unsupported-platform 不自动激活 bundle，磁盘变化单独检查 |

---

## 附录：关键术语与阅读路径

### 关键术语

| 术语 | 本文含义 |
|---|---|
| Host | 承载插件、Agent 及运行资源的宿主进程；关闭 UI 不必然等于退出 Host |
| Profile／Agent preset | 启动组合与每个 Agent 的能力组合；二者作用范围不同 |
| Session | 带 metadata 的追加事件日志及其投影；不只是一组聊天文本 |
| Turn／Step／attempt | 一轮执行／模型步骤及相关工具／该步骤内的一次请求尝试 |
| Inbox | 从持久 splice 事件重建的待处理输入；运行时另有领取与唤醒通知 |
| Projection | 从事实计算出的视图；并非所有投影都持久保存同一份数据 |
| Claim | 从待处理输入中领取；不等于已经写入 user/message 或开始模型请求 |
| Flush | 请求持久化 provider 确认写入的边界；不等于业务完成 |
| Tool call／tool result | 工具的调用记录与结算结果；call 记录可能早于审批和执行体 |
| Deliverable | 登记给用户的已有文件路径；不可变版本属于可选产品能力 |
| Job | 后台工作的统一生命周期容器，可承载进程或其他异步 producer |
| Subagent | 受委派的独立执行上下文；provider 决定是否能续聊及冷恢复 |
| Workflow | 脚本控制的编排执行；前台和后台取消关系不同 |
| Goal | 跨 Turn 的目标；持久 phase 与运行时 activation 分开 |
| Schedule | 未来输入的持久调度与投递；receipt 不是执行成功回执 |
| TeamTask | 有 owner、依赖及 revision 的显式任务记录；不会自行调度 worker |
| LiveShare | 通过独立 Relay 分享 Session，按 Viewer 身份和权限限制交互的可选实验组合 |
| Forge binding | 将代码托管平台的变更请求关联到 Session 的记录；不等于 PR 本身或自动合并任务 |

### 本版接入迁移速查

下表只列本次差异或最容易混淆的调用约定。原稿已使用的异步 ProjectionHandle、条件工具和按 Step 固定模型不重复标成此次破坏性变更。

| 原接入假设／调用 | 当前需要采用的方式 |
|---|---|
| 调用 follow 就会激活冷 Agent | 需要时显式传 `activate:true`；opening 不是激活完成回执 |
| 只有 page／follow 可读会话 | 优先 events，page 为弃用别名；按需使用独立观察接口 |
| 所有 session/wait 含义相同 | 按 Web／Typert 与 SDK JSON-RPC 两套契约处理 |
| attachment 只传 attachmentId | 改传完整 ImageAttachmentRef；重新评估逐会话访问边界 |
| PTC 只有函数体与 REPL | 支持 Script；按 programFormat 写语法，按 retainsState 判断内存保持 |
| 取消 run_code 都是 CODE_RUN_FAILED | 兼容新版 ABORTED、派发前取消以及旧历史错误分类 |
| 自动 worktree 名称是 worktree-UUID | 使用返回的 path／branch；默认改为 dsh-Session片段-随机值 |
| CUA 身份由旧路径／签名规则决定 | 主要按 Bundle ID；旧身份需重新授权，Profile 存储管理撤销 |
| 模型列表只在访问时检查过期 | 首次访问后自动刷新；自定义缓存持有者提供 settings／changed 并等待 dispose |
| ProjectionHandle 读取需自己包装 | 可用 readerFor(session) 绑定同步读取回调，不改变日志或持久化语义 |

源码：[PTC Script 使用](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/ptc-runtime/ptc-runtime-node/README.md)、[worktree 名称迁移](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.3/generated-worktree-names/guide.zh.md)、[模型目录迁移](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/upgrade-guide/v0.2.1-rc.4/model-listing-refresh/guide.zh.md)、[投影读取句柄](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/session/session-projection/src/index.ts#L403-L421)。

### 按问题查源码

| 想核对的问题 | 优先入口 |
|---|---|
| 插件如何组合、一次 Turn 怎样运行 | [architecture.md](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/docs/architecture.md) |
| 输入如何排队、取消、继续 | [agent.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/agent.ts)、[inbox.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/agent-loop/src/inbox.ts) |
| 工具记录、审批与执行的先后 | [batch.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/batch.ts)、[pipeline.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/tools/src/pipeline.ts) |
| 崩溃如何修复、何时写盘 | [repair.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/core/session/src/repair.ts)、[checkpoint policy](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/session/session-checkpoint-policy/src/index.ts) |
| Web 准入与历史跟随 | [commands.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/commands.ts)、[history.ts](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/history.ts) |
| SDK 的结果区间与等待 | [SDK run](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/client/src/api.ts)、[SDK server](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/sdk/server/src/server.ts) |
| 长任务与多 Agent | [Job 控制](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/jobs/tool-jobs/src/index.ts)、[Subagent manager](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/subagent/subagent/src/manager.ts)、[Workflow 工具](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/workflow/tool-workflow/src/index.ts) |
| 自动目标、定时、任务板 | [Goal driver](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/goal/goal-round-driver/src/index.ts)、[Schedule runtime](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/schedule/schedule/src/runtime.ts)、[Team task board](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/experimental/agent-team/src/task-board.ts) |

除旧基线和版本对比链接外，正文源码链接均固定到本版提交；没有直接沿用已经失效的旧行号。升级 DSH 时，应重新检查公开协议、Session 格式、预设装配及第十章行为边界，不能将本版结论视为未来版本的兼容性承诺。
