# ADR-0007: Renderer 状态归属与查询架构

- 状态：已接受
- 影响范围：`apps/renderer/src/app/`、`workbench/`、`settings/`、`automation/`、`plugins/`

## 背景

Electron 本地 IPC 无网络语义，但通知、窗口重建与迟到响应可能让组件状态陈旧或互相覆盖；组件直接访问 `window.harness` 分散入口与错误处理。

## 决策

- main 已提交状态只进入 TanStack Query 缓存；key 包含 domain + scopeId + generation；只由提交通知与显式失效刷新，禁止 focus/reconnect/network 启发式。
- 纯 UI 状态用 Zustand slice 或组件 state；复杂交互使用显式 controller/reducer。
- 所有桌面桥访问集中在 `app/clients/desktop-bridge.ts`（按领域拆分的客户端均经它访问 `window.harness`）；组件与 feature hook 不直接引用 `window.harness`。
- preload 完成 DTO 校验；Renderer 客户端不重复 schema 校验，只负责领域封装与错误归整。
- 读取后核对同时代 epoch/sequence；Profile 清空或切换时清理缓存。

## 不做什么

不引入远程状态服务器；不为本地 IPC 添加轮询或焦点刷新。

## 后果

- 正向：数据刷新可预测，交互竞态集中到 controller 测试。
- 成本：新增查询必须声明 scope/generation key 与失效路径。
- 不变量：任何隐藏窗口/重建/错过通知后都能从 main 快照恢复。

## 验证

Renderer 浏览器测试（`test/browser/*.test.tsx`）、`pnpm check:comments`（禁止未登记桥访问/豁免）、`apps/renderer/test/conversation-history-controller.test.ts`。
