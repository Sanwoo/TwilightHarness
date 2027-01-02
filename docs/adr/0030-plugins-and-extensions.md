# ADR-0030: Agent Plugins、插件工作区与诊断

- 状态：已接受
- 日期：2026-12-26
- 合并来源：ADR-0025、ADR-0028、ADR-0029、ADR-0030
- 影响范围：`packages/shared/src/capabilities/plugins.ts`、`apps/desktop/src/extensions/plugins/plugin-manager*.ts`、`agent-plugin-package.ts`、`apps/desktop/src/capabilities/mcp/{mcp-settings,mcp-service}.ts`、`apps/desktop/src/kernel/policy/plugins.ts`、插件 IPC、`apps/renderer/src/app/{router,routes}.tsx`、`apps/renderer/src/plugins/plugin-*.{ts,tsx,css}`、侧栏与设置壳、相关 shared/desktop/renderer 测试与文档

## 背景

Twilight 原有外部插件契约以 Twilight ABI 1 为中心：插件可以在 main 进程执行 `hostEntry`，向 Renderer 提供 `clientEntry`，并注册 `tools`、`settings schema` 与 `resources`。该模型的信任面大，要求第三方插件理解 Twilight 私有接口，也无法使用 Codex/Agent Plugins 的 Skills 与 MCP 生态。Agent Plugins 1.0 定义了固定位置的 `plugin.json`、`skills/` 与 `mcp.json`；Codex 在其上通过 `extensions.com.openai` 增加展示信息、hooks 与 apps 映射。Twilight 应只保留这一外部插件契约，把自身的工具与内置能力留在内部模块。

插件管理界面方面，早期设置分类页把安装来源、已安装列表、内置能力、错误与操作记录纵向堆叠，插件多或操作记录多时需反复折叠和跳转，详情复用通用设置骨架且扫描效率不足；随后改为目录式工作区但暂留 `/settings?tab=plugins`，又留下侧栏与设置分类重复入口、进入设置分类后设置导航消失、面包屑仍显示“本机设置 > 插件”的不一致。成功操作收据还曾在目录“最近操作”、独立“错误与日志”页与详情“操作记录与日志”折叠区重复展示，既有噪声又误把内部幂等/恢复收据当作面向用户的历史功能。与此同时，main 侧 `PluginState.operations` 收据依赖同一 `operationId` 的幂等校验、启动恢复把中断的 `started` 收据标记为 `unknown`、失败/未知状态核对与重试，不能为了减少界面展示而直接删除。

## 决策

### 插件工作区、路由与诊断界面

- **顶级 `/plugins` 路由与单一入口。** 在应用路由下注册 `/plugins`，由 `PluginsPage` 提供工具栏（侧栏触发器、标题与 Breadcrumb）并按 `scopeId/generation` 重新挂载 `PluginManagerPanel`；路由使用 `lazyContent` 按需加载，避免把插件工作区打入设置页 bundle。侧栏“插件”直接链接 `/plugins` 并以 `/plugins` 作为激活态（路径匹配支持匹配路径变体）；从本机设置分类、`SettingsPage` 及其 tabs 中移除插件分类和特判，设置页始终显示设置分类导航。历史修订：早期方案曾保留 `/settings?tab=plugins` 作为设置分类并由 `SettingsPage` 特判隐藏分类导航，现由顶级路由取代。
- **旧地址不重定向。** 访问 `/settings?tab=plugins` 时不再通过 `replace` 重定向到 `/plugins`，而是停留在设置页（显示设置布局与“本机设置” Breadcrumb），不进入插件页；旧快捷链接不再兼容，设置分类导航始终存在。
- **层级 Breadcrumb。** 插件目录显示 `插件`，详情/添加/内置/问题诊断显示可返回目录的 `插件 > 当前视图`，不再出现“本机设置”父级。共享 Breadcrumb provider 支持无注册时的 fallback 项，插件页面在首帧即显示正确的根路径；不再为插件分类保留设置详情 Breadcrumb。
- **目录式首页与筛选。** 页面标题下是一行搜索框、分段筛选（全部 / 已安装 / 内置；原“记录”筛选已随操作历史展示收敛移除）、排序按钮与“添加”菜单；正文按“已安装”“内置能力”“需要处理”分区，使用双列扁平列表行、计数胶囊、“显示全部”展开与刷新按钮。已安装默认预览 4 行，搜索时展示全部匹配项；搜索框与空状态文案不再宣称记录操作流水。插件详情、添加插件、内置能力与问题诊断均为目录内的独立平级视图，带内容返回按钮与顶栏 Breadcrumb；目录的搜索/筛选/展开/排序状态在进入详情后保持；切换视图时滚动回到顶部并把焦点移到新视图标题。
- **添加与安装。** 安装来源不再常驻首页；“添加”菜单提供来源安装、问题诊断与刷新。添加视图使用左侧来源表单与右侧检查预览，清单检查后展示兼容性、将安装的组件与执行面。来源草稿和检查结果继续由现有 controller 管理；安装成功后仅在用户仍停留于添加视图时回到目录、展开已安装并标记新插件；已安装插件的更新固定使用该记录自身来源，不会被添加视图草稿重定向；操作错误仅在发起它的视图（插件详情按插件区分）展示。安装/更新/移除仍由 main 原生确认。
- **“需要处理”只保留未解决项。** 目录、菜单计数与问题诊断视图共用同一 issue 集合，合并全部激活错误与未解决的操作错误；同一动作的后续尝试、同一插件/来源的后续成功生命周期操作（例如更新失败后成功移除、启用失败后成功安装或启用）会解除旧失败标记，完整历史仍保留在操作记录收据中；进行中/未确认的生命周期操作不消解旧失败，跨目标错误相互隔离。需要处理分区仅在存在未解决激活错误或操作错误时出现。
- **插件详情不再展示操作流水。** 删除详情页“操作记录与日志”折叠区与对应 `onRetry` 展示；详情只保留当前状态、插件组件摘要、插件设置与移除，未解决问题继续通过目录/问题诊断的统一 issue 集合查看。删除重复状态行，生命周期动作收敛到紧凑的“插件管理”小节；外部插件不提供设置槽位（见下文包契约），Renderer 仅在确实注册了设置 slot 时渲染 `PluginSettings`，避免出现空“设置”标题；资源区折叠为“插件资源（N）”，资源与日志继续使用 `SettingsDetails` 与 `ResourcePreview`；激活错误与失败/未知操作收据保持可达且失败项可重试。早期目录“最近操作”分区、详情操作流水与“记录”筛选均被当前诊断方案取代。
- **独立页改为“问题与诊断”。** 把原“错误与日志”视图重命名为“问题与诊断”（内部视图 `diagnostics`），上方保留“需要处理”问题卡片与重试/激活重试操作；下方保留原始收据作为默认折叠的“全部操作记录（N）”诊断区，仅在排障支持时展开查看来源、错误与诊断信息。无问题时保留干净的清空状态并提示诊断记录仍在下方；失败/未知收据（如卸载失败）在问题诊断可达且不泄漏到插件详情。操作进行中状态、失败错误提示、重试、取消与重启提示保持不变；`PluginState.operations`、IPC schema、幂等与恢复语义不变；后端仍保留有界 100 条收据，长期存储压缩另行评审并以新 ADR 记录。
- **内置能力与复用组件。** 内置能力详情直接承载 `general` 的浏览器与 Skills 设置组件；插件相关操作控件继续使用共享 `Button`、`Input`、`Switch`、`DropdownMenu`、`Disclosure` 与既有 token，仅新增 `plugin-*` 布局样式；保持 Twilight 中性色板、字体、按钮与焦点样式，不移植其他产品视觉主题。不新增该类界面调整的 IPC、存储字段或权限；受影响的插件激活错误、重试、取消操作与组件预览路径保持可达。Renderer 插件管理拆分为目录数据投影、目录、添加、详情、内置、问题诊断、收据与 workspace 状态模块；scope 变化重置、错误重试与安装/更新/移除/设置写入仍走既有 controller 与 IPC。
- **文档与跨 ADR 边界。** 本机设置详情骨架、插件设置声明式表单与通用交互由 [ADR-0019](0019-settings-and-ui-simplification.md) 承载；其中的设置分类内插件布局与旧插件详情骨架已由本 ADR 的工作区、顶级路由与诊断视图更新，详情 Breadcrumb 外壳、设置槽位、原生确认与内置浏览器/Skills 设置行为不变量不变。

### 外部插件包契约与能力边界

- **只接受 Agent Plugins/Codex 包布局**：
  - 根 `plugin.json` 为 portable 主格式，支持 `extensions.com.openai` overlay；
  - 根 `plugin.json` 缺少 `extensions.com.openai` 时，`.codex-plugin/plugin.json` 仅作为 OpenAI overlay fallback；
  - 只有 `.codex-plugin/plugin.json` 的包按 `legacy-codex` 识别，支持其 `skills`、`mcpServers`、`hooks`、`interface` 兼容字段；
  - 不联网获取 schema；仅识别 `agent-plugins.org/schemas/1.0.0/{plugin,mcp}.schema.json`，其他版本明确拒绝；
  - 根 `plugin.json` 与 `.codex-plugin/plugin.json` 不合并 manifest 字段；portable 顶层 `skills`/`mcpServers`/`hooks` 字段不覆盖固定组件。
- **不支持运行第三方 JavaScript 或 UI**：不加载 `hostEntry`、`clientEntry`，不提供插件 `tools`/`settings`/`resources` 槽位；拒绝旧版 Twilight `package.json#twilight` 插件安装，并给出迁移提示。
- **组件范围**：Phase 1 支持 `skills/`（直接子目录 `SKILL.md` 及其安全文本附带文件）与根 `mcp.json` 的 `stdio` / `streamable-http` server；`sse`、apps、browser extensions 不执行，写入结构化兼容性报告。插件进程仍是用户权限下的外部进程；其 hooks 子进程与 MCP stdio 进程不在 shell/Node `ProcessHost` 的 `sandbox-runtime` 沙箱内（见 [ADR-0043](0043-sandbox-runtime-full-migration.md)），安装确认展示格式、组件、来源、摘要与运行边界。

### 插件 Skills 与只读包根

- **技能注册与限制。** 插件 Skills 注册到 `TrustedSkills` 的插件技能通道，支持最多 64 个 `references/`、`scripts/`、`assets/` UTF-8 文本附带文件（单文件 64 KiB、合计 256 KiB，按 UTF-8 字节计数并拒绝 `.`/`..` 段）；同包技能重名直接拒绝，技能名在检查阶段按与 `TrustedSkills.register` 一致的规则校验。插件技能优先级低于用户/工作区技能，与内置/其他已注册插件技能或 Profile 文件系统技能重名时跳过并写入记录级兼容性报告（详情页可见）。
- **Profile 技能文件系统协调。** Profile 激活时向 manager 注入文件系统技能名称观察器并订阅 `FilesystemSkills` 变化（通过 pending 标记合并期间通知为一次串行刷新），技能根目录变化会重新协调冲突报告与插件技能注册；观察器失败会写入不含本机路径细节的 `runtime:skills` unsupported 报告而非静默视作无冲突，后续成功观察会清除；停用/关闭时取消订阅并清理 pending 标记。
- **只读包根访问。** 启用且兼容的插件缓存根作为只读根暴露给 workspace 文件工具与 Shell cwd（`read`/`glob`/`grep`/`read_image` 可读普通文件，写入/编辑返回 `FS_READ_ONLY`，拒绝 symlink 逃逸与硬链文件，禁用/卸载立即撤回）；进程策略的 `workspaceRoot`/`additionalWritableRoots` 仍只来自工作区 grant，不把插件根加入可写根；模型文件工具不隐式开放 `PLUGIN_DATA`。插件技能读取结果附带只读安装包根 `Plugin root` 路径，并已作为只读 workspace 文件与 Shell cwd 目标接入授权。
- **撤回与恢复。** 停用/卸载立即撤回并持久化 `withdrawnCapabilities` 技能 pin 与插件 MCP 工具 pin（从连接 definitions 读取 `registryToolPin`；最多 64，支持 25+ 技能插件）；启动/attach 时恢复技能与工具撤回集合并调用 `ToolRegistry.setWithdrawn`。

### 插件 MCP、秘密绑定与 OAuth

- **静态字面量与秘密绑定。** `mcp.json` 中静态 `headers` / `env` 是包内公开字面量；用户可通过 `plugins:secret` IPC 为任一已声明 env/header 键绑定秘密：记录只保存 `serverName.key` 标记，绑定投影为确定性 `secretRef`，秘密值由 MCP 受保护/会话内存存储持有；清除后回退字面量，禁用时保留已声明秘密以便重新启用（`retainedSecrets`），卸载/移除键/更新（含 disabled 更新）后不再声明时清理不再引用的插件秘密（以 `plugin_` 前缀标识插件自有 ref，并基于保留集合统一清理）；秘密轮换（`secrets` 非空）强制重启插件 MCP 连接；凭据缓存副作用仅在 durable commit 成功后应用，并同时校验 `encrypted ∪ memoryRefs` 64 项上限；`pluginMcpSecretConfirmation` 由 main 原生确认且不显示秘密值；`setPluginMcpSecret` 输入带 `operationId`（可被 `cancelPluginOperation` 取消）与可选 `expectedDigest` 绑定确认时的插件内容摘要，确认后记录漂移会拒绝。
- **插件 MCP server 投影与校验。** 插件 MCP server 通过 `McpSettingsStore` 的独立 `pluginServers` 分区与 `McpService.setPluginServers` 投影，复用连接、发现、审批、诊断和工具命名规则；安装/更新/启用在持久化记录前先用 `validatePluginMcpServers` 校验完整候选投影（数量、冲突、cwd 存在与字段合法性），失败时不写入记录并清理新物化缓存；启动/attach 时对历史或损坏记录按 server 降级为 `runtime:mcp` 兼容性报告（超过 32/48 上限跳过超额项）而不是抛出阻断 Profile 激活；`McpSettings` 视图附加 `pluginServers` 与 `pluginConnections` 供插件详情展示连接状态，详情页可配置/清除秘密键；与手动 MCP 或其他插件重名时拒绝安装/启用，手动保存同样拒绝跨分区重名；cwd 做物理包含校验。
- **插件 OAuth 解析与授权。** 解析 `extensions.com.openai.auth`（authorizationUrl/tokenUrl/registrationUrl/discovery/client mode provided|dcr|cimd/baseScopes/defaultScopes/resource）。显式端点或 `discovery: true` 自动回退（fetch `.well-known/oauth-protected-resource` 与 `.well-known/oauth-authorization-server`/`openid-configuration`，校验 HTTPS 或 loopback HTTP，可发现 `registration_endpoint`）；元数据响应以流式读取按 64–128 KiB 字节上限截断，仅允许 HTTPS/loopback 且禁止重定向。CIMD 获取并校验 `clientId` 指向的客户端元数据文档（`client_id` 一致、`redirect_uris` 允许 loopback 回调忽略端口但校验 path/query/hash、校验 `token_endpoint_auth_method`；客户端元数据文档需由插件作者托管在可公开访问的 HTTPS 地址，Twilight 不代为托管）。支持 authorization-code + PKCE、`127.0.0.1` loopback 回调、DCR 每次授权按当前 `redirect_uri` 重新注册、`client_secret_basic`/`post`/`none`、受保护存储（不可用回退会话内存）保存 token/client 与授权时解析的 endpoints（含 authorization/token/registration/resource/discovery/clientMode/clientId/CIMD redirects，与 tokens 同 ref 包装）；401 刷新钉扎授权时的 token endpoint/clientId/resource/CIMD auth method（缺少 endpoints 时要求重新授权），同一 OAuthStore+serverName 的并发 401/过期刷新经 single-flight 共享一次请求，失败立即清理不缓存且后续可重试；支持显式清除；OAuth 状态按 `pluginId\0serverName` 隔离。手动 MCP 的 OAuth 隔离与 schema 已由 [ADR-0019](0019-settings-and-ui-simplification.md) 修订为 exact `ManualMcpOAuthConfigSchema`（禁止 `authScope`/额外内部字段；手动记录含旧 `authScope`/`oauth` 或缺少 `configRevision` 时由精确 schema 拒绝，不再剥离或归一化，需清理本地数据或从已验证备份恢复），手动 OAuth 令牌额外绑定 `serverName + URL + OAuth 配置身份` 并在删除/身份变化时清除 refs，不改变插件 OAuth 契约。
- **确认与解析结果复用。** 授权前通过 Manager `previewMcpOAuth` 解析（含 discovery/CIMD 元数据，resource 使用显式配置或 MCP server URL）并在原生确认中展示授权/令牌/注册/resource origin、client mode、CIMD 元数据 origin 与 discovery 提示（不显示 secret）；确认后的 `authorizeMcpServer` 复用同一份 resolved config（并重新校验 endpoint URL 与 CIMD loopback redirect），不再二次 discovery，避免确认端点与实际授权端点漂移；discovery 元数据仍由插件来源控制，属于受信插件边界内的 SSRF 面，限制为 HTTPS/loopback、禁止重定向、超时/字节上限。
- **保留凭据与清理。** `retainCredentials: true` 的插件 OAuth 键由 `retainedOAuthOwners` 持久保留，默认移除时清理当前与历史保留 OAuth 键，更新移除 OAuth server 声明时同样清理旧 OAuth 键；保留凭据经 Manager view 摘要（仅 pluginId 与数量，不返回 ref/值）暴露，按明确 pluginId 的受保护 `clear-retained-credentials` 动作仅清理未安装插件的保留凭据并在确认文案中列出数量与影响（不显示 secret/ref）；secret 轮换与手动 MCP 密钥保存仅重启引用受影响 secretRef 的连接，不批量断开无关插件/手动 server。

### Hooks 生命周期与安全边界

- **声明、类型与信任门禁。** Hooks（Phase 3A/3B/3C/3D）解析 `hooks.json` / `hooks/hooks.json` / manifest 声明并输出 `entries`、事件列表与配置哈希 `configHash`；支持 `type: command` 与 `type: mcp_tool`；`prompt`/`agent` hook 解析后报告 unsupported，永不执行。默认不执行任何 hook，需通过受保护的 `trust-hooks` 动作（Renderer 详情页发起、原生确认展示完整命令与事件）将信任绑定到 `contentDigest` + 规范化配置哈希，`revoke-hooks` 撤销，插件更新/配置/内容变化自动失效。
- **`command` 执行沙箱。** `type: command` 使用独立进程组子进程、stdin JSON、最小化子进程环境（仅保留 PATH/临时目录/locale/Windows 必要变量并注入 `PLUGIN_ROOT`/`PLUGIN_DATA`/`CLAUDE_*`，不继承宿主进程秘密环境变量）、256 KiB 输出限制、默认 600 秒超时，`SessionEnd` 默认 1 秒且上限 3 秒；超时/取消终止整个进程树；相对/根内命令物理包含校验与跨盘拒绝；无 shell fallback（支持可执行文件+引号参数拆分并拒绝 shell 运算符）。
- **`mcp_tool` 调用边界。** `type: mcp_tool` 只调用已连接 server，不启动/重连、不触发审批或其他 hook；目标 server 仅在唯一解析为本插件已投影 server 或手动 MCP 时调用，同名歧义/未投影拒绝；`${field.nested}` 模板展开并拒绝原型字段/超限嵌套；`SessionEnd` 禁止 `mcp_tool`。
- **会话与工具事件（Phase 3A）。**
  - `SessionStart`/`UserPromptSubmit`：`additional_context` 注入，按会话/轮次去重；多模态用户消息按文本块拼接 prompt，prompt 取真实用户输入而非 MCP/hook/skill 合成消息；`deny`/`block` 以非致命 blocked 回复阻断本次请求并保留拒绝原因，清除该轮去重标记以便重试仍被拒绝。
  - `PreToolUse`：`deny` 阻断；`updatedInput` 必须通过目标工具实际生效 schema（含 `ask_user_question` 的问题参数 schema）与未知字段 fail-closed 检查，并重新执行 `tool.authorize` 绑定；`allow` 不替代操作审批。
  - `PostToolUse`：`additional_context` 反馈；`SessionEnd`：轮次结束观测。
- **权限与轮次事件（Phase 3B）。** `PermissionRequest` 仅 `deny` 阻止，`allow`/无决定继续操作审批；`Stop` 仅终态 `stop` turn 边界执行，`decision: continue` 或 Codex `block` 以 steering 最多继续一轮，`stopContinuedTurn` 按 turn 去重，`deny` 被诊断忽略；`Interrupt` 取消/中断后记录清理，错误/决定不可阻止中断，3s 总时限。
- **压缩、子代理与模型生命周期事件（Phase 3C）。** `PreCompact`/`PostCompact` 在压缩事务前后运行，`additional_context` 追加为带 `plugin-hooks` 来源的不可信 user message 并计入完成事件 token；`SubagentStart` 在子代理创建前运行，上下文注入子代理初始 context artifact；`SubagentStop` 在子代理结算结果持久化成功后观察，3s 时限，失败忽略；`PreModelRequest` 在模型请求准备阶段观察/提供上下文，不修改或阻断请求；`PostModelRequest` 在 assistant 消息提交后观察，不影响提交。
- **Fail-open 诊断、后台执行与输出 spill（Phase 3D）。** 命令超时/启动失败/非零退出/无效 JSON 与 `mcp_tool` 错误按 Codex fail-open 记录诊断而不阻断，结构化诊断按 `(pluginId,event,message)` 合并计数、≤500 字符并写入 Manager 视图的 `hookDiagnostics`（最多 64 条，淘汰最旧，经串行队列持久化到 manager 状态，失败不阻塞 hook，插件移除时清理）。`commandWindows` 在 win32 选择 Windows 命令/参数（其他平台使用默认 command）；`async: true` command/mcp_tool 在后台跟踪执行且不阻塞事件/不消费结果；前台与后台 hook 都登记在 Manager hook scope，插件禁用/移除/更新/撤销信任或本 Manager 关闭时立即中止所属插件在途与后台进程。stdout 超过 256 KiB 时将完整输出（上限 4 MiB）写入 `PLUGIN_DATA/hook-spill/<uuid>.json` 并在 fail-open 诊断中给出相对路径，超过 4 MiB 直接跳过；spill 目录按最多 8 个文件/16 MiB 保留最新文件并清理更旧文件，prune+write 经当前 hook scope 内串行队列避免并发写超限，写失败不阻塞后续队列任务；`SessionEnd` 禁止 async/`mcp_tool`。

### 身份、来源、缓存与持久化

- **插件身份与市场来源。** 插件身份为 `name@marketplace`（本地目录来源为 `name@local`；本地 marketplace 通过 `marketplace:<绝对目录>#<插件名>` 解析 `.agents/plugins/marketplace.json` / `.claude-plugin/marketplace.json` 的 local 条目）；`manifest.id` 保持包名，记录 `id` 为完整身份。本地 marketplace 的 `git-subdir` / `url` 条目与顶层 Git marketplace 来源（`git:<url>[?ref|sha|sparse=...]#<插件>`、`https/ssh/file` Git URL`#<插件>`、`owner/repo[@ref]#<插件>`）通过固定参数、无 shell、禁用 hooks/LFS smudge/子模块递归的 `git` 调用克隆到 `plugins/cache/git/<urlHash>/<resolvedSha>`（支持 `ref` 或完整 `sha`），以解析后的提交 SHA 寻址，记录与检查结果保存解析到的 `gitSha`，缓存命中与未命中都统一校验 plugin path（拒绝反斜杠、`.`/`..`、库外路径与符号链接）；Git marketplace 名称绑定到 canonical 仓库 URL（跨仓库同名/迁移拒绝），顶层选择器校验 catalog 条目名与 manifest 名一致；Manager 打开时清理临时 `cache/git` 快照（已安装插件位于独立不可变插件缓存，更新时重新解析来源）；npm 条目仍标为未支持。顶层 Git marketplace 支持上述选择器、固定 commit 解析与 `?sparse=<仓库内目录>` 工作树裁剪（`sparse-checkout --no-cone` 同时保留 `.agents`/`.claude-plugin` catalog）。
- **内容校验与内容寻址缓存。** 包内容校验使用 bounded snapshot（检查与物化统一 128 MiB 上限）+ SHA-256 摘要，缓存写入 `plugins/cache/<marketplace>/<name>/<version-or-unversioned>/<digest16>`（内容寻址），以临时目录原子替换；路径段会清理为安全字符并中和纯点号/前导点号版本段，避免版本 `..` 逃出插件目录；旧快照不会被同版本更新覆盖，确认取消或存储失败不影响既有记录；内存中按缓存根+contentDigest 做有界（32 MiB）解析结果缓存，避免每次 projection 重读/哈希全部启用插件包；Manager 在打开完成后以及 install/update/remove 操作结束后于串行队列内清理未被任何记录（含 disabled）引用的孤儿缓存快照，跳过 `cache/git`、`.staging`、symlink 与非目录，不跟随根外路径，并逐级清理空父目录；GC 失败不阻断 Manager 打开，只记录内部日志。
- **存储版本与操作收据。** `plugins/manager.json` 保持存储版本 1 的 envelope；插件状态按精确 `PluginStateSchema` 校验，插件契约只接受 v2，不迁移或归一化 v1 记录与收据；含旧 v1 manifest/构建许可字段/缺失当前必填身份等不兼容状态会在加载时被 schema 拒绝，需清理本地数据或从已验证备份恢复；启动时把未完成收据标记为 `unknown/interrupted` 并清理 `.staging`；所有操作经串行队列执行；操作收据继续用于幂等、恢复与诊断，不作为成功历史展示（见上文问题诊断视图），长期存储压缩不在本 ADR 内。
- **数据目录与卸载保留策略。** `plugins/data/<hash(pluginId)>/` 作为 `PLUGIN_DATA`；卸载默认保留 `PLUGIN_DATA`，`removeData: true` 时显式删除；卸载默认清除插件 MCP 秘密引用与 OAuth 授权，`retainCredentials: true` 时显式保留（保留的 `plugin_` 秘密引用持久化在 `retainedSecrets` 中随投影传递，重新安装时按当前 manifest 声明键自动恢复绑定，`retainedSecretOwners` 记录归属以便更新删除声明后仍可清理）；Renderer 移除区提供两个勾选项，默认均不保留；remove/removeData 走 main 原生确认，缓存/数据删除失败作为操作错误上报而非静默吞掉。
- **活跃会话语义。** 插件启用/更新/移除的 Skills 在后续 model step / 下一轮反映到实时 skill catalog（对齐 Codex、Claude Code、OpenCode），不强制 session-start 技能快照；已进入模型上下文的旧技能正文和历史 catalog 保留且不会追溯改写；禁用/卸载立即从后续 catalog、`read_skill` 和工具目录撤回技能并持久化撤回 pin，同时移除 MCP server 与中止后台 hooks；更新导致 hook 信任失效时旧 hook 立即停止执行；非 Skill 组件（MCP server、hooks）保持立即撤回语义。
- **内置能力 v2 化。** 内置 `general` 已迁移为 `extensions/builtin` 内部模块，直接注册工具/技能/设置/资源，不再经 `PluginHost` 或 v1 manifest 激活路径；Renderer 仅通过内置 IPC（`getBuiltinCatalog`/`readBuiltinSetting`/`writeBuiltinSetting`/`readBuiltinResource`）读取内置目录、设置与资源；共享 `PluginManifestSchema` 固定 `manifestVersion: 2`，不包含 `abiVersion`/`platforms`/`hostEntry`/`clientEntry`/`hotReload`/`tools`/`settings`/`resources` 旧字段；外部 `PluginCatalogSchema` 仅暴露 `{ id, version }`，内置 `general` 目录继续使用独立的 `BuiltinCatalogSchema`；旧 v1 状态与输入不兼容。

## 替代方案与边界

- **继续维护 Twilight ABI v1 与 Codex 双协议**：需要同时保留 main 内插件 JS 信任面与两套 UI/设置模型，复杂度和攻击面更高，不采用。
- **仅支持 Skills，不支持 MCP**：实现更小，但大量真实 Codex 插件以 MCP server 为核心，价值不足，不采用。
- **在首版同时实现 hooks 与 MCP OAuth**：hooks 横跨模型请求、压缩、子代理与审批管线，OAuth 涉及回调和 token 生命周期，两者与 Phase 1 耦合会拖慢安装闭环并扩大信任审核面，延后到独立阶段。
- **通过 pnpm 安装 npm 包并运行构建脚本**：旧模型引入安装期脚本许可和供应链复杂度，Agent Plugins 推荐预打包分发，不采用。
- **继续在设置分类页内改造插件界面**：虽然旧 URL 契约改动最小，但无法得到目录式扫描与独立添加/诊断视图，且设置分类特判造成重复入口、设置导航消失与面包屑误导；现采用顶级 `/plugins` 路由。
- **把插件改成 `/plugins` 后移除侧栏快捷入口，只保留设置分类**：减少一个入口，但把高频的插件管理埋进设置且仍需要在设置壳内做特判，不采用。
- **不保留旧地址重定向**：实现更少，但会破坏历史链接和可能的书签；使用一次 `replace` 重定向成本很低，不采用此方案。（旧地址停留在设置页。）
- **照搬远程市场与组织分区**：Twilight 没有插件市场目录数据，会引入假功能与新的后端契约，不采用；为插件页引入独立视觉主题会与现有设置页、顶栏和明暗主题割裂，不采用。
- **三处继续展示成功操作历史，或全部删除 operation receipts 与恢复记录**：前者误把内部幂等/恢复收据当作用户功能、重复且制造噪声；后者会破坏同一 `operationId` 幂等与中断恢复，均不采用。
- **把全部收据包装成“企业审计日志”**：当前 Profile 状态是可变本机数据，缺少防篡改、保留期、导出与权限模型，不符合合规审计要求，不采用。

## 后果

- 正向：
  - 外部插件不再在 main/Renderer 内执行 JS；安装/启用/卸载直接投影为技能与 MCP 能力；v1 契约与存储记录不再保留兼容路径。
  - 插件工作区成为独立、可懒加载的顶级页面，侧栏与设置职责清晰，设置页始终保留设置分类导航，Breadcrumb 符合真实层级；目录聚焦当前状态与行动，排障细节保留在默认折叠的诊断区；后端幂等、恢复与重试能力不受影响。
- 成本与风险：
  - 旧版外部插件失去运行能力，只能卸载；首版不支持 SSE、npm 来源与项目级 Codex 配置；Hooks Phase 3A/3B/3C/3D 已支持权限、轮次/中断、压缩/子代理/模型生命周期事件、Windows 命令、async 后台与输出 spill；自动 discovery/CIMD 元数据文档校验已支持（外部客户端元数据托管由插件作者提供）；顶层 Git marketplace 已支持上述选择器、固定 commit 解析与 `?sparse=<仓库内目录>` 工作树裁剪；OAuth 已按上述范围支持（CIMD 需要插件提供可公开访问的 clientId 元数据 URL；Twilight 不托管私有客户端元数据文档）；Hooks Phase 3A 需插件详情页显式审核信任后才执行。
  - `TrustedSkills` 仍是内置技能的静态摘要通道，插件技能注册 `SKILL.md` 及最多 64 个 `references/`、`scripts/`、`assets/` UTF-8 文本文件（单文件 64 KiB 字节、合计 256 KiB 字节，按 UTF-8 字节计数并拒绝 `.`/`..` 段）；插件技能读取结果附带只读安装包根 `Plugin root` 路径，并已作为只读 workspace 文件与 Shell cwd 目标接入授权；模型文件工具只能读取插件根（symlink/硬链逃逸拒绝）并在写路径得到 `FS_READ_ONLY`，写入仍限于工作区与用户显式授权路径，插件自身进程/hook 继续按既有规则使用 `PLUGIN_DATA`。
  - 成功操作不再有主界面可回看记录，用户只能查看当前状态；若支持人员需要完整成功流水，必须展开诊断收据或后续完善脱敏导出；Renderer 插件管理模块拆分且测试、文档与侧栏激活态随路由迁移同步；旧地址不再重定向，停留在设置页。
- 不变量：
  - 所有安装/更新/启用仍由 main 原生确认并绑定 inspection/record；MCP 工具继续经过既有审批；secret 不进入插件包、诊断或模型上下文；存储写入失败继续冻结并阻止进一步变更。
  - 信任边界、来源检查/安装/更新/启停/移除与设置写入仍走现有 IPC 与授权路径；插件激活错误、失败/未知收据可重试且可达，取消操作与 orphan 操作记录保持可达；目录、菜单计数、问题诊断页共用同一 issue 集合；内置浏览器与 Skills 设置行为与 `scopeId/generation` 隔离、插件详情设置槽位、原生确认不变量不变。

## 验证

- `apps/desktop/test/agent-plugin.test.ts`：portable/legacy fallback、固定组件、hooks/SSE 兼容报告、OAuth 解析与投影、符号链接与内容漂移拒绝、技能注册/撤回、活跃会话 live catalog 与已展开正文保留、MCP 投影预校验/兼容性降级与聚合上限、缓存路径段清理与孤儿缓存 GC、保留凭据摘要/清理、v1 状态与旧包记录被精确 schema 拒绝。
- `apps/desktop/test/mcp-oauth.test.ts`：授权码+PKCE loopback、DCR、自动 discovery、CIMD 元数据校验、超限流式/content-length 拒绝、确认文案端点 origin、预览解析结果绑定复用、resolvedOAuth 非法端点/CIMD redirect 拒绝、token 持久化/刷新钉扎/并发刷新 single-flight/失败重试/清除。
- `apps/desktop/test/plugin-hooks.test.ts`：hooks 信任门禁与更新失效、command deny、updatedInput schema 校验与重新授权、Stop block 继续与 UserPromptSubmit deny/多模态 prompt、command 路径/进程树、mcp_tool 已连接调用/模板展开、fail-open 诊断与持久化/64 条上限、Manager 作用域隔离、Phase 3B PermissionRequest/Stop/Interrupt、Phase 3C 生命周期事件、Phase 3D commandWindows/async/spill 与 parser 拒绝。
- `apps/desktop/test/plugin-skill-root.test.ts`：插件缓存根只读文件/搜索/图片访问、写入拒绝、symlink/硬链逃逸拒绝、Shell cwd 只读策略与禁用撤回。
- `apps/desktop/test/subagent-settlement-hooks.test.ts`：SubagentStop 在结算持久化成功后执行且重试不重复投递/hook；既有桌面与 Renderer 插件、MCP、技能测试。
- `apps/renderer/test/plugin-manager-model.test.ts` 与 `apps/renderer/test/browser/{plugin-workspace,plugin-runtime-regressions,workspace-sidebar,settings-panels}.test.tsx`：未解决错误的跨动作消解与跨目标隔离、进行中/未确认生命周期操作不消解旧失败、目录筛选/排序/搜索/展开、添加菜单与检查安装、安装等待期间离开不强制跳转、详情来源隔离与更新/移除、插件操作失败 toast 与读取/回执 inline 边界、scope 变化重置、内置能力宿主、错误与日志重试清理、`SettingsPage` 面包屑同步以及自动化 WCAG A/AA 检查。
- `apps/renderer/test/browser/plugin-workspace.test.tsx`：实际 `appRoutes` 的 `/plugins` 路由注册与懒加载页面、页面工具栏/各子视图 Breadcrumb、旧 `/settings?tab=plugins` 停留在设置页不重定向（显示设置布局与“本机设置” Breadcrumb）与 scopeId/generation 变化重置；目录仅显示已安装/内置/需要处理、无“最近操作”与“记录”筛选、详情不含操作历史、问题诊断页默认折叠全部收据并支持重试/清空、卸载失败收据在问题诊断可达且不泄漏到插件详情；`workspace-sidebar.test.tsx` 覆盖侧栏链接与匹配路径变体激活态；`settings-pages.test.tsx` 断言设置分类不再包含插件。
- 文档同步：`docs/modules/workbench.md`、`docs/modules/automation-extensions.md`。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:comments`、`pnpm check:unused`、`pnpm check:maintainability`、`pnpm check:duplication`。
