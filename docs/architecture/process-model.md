# 进程模型与信任边界

```mermaid
flowchart LR
  R[Renderer<br/>React UI] -->|window.harness 固定方法| P[Preload<br/>sandbox + contextIsolation]
  P -->|ipcRenderer.invoke| M[Main<br/>权限、存储、任务控制]
  M <-->|请求 / 确认 / 持久确认| U[Pi Runtime utility process]
  M --> FS[(Profile 目录)]
  M --> W[独立沙箱预览窗口<br/>无 preload / 无桥]
```

## 职责

| 进程/上下文 | 职责                                                                            | 禁止                                                             |
| ----------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Renderer    | 渲染界面、持有查询缓存与临时 UI 状态、调用 typed desktop client                 | 直接访问 Node/Electron；访问 `window.harness` 以外的 IPC；自审批 |
| Preload     | 向主 frame 暴露固定 `DesktopBridge`；校验输入/输出 DTO                          | 暴露任意 channel 或 `ipcRenderer`；暴露审批决策接口              |
| Main        | 校验 sender、DTO、Profile scope/generation 与权限；持有存储、确认窗口、任务控制 | 信任 Renderer 自报的权限字段；泄露 backend 路径/凭据/cause       |
| Pi Runtime  | 模型与工具循环；通过受限协议请求 main 能力与持久确认                            | 直接写业务存储或绕过 guarded operation                           |
| 预览窗口    | 渲染不可信 HTML/PDF，无 preload                                                 | 进入带桥主文档或获得本地权限                                     |

## 约束

- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。
- `ipc-registration.ts` 校验 `event.sender`、`senderFrame`、可信文档 URL 与参数个数；错误在边界脱敏，只有 `LocalOperationError` 文案可公开。
- `window.open`、主 frame 导航、子 frame 导航与 webview 附加默认拒绝；权限请求仅允许可信主文档音频。
- `src/preload.ts` 只在 `process.isMainFrame && process.sandboxed && process.contextIsolated` 时暴露固定 `DesktopBridge`；正式 preload 不包含 `testHarness`。独立 Harness preload 位于 `apps/desktop/test/harness/preload.ts`，由测试脚本构建到 `.harness/`，只增加固定窄测试通道与标记，不进入产品构建或安装包。
- 预览窗口由 main 创建并套用 `installPreviewWindowPolicy`，不加载 preload。

对应 ADR：[0001](../adr/0001-process-and-trust-boundaries.md)、[0002](../adr/0002-main-owned-trusted-confirmation.md)、[0008](../adr/0008-platform-adapters-and-sandbox.md)、[0014](../adr/0014-formal-model-only-and-test-harness.md)。
