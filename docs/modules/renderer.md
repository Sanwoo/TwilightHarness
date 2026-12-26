# 模块：Renderer（apps/renderer）

**责任范围**：React 工作台与设置界面、查询缓存投影、显式交互 controller、桌面客户端访问、插件客户端运行时、可访问性与主题。
**不拥有**：权限判断、持久化、执行控制（全部在 main）。

## 结构

- `src/app/`：路由、布局、providers、错误边界、`query-client.ts`、`clients/desktop-client.ts`、`local-state.ts`。
- `src/settings/`：模型、MCP、Web、Native、Speech、Skill、执行设置与本地资源面板。设置页统一采用单列 `720px` 的列表 → 选择 → 详情布局；分类为应用权限、本地资源、执行与运行、模型、网页检索、MCP 服务、通用偏好。执行设置、Node 程序调用与运行环境归入“执行与运行”，进程沙箱作为“运行环境”页内的诊断区块，本地语音输入从“本地资源”进入。插件工作区是顶级 `/plugins` 页面（侧栏「插件」快捷入口直达，旧 `/settings?tab=plugins` 地址兼容重定向），包含目录、插件详情、添加插件、内置能力与问题诊断视图；插件页展示的是 Agent Plugins/Codex 外部插件（Skills、MCP servers、兼容性与不支持项），内置能力入口保持独立；详见 [ADR-0025](../adr/0025-plugin-directory-workspace.md)、[ADR-0028](../adr/0028-plugin-top-level-route.md)、[ADR-0029](../adr/0029-plugin-diagnostics-instead-of-history.md) 与 [ADR-0030](../adr/0030-agent-plugins-portable-runtime.md)。
- 设置页的详情视图统一复用单列 `720px` 与通用 `settings-*` 详情骨架（层级 Breadcrumb、标题、分节、设置行、键值行、折叠详情与危险操作区），模型仅保留模型条目、压缩覆盖、目录状态与模型选择器等专用样式。详情页 Breadcrumb 由 `SettingsPage` 外壳统一渲染在工作区顶栏，只表达真实层级路径，父级可点击返回当前分类根视图，当前页使用 `BreadcrumbPage`；详情内容区不重复渲染 Breadcrumb，列表行与 `model-entry` 不使用 Breadcrumb，语音设置弹窗无返回导航时也不显示 Breadcrumb。模型目录与模型参数分开呈现，未保存服务显示“获取模型列表”、已保存服务只保留目录刷新；本地项目将文件清单与项目草稿收进折叠区；本地语音将配置保存合并入准备/校验主操作；网页检索、MCP 与插件的冲突/错误上移、状态去重、共享资源与插件资源折叠，MCP 创建后不再在详情切换传输方式；进程沙箱并入运行环境页。详见 [ADR-0019](../adr/0019-settings-simplification.md)、[ADR-0022](../adr/0022-execution-settings-secondary-pages.md)、[ADR-0023](../adr/0023-local-settings-detail-pages.md)；插件页布局、详情组织、独立入口与问题诊断收敛由 [ADR-0025](../adr/0025-plugin-directory-workspace.md)、[ADR-0028](../adr/0028-plugin-top-level-route.md)、[ADR-0029](../adr/0029-plugin-diagnostics-instead-of-history.md) 更新。
- 共享 UI 入口：`@workspace/ui/components/*` 保持 shadcn/ui 官方 `new-york` 源码（仅 sidebar 为满足单文件 300 行门禁拆分为同目录模块并按官方源码同步，且骨架占位宽度固定为 `70%` 以满足 React 纯度门禁），不在组件内保留项目定制；项目复合能力位于 `@workspace/ui/composites/*`：`select-control`（选项驱动 Select 封装）、`disclosure`（统一 Collapsible 折叠、`data-state`/`aria-expanded` 与 chevron）、`settings-breadcrumb`（详情页层级路径）、`sidebar`（折叠 offcanvas 的 inert 可访问性包装）、`tooltip-hint`（带独立 Provider 的图标/动作提示）与 `resizable`（透传类型）。模型选择器使用官方 `Command`（`cmdk`）实现分组过滤与键盘选择；设置页与配置表单中的折叠统一经 `Disclosure`/`Collapsible`，不再使用原生 `<details>`；列表行/服务行使用官方 `Item` 与 `Button` 组合。会话删除的 8 秒撤销与失败提示经 `AppLayout` 挂载的官方 Sonner `Toaster` 展示，应用根下可统一调用 `toast`，并保留 `role="status"`/`role="alert"` 与延迟删除 store 语义。
- `src/workbench/`：会话与对话、execution 面板、资源预览（表格预览使用 `@tanstack/react-virtual` 虚拟化滚动，保留合并单元格/冻结行列/键盘导航与可访问性）、Markdown、workspaces、sessions。
- `src/automation/`：日程/Job/Workflow 面板与编辑器。
- `src/plugins/`：插件管理面板、目录数据投影、目录/详情/添加/内置/问题诊断视图、workspace 状态 hooks 与插件客户端运行时；目录仅展示已安装、内置能力与需要处理的问题，不展示成功操作流水，插件详情不嵌入操作记录；问题诊断视图上方保留未解决问题与重试，并展示保留凭据摘要/清除操作与持久化的 Hook 诊断（合并次数、时间、截断的不可信失败输出），原始收据在默认折叠的“全部操作记录”诊断区按需展开；main 侧 receipts 继续用于幂等、恢复与重试，后续保留/压缩策略另行评审；Agent Plugins 记录展示兼容性与不支持项、interface 元数据与 MCP 连接状态，添加预览展示固定组件与运行边界，移除区提供显式 PLUGIN_DATA 清理勾选，不展示已移除的宿主入口或客户端入口。`plugin-manager.css` 提供中性的 `plugin-*` 布局样式并复用共享 `Button`/`Input`/`Switch`/`DropdownMenu`/`Disclosure`。内置能力详情的设置槽位仅在渲染器注册了设置 renderer 时展示，内置浏览器与 Skills 设置直接承载现有组件，外部 Agent Plugins 不挂载客户端设置槽位；`declarative-schema.ts` / `declarative-setting*.tsx` 按 schema 渲染简单对象设置表单，复杂/空 schema 回退 JSON，并复用 revision 冲突与重新读取流程。
- `src/hooks/`、`src/styles/`：共享 hooks 与 token/全局样式。
- `test/browser/`：Vitest + Playwright Chromium 浏览器测试；`test/*.test.ts`：Node 单元测试。

## 状态规则

- main 已提交状态只进 TanStack Query（key = domain + scopeId + generation），由 notice/显式失效刷新，禁止 focus/network/reconnect 启发式。
- 纯 UI 状态用 Zustand/组件 state；复杂流程用 controller/reducer（如 conversation history）。
- 组件不直接访问 `window.harness`，统一经 `app/clients/` 按领域拆分的 typed desktop client（`desktop-bridge.ts` 为唯一桥访问核心；`desktop-client.ts` 仅保留全桥兼容 facade）。`pnpm check:architecture` 以 AST 检查强制仅 `desktop-bridge.ts` 可访问 `window.harness`，且禁止 Renderer 运行时导入 `electron`/`node:*` 或跨 workspace 深层相对导入；`isTestHarness()` 仅读取 Harness preload 的 `testHarness.marker`。
- 新会话没有模拟模式选择器：缺少可用模型时在新会话页展示连接引导面板（不渲染禁用输入框）并禁用创建，模型服务设置使用单列服务列表-服务选择-详情视图、常用服务预设、可折叠模型条目与搜索式模型 chip；侧栏顶部提供新会话、命令面板式搜索（按全部/会话/项目筛选标题与正文结果）、插件快捷入口与更多菜单，项目行在精细指针下只在悬停或键盘聚焦时显示项目内新建与按项目排序，触屏保持可见，排序持久化见 [ADR-0018](../adr/0018-per-project-session-sort.md)；旧 fake 任务在正式入口只读（禁用编辑/提交/Goal/日程/Fork/Job 取消），Harness 标记下保持测试可交互，且 Harness 中新会话/分支任务创建统一经窄 `testHarness.createFakeTask` 通道完成；旧草稿加载清理 mode。应用壳在本地快照与偏好就绪后输出 `data-app-ready="true"` 作为稳定可交互标记。项目入口以本地文件夹为准：首页、侧边栏与设置页共用“打开文件夹”流程，路径与授权仍由 main 产生并确认，见 [ADR-0015](../adr/0015-folder-anchored-project-entry.md)。网页检索设置默认走 OpenCode keyless 免费搜索，填写自备搜索 API 后默认使用自备，自备不可用时自动降级免费搜索；支持 Anthropic Messages、OpenAI Responses、官方 provider API 和自定义 HTTP 服务，见 [ADR-0017](../adr/0017-open-web-search-and-custom-search-provider.md)。会话删除在侧边栏菜单确认后立即隐藏并提供 8 秒撤销，超时才由 main 执行物理删除与失败回滚，见 [ADR-0016](../adr/0016-permanent-session-delete.md)。见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。

## 测试入口

`pnpm --filter @workspace/renderer test:unit`、`pnpm --filter @workspace/renderer test:browser`、`pnpm --filter @workspace/renderer test:coverage`、`pnpm test:workbench`。

文档：[Renderer 状态](../architecture/renderer-state.md)、[ADR-0007](../adr/0007-renderer-state-and-query-architecture.md)。
