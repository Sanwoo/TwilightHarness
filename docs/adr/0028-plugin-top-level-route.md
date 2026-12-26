# ADR-0028: 插件工作区独立为顶级路由

- 状态：已接受；外部插件契约与数据模型部分由 [ADR-0030](0030-agent-plugins-portable-runtime.md) 取代
- 日期：2026-12-25
- 影响范围：`apps/renderer/src/app/router.tsx`、`apps/renderer/src/app/routes.tsx`、`apps/renderer/src/plugins/plugin-page.tsx`、`apps/renderer/src/plugins/plugin-manager*.{ts,tsx,css}`、`apps/renderer/src/settings/settings-page*.tsx`、`apps/renderer/src/settings/settings-detail-breadcrumb.tsx`、`apps/renderer/src/workbench/workspace-sidebar*.tsx`、`docs/modules/renderer.md` 与相关浏览器测试；部分取代 [ADR-0025](0025-plugin-directory-workspace.md) 的入口约定。

## 背景

ADR-0025 将插件管理改造成目录式工作区，同时为了 URL 兼容暂时保留 `/settings?tab=plugins` 作为设置分类，并由 `SettingsPage` 特判隐藏设置分类导航。这留下了重复且不一致的入口：侧栏顶部有「插件」快捷入口，本机设置分类中又有「插件」；从设置分类进入后设置导航消失，面包屑仍显示“本机设置 > 插件”，与页面的独立工作区定位冲突。

## 决策

- **顶级 `/plugins` 路由**：在应用路由下注册 `/plugins`，由 `PluginsPage` 提供工具栏（侧栏触发器、标题与 Breadcrumb）并按 `scopeId/generation` 重新挂载 `PluginManagerPanel`；路由使用 `lazyContent` 按需加载，避免把插件工作区打入设置页 bundle。
- **单一入口**：侧栏「插件」直接链接 `/plugins` 并以 `/plugins` 作为激活态；从本机设置分类、`SettingsPage` 及其 tabs 中移除插件分类和特判；设置页始终显示设置分类导航。
- **兼容旧地址**：访问 `/settings?tab=plugins` 时通过 `replace` 重定向到 `/plugins`，不保留重复页面；旧快捷链接仍可用且不会增加历史栈。
- **层级 Breadcrumb**：插件目录显示 `插件`，详情/添加/内置/日志显示可返回目录的 `插件 > 当前视图`，不再出现“本机设置”父级。共享 Breadcrumb provider 支持无注册时的 fallback 项，插件页面在首帧即显示正确的根路径。
- **不变量**：插件数据读取、操作授权、原生确认、`scopeId/generation` 隔离、插件详情设置槽位与内置浏览器/Skills 设置行为不变；不新增 IPC 或存储字段。

## 替代方案

- **继续把插件作为设置分类并保留特判**：保留旧 URL 契约，但重复入口、设置导航消失与面包屑误导仍然存在，不采用。
- **移除侧栏快捷入口，只保留设置分类**：减少一个入口，但把高频的插件管理埋进设置且仍需要在设置壳内做特判，不采用。
- **不保留旧地址重定向**：实现更少，但会破坏历史链接和可能的书签；使用一次 `replace` 重定向成本很低，不采用此方案。

## 后果

- 正向：侧栏与设置职责清晰，本机设置只包含真正的设置分类；插件路由可独立懒加载，首屏与设置页 bundle 更小；面包屑符合真实层级。
- 成本与风险：新增一个顶级路由和页面壳；旧地址需要通过重定向兼容；侧栏激活态从查询参数改为路径匹配，测试和文档需同步。
- 不变量：设置分类/详情路由及 Breadcrumb 协同行为不变；插件页的状态重置、错误重试、安装/更新/移除与设置写入仍走既有 controller 与 IPC。

## 验证

`apps/renderer/test/browser/plugin-workspace.test.tsx` 覆盖实际 `appRoutes` 的 `/plugins` 路由注册与懒加载页面、页面工具栏/各子视图 Breadcrumb、旧 `/settings?tab=plugins` 重定向（保留其他查询参数且使用 `replace`）与 scopeId/generation 变化重置；`workspace-sidebar.test.tsx` 覆盖侧栏链接与匹配路径变体激活态；`settings-pages.test.tsx` 断言设置分类不再包含插件。门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`。
