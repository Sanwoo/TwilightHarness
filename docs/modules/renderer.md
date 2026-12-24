# 模块：Renderer（apps/renderer）

**责任范围**：React 工作台与设置界面、查询缓存投影、显式交互 controller、桌面客户端访问、插件客户端运行时、可访问性与主题。
**不拥有**：权限判断、持久化、执行控制（全部在 main）。

## 结构

- `src/app/`：路由、布局、providers、错误边界、`query-client.ts`、`clients/desktop-client.ts`、`local-state.ts`。
- `src/settings/`：模型、MCP、Web、Native、Speech、Skill、执行设置与本地资源面板。设置页统一采用单列 `720px` 的列表 → 选择 → 详情布局；分类为应用权限、本地资源、执行与运行、模型、网页检索、MCP 服务、插件、通用偏好。执行设置、Node 程序调用、运行环境与进程沙箱归入“执行与运行”，本地语音输入从“本地资源”进入，内置插件设置展示在“插件”页。
- 设置主界面只展示权限预设、审批策略、提问超时等待（默认持续等待）与模型连接主路径；子代理上限/待办并行、模型身份与端点、模型上下文/输出与压缩覆盖、PTC 限额与模型重试/目录间隔均不占主路径（高级覆盖折叠或移除），见 [ADR-0019](../adr/0019-settings-simplification.md)。
- `src/workbench/`：会话与对话、execution 面板、资源预览（表格预览使用 `@tanstack/react-virtual` 虚拟化滚动，保留合并单元格/冻结行列/键盘导航与可访问性）、Markdown、workspaces、sessions。
- `src/automation/`：日程/Job/Workflow 面板与编辑器。
- `src/plugins/`：插件管理面板与客户端运行时；`declarative-schema.ts` / `declarative-setting*.tsx` 按 schema 渲染简单对象设置表单，复杂/空 schema 回退 JSON，并复用 revision 冲突与重新读取流程。
- `src/hooks/`、`src/styles/`：共享 hooks 与 token/全局样式。
- `test/browser/`：Vitest + Playwright Chromium 浏览器测试；`test/*.test.ts`：Node 单元测试。

## 状态规则

- main 已提交状态只进 TanStack Query（key = domain + scopeId + generation），由 notice/显式失效刷新，禁止 focus/network/reconnect 启发式。
- 纯 UI 状态用 Zustand/组件 state；复杂流程用 controller/reducer（如 conversation history）。
- 组件不直接访问 `window.harness`，统一经 `app/clients/` 按领域拆分的 typed desktop client（`desktop-bridge.ts` 为唯一桥访问核心；`desktop-client.ts` 仅保留全桥兼容 facade）。`pnpm check:architecture` 以 AST 检查强制仅 `desktop-bridge.ts` 可访问 `window.harness`，且禁止 Renderer 运行时导入 `electron`/`node:*` 或跨 workspace 深层相对导入；`isTestHarness()` 仅读取 Harness preload 的 `testHarness.marker`。
- 新会话没有模拟模式选择器：缺少可用模型时在新会话页展示连接引导面板（不渲染禁用输入框）并禁用创建，模型服务设置使用单列服务列表-服务选择-详情视图、常用服务预设、可折叠模型条目与搜索式模型 chip；侧栏顶部提供新会话、可展开搜索、插件快捷入口与更多菜单，项目行在精细指针下只在悬停或键盘聚焦时显示项目内新建与按项目排序，触屏保持可见，排序持久化见 [ADR-0018](../adr/0018-per-project-session-sort.md)；旧 fake 任务在正式入口只读（禁用编辑/提交/Goal/日程/Fork/Job 取消），Harness 标记下保持测试可交互，且 Harness 中新会话/分支任务创建统一经窄 `testHarness.createFakeTask` 通道完成；旧草稿加载清理 mode。应用壳在本地快照与偏好就绪后输出 `data-app-ready="true"` 作为稳定可交互标记。项目入口以本地文件夹为准：首页、侧边栏与设置页共用“打开文件夹”流程，路径与授权仍由 main 产生并确认，见 [ADR-0015](../adr/0015-folder-anchored-project-entry.md)。网页检索设置默认走 OpenCode keyless 免费搜索，填写自备搜索 API 后默认使用自备，自备不可用时自动降级免费搜索；支持 Anthropic Messages、OpenAI Responses、官方 provider API 和自定义 HTTP 服务，见 [ADR-0017](../adr/0017-open-web-search-and-custom-search-provider.md)。会话删除在侧边栏菜单确认后立即隐藏并提供 8 秒撤销，超时才由 main 执行物理删除与失败回滚，见 [ADR-0016](../adr/0016-permanent-session-delete.md)。见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。

## 测试入口

`pnpm --filter @workspace/renderer test:unit`、`pnpm --filter @workspace/renderer test:browser`、`pnpm --filter @workspace/renderer test:coverage`、`pnpm test:workbench`。

文档：[Renderer 状态](../architecture/renderer-state.md)、[ADR-0007](../adr/0007-renderer-state-and-query-architecture.md)。
