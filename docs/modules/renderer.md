# 模块：Renderer（apps/renderer）

**责任范围**：React 工作台与设置界面、查询缓存投影、显式交互 controller、桌面客户端访问、插件客户端运行时、可访问性与主题。
**不拥有**：权限判断、持久化、执行控制（全部在 main）。

## 结构

- `src/app/`：路由、布局、providers、错误边界、`query-client.ts`、`clients/desktop-client.ts`、`local-state.ts`。
- `src/settings/`：模型、MCP、Web、Native、Speech、Skill、执行设置与本地资源面板。
- `src/workbench/`：会话与对话、execution 面板、资源预览、Markdown、workspaces、sessions。
- `src/automation/`：日程/Job/Workflow 面板与编辑器。
- `src/plugins/`：插件管理面板与客户端运行时。
- `src/hooks/`、`src/styles/`：共享 hooks 与 token/全局样式。
- `test/browser/`：Vitest + Playwright Chromium 浏览器测试；`test/*.test.ts`：Node 单元测试。

## 状态规则

- main 已提交状态只进 TanStack Query（key = domain + scopeId + generation），由 notice/显式失效刷新，禁止 focus/network/reconnect 启发式。
- 纯 UI 状态用 Zustand/组件 state；复杂流程用 controller/reducer（如 conversation history）。
- 组件不直接访问 `window.harness`，统一经 `app/clients/` 按领域拆分的 typed desktop client（`desktop-bridge.ts` 为唯一桥访问核心；`desktop-client.ts` 仅保留全桥兼容 facade）。`pnpm check:architecture` 以 AST 检查强制仅 `desktop-bridge.ts` 可访问 `window.harness`，且禁止 Renderer 运行时导入 `electron`/`node:*` 或跨 workspace 深层相对导入；`isTestHarness()` 仅读取 Harness preload 的 `testHarness.marker`。
- 新会话没有模拟模式选择器：缺少可用模型时展示配置引导并禁用创建；旧 fake 任务在正式入口只读（禁用编辑/提交/Goal/日程/Fork/Job 取消），Harness 标记下保持测试可交互，且 Harness 中新会话/分支任务创建统一经窄 `testHarness.createFakeTask` 通道完成；旧草稿加载清理 mode。应用壳在本地快照与偏好就绪后输出 `data-app-ready="true"` 作为稳定可交互标记。见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。

## 测试入口

`pnpm --filter @workspace/renderer test:unit`、`pnpm --filter @workspace/renderer test:browser`、`pnpm --filter @workspace/renderer test:coverage`、`pnpm test:workbench`。

文档：[Renderer 状态](../architecture/renderer-state.md)、[ADR-0007](../adr/0007-renderer-state-and-query-architecture.md)。
