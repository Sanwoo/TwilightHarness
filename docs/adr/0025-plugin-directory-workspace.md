# ADR-0025: 插件页目录式工作区与详情视图

- 状态：已接受；入口迁至顶级 `/plugins` 路由部分已被 [ADR-0028](0028-plugin-top-level-route.md) 取代，成功操作历史展示收敛部分已被 [ADR-0029](0029-plugin-diagnostics-instead-of-history.md) 取代
- 日期：2026-12-25
- 影响范围：`apps/renderer/src/plugins/plugin-manager*.{ts,tsx,css}`、`apps/renderer/src/settings/settings-page.tsx`、`apps/renderer/src/settings/settings-page-tabs.tsx`、`apps/renderer/src/plugins/plugin-runtime-slots.ts` 与相关单元/浏览器测试

## 背景

插件页仍采用通用本机设置分类页：左侧分类导航与单列设置内容把安装来源、已安装列表、内置能力、错误与操作记录纵向堆叠，插件多或操作记录多时需要反复折叠和跳转；插件详情复用通用设置详情骨架，列表扫描效率与安装预览都不足。与此同时，插件页需要继续保持 Twilight 既有中性色板、字体、按钮与焦点样式，而不是移植其他产品的视觉主题。

## 决策

- **独立工作区而非设置分类内容。** `/settings?tab=plugins` 仍保留为入口并与侧栏“插件”快捷入口、现有 URL 契约兼容，但 `SettingsPage` 在该分类下不渲染设置分类 `TabsList`，而是交给按 scopeId/generation 重新挂载的 `PluginManagerPanel` 占满内容区；顶栏 Breadcrumb 仍由 `SettingsPage` 外壳与 `SettingsDetailBreadcrumb` 协同渲染。
- **目录式首页。** 页面标题下是一行搜索框、分段筛选（全部 / 已安装 / 内置 / 记录）、排序按钮与“添加”菜单；正文按“已安装”“内置能力”“需要处理”“最近操作”分区，使用双列扁平列表行、计数胶囊、“显示全部”展开与刷新按钮。已安装与最近操作默认各预览 4 / 2 行，搜索时展示全部匹配项。
- **平级视图切换。** 插件详情、添加插件、内置能力与错误日志均为目录内的独立视图，带内容返回按钮与顶栏 Breadcrumb；目录的搜索/筛选/展开/排序状态在进入详情后保持。切换视图时滚动回到顶部并把焦点移到新视图标题。
- **添加与安装。** 安装来源不再常驻首页；“添加”菜单提供来源安装、错误日志与刷新。添加视图使用左侧来源表单与右侧检查预览，清单检查后展示兼容性、将安装的组件与宿主入口。来源草稿和检查结果继续由现有 controller 管理；安装成功后仅在用户仍停留于添加视图时回到目录、展开已安装并标记新插件；已安装插件的更新固定使用该记录自身来源，不会被添加视图草稿重定向；操作错误仅在发起它的视图（插件详情按插件区分）展示。安装/更新/移除仍由 main 原生确认。
- **需要处理只保留未解决项。** 目录、菜单计数与日志视图共用同一 issue 集合，合并全部激活错误与未解决的操作错误；同一动作的后续尝试、同一插件/来源的后续成功生命周期操作（例如更新失败后成功移除、启用失败后成功批准构建或安装）会解除旧失败标记，完整历史仍保留在操作记录中。记录视图展示全部 receipt，失败记录默认展开并保留重试。
- **复用既有能力组件。** 插件详情的设置槽位仅在渲染器确实注册了设置 slot 时渲染 `PluginSettings`，避免出现空“设置”标题；资源与日志继续使用 `SettingsDetails` 与 `ResourcePreview`，内置能力详情直接承载 `general` 的浏览器与 Skills 设置组件。
- **保持边界与视觉。** 不新增 IPC、存储字段或权限；继续使用共享 `Button`、`Input`、`Switch`、`DropdownMenu`、`Disclosure` 与既有 token，仅新增 `plugin-*` 布局样式；受影响的插件激活错误、重试、取消操作、待批准构建与资源预览路径保持可达。

## 替代方案

- **继续在设置分类页内改造样式**：改动最小，但无法得到目录式扫描与独立添加/日志视图，不采用。
- **把插件改成 `/plugins` 顶级路由并移除设置分类**：会改变现有侧栏链接、测试与设置分类导航契约，收益仅是路径外观，不采用。
- **照搬远程市场与组织分区**：Twilight 没有插件市场目录数据，会引入假功能与新的后端契约，不采用。
- **为插件页引入独立视觉主题**：会与现有设置页、顶栏和明暗主题割裂，不采用。

## 后果

- 正向：插件安装、发现已安装项、进入详情与处理失败记录的路径更短；列表密度与分区层级更清晰；添加预览和内置能力详情更完整；新增样式保持 Twilight 中性视觉。
- 成本与风险：Renderer 插件管理拆分为目录数据投影、目录、添加、详情、内置、日志、receipt 与 workspace 状态模块；[ADR-0023](0023-local-settings-detail-pages.md) 中关于设置分类内插件布局与插件详情骨架的部分由本 ADR 更新，详情 Breadcrumb 外壳、设置槽位与原生确认不变量不变。
- 不变量：信任边界、原生确认、来源检查/安装/更新/启停/移除/构建许可与设置写入仍走现有 IPC 与授权路径；插件激活错误与操作失败可重试；取消操作与 orphan 操作记录保持可达；内置浏览器与 Skills 设置行为不变。

## 验证

`apps/renderer/test/plugin-manager-model.test.ts` 与 `apps/renderer/test/browser/{plugin-workspace,plugin-settings,plugin-client-state,workspace-sidebar,settings-pages}.test.tsx` 覆盖未解决错误的跨动作消解与跨目标隔离、进行中/未确认生命周期操作不消解旧失败、目录筛选/排序/搜索/展开、添加菜单与检查安装、安装等待期间离开不强制跳转、详情来源隔离与更新/移除、插件详情错误作用域、scope 变化重置、内置能力宿主、错误与日志重试清理、`SettingsPage` 面包屑同步以及自动化 WCAG A/AA 检查。门禁：`pnpm lint`、`pnpm check:architecture`、`pnpm typecheck`、`pnpm build`、`pnpm test`、`pnpm check:maintainability`、`pnpm check:duplication`、`pnpm check:docs`。
