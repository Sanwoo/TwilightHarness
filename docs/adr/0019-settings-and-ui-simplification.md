# ADR-0019: 设置界面简化、执行设置与模型/MCP 交互

- 状态：已接受
- 日期：2026-12-29
- 合并来源：ADR-0019、ADR-0022、ADR-0023、ADR-0041、ADR-0042、ADR-0043、ADR-0047
- 影响范围：`packages/shared` 的设置/模型/PTC/重试/MCP/本地偏好 DTO 与测试，`apps/desktop` 的存储、模型、PTC/插件设置、重试、执行设置、MCP 设置与手动 OAuth、Profile 资源与主进程策略，`apps/renderer` 的设置页、模型/MCP Dialog、插件设置表单与工作台对话布局，相关文档与测试

## 背景

主设置界面与二级页曾同时暴露过多执行引擎内部参数、低频技术信息和重复入口：并发与子代理上限、PTC 资源限额、压缩策略覆盖、模型请求重试、目录刷新间隔、工具并行上限等让普通用户误以为自己需要调优，也形成错误承诺（持续重试可能绕过鉴权/4xx 失败并持续计费，手调 PTC/工具上限与部署安全边界耦合，旧配置字段长期留在新协议中）。设置页应优先展示权限、审批、提问等待等安全与体验主路径，同时保留高级覆盖能力与旧 Profile 的可读性。

执行与运行二级页、其余本机设置详情页还存在平行的 CSS 骨架、双列表单、原始枚举值、重复状态与诊断区块、分散的进程沙箱与运行环境入口、备注式操作历史和低频技术字段占据主路径等问题。模型与 MCP 设置原为整页“列表 → 选择/传输方式 → 详情”导航，默认模型行与输入框选模型脱节；MCP 普通表单还暴露 secretRef/JSON 与六件套引用控件，缺少 Bearer Token 与手动 OAuth 主路径。此外，“通用偏好”的“紧凑布局”开关实际只通过两条 `[data-density='compact']` CSS 规则缩小对话流间距，说明不准确且增加持久化字段、IPC 字段、状态订阅与可切换样式分支。

## 决策

### 执行设置与权限审批

- **权限与审批双维度并列主界面。** “权限与审批”区块直接展示沙箱权限（`permissionPreset`：只读 / 工作区可写 / 完全访问，保留“高风险”标记）与审批策略（`approvalPolicy`：需要时询问 `ask` / 不询问，直接拒绝 `never`）并独立编辑；切换沙箱权限不再重置审批策略，不再显示重复的“当前生效”组合摘要，仅在选中完全访问或不询问时以短提示说明“保存时需系统原生确认”。已保存设置缺少 `approvalPolicy` 时仍按当前 `permissionPreset` 的默认审批策略回退读取；保存继续走 main 原生确认与漂移校验，提升为 `danger-full-access` 或有效策略变为 `never` 仍必须确认，Renderer 不能绕过。早期方案曾把审批策略与子代理边界收进折叠“高级选项”、允许权限预设自动覆盖审批并保留“恢复默认值”，现已由本 ADR 的当前规则取代。
- **移除误导性全局设置。** `userQuestions` 与 `allowParallelInProgress` 从 `ExecutionSettingsSchema`、Renderer 草稿/保存与高级选项中移除；`normalizeExecutionSettings` 删除旧持久化与旧备份中的这两个字段，精确 IPC DTO 继续拒绝它们。运行期 `ask_user_question` 固定使用 `{ mode: 'legacy' }`（持续等待），待办固定允许多项 `in_progress`，不再保留“界面不可见但仍生效”的配置。`userQuestions` 服务本体及 `QuestionTimeoutSchema`/`questionParameters` 仍保留显式 timed 配置能力，避免破坏服务既有能力与测试；`todo_write` 的描述与并发校验固定为允许多项进行。
- **子代理参数不再暴露，内部固定对齐 OpenCode 默认。** 参考 OpenCode 当前行为（`experimental.subagent_depth` 默认 `2`，没有官方并发上限配置），最大活跃子代理固定为现有内部安全上限 `64`、最大嵌套深度固定为 `2`。设置页移除“子代理”区块、范围说明与步进控件，执行与运行摘要不再展示并行子代理数量；`normalizeExecutionSettings` 忽略旧 Profile/旧 IPC 中的 `maxActiveSubagents`、`maxDepth` 并回填固定默认，首次确认写入后持久化固定值，`ExecutionSettingsSchema` 仍保留这两个必填内部字段供运行期与兼容校验，但用户无法再编辑。早期方案中的并发/嵌套高级输入与旧正整数上限均被固定默认覆盖。
- **旧执行设置字段迁移与保存语义。** `maxParallelToolCalls` 从 `ExecutionSettingsSchema` 移除，`normalizeExecutionSettings` 在读取旧 Profile 和保存入口删除该字段、补齐缺失的必填默认值，精确 IPC DTO 继续拒绝未知字段。上述迁移后“高级选项”不再有内容，直接删除折叠壳；页面不提供“恢复默认”按钮或重置逻辑，底部右对齐操作区仅保留“保存”；整页显式保存、草稿保留、revision 冲突载入最新/采用最新版本及“已保存；用于后续启动，不中断正在执行的代理”语义保持不变；保存校验与 main 原生确认/漂移重检语义不变，旧 Profile 设置经归一化迁移。
- **范围边界。** 本轮只收敛现有 `permissionPreset` × `approvalPolicy` 与子代理边界。项目级权限覆盖、工具/命令级 `allow`/`ask`/`deny` 规则与“记住选择”等细粒度策略引擎不在本轮范围，需作为后续独立策略引擎与 ADR 设计项，不复用或扩展本轮全局两个维度来暗示已支持。

### PTC 调用、工具并发与模型重试

- **PTC 用户面与部署面分离。** `PtcUserSettings` 只包含 `executionMode` 与 `scriptPersistence`；六个执行/输出/消息/堆限额由 `ptcDeploymentLimits` 固定为部署常量。`PtcSettingsInputSchema` 联合用户对象与完整旧对象，旧完整对象仍可由 Profile 和插件槽读取，但 `resolvePtcSettings` 始终以部署限额覆盖旧限额；内置插件写入落盘规范化为用户对象，权限确认比较解析后的完整运行配置；PTC 部署限额不可被 Renderer 覆盖。
- **Node 程序调用精简为单一选择行。** 保留三种模式和 Script JSON 状态字段，移除长副标题、每个模式的长说明与底部“当前模式/部署限额”摘要；调用模式改为 shadcn `SelectControl` 的紧凑“调用模式”设置行（选项短标签：单次函数 / 会话 REPL / 脚本语句），只在脚本语句模式显示“保留 Script JSON 状态”开关且不再配描述小字；保存按钮常驻右对齐并在未修改或无有效草稿时为 disabled，修改后启用，仅在读取失败时在保存按钮左侧显示“重新读取设置”（保存失败直接重试保存，冲突由 `DraftConflict` 恢复），保存、原生确认与 revision 冲突语义不变。
- **工具并发内置。** 工具批次上限由共享 `automaticToolBatchLimit = 10`（对齐 DSH agent-loop 默认值）决定，移除主界面的工具并发设置与内置插件 `parallel` 设置槽；是否并行由工具元数据 `isConcurrencySafe` 判定。MCP 仅在显式只读或非破坏性幂等且非开放世界注解下保守选入并行批次。
- **模型重试有界化。** 移除 `retryPolicy: always` 配置与无限重试；`pi-request-retry.ts` 使用共享 `boundedModelRetry`（500ms 起步、10s 上限、最多 5 次、10% 抖动）和 `retryableModelFailureCodes`（空响应、限流、服务端、超时、传输），鉴权/4xx/上下文溢出不重试。历史 `RetryPolicySchema` 和 `ModelRetrySchema` 保留以解析旧事件/任务记录，新 Provider 保存不再写入 `retryPolicy`。
- **模型目录自动同步。** 模型 Provider 不再暴露远端目录开关与刷新间隔；默认缓存周期由共享 `defaultModelCatalogMaxAgeMs` 单一提供，只保留手动刷新。旧 Provider 记录中的 `listing`、`retryPolicy`、`modelsMaxAgeMs` 在打开 Profile 时经 `normalizeModelRegistryState` 原始输入归一化后按精确 `StateSchema` 校验，首次确认写回后从磁盘移除；`DurableStore` 磁盘漂移校验比较归一化后的已确认状态，使旧字段可在首次写入时安全清理。

### 运行环境、本机触发接口与首页摘要

- **运行环境页退出设置界面。** 早期曾将只读“运行状态/运行环境/进程沙箱”合并为常驻运行环境页，随后该常驻入口已移除（见 [ADR-0007](0007-renderer-runtime-resources-and-notifications.md)）。现行设置页不提供运行环境入口：内置运行环境仅在全局持久 toast 中按需提示失败并提供修复/取消，应用 Runtime 与进程沙箱不并入该修复入口；设置页不展示本地探针入口、完成次数或探针错误反馈。Runtime probe IPC（`channels.probe` → `state.runtime!.probe()`）、`RuntimeStatus.completedProbes`/`probeRunning` 与 `shell-state.json` 检查点存储保留为内部自动化测试与排障能力，不向普通用户暴露。进程沙箱保持只读，Renderer 不能注入路径或命令。
- **本机触发接口（原自动化 API）精简。** 早期调整将只读状态收敛为运行状态/能力范围/令牌状态，表单分“服务/权限范围”并保留一次性新令牌置顶、复制、不写入 storage/URL、scope 切换清除与确认/取消/漂移/错误语义；后续修订移除 `manageSchedules` 与能力/权限范围（见 [ADR-0036](0036-local-trigger-interface.md)），页面更名“本机触发接口”，只保留运行状态/令牌状态与启用/端口/保存/轮换和一句 loopback/Bearer/Profile/后台启动前提。只读状态与表单精简不改 shared DTO、IPC、权限或确认契约，旧 Profile 残留字段读取时剥离、下次写入清理；一次性令牌、保存/轮换按钮与前提说明仍由浏览器测试覆盖。
- **首页摘要化。** 执行与运行首页只列出执行设置、Node 程序调用与本机触发接口，副文案展示当前执行配置或准确的一句话能力摘要（Node 程序调用标明受管 Node 环境与 TypeScript 工具调用），不再罗列抽象能力描述或常驻运行环境入口。其余设置二级页采用同一套详情骨架与冗余收敛规则。

### 本机设置详情页骨架与通用交互

- **详情骨架统一。** 所有设置详情页使用通用工作区顶栏 `settings-breadcrumb`（`SettingsBreadcrumb` 层级路径由外层 `SettingsPage` 统一渲染）、`settings-view-head`、`settings-page-title/subtitle`、`settings-section`、`settings-section-head/title`、`settings-list`、`settings-service-row`、`settings-item-row`、`settings-details` 与 `settings-form-actions`；删除模型页平行的重复 CSS 类，模型仅保留模型条目、压缩覆盖与选模型器专用样式。
- **反馈与凭据开关统一。** 冲突与读取错误放在受影响的表单之前，字段校验与读取失败保留页面内提示，保存等操作结果经 Sonner toast 反馈；网页检索与 MCP 的“仅本次会话使用”统一为 `SettingsSwitchRow` 行样式。模型凭据会话开关随后移除，模型 API Key 改为明文保存在 Profile `models.json`；网页检索凭据会话开关、`persistence` 视图字段与引用输入随后移除，Web 搜索 API Key 同样以明文保存在 Profile `web-search.json`（存储边界见 [ADR-0017](0017-capabilities-credentials-and-permissions.md)）。
- **模态 Dialog 与草稿生命周期。** 模型与 MCP 的编辑 Dialog 使用模态 Dialog：打开时背景不可交互，用户通过取消、Escape、关闭按钮或遮罩关闭退出并清理会话草稿，不再承诺在 Dialog 打开时切换设置分类后恢复未提交草稿；session draft 仅用于同一 scope 的重挂载保留。保存/删除/OAuth pending 时隐藏右上角关闭按钮，`onOpenChange` 忽略关闭请求，表单 fieldset 与操作按钮禁用；删除确认在 mutation 完成前保持打开并禁用确认/取消按钮，失败后可重试；校验失败经 `onInvalidCapture` 将焦点移到首个无效字段并在需要时展开折叠祖先；MCP 使用 `useDialogReturnFocus` 恢复真实打开者焦点。
- **其他设置页冗余只读收敛。** 移除本机触发接口（原自动化 API）只读使用说明/示例与接口设置静态说明、模型目录/参数静态说明、执行权限静态说明、本机存储与项目权限静态说明、本机触发接口/MCP 等重复只读文案；保留字段提示、状态/错误反馈、确认警告与可操作控件。

### 模型服务、模型选择与会话

- **模型页只负责服务连接/编辑/删除/目录状态。** 列表页将常用服务（OpenAI、Anthropic、DeepSeek、OpenRouter、自定义兼容接口）与已保存的额外自定义服务分为两个独立的 `settings-section` 分区，后者通过通用分区上边距、顶部留白与分隔线明确区分，不再紧贴常用服务列表；页面标题与服务行名称左侧对齐，保存的常用服务与已保存额外自定义服务行使用 `providerStatusSummary` 展示连接/目录状态，未保存的常用服务行展示静态描述，已保存服务行最右侧提供红色垃圾桶图标按钮执行移除。点击服务行打开同一个模态连接/编辑 Dialog（标题按状态显示为“连接 …”或“编辑 …”），整页 choose/detail 导航与整页详情 Breadcrumb 移除，外层 Breadcrumb 保持“本机设置 > 模型”分类根层级，因此不再注册模型详情 Breadcrumb；原“模型目录”（同步状态/刷新）与“模型参数”（手动条目/压缩覆盖）两个详情主小节均已移除。模型页不再展示“默认模型”行、`ModelPicker` 或相关样式。
- **官方服务 Dialog 仅保留凭据与已保存状态。** `matchingPresetKey` 匹配到官方预设（OpenAI、Anthropic、DeepSeek、OpenRouter）时，Dialog 不显示“高级选项”折叠区、手动模型入口，也不允许编辑 Base URL、API 协议、Provider ID 或接口名称；主路径只有 API Key（编辑留空保留已存 Key）、连接/取消与已保存服务的紧凑目录状态及刷新（`ProviderCatalogStatus`），不再显示 API Key 字段的明文存储说明，也不在 Dialog 表单底部显示移除服务文字。主操作按钮统一为右对齐的“取消 / 连接”。保存提交仍携带草稿中原有 `name`/`baseURL`/`api`/`models` 等字段，已保存官方服务遗留的手动模型等隐藏数据不会丢失。
- **自定义服务 Dialog 直接展示扩展字段并自动获取模型列表。** 未匹配预设的自定义兼容接口与已保存额外自定义服务 Dialog 直接展示接口名称、Base URL、API Key、API 协议（默认 OpenAI 兼容）与模型列表；不再使用“高级选项”折叠壳，也不重复展示 Base URL 或显示 Provider ID 编辑框。接口名称默认从 Base URL 主机名派生（无法解析时为“自定义兼容接口”），手动编辑后不覆盖，保存时归一为非空且 schema 合法的名称。Base URL 有效且已有 trim 后非空 API Key，或编辑已保存服务且 Base URL/API 协议未变化时复用已存 Key 后，Dialog 防抖自动调用 `models:discoverModels` 获取 `/models` 返回的模型 ID，以完整标签列表展示（不再截断示例预览，也不提供筛选输入框），获取前与请求中仅展示标签骨架并隐藏“即将/正在获取”文字并提供“获取模型列表/重新获取/重试”；只有 Base URL 与 Key（输入或可复用已存 Key）都就绪时才自动或手动请求，未就绪时禁用获取按钮且不展示“填写 API Key 后自动获取模型列表，也可点击‘获取模型列表’”提示；编辑时修改 Base URL 或 API 协议且未输入新 Key 不发送无凭据探测，并提示需输入 API Key；请求、保存与“是否有 Key”判断统一使用 trim 后 Key，纯空白视为未填写。手动模型通过“手动添加模型”将主 Dialog 切换为编辑视图并保存到“手动模型与覆盖”列表：编辑视图直接展示模型 ID、显示名称、支持图片/推理与上下文窗口/最大输出（默认 128000/8192），默认压缩为“使用默认策略（推荐）”且不显示数值字段，自定义模式直接分组展示触发与保留（触发阈值 %、互斥的保留比例/固定 tokens、摘要输出上限）、摘要模型（列出已配置与当前草稿发现的模型，“沿用当前模型”清除 `summaryTarget`，不可用的已保存目标保留）及预算与重试（headroom/压缩次数/溢出恢复上限），不再提供“更多选项/高级选项”折叠；编辑视图使用本地草稿（返回/取消不修改 provider 草稿、保存仅提交当前模型、移除模型位于其底部危险区），Escape/关闭/遮罩先返回主视图并保留主表单，焦点返回触发的模型行或添加按钮，已保存手动模型行展示名称与简短能力摘要。接口无可用模型（发现失败/空列表且无手动模型）时禁用保存，仅保留精简失败原因或“接口未返回可用模型，请手动添加。”提示（获取中只展示骨架，不显示“正在获取”文案，也不重复显示保存阻塞提示），避免静默保存空服务。Provider ID 由预设与 `uniqueProviderId` 自动生成并在编辑时保持不变，保证新增第二个自定义服务仍得到唯一 ID；`imagePolicy` 等自动/高级能力不占主路径。保存成功后关闭 Dialog 返回列表（官方服务允许未填写 Key 先保存；自定义服务需已发现或手动配置可用模型，成功提示按保存结果 `hasKey` 区分“模型服务已连接/已保存”与“模型服务已保存，仍需填写 API Key”），编辑时 Key 留空不提交 `key` 以保留已存凭据；主进程对 `saveModelProvider`/`discoverModels` 的 `key` 同样 trim，空白视为未提供；保存含 Key 的服务后 Renderer 立即请求刷新该服务模型目录并合并目录变更；新会话在仅有已保存服务但目录仍为 idle 时也会自动读取目录，避免配置完成后仍停留在“模型尚不可用”。删除服务通过已保存服务行最右侧的红色垃圾桶图标按钮经确认后执行，不放入 Dialog 表单底部危险区，成功删除关闭确认框并刷新列表。
- **模型 IPC 失败与取消反馈不串用。** 主进程 `models:*` IPC 错误边界使用通用失败文案“模型操作未完成，请刷新设置后重试。”，仅透传显式公开的模型错误（模型发现/校验的脱敏精简原因、模型不可用与“操作已取消。”，以及白名单内模型状态与回滚提示）；压缩、上游与内部 `LocalOperationError` 文案统一收敛为通用 fallback，不泄露上游响应或内部状态，不把模型保存/删除/默认选择等其他动作失败误报为获取模型列表失败；取消模型保存/删除等原生确认属于正常取消，不产生错误 toast，模型发现失败只在模型列表区域内联展示一次。
- **模型选择移到会话输入框。** 删除设置页默认模型行与相关 CSS；新会话只要存在“有 Key 且目录中有可用模型”的服务就渲染 composer 与 `ModelPicker`（即使 `models.selection` 为空），不再展示 `ModelOnboardingCard`；在输入框未选模型时创建任务会给出 `unavailableModelReason` 的明确提示并阻止创建，选择后走 `setDefaultModel` 正常创建；缺少 API Key、目录未就绪、目录失败或所选模型失效仍保留准确说明，`ModelPicker` 仅列出来自有 Key 且 `catalog.status === 'ready'` 服务的模型，当前选择不在其中时继续显示不可用模型的重选提示；只有 `hasKey` 且 `catalog.status === 'ready'` 的 provider 模型才计入 `hasAvailableModel`/`hasUsableModel` 与日程/触发器可选模型，目录 loading/idle/disabled/error 即使保留旧模型也不判可用。任务内切换仍走 `selectTaskModel`，不改变全局默认选择。桌面端 `setDefaultModel` IPC 与存储格式不变；自动化日程/触发器只把 `models.selection` 作为新建会话目标的可选预填，未选或选不到时由用户显式选择模型，无可用模型时显示提示并保持保存按钮禁用，不依赖设置页默认模型行。

### 网页检索、本地资源、语音、插件与系统权限详情

- **网页检索页内收敛。** 页面直接展示整行布局（左侧“搜索服务”标签、右侧小型分组 Select），默认选中当前配置，切换服务会重置未提交草稿并在下方动态展开字段：免费搜索无字段且不显示“默认搜索，无需 API Key”说明；官方模型搜索为“搜索模型”与 API Key（Base URL 固定官方端点，不展示）；自定义 HTTP 为 URL、认证方式与 API Key，无认证时隐藏 Key；第三方为 API Key；不再显示“仅本次会话使用”开关、API Key 引用字段或凭据存储说明，也不提供“高级选项”折叠面板（搜索辅助模型、最大输出 Token 与 Anthropic 单次最多搜索次数使用默认配置，界面不暴露）。页面保留异常 reason 提示与冲突/读取错误，保存与撤销凭据结果经 Sonner toast 提示，移除旧的免费默认/已配置自备状态行。底部右对齐操作区包含“撤销搜索凭据…”与默认 disabled 的“保存”按钮（撤销按钮紧邻保存左侧、仅当前已保存配置含 Key 时显示，不再作为独立危险区），保存仅在服务选择或表单值相对已保存配置发生变化时启用；保存或撤销凭据成功与失败均经 Sonner toast 反馈；保存 pending 时禁用选择器、字段与操作按钮。不再使用模态 Dialog、服务目录列表、取消按钮、副标题或旧模式摘要长句；凭据明文存储与迁移语义见 [ADR-0017](0017-capabilities-credentials-and-permissions.md)。
- **本地项目详情。** 完整文件清单折叠为“项目文件（N）”；项目草稿保留原有存储与 IPC，仅收进“项目草稿”折叠区，不再占详情主路径；缩短权限说明。该详情现由侧边栏项目设置 Dialog 承载，而非本地资源设置页；项目草稿的保存与冲突语义不变。
- **本地语音。** 配置保存合并入准备/校验主操作，移除独立“保存语音设置”；移除与标题副文案重复的状态和静态下载大小行；刷新动作移到“模型文件”标题右侧；识别来源/语言/离线目录改为通用设置行；无交互的只读技术详情不再展示。语音准备会先保存当前配置。
- **插件详情。** 删除重复状态行，生命周期动作收敛到紧凑的“插件管理”小节；仅在渲染器确实注册了设置 slot 时渲染 `PluginSettings`，避免出现空“设置”标题，同时保留激活错误可见；资源区折叠为“插件资源（N）”，资源与日志继续使用 `SettingsDetails` 与 `ResourcePreview`；内置能力详情直接承载 `general` 的浏览器与 Skills 设置组件。外部插件契约、工作区路由与诊断视图见 [ADR-0030](0030-plugins-and-extensions.md)。
- **系统权限详情。** 原“应用权限”页已更名并收敛为仅 macOS 系统权限，原“授权范围”小节与逐应用授权 UI、权限排查等冗余只读区域均已移除，见 [ADR-0017](0017-capabilities-credentials-and-permissions.md)。

### MCP 服务列表、秘密映射与手动 OAuth

- **列表页直接管理。** “MCP 服务”页保留 `SettingsPageHeader` 与“添加服务”；每个已保存服务行展示名称、连接状态（连接中/已连接/连接失败/已停用）、工具数、重试次数与错误摘要，右侧 Switch 直接经既有 `saveMcpSettings` 启用/停用（保存后由 polling 刷新状态，不进入详情）。点击行主体打开模态编辑 Dialog；空状态只保留一句“尚未配置 MCP 服务。”。
- **添加与编辑统一为模态 Dialog。** 移除整页 choose/detail 与详情 Breadcrumb；新建时 Dialog 内直接切换 stdio / Streamable HTTP，编辑时固定传输方式并保留原服务字段；因此不再在详情保留传输方式切换（切换会清空连接字段且与创建步骤重复）。名称从命令/参数或 URL 自动生成可编辑建议，保留唯一校验；新建默认 `enabled: true`，启用开关位于主表单而非折叠区。本地 stdio 使用启动命令、按行启动参数、可选工作目录与环境变量键值对行；远程使用 URL、认证方式与主路径状态/授权/测试反馈。取消/Escape/遮罩/关闭清理未提交草稿，保留 `DraftConflict` 重载/采用最新版本、读取失败与校验错误内联、保存/OAuth/删除结果经 Sonner toast 反馈与 `onInvalidCapture` 聚焦；保存/删除/OAuth pending 时禁用字段、隐藏关闭按钮并忽略关闭请求。
- **秘密值由行内值自动映射内部 secretRef。** 移除普通表单的“秘密引用名称/秘密值/已保存引用/撤销所选秘密/仅本次会话使用”与原始 JSON 编辑。Env/Headers 为可增删键值对行，每行可选普通值/秘密值（凭据类键名自动切换为秘密值并禁止明文提交）；秘密行留空保留已保存引用，输入新值复用旧引用并随保存 `secrets` map 提交，新秘密值生成限定前缀（`mcp_env_`/`mcp_header_`/`mcp_token_`）且不暴露给用户。移除/替换掉不再被任何手动或插件 server 引用的旧引用时提交 `secrets[ref]=null` 执行撤销；旧 `secretRef` 与 headers/env 继续可编辑并原样保留。远程 Bearer Token 使用密码输入框，内部映射为 `Authorization` 请求头秘密引用，保存 `Bearer <token>`；编辑留空保留，替换复用原引用，显式“清除 Token”保存后移除请求头并清除独占引用。认证方式保留无认证与自定义 Headers；认证方式切换保留自定义 Headers 并移除 Authorization，清除已保存 Bearer Token 后切到 Headers 不会重建旧 Authorization，Headers 中未保存的新 Authorization 秘密行切到 Bearer 时迁移为 Token；共享资源读取以 URI 纳入结果身份并在 URI 切换时取消/清理在途结果，用户取消不写错误。Renderer 始终提交 `persistence: 'protected'`，主进程在 `protectedStorage` 不可用时自动回退当前 Profile 内存，保留旧 `memory` 语义兼容，秘密不回传 Renderer。
- **手动远程 MCP OAuth 配置与连接。** 手动 `streamable-http` server 可在 shared `ManualMcpOAuthConfigSchema`（与插件 OAuth 字段一致但 `additionalProperties: false`）中保存 `oauth` 配置，仍禁止 `authScope` 及任何插件内部字段；旧手动状态带 `authScope` 时按既有迁移规则剥离该字段与旧 `oauth`。连接层复用 `createMcpOAuthProvider`（手动 service 以 `serverName` 作为 OAuth 存储键，插件继续用 `pluginId\0serverName`），授权/清除复用 `resolveMcpOAuthConfig`、`runOAuthAuthorization`、`clearOAuthAuthorization` 与 MCP settings store 的 `readOAuth`/`writeOAuth`。
- **手动 OAuth 绑定身份、失效与旧引用清理。** 手动 OAuth 令牌、client 与 endpoints 仅对 `serverName + URL + exact OAuth 配置摘要` 的绑定身份有效（存于 OAuth wrapper）；保存边界比较 previous/next 手动 server，删除、URL/OAuth 配置变化、切离 OAuth 或传输方式变化以及旧引用不再被引用时自动清除 `oauth_tok_`/`oauth_client_` 及对应 secretRefs，连接 provider 与状态查询按当前身份绑定校验，旧 token 不会发送到新端点或误报已授权；仅改非端点/非 OAuth 字段保持绑定身份与 token；仅改名称且 URL/OAuth 配置相同的 server 迁移 OAuth 元数据到新 serverName 绑定并删除旧 refs，名称与其他身份字段同时变化或删除后同名重建时清除旧 refs。手动 MCP 保存同时自动清理不再被任何手动或插件 server 引用的旧 secretRefs，尊重显式 secrets 输入/新增、共享引用与 `plugin_`/`oauth_*` 自有引用；主进程 guarded 保存按同一规则预先计算隐式清理 refs，将其纳入 `changedSecrets`、`requiresMcpSettingsConfirmation`/`mcpSettingsConfirmation` 与绑定/漂移校验（显式 secrets/null 去重，不绕过“清除任何 secret 需原生确认”）；仅改名迁移时若旧 OAuth 密文无法读取/解密则拒绝本次保存并保留旧 refs，不静默删除数据；手动保存/预览/解析/自动清理及 guarded 保存统一拒绝 `plugin_`/`oauth_tok_`/`oauth_client_` 保留前缀引用与 secrets 写入（预览在读取任何凭据前对保留前缀抛受控 `LocalOperationError`；guarded 保存把隐式清理的保留前缀 refs 纳入 `changedSecrets`/确认与漂移校验，但仅对可预览的手动 refs 调用秘密预览），插件分区仅清理未被 next/retained 引用的 `plugin_` refs。
- **版本、epoch、CAS 与串行队列。** 手动配置版本 `configRevision` 与 OAuth/插件元数据写入的内部 `revision` 分离，对外 `McpSettings.revision` 仅随手动保存递增，避免 OAuth 授权/清除触发草稿冲突。OAuth 写入引入按 serverName 的 epoch 与源 access/refresh token CAS 并串行化，授权/刷新/清除任一成功写入递增 epoch，清除或插件卸载后旧刷新/授权不能复活令牌；refresh single-flight key 包含 serverName、binding 与 OAuth 配置身份。OAuth 授权与清除、保存/删除、重连与状态查询共用统一串行队列：授权等待浏览器回调（最长 300 秒）期间无关 server 的保存/重连/状态查询排队等待，同名 server 的保存/删除/清除会先中止在途授权；令牌写入在 store 内再次校验绑定身份与 signal，clear 与在途 authorize 互斥并中止旧授权；仅保留明确安全的 `LocalOperationError`/`ToolExecutionError`/`OperationCancelled`，其余后端 keychain/storage/openExternal 错误统一脱敏为通用文案。
- **OAuth IPC 与原生确认。** 新增 shared IPC `getMcpOAuthStatus`、`authorizeMcpOAuth`、`clearMcpOAuth`（均为 exact scope + serverName）；main 仅按已保存手动 server 配置执行，先展示解析后的端点 origin 与客户端模式并通过新原生确认种类 `mcp-oauth`（`mcpOAuthConfirmation`），清除也复用解析后的发现端点；确认后重验 scope、Profile 资源、配置绑定身份与 AbortSignal，再打开浏览器、写回令牌并重连，取消/漂移/关闭窗口/窗口销毁/导航中止；DCR client/clientSecret 仅保留在本次授权内存中，成功换码后一次性持久化 tokens+endpoints+client，失败或取消保留旧授权；回调错误仅映射白名单标准 OAuth 错误码，未知错误文本隐藏为通用授权失败。
- **OAuth Renderer 交互。** Renderer 在 OAuth 认证方式显示“已授权/未授权”、登录授权、清除授权，OAuth 配置（客户端注册方式、客户端 ID/元数据 URL、端点发现与可选端点/资源/范围）折叠收纳；配置未保存或已改动时禁用登录授权并提示先保存，授权/清除成功后保留 Dialog 更新状态，连接失败可在 Dialog 内“重连”。插件 OAuth 及其 `authorizePluginMcp`/`clearPluginMcpAuth` 契约不变。
- **状态、诊断与资源。** 列表行与 Dialog 均展示连接状态、工具数与失败摘要；编辑已保存 server 的 Dialog 顶部展示连接诊断与“重连”，已发现工具折叠为“已发现工具（N）”默认不展开；共享资源面板保留在 Dialog 折叠区并随 Dialog 关闭/切换取消旧读取；删除服务在 Dialog 底部经 `ConfirmAction` 确认，成功关闭 Dialog，失败留在 Dialog 显示错误。

### 移除紧凑布局开关并固定紧凑间距

- **移除开关与可切换分支。** 删除通用偏好中的“紧凑布局”开关；从 `UiPreferencesSchema`、`Preferences`、`defaultPreferences`、`projectPreferences`、IPC `saveUiPreferences` 输入与派发字段中移除 `density`；Renderer 不再读取偏好密度，首页不输出 `data-density`，CSS 删除全部 `[data-density='compact']` 规则与属性选择器。
- **固定采用紧凑间距。** `.conversation-thread` 基础样式直接使用紧凑值：`padding: 24px 32px 16px`；`.conversation-turn` 使用 `gap: 16px; margin-bottom: 24px`。小屏媒体查询保持 `padding: 24px 16px 16px`。共享资源面板按窗口宽度禁用分栏的响应式逻辑（`useCompactWorkspace`）与此偏好无关，保持不变。
- **持久化兼容但不保留可写字段。** 旧 Profile 的 `ui-preferences.json` 仍可能含 `density`：`normalizePreferencesState` 在打开存储时仅丢弃该退役字段后执行精确 `PreferencesStateSchema` 校验，其他多余字段仍拒绝；`collectBackup` 校验包含偏好文件的备份时也使用同一归一化，保留原字节用于摘要与恢复。`DurableStore` 仍以归一化状态参与磁盘漂移比较与首次确认写入，首次成功保存后磁盘文件不再包含 `density`；不会在打开/恢复时自动改写磁盘。新 IPC DTO 严格拒绝 `density`。
- **只改本次偏好范围。** 项目永久删除、会话删除、阅读位置与资源布局偏好逻辑保持；不引入新的偏好抽象或迁移版本。

### 插件设置声明式表单

- Renderer 将主进程目录投影的 `settingSchemas` 传入声明式设置编辑器；支持简单对象 schema（布尔、字符串、整数/数字及范围、枚举/字面量 `anyOf`、可选字段）并即时校验、按字段类型提交，未设置的可选布尔/文本字段保存时省略。空 schema、数组/嵌套对象、允许额外属性或含未建模关键字的 schema，以及已保存值含表单外键时回退原始 JSON 文本区，同时保留 revision 冲突、重新读取与保存失败回读语义；内置客户端白名单拒绝外部 `clientEntry`。

## 替代方案与边界

- **保留主界面全部参数但加说明**：仍暴露引擎内部概念和大量无效组合，普通用户难以判断风险，放弃。
- **直接删除旧字段并拒绝旧 Profile**：实现简单但破坏用户已保存配置与历史记录读取，放弃；采用入口归一化与联合可读 schema。执行设置直接拒绝旧 Profile 中超出新边界的值同样会令打开失败，放弃，改为归一化截断/覆盖并明确测试。
- **继续使用无界 `always` 重试**：可为临时故障重试，但鉴权/参数错误会无限计费且掩盖真实故障，放弃。
- **用单一全局并发常量替代工具元数据**：实现最小，但无法表达只读工具与有副作用工具的安全差异，放弃。
- **只把插件 schema 留给插件自行实现表单**：需要每个插件重复 UI 与校验，无法统一 revision/冲突语义，放弃；复杂 schema 仍可用 JSON 回退。
- **保留审批策略/子代理边界在高级折叠区，或在主界面并排且权限预设自动覆盖审批**：前者主路径看不到实际生效的审批策略，后者让用户误以为是两套独立规则且切换预设会覆盖审批；现改为并排独立编辑并移除自动覆盖，放弃旧方案。
- **保留“提问等待”“待办并行”并仅从界面隐藏**：会形成不可见但仍影响 runtime 的隐藏配置，且前者与 `userQuestions` 服务显式 timed 能力重复，放弃；改为删除执行设置字段并固定 runtime 默认行为。
- **保留高级选项空壳或保留“恢复默认”文案/重置逻辑**：空折叠区与已移除的恢复默认语义增加噪声并造成文档与实现矛盾，放弃。
- **继续在主设置页暴露子代理并发/深度输入框或步进控件**：Codex、Claude Code、OpenCode 等现代 agent 都不把这类运行护栏作为主设置表单，保留只会增加视觉噪声并暗示用户需要调优；采用固定内部默认并移除 UI，旧值归一化覆盖。
- **本轮顺带实现项目级/工具级细粒度权限引擎**：需要独立策略求值、存储与确认模型，超出本轮范围，放弃。
- **保留进程沙箱独立入口或常驻运行环境页**：两页都是只读诊断，重复入口增加导航层级与信息噪声；最终改为设置页不提供该入口，内置运行环境失败仅由全局持久 toast 提示（见 [ADR-0007](0007-renderer-runtime-resources-and-notifications.md)）。
- **保留状态区与表单重复的自动化 API 字段**：只读状态区若原样重复启用状态、配置端口与日程管理，会与下方表单产生两份可能不一致的显示且挤占主路径；改为只保留运行事实与能力摘要，最终收敛为 [ADR-0036](0036-local-trigger-interface.md) 的本机触发接口契约。
- **删除 PTC 模式或持久化字段**：会改共享 schema、主进程执行语义与旧配置兼容，收益不明确，不采用。
- **保留模型平行 CSS 与旧整页 choose/detail/目录参数分节**：长期维持两套视觉与维护规则，主路径继续暴露低频配置，放弃。
- **直接删除项目草稿/模型压缩字段/MCP 结构化凭据，或保留 MCP 详情传输方式切换**：前者会改变能力或需要存储/协议兼容设计，后者切换会清空连接字段且与创建步骤重复并增加误操作，本轮只做信息层级与入口收敛，不采用。
- **保留手动点击的“获取模型列表”按钮作为唯一预览入口**：用户仍需先手动触发并等待，与自定义接口自动发现的体验不符；改为满足地址/凭据后自动请求、允许重新获取，并在失败/空列表时回退手动模型配置。
- **官方服务继续显示高级选项或允许编辑 Provider ID/协议**：官方预设不需要这些低频入口，且可编辑 ID 会破坏唯一性与引用语义；改为官方仅 Key，自定义直接展示精简扩展项并由系统生成唯一 ID。自定义服务继续使用“高级选项”折叠壳也只会增加点击与认知成本，改为直接展示，手动模型编辑也不再保留容量/压缩折叠。
- **设置页保留默认模型行，仅作为可选入口**：仍让用户以为必须先在设置页选择默认模型，且与会话输入框的模型选择重复；改为默认选择只在会话输入框产生，设置页专注服务管理。
- **Dialog 打开时允许背景分类切换并恢复草稿**：与模态 Dialog 的遮罩、焦点陷阱和 `aria-hidden` 语义冲突，测试只能合成事件绕过遮罩，无法代表真实路径；改为模态关闭即清理草稿，放弃恢复承诺。
- **自定义预设行与已保存行同名，仅靠排序区分**：视觉与无障碍名称重复，易误点；保留新增入口但改为“添加自定义兼容接口”并以“连接/编辑 …”区分标题，放弃隐藏第二自定义入口。
- **pending 时仅禁用表单字段**：X 按钮、Escape 与遮罩仍能关闭并清理草稿，导致事务结果与界面不一致；显式隐藏关闭按钮并忽略关闭请求，放弃。
- **保留列表行/详情整页 MCP 导航或继续暴露 secretRef 名称与 JSON Env/Headers**：无法在列表直接启停与查看状态/错误，且用户必须理解内部存储绑定、易配置错误且凭据暴露风险高；改为列表行内 Switch + 模态 Dialog、键值对行、自动内部引用与主路径 Bearer/Headers/OAuth，放弃。
- **手动 OAuth 复用插件 authScope/密钥路径**：会突破手动/插件隔离并可能伪造插件 OAuth 归属；改为手动 exact OAuth 字段、无 `authScope`、独立 `mcp-oauth` 确认与按 serverName 的 OAuth 存储键，放弃。
- **OAuth 配置铺满主表单**：低频端点/客户端字段会增加主路径负担；保留默认 DCR + 自动发现，将低频配置收进 Dialog 内折叠“OAuth 配置”，放弃。
- **OAuth 授权由 Renderer 直接打开浏览器或接受 Renderer 提供配置**：绕过 main 原生确认与当前状态绑定；改为 IPC 只传 serverName、main 读取已保存配置并确认/重验后执行，放弃。
- **保留紧凑布局开关并修正说明文案**：仍需维护 `density` 字段、DTO、状态订阅和两套样式，收益仅十几像素留白，放弃。**保留字段但忽略写入**会继续传播无用字段并暴露可选状态；**打开时立即重写旧文件去掉字段**会在加载阶段产生非用户触发的写入并可能触发写入冻结，采用首次确认写入自然收敛。

## 后果

- 正向：设置页主路径只保留用户能理解且与安全/成本相关的控制；默认值由 shared 与 main 单点提供；旧 Profile、旧 PTC 完整配置、旧模型 Provider、历史重试事件、旧执行设置与旧偏好仍可读；模型页只负责服务连接/编辑/删除/目录状态，新会话在有可用服务与目录后直接显示 composer 与模型选择器；MCP 添加、启停、状态/工具/错误查看、Bearer/Headers 填写与 OAuth 授权均在短路径完成；所有设置二级页共享同一视觉与交互语言，通用偏好更简洁且对话密度固定紧凑。
- 成本与风险：新增/修改了设置、模型、PTC、插件 schema、执行设置、MCP 手动 OAuth 与偏好归一化的边界校验；`DurableStore` 的漂移校验按归一化状态比较，需要继续由存储测试覆盖；声明式表单只承诺简单对象 schema，复杂 schema 走 JSON 回退；Renderer 布局、CSS 与浏览器测试同步调整，不改变持久化格式、IPC DTO、权限判断、默认值或 main 原生确认；插件激活错误、项目草稿、共享资源与插件资源仍保留可达路径，内置 Skills 设置不在本细节收敛范围；模型测试与文档随官方/自定义 Dialog 边界和默认模型行移除调整，会话草稿不再承诺跨分类切换恢复；`ProviderCatalogStatus` 与 `providerStatusSummary` 仍分别承担已保存服务 Dialog 内刷新与列表行摘要；日程/触发器在无可用模型时依赖禁用保存与提示，不会静默创建空模型任务；API Key 字段不再显示明文存储提示，明文落盘语义仅由存储文档与配置文件权限承担；MCP Renderer 设置拆分为草稿纯函数/状态/表单/Dialog 组件并新增 OAuth IPC/确认，shared 手动 schema 与迁移逻辑需同时维护；OAuth 授权等待期间 Dialog 锁定，浏览器端取消需由用户关闭授权页、等待超时（最长 300 秒）/窗口关闭中止，且该等待期间统一串行队列会阻塞无关 server 的保存/重连/状态查询直至授权结束或中止；旧版本 Renderer 不兼容新偏好 DTO（同版本随应用一起发布），旧 Profile/旧备份含 `density` 时需依赖归一化校验。
- 不变量：精确 TypeBox DTO 继续拒绝未知/已移除字段；`ExecutionSettingsSchema` 排除 `userQuestions`/`allowParallelInProgress`，子代理字段仍保留内部校验但归一化始终覆盖为固定默认（最大活跃子代理 `64`、最大嵌套深度 `2`），旧 IPC/旧快照必须经 main 归一化；保存执行设置仍校验 revision/有效性并由 main 原生确认与漂移重检，`danger-full-access` 与 `never` 的高风险确认与提示不降级；`userQuestions` 服务显式 timed 能力与 legacy 等待语义不被破坏；PTC 部署限额不可被 Renderer 覆盖；模型重试不重试鉴权/4xx/上下文溢出；工具默认不并行，只有元数据显式声明安全才并行；旧模型字段仅在归一化后可被首次写入清理；模型保存不依赖 `protectedStorage`、保留官方服务遗留手动模型等隐藏字段；增权仍由 main 原生确认；细粒度权限引擎仍为后续独立设计项；项目草稿的保存与冲突语义不变；模型压缩覆盖/目录同步与校验语义不变；语音准备会先保存当前配置；MCP 凭据不会回传、传输方式由创建流程确定，OAuth 绑定身份与变更失效、授权/清除串行与 AbortSignal、错误脱敏、protected 优先且不可用时自动 memory、`DraftConflict`、polling、resource 读取、插件 MCP 隔离与旧插件 OAuth 契约、启用/变更/密钥确认策略、node/electron 安全检查均保持；Runtime probe IPC 与 runtime-probe 存储（`startProbe`/`channels.probe`、runtime-worker `probe` 协议、`shell-state.json` 检查点）保持可用，仅用于自动化测试与内部排障；打开旧 `ui-preferences.json` 保留其他偏好、忽略 `density`，首次保存落盘无 `density`，备份校验接受旧偏好，新 DTO 与默认偏好不含 `density`，对话流桌面与小屏均直接使用紧凑间距且无 `data-density`。

## 验证

- `packages/shared/test/ptc-settings.test.ts`、`settings-simplification.test.ts`：PTC 用户/部署分离、旧完整对象可读、执行设置归一化（删除旧 `maxParallelToolCalls`/`allowParallelInProgress`/`userQuestions`，忽略旧子代理上限并固定回填 `64`/`2`，精确 schema 拒绝已移除字段）、有界重试与历史策略/偏好可读。
- `packages/shared/test/mcp-contracts.test.ts`：手动 OAuth exact schema、拒绝 `authScope`/额外内部字段、OAuth IPC exact 输入与状态输出。
- `apps/desktop/test/model-request-retry.test.ts`、`mcp-concurrency.test.ts`：五次上限、鉴权/4xx 不重试、MCP 注解并行准入；`model-registry.test.ts`：旧 Provider 字段归一化、精确状态校验与首次写回清理。
- `apps/desktop/test/capability-authorization.test.ts`、`builtin-plugin-settings.test.ts`：PTC 权限确认、插件槽与设置写入边界、旧完整 PTC 规范化写回；`profile-storage.test.ts`：旧执行设置/偏好文件经归一化可被备份校验、打开读取并首次写入清理旧字段/截断旧上限；`user-questions.test.ts`：explicit timed 提问拒绝 `timeout: 0`、`timeout: 1` 进入 pending 并写入 `mode`/`status`/`deadline`/`timedOutAt`，且任务保持 `running`。
- `apps/desktop/test/model-and-settings-guards.test.ts`、`policy-confirmations.test.ts`、`delegation.test.ts`、`pi-*`、`broker-boundaries.test.ts`：保存确认/漂移、子代理并发与深度边界、legacy 提问与待办/工具 schema 行为。
- `apps/desktop/test/{mcp-settings,mcp-oauth,mcp-oauth-ipc,mcp-secret-cleanup-guard}.test.ts`：手动 OAuth 持久化与旧状态剥离、受保护存储不可用回退 memory、OAuth 绑定身份在 URL/OAuth 配置/认证切换/传输变化/删除重建下清除、仅改名迁移与连接不复用、旧 secretRef 自动清理（共享/显式/插件/OAuth 保留）、保留前缀隔离（保存/预览抛受控错误/guarded 仅确认 OAuth 隐式清理而不预览保留前缀/插件清理）、`configRevision` 与内部 revision 分离、OAuth epoch 与源 token CAS、清除/插件卸载与在途刷新/授权不复活、`mcp-oauth` 确认内容与解析端点、授权/清除 IPC 确认与 epoch 透传、确认期间/等待期间配置漂移与删除、dispose 中止、并发 authorize/clear、串行队列在途 authorize 阻塞无关 save/reconnect/status 与同名 save 中止 authorize、DCR 失败/取消保留旧授权且延迟持久化、回调错误白名单、DCR/token/callback/body AbortSignal、后端/钥匙串/浏览器错误脱敏（本地 loopback mock HTTP，不访问外网）。
- `apps/desktop/test/ipc-contracts.test.ts`、`runtime-probe-store.test.ts`：内部 probe 契约与 `shell-state.json` 检查点存储。
- `apps/renderer/test/browser/{settings-panels,model-settings,draft-forms,settings-pages,plugin-workspace,plugin-runtime-regressions,web-settings,native-settings,plugin-client-state,plugin-settings,interaction-ownership,layout,session-delete,new-task,settings-automation-api,schedules-trigger,runtime-resources-toast}.test.tsx`：高级选项移除、PTC/模型设置简化与执行设置权限/审批保存（无恢复默认、重置、子代理控件、高级选项或旧全局开关）、主界面并列权限与审批/高风险原生确认提示/切换预设不重置审批/旧数据审批缺省回退/保存固定 `64`/`2`、内置目录读取失败重试与过期 scope 结果丢弃、声明式设置表单与 JSON 回退、冲突与读取重试、折叠详情与网页检索页面内整行 Select/动态字段/保存禁用与撤销流程/语音合并动作/项目草稿折叠、MCP 列表状态/工具/错误/直接启停/默认启用与自动命名/stdio 参数与 env 键值自动 secretRef/remote 无认证-Bearer 保留替换清除-Headers/认证模式切换与旧引用保留/读取失败清错与操作错误保留/资源 URI 切换取消清理与用户取消不报错/`DraftConflict`/pending 锁定/删除确认/焦点返回/OAuth 授权-已授权-清除-重连-未保存配置禁用/显式端点关闭 discovery/认证切换与同名删除重建后授权展示重置、模型常用服务与已保存行状态/设置页无默认模型行/官方仅 Key 与隐藏字段保留/自定义扩展字段与自动获取模型预览/完整模型列表无筛选框/失败空列表回退手动配置/地址与 Key 都填写后才获取/端点协议变化需新 Key/无 Key 禁用获取且改名不取消自动发现/空白 Key trim/同名入口与唯一 ID/主 Dialog 编辑视图返回与焦点恢复/目录刷新错误清理/行尾垃圾桶删除与 pending 失败重试/会话内模型切换与过期选择提示、新会话未配置引导/无 selection 仍显示 composer/未选择阻止创建/缺 Key 与目录失败引导、紧凑间距与无 `data-density`、会话删除、首页不含运行环境入口且不渲染本地探针/离线探针/完成次数/环境详情或 Office 引擎入口、本机触发接口状态去重/表单精简/保存与轮换按钮/顶部一次性令牌与前提说明、日程外部触发命令复制与禁用态。
- `apps/renderer/test/browser/draft-forms.test.tsx` 亦覆盖必填与整数校验、失败保留 Key、成功后关闭 Dialog 并重新编辑留空与自定义服务自动 Provider ID；`apps/renderer/test/model-settings-status.test.ts`：`hasAvailableModel`/`hasUsableModel`/`unavailableModelReason` 与 `scheduleModelOptions` 对无 selection、缺 Key、目录未就绪、目录失败、目录非 ready 但保留旧模型、所选模型失效的区分；`apps/renderer/test/plugin-client-module.test.ts`：内建客户端白名单拒绝外部 `clientEntry`。
- 内部运行环境启动自检、失败 toast、修复/取消与静默状态由 `runtime-resources-toast.test.tsx` 覆盖（契约见 [ADR-0007](0007-renderer-runtime-resources-and-notifications.md)）；文档同步 `docs/modules/workbench.md`、`docs/runbooks/development.md`、`docs/architecture/authorization.md` 与存储/模块文档。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`、`pnpm check:maintainability`、`pnpm check:duplication`、`pnpm check:bundle-budget`；受影响时运行 `pnpm --filter @workspace/renderer test:browser`、相应 lint/typecheck 与 shared/desktop 测试。
