# ADR-0043: 模型服务列表、模态连接 Dialog 与会话模型选择

- 状态：已接受；替代 [ADR-0023](0023-local-settings-detail-pages.md) 中的模型详情部分
- 日期：2026-12-29
- 影响范围：`apps/renderer/src/settings/model-*`、`settings.css`、`new-task.tsx`、`schedule-editor-fields.tsx`、相关 Renderer 浏览器测试、`docs/modules/renderer.md`、`docs/runbooks/development.md`

## 背景

模型设置原先采用整页“服务列表 → 选择服务 → 详情”导航，并把“模型目录”（同步状态/刷新）与“模型参数”（手动条目/压缩覆盖）拆成详情主区块；未保存服务还提供“获取模型列表”预览。改为模态连接 Dialog 后，官方服务仍与自定义服务一样展示“高级选项”、Provider ID 与手动模型入口，暴露了官方预设不应修改的低频字段；同时“默认模型”行留在模型设置列表页，与“在输入框直接选择模型”的现代 Agent 体验脱节：尚未选择默认模型时新会话只显示引导卡片，用户必须先去设置页选默认模型，设置页也承担了服务连接之外的职责。另需保留已保存服务原有隐藏字段（例如官方服务遗留的手动模型）以及桌面端 `setDefaultModel` / 存储契约不变。

## 决策

- **模型页只负责服务连接/编辑/删除/目录状态。** 列表页固定展示常用服务（OpenAI、Anthropic、DeepSeek、OpenRouter、自定义兼容接口）与已保存的额外自定义服务；保存的常用服务与已保存额外自定义服务行使用 `providerStatusSummary` 展示连接/目录状态，未保存的常用服务行展示静态描述。点击服务行打开同一个模态连接/编辑 Dialog（标题按状态显示为“连接 …”或“编辑 …”），整页 choose/detail 导航与整页详情 Breadcrumb 移除，外层 Breadcrumb 保持“本机设置 > 模型”分类根层级；因此不再注册模型详情 Breadcrumb。模型页不再展示“默认模型”行、`ModelPicker` 或相关样式。
- **官方服务 Dialog 仅保留凭据与已保存状态。** `matchingPresetKey` 匹配到官方预设（OpenAI、Anthropic、DeepSeek、OpenRouter）时，Dialog 不显示“高级选项”折叠区、手动模型入口，也不允许编辑 Base URL、API 协议、Provider ID 或接口名称；主路径只有 API Key（编辑留空保留已存 Key）、连接/取消、已保存服务的紧凑目录状态与刷新（`ProviderCatalogStatus`）以及移除服务，不再显示 API Key 字段的明文存储说明。主操作按钮统一为右对齐的“取消 / 连接”。保存提交仍携带草稿中原有 `name`/`baseURL`/`api`/`models` 等字段，已保存官方服务遗留的手动模型等隐藏数据不会丢失。
- **自定义服务 Dialog 直接展示扩展字段并自动获取模型列表。** 未匹配预设的自定义兼容接口与已保存额外自定义服务 Dialog 直接展示 Base URL、API Key、API 协议（默认 OpenAI 兼容）、接口名称（可编辑以区分多个自定义服务）与模型列表；不再使用“高级选项”折叠壳，也不重复展示 Base URL 或显示 Provider ID 编辑框。Base URL 有效且已有 trim 后非空 API Key，或编辑已保存服务且 Base URL/API 协议未变化时复用已存 Key 后，Dialog 防抖自动调用 `models:discoverModels` 预览 `/models` 返回的模型 ID，显示已获取数量与示例，并提供“重新获取/重试”；编辑时修改 Base URL 或 API 协议且未输入新 Key 不发送无凭据自动探测，并提示需输入 API Key（显式点击“获取模型列表”仍按当前输入执行）；请求、保存与“是否有 Key”判断统一使用 trim 后 Key，纯空白视为未填写；手动模型配置（添加模型、`ModelEntryFields` 及其内部的容量/压缩折叠）仅在获取失败、接口返回空列表或用户点击“手动配置模型”时展示，已保存的手动模型条目始终可见以支持编辑/移除。Provider ID 由预设与 `uniqueProviderId` 自动生成并在编辑时保持不变，保证新增第二个自定义服务仍得到唯一 ID。保存成功后关闭 Dialog 返回列表（允许未填写 Key 先保存，成功提示按保存结果 `hasKey` 区分“模型服务已连接/已保存”与“模型服务已保存，仍需填写 API Key”），编辑时 Key 留空不提交 `key` 以保留已存凭据；主进程对 `saveModelProvider`/`discoverModels` 的 `key` 同样 trim，空白视为未提供；保存后主进程仍按既有流程同步模型目录。
- **模型选择移到会话输入框。** 删除设置页默认模型行与相关 CSS；新会话只要存在“有 Key 且目录中有可用模型”的服务就渲染 composer 与 `ModelPicker`（即使 `models.selection` 为空），不再展示 `ModelOnboardingCard`；在输入框未选模型时创建任务会给出 `unavailableModelReason` 的明确提示并阻止创建，选择后走 `setDefaultModel` 正常创建；缺少 API Key、目录未就绪、目录失败或所选模型失效仍保留准确说明，`ModelPicker` 仅列出来自有 Key 且 `catalog.status === 'ready'` 服务的模型，当前选择不在其中时继续显示不可用模型的重选提示；只有 `hasKey` 且 `catalog.status === 'ready'` 的 provider 模型才计入 `hasAvailableModel`/`hasUsableModel` 与日程/触发器可选模型，目录 loading/idle/disabled/error 即使保留旧模型也不判可用。任务内切换仍走 `selectTaskModel`，不改变全局默认选择。桌面端 `setDefaultModel` IPC 与存储格式不变；自动化日程/触发器只把 `models.selection` 作为新建会话目标的可选预填，未选或选不到时由用户显式选择模型，无可用模型时显示提示并保持保存按钮禁用，不依赖设置页默认模型行。
- **模态 Dialog 与草稿生命周期。** 沿用 Radix 模态 Dialog：打开时背景不可交互，用户通过取消、Escape、关闭按钮或遮罩关闭退出并清理会话草稿，不再承诺在 Dialog 打开时切换设置分类后恢复未提交草稿；session draft 仅用于同一 scope 的重挂载保留。保存/删除 pending 时隐藏右上角关闭按钮，`onOpenChange` 忽略关闭请求，表单 fieldset 与操作按钮禁用；删除确认在 mutation 完成前保持打开并禁用确认/取消按钮，失败后可重试；校验失败经 `onInvalidCapture` 自动展开所有折叠祖先并将焦点移到首个无效字段。删除服务在编辑 Dialog 底部危险区经确认后执行，成功删除关闭 Dialog。
- **文档与 ADR 同步。** [ADR-0023](0023-local-settings-detail-pages.md) 的模型详情部分标注由本 ADR 修订，`docs/modules/renderer.md` 与 `docs/runbooks/development.md` 按模态 Dialog、官方/自定义高级选项边界与会话内模型选择的真实行为描述。

## 替代方案

- **保留整页 choose/detail 与目录/参数分节**：保持旧结构但主路径继续暴露低频配置，无法达到连接 Dialog 的目标体验，放弃。
- **保留手动点击的“获取模型列表”按钮作为唯一预览入口**：用户仍需先手动触发并等待，与自定义接口自动发现的体验不符；改为满足地址/凭据后自动请求、允许重新获取，并在失败/空列表时回退手动模型配置，放弃。
- **官方服务继续显示高级选项或允许编辑 Provider ID/协议**：官方预设不需要这些低频入口，且可编辑 ID 会破坏唯一性与引用语义；改为官方仅 Key，自定义直接展示精简扩展项并由系统生成唯一 ID，放弃。
- **自定义服务继续使用“高级选项”折叠壳**：自定义服务的扩展字段本身不频繁，额外折叠只增加点击与认知成本；改为直接展示，仅保留手动模型条目内部的容量/压缩折叠，放弃。
- **设置页保留默认模型行，仅作为可选入口**：仍让用户以为必须先在设置页选择默认模型，且与会话输入框的模型选择重复；改为默认选择只在会话输入框产生，设置页专注服务管理，放弃。
- **Dialog 打开时允许背景分类切换并恢复草稿**：与模态 Dialog 的遮罩、焦点陷阱和 `aria-hidden` 语义冲突，测试只能合成事件绕过遮罩，无法代表真实路径；改为模态关闭即清理草稿，放弃恢复承诺。
- **自定义预设行与已保存行同名，仅靠排序区分**：视觉与无障碍名称重复，易误点；保留新增入口但改为“添加自定义兼容接口”并以“连接/编辑 …”区分标题，放弃隐藏第二自定义入口。
- **pending 时仅禁用表单字段**：X 按钮、Escape 与遮罩仍能关闭并清理草稿，导致事务结果与界面不一致；显式隐藏关闭按钮并忽略关闭请求，放弃。

## 后果

- 正向：模型页只负责服务连接/编辑/删除/目录状态；官方服务只需填写 API Key，自定义服务直接展示协议、名称并自动获取可用模型列表，减少手动填写模型信息；新会话在已配置服务与目录后直接显示 composer + 模型选择器，用户无需先去设置页选默认模型；会话内切换模型与全局默认选择互不混淆。
- 成本与风险：模型测试与文档需随官方/自定义 Dialog 边界和默认模型行移除调整；会话草稿不再承诺跨分类切换恢复；`ProviderCatalogStatus` 与 `providerStatusSummary` 仍分别承担已保存服务 Dialog 内刷新与列表行摘要；日程/触发器在无可用模型时依赖禁用保存与提示，不会静默创建空模型任务；API Key 字段不再显示明文存储提示，明文落盘语义仅由存储文档与配置文件权限承担。
- 不变量：自定义 Provider ID 自动生成且唯一、编辑时隐藏 Provider ID 与 Key 留空保留、保存保留官方服务遗留手动模型等隐藏字段、不依赖 `protectedStorage`、目录刷新与错误恢复、删除需确认、表单校验与焦点返回、事务 pending 禁用均保持。

## 验证

- `apps/renderer/test/browser/model-settings.test.tsx`：常用服务列表与已保存行状态、设置页无默认模型行、官方服务仅 Key 主路径且无高级选项/手动模型、编辑留空保留并保留隐藏字段、自定义 Base URL/API Key 与扩展字段直接展示且无高级选项折叠壳/Provider ID/重复 Base URL、右对齐取消/连接按钮与统一“连接”文案、自定义接口自动获取模型列表预览/失败与空列表回退手动模型配置/手动配置入口、端点/协议变化需新 Key 且不自动发送无凭据请求、手动无 Key 探测不因改名取消、空白 Key 视为未填写且发送/保存 trim（含空白 Key 保存提示与列表状态一致）、模型选择器过滤无 Key 或非 ready 目录保留的旧模型并显示重选提示、同名自定义入口及新增第二个自定义服务自动生成唯一 ID、自定义名称可编辑区分、校验与嵌套折叠自动展开、目录刷新/错误清理、删除危险区确认与 pending 锁定/失败重试、pending 禁用字段/隐藏关闭按钮/忽略 Escape、取消与 Escape 清理草稿、会话内任务模型切换与过期选择提示。
- `apps/renderer/test/browser/draft-forms.test.tsx`：必填与整数校验、失败保留 Key、成功后关闭 Dialog 并重新编辑留空、自定义服务自动 Provider ID。
- `apps/renderer/test/browser/new-task.test.tsx`：未配置模型引导、已配置服务无 selection 仍显示 composer 与模型选择器、未选择时阻止创建并提示、输入框选择模型后创建、缺少 Key/目录失败引导。
- `apps/renderer/test/model-settings-status.test.ts`：`hasAvailableModel`/`hasUsableModel`/`unavailableModelReason` 与 `scheduleModelOptions` 对无 selection、缺 Key、目录未就绪、目录失败、目录非 ready 但保留旧模型、所选模型失效的区分。
- `apps/renderer/test/browser/settings-pages.test.tsx`、`settings-panels.test.tsx`：Dialog 流程下 Breadcrumb 保持分类根层级、真实模态行为（背景 `aria-hidden`、Escape 清理草稿）与 MCP/PTC 既有覆盖。
- 门禁：`pnpm --filter @workspace/renderer test:browser`、`pnpm --filter @workspace/renderer lint`、`pnpm --filter @workspace/renderer check-types`、`pnpm check:docs`、`pnpm check:architecture`。
