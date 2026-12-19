# Renderer 状态与数据流

## 状态归属

| 数据类型        | 归属                                                                                 | 刷新/生命周期                                                                |
| --------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| main 已提交状态 | TanStack Query 缓存（`app/query-client.ts` / `useLocalQuery`）                       | 仅由 `main` 提交后的 scope/notice 或显式失效驱动；禁止网络、焦点、重连启发式 |
| 纯 UI 临时状态  | feature 内 Zustand slice 或组件 state                                                | 组件卸载或 profile epoch 清理                                                |
| 复杂交互        | 显式 controller / reducer / state machine                                            | 例如 conversation history reader、拖拽/预览生命周期                          |
| 桌面桥访问      | `app/clients/{desktop-bridge,app,settings,sessions,resources,automation,plugins}.ts` | 组件不得直接引用 `window.harness`，只从自身领域客户端导入                    |

```mermaid
flowchart LR
  main[main committed state] -->|notice / snapshot| store[Zustand local view]
  store --> query[TanStack Query cache]
  query --> hooks[feature query hooks]
  hooks --> ui[React components]
  events[DOM events] --> controller[explicit controller]
  controller --> query
  controller --> ui
  ui --> client[typed desktop client]
  client -->|preload bridge| ipc[main IPC]
```

## 约束

- query key 必须包含 domain + scopeId + generation（`localQueryKey`），避免跨 Profile/Runtime generation 串数据。
- 通知只提示刷新；读取后核对 sequence，期间变化则重新读取。
- 读取默认 `staleTime: Infinity`、`gcTime: 0`、无网络重试；取消只取消不再被观察的查询。
- 不把 Electron 事件或原始 `window.harness` 暴露到组件层。
- effect 仅绑定外部事件/DOM；禁止 effect 间互相读写状态的长链。当前已清零 `eslint-disable` 豁免；新增禁用注释会被 `pnpm check:comments` 拒绝。

## 复杂流程模板

- 对话历史：`conversation-history-controller.ts` + reader 模块。
- 草稿/附件：`structured-drafts.ts`、`chat-attachment-state.ts` 作为状态模型，组件渲染事件结果。
- 资源预览：`resource-preview.tsx` 容器 + `html-preview.tsx` / `spreadsheet-preview.tsx` 等展示子组件，通过预览窗口客户端访问能力。

ADR：[ADR-0007](../adr/0007-renderer-state-and-query-architecture.md)。
