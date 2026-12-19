# ADR-0001: 进程模型与信任边界

- 状态：已接受
- 影响范围：`main.ts`、`preload.ts`、`platform/ipc/`、所有 IPC 领域

## 背景

Renderer 渲染不可信内容（模型输出、HTML/PDF、插件界面）；权限、存储与确认必须留在 main，不能交给 Renderer 或 Pi Runtime 直接执行。

## 决策

- 保持 Electron main / preload / sandboxed renderer / Pi Runtime utility process 的现有模型。
- Preload 仅暴露固定 `DesktopBridge` 方法与 DTO 校验；不暴露任意 channel 或 `ipcRenderer`。
- IPC 边界（`platform/ipc/ipc-registration.ts`）校验 sender、senderFrame、可信 URL、参数个数并脱敏错误。
- 不可信预览使用无 preload 的独立沙箱窗口；`window.open`、导航与 webview 附加默认拒绝。
- 领域不引用 `app/`；仅 `*-ipc.ts` / `*-preload.ts` 适配器可调用 `app/privileged-actions/`。

## 不做什么

不重写 Electron 进程模型，不引入微服务，不将信任决策下放到 Renderer。

## 后果

- 正向：所有本地权限有单一 main 侧可信判断点。
- 成本：跨进程调用需通过 schema 与 sender 校验；Renderer 端不能使用 Node API。
- 不变量：`Platform check`（`pnpm check:architecture`）与 IPC 边界测试必须持续通过。

## 验证

`pnpm check:architecture`、`ipc-boundary-guards.test.ts`、`ipc-contracts.test.ts`。
