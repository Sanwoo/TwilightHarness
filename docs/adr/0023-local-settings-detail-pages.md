# ADR-0023: 本机设置其余二级页统一与冗余收敛

- 状态：已接受（模型凭据会话开关已由 [ADR-0038](0038-model-key-storage-without-session-toggle.md) 移除；模型详情部分已由 [ADR-0043](0043-model-service-dialog-connection.md) 修订；网页检索交互与凭据模型已由 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md) 收敛为页面内分组“搜索服务” Select + 下方动态字段、明文本机 Key 且无会话开关/引用字段；系统权限详情已由 [ADR-0039](0039-native-control-system-permissions-only.md) 更名与收敛；MCP 详情已由 [ADR-0047](0047-mcp-settings-dialog-and-manual-oauth.md) 修订为列表直接启停、模态编辑 Dialog、键值绑定行与手动 OAuth）
- 日期：2026-12-24
- 影响范围：`apps/renderer/src/settings/`（模型、网页检索、MCP、本地资源、语音、系统权限）、`apps/renderer/src/workbench/project-settings*.tsx`、`apps/renderer/src/plugins/plugin-manager-detail.tsx`、`apps/renderer/src/settings/settings.css` 与相关浏览器测试

## 背景

执行与运行二级页完成统一后，其余本机设置详情页仍存在三类问题：模型详情复制了一整套与通用设置页平行的 CSS 骨架；MCP、本地资源、语音、插件详情中状态重复、低频技术信息占据主路径、诊断/资源区夹在编辑表单中间；网页检索与 MCP/模型的会话凭据开关、冲突/错误反馈位置不一致。另有一些低风险冗余：模型目录的“获取模型列表”与“刷新目录”同时出现、项目草稿与完整文件清单占据详情主路径、插件为空设置区仍渲染标题（模型“获取模型列表”预览现由 [ADR-0043](0043-model-service-dialog-connection.md) 修订为自定义接口 Dialog 的自动获取模型列表预览与失败回退）。

## 决策

- **详情骨架统一。** 所有设置详情页使用通用工作区顶栏 `settings-breadcrumb`（`SettingsBreadcrumb` 层级路径由外层 `SettingsPage` 统一渲染）、`settings-view-head`、`settings-page-title/subtitle`、`settings-section`、`settings-section-head/title`、`settings-list`、`settings-service-row`、`settings-item-row`、`settings-details` 与 `settings-form-actions`；删除模型页平行的重复 CSS 类，模型仅保留模型条目、压缩覆盖与选模型器专用样式。
- **反馈与凭据开关统一。** 冲突与读取错误放在受影响的表单之前，字段校验与读取失败保留页面内提示，保存等操作结果经 Sonner toast 反馈；网页检索与 MCP 的“仅本次会话使用”统一为 `SettingsSwitchRow` 行样式；模型凭据会话开关随后由 ADR-0038 移除，模型 API Key 改为明文保存在 Profile `models.json`；网页检索凭据会话开关、`persistence` 视图字段与引用输入随后由 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md) 移除，Web 搜索 API Key 同样以明文保存在 Profile `web-search.json`。
- **模型详情（已由 [ADR-0043](0043-model-service-dialog-connection.md) 修订）。** 原“模型目录”（同步状态/刷新）与“模型参数”（手动条目/压缩覆盖）两个详情主小节与旧整页选择/详情导航均已移除；模型页直接展示常用服务与已保存自定义服务，点击服务行打开模态连接/编辑 Dialog，目录同步状态保留在已保存服务行 meta 与 Dialog 内紧凑状态/刷新，自定义服务在 Dialog 内自动获取模型列表预览（失败/空列表/手动配置时展示手动模型条目，模型条目内部保留折叠）。
- **本地项目详情。** 完整文件清单折叠为“项目文件（N）”；项目草稿保留原有存储与 IPC，仅收进“项目草稿”折叠区，不再占详情主路径；缩短权限说明。该详情现由侧边栏项目设置 Dialog 承载，而非本地资源设置页。
- **本地语音。** 配置保存合并入准备/校验主操作，移除独立“保存语音设置”；移除与标题副文案重复的状态和静态下载大小行；刷新动作移到“模型文件”标题右侧；识别来源/语言/离线目录改为通用设置行；无交互的只读技术详情不再展示。
- **网页检索（已后续收敛为页面内整行“搜索服务”小 Select + 动态字段）。** 页面直接展示整行布局（左侧“搜索服务”标签、右侧小型分组 Select），默认选中当前配置，切换服务会重置未提交草稿并在下方动态展开字段（免费搜索无字段且不显示“默认搜索，无需 API Key”说明；官方模型搜索为“搜索模型”与 API Key（Base URL 固定官方端点，不展示）；自定义 HTTP 为 URL、认证方式与 API Key，无认证时隐藏 Key；第三方为 API Key；不再显示“仅本次会话使用”开关、API Key 引用字段或凭据存储说明），不提供“高级选项”折叠面板（搜索辅助模型、最大输出 Token 与 Anthropic 单次最多搜索次数使用默认配置，界面不暴露）。页面保留异常 reason 提示与冲突/读取错误，保存与撤销凭据结果经 Sonner toast 提示，移除旧的免费默认/已配置自备状态行。底部右对齐操作区包含“撤销搜索凭据…”与默认 disabled 的“保存”按钮（撤销按钮紧邻保存左侧、仅当前已保存配置含 Key 时显示，不再作为独立危险区），保存仅在服务选择或表单值相对已保存配置发生变化时启用；保存或撤销凭据成功与失败均经 Sonner toast 反馈；保存 pending 时禁用选择器、字段与操作按钮。不再使用模态 Dialog、服务目录列表、取消按钮、副标题或旧模式摘要长句。凭据明文存储与迁移语义见 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md)。
- **MCP 详情（已由 [ADR-0047](0047-mcp-settings-dialog-and-manual-oauth.md) 修订）。** 原表单先连接/凭据/高级选项再诊断/资源的详情页与整页传输方式选择已移除；MCP 页现在直接展示已保存服务列表，行内显示状态/工具数/错误摘要并可直接启停，点击行打开模态添加/编辑 Dialog（名称自动建议、默认启用、stdio 键值 env、远程无认证/Bearer Token/自定义 Headers/手动 OAuth、自动内部 secretRef、折叠 OAuth 配置与已发现工具、连接诊断/重连、共享资源与底部删除确认），保存成功关闭 Dialog 返回列表，取消/Escape 清理未提交草稿；手动 OAuth 复用 mcp-oauth 并经 `mcp-oauth` 原生确认。
- **插件详情。** 删除重复状态行，生命周期动作收敛到紧凑的“插件管理”小节；仅在插件实际有设置槽位时渲染“设置”小节，同时保留激活错误可见；资源区折叠为“插件资源（N）”。
- **系统权限详情（原“应用权限”页，已被 ADR-0039 取代并更名）。** 原“授权范围”小节与逐应用授权 UI 已移除；现在该页仅保留 macOS 系统权限，权限排查等冗余只读区域不再展示，见 [ADR-0039](0039-native-control-system-permissions-only.md)。
- **其他设置页冗余只读收敛。** 移除本机触发接口（原自动化 API）只读使用说明/示例与接口设置静态说明、模型目录/参数静态说明、执行权限静态说明、本机存储与项目权限静态说明、本机触发接口/MCP 等重复只读文案；保留字段提示、状态/错误反馈、确认警告与可操作控件。

## 替代方案

- **保留模型平行 CSS 与旧类名**：实现改动最小，但会长期维持两套视觉与维护规则，不采用。
- **直接删除项目草稿/模型压缩字段/MCP 结构化凭据**：会改变能力或需要存储/协议兼容设计；本轮只做信息层级与入口收敛，不改变 schema、IPC、存储与授权，不采用。
- **在详情保留 MCP 传输方式切换**：切换会清空连接字段且与创建步骤重复，保留会增加误操作，不采用。

## 后果

- 正向：所有设置二级页共享同一视觉与交互语言，状态与诊断不再重复占位，低频技术信息仍可通过折叠详情访问。
- 成本与风险：Renderer 布局、CSS 与浏览器测试同步调整；不改变持久化格式、IPC DTO、权限判断、默认值或 main 原生确认。插件激活错误、项目草稿、共享资源与插件资源仍保留可达路径。
- 不变量：项目草稿的保存与冲突语义不变；模型压缩覆盖/目录同步与校验语义不变；语音准备会先保存当前配置；MCP 凭据不会回传、传输方式由创建流程确定；插件激活错误不因隐藏空设置区而消失；内置 Skills 设置不在本轮调整范围。

## 验证

`apps/renderer/test/browser/{settings-pages,settings-panels,model-settings,draft-forms,web-settings,native-settings,plugin-client-state,plugin-settings,interaction-ownership}.test.tsx` 覆盖折叠详情、模型 Dialog 流程与目录状态/刷新（模型详情部分已由 ADR-0043 更新）、网页检索页面内整行“搜索服务”小 Select 与下方动态字段、保存默认禁用/变更启用/撤销/错误流程、语音合并动作、MCP 诊断/资源折叠与传输方式移除、插件空设置隐藏与资源折叠、项目草稿折叠。门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`、`pnpm check:maintainability`、`pnpm check:duplication`。
