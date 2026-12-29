# ADR-0023: 本机设置其余二级页统一与冗余收敛

- 状态：已接受（模型凭据会话开关已由 [ADR-0038](0038-model-key-storage-without-session-toggle.md) 移除；系统权限详情已由 [ADR-0039](0039-native-control-system-permissions-only.md) 更名与收敛）
- 日期：2026-12-24
- 影响范围：`apps/renderer/src/settings/`（模型、网页检索、MCP、本地资源、语音、系统权限）、`apps/renderer/src/plugins/plugin-manager-detail.tsx`、`apps/renderer/src/settings/settings.css` 与相关浏览器测试

## 背景

执行与运行二级页完成统一后，其余本机设置详情页仍存在三类问题：模型详情复制了一整套与通用设置页平行的 CSS 骨架；MCP、本地资源、语音、插件详情中状态重复、低频技术信息占据主路径、诊断/资源区夹在编辑表单中间；网页检索与 MCP/模型的会话凭据开关、冲突/错误反馈位置不一致。另有一些低风险冗余：模型目录的“获取模型列表”与“刷新目录”同时出现、项目草稿与完整文件清单占据详情主路径、插件为空设置区仍渲染标题。

## 决策

- **详情骨架统一。** 所有设置详情页使用通用工作区顶栏 `settings-breadcrumb`（`SettingsBreadcrumb` 层级路径由外层 `SettingsPage` 统一渲染）、`settings-view-head`、`settings-page-title/subtitle`、`settings-section`、`settings-section-head/title`、`settings-list`、`settings-service-row`、`settings-item-row`、`settings-details` 与 `settings-form-actions`；删除模型页平行的重复 CSS 类，模型仅保留模型条目、压缩覆盖与选模型器专用样式。
- **反馈与凭据开关统一。** 冲突与读取错误放在受影响的表单之前，保存结果紧邻操作区；网页检索与 MCP 的“仅本次会话使用”统一为 `SettingsSwitchRow` 行样式；模型凭据会话开关随后由 ADR-0038 移除，模型 API Key 改为明文保存在 Profile `models.json`。
- **模型详情。** 将“模型目录”（同步状态/刷新）与“模型参数”（手动条目/压缩覆盖）拆为两个小节；未保存服务显示“获取模型列表”预览，已保存服务只保留目录刷新；模型条目高级区保留全部字段，但将“摘要路由（可选）”再折叠分组。
- **本地项目详情。** 完整文件清单折叠为“项目文件（N）”；项目草稿保留原有存储与 IPC，仅收进“项目草稿”折叠区，不再占详情主路径；缩短权限说明。
- **本地语音。** 配置保存合并入准备/校验主操作，移除独立“保存语音设置”；移除与标题副文案重复的状态和静态下载大小行；刷新动作移到“模型文件”标题右侧；识别来源/语言/离线目录改为通用设置行；无交互的只读技术详情不再展示。
- **网页检索。** 冲突与读取错误上移，保存提示保留在操作区附近；会话凭据改为开关行；移除免费搜索只读说明页、默认端点提示与高级选项中的只读限额说明，仅保留标题/字段/状态反馈与操作。
- **MCP 详情。** 表单先完成连接、凭据、高级选项与保存，再展示已保存服务的连接诊断与共享资源；删除与标题副文案重复的连接状态行；共享资源折叠并去掉重复服务名；创建时选定传输方式，详情不再提供切换；凭据区明确说明高级 Env/Headers 通过 `secretRef` 引用。
- **插件详情。** 删除重复状态行，生命周期动作收敛到紧凑的“插件管理”小节；仅在插件实际有设置槽位时渲染“设置”小节，同时保留激活错误可见；资源区折叠为“插件资源（N）”。
- **系统权限详情（原“应用权限”页，已被 ADR-0039 取代并更名）。** 原“授权范围”小节与逐应用授权 UI 已移除；现在该页仅保留 macOS 系统权限，权限排查等冗余只读区域不再展示，见 [ADR-0039](0039-native-control-system-permissions-only.md)。
- **其他设置页冗余只读收敛。** 移除自动化 API 只读使用说明/示例与接口设置静态说明、模型目录/参数静态说明、执行权限静态说明、本机存储与项目权限静态说明、自动化 API/MCP 等重复只读文案；保留字段提示、状态/错误反馈、确认警告与可操作控件。

## 替代方案

- **保留模型平行 CSS 与旧类名**：实现改动最小，但会长期维持两套视觉与维护规则，不采用。
- **直接删除项目草稿/模型压缩字段/MCP 结构化凭据**：会改变能力或需要存储/协议兼容设计；本轮只做信息层级与入口收敛，不改变 schema、IPC、存储与授权，不采用。
- **在详情保留 MCP 传输方式切换**：切换会清空连接字段且与创建步骤重复，保留会增加误操作，不采用。

## 后果

- 正向：所有设置二级页共享同一视觉与交互语言，状态与诊断不再重复占位，低频技术信息仍可通过折叠详情访问。
- 成本与风险：Renderer 布局、CSS 与浏览器测试同步调整；不改变持久化格式、IPC DTO、权限判断、默认值或 main 原生确认。插件激活错误、项目草稿、共享资源与插件资源仍保留可达路径。
- 不变量：项目草稿的保存与冲突语义不变；模型压缩覆盖/目录同步与校验语义不变；语音准备会先保存当前配置；MCP 凭据不会回传、传输方式由创建流程确定；插件激活错误不因隐藏空设置区而消失；内置 Skills 设置不在本轮调整范围。

## 验证

`apps/renderer/test/browser/{settings-pages,settings-panels,model-settings,draft-forms,web-settings,native-settings,plugin-client-state,plugin-settings,interaction-ownership}.test.tsx` 覆盖折叠详情、模型目录操作切换、语音合并动作、MCP 诊断/资源折叠与传输方式移除、插件空设置隐藏与资源折叠、项目草稿折叠。门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`、`pnpm check:maintainability`、`pnpm check:duplication`。
