# ADR-0040: 错误驱动的本机存储恢复入口

- 状态：已接受
- 日期：2026-12-28
- 影响范围：`apps/renderer/src/settings/local-resources*.tsx`、`apps/renderer/src/workbench/project-settings*.{ts,tsx}`、`apps/renderer/src/app/{layout,local-state,ipc-error,storage-recovery-state}.ts`、`apps/renderer/src/app/clients/desktop-bridge.ts`、`apps/desktop/src/platform/ipc/ipc-registration.ts`、存储恢复相关错误文案、文档与测试

## 背景

本机设置“本地资源”页此前常驻折叠区“本机存储与恢复”，提供“读取本地工作区”和“核对磁盘并恢复”两个按钮。正常启动或重新打开 Profile 时，主进程已经自动从磁盘读取已确认状态，并在启动对账中修复中断任务；自动通知也会驱动 `refreshLocalView` 刷新视图。运行时主进程仅在写入失败或磁盘漂移触发 `StorageRecoveryError` 时冻结存储，此时才需要用户显式调用 `recoverLocalStorage`（main `controller.recover`）。常驻的恢复区让用户误以为每次都要手动读取/核对，且恢复按钮藏在设置页，用户在任意页面遇到写入失败时看不到入口。

修复难点是 IPC 边界只允许透传脱敏后的消息文本：`StorageRecoveryError` 原本继承 `LocalOperationError` 的 `domainCategory='storage-recovery'`，但 `ipc-registration.ts` 包装成普通 `Error(message)` 后类别和名称丢失，Renderer 无法可靠识别错误类型。

## 决策

- **移除常驻恢复 UI。** 删除“本地资源”页的“本机存储与恢复”折叠区、“读取本地工作区”与“核对磁盘并恢复”按钮，以及 `LocalResourcesHomeProps` 上的 `onRefresh`/`onRecover`。保留 `refreshLocalView` 自动刷新和 `SettingsLoadingNotice` 的普通读取失败重试；正常运行时完全不显示恢复入口。`LocalResourcesSettings` 继续使用 `useLocalView` 与本地语音功能（本地资源页仅直接展示“本地语音输入”入口），项目设置已迁移至侧边栏项目设置对话框。
- **正常启动与重开继续自动加载。** 启动、重新打开 Profile、挂起恢复仍由主进程按既有流程从磁盘读取已确认状态并执行启动对账（修复中断任务、补齐历史等），不依赖设置页按钮。存储格式、原子写入、`onWriteFailure` 冻结、`recover()` 核对磁盘、不自动覆盖损坏磁盘等安全不变量全部保持不变。
- **仅显式 `StorageRecoveryError` 触发恢复 UI。** IPC 公共错误边界在脱敏消息的同时，仅对 `domainErrorCode(error) === 'storage-recovery'` 保留安全错误名称 `StorageRecoveryError`（不暴露 cause、路径、凭据或堆栈）；普通错误仍为固定 fallback 文案。Renderer 的 `ipcErrorCode` 只根据 Electron IPC 传输包装中的安全错误名称映射为 `'storage-recovery'`，不接受 Renderer 内未经 IPC 传输包装的普通/自定义 `error.name`，也不通过匹配中英文消息子串判断；`ipcErrorMessage` 继续去除包装与类名。
- **全局错误横幅捕获任意 IPC 操作失败。** `getDesktopBridge`/`createDesktopClient` 在桥调用返回的 Promise 拒绝时统一向 `useStorageRecovery` 上报 `storage-recovery` 类别（普通错误不改变该状态）。`AppLayout` 以与 Profile 错误一致的 `role="alert"`/`workspace-alert` 显示精简文案“本机存储写入失败，当前更改未保存。请检查磁盘空间或权限后重试。”和唯一按钮“重新加载本机数据”；非 `StorageRecoveryError` 不显示该横幅或按钮。主进程后台任务未发起 IPC 时不会主动推送该横幅，下一次主进程操作返回 `StorageRecoveryError` 时出现。
- **一次性恢复流程。** 点击按钮通过 `runLocal` 用当前有效 snapshot 的 `{ scopeId, generation }` 调用既有 `recoverLocalStorage` IPC（main `controller.recover`），恢复期间禁用按钮并显示“正在重新加载…”，`recovering` 守卫阻止重复请求；失败时保留旧 snapshot、错误状态与横幅并恢复按钮可用，便于重试；成功时清除错误/横幅并以 main 返回的新 `LocalSnapshot` 更新本地视图，scope/generation 变化沿用 `runLocal` 清理草稿、偏好、资源缓存并重新 hydrate。没有可用 snapshot 时不调用 IPC，提示“当前没有可用的本机数据，请重启应用后重试。”。主进程 scope/generation 校验、权限与恢复语义不变。
- **恢复相关文案同步。** 写入冻结/磁盘漂移/Profile guard/会话日志等用户可见提示改为检查磁盘空间或权限并重新加载本机数据，去掉已无对应按钮的“核对磁盘后恢复”“核对恢复”说法；内部错误 code/domainCategory 与安全校验保持。

## 替代方案

- **保留设置页常驻恢复区**：需要用户主动发现，且写入失败可能发生在任意页面，入口与错误状态脱节；已确认移除。
- **主进程通过 `LocalNotice` 主动推送恢复状态**：需扩展共享通知 schema/preload/renderer store，并覆盖各写入路径；IPC 错误名称传播即可在已发起操作时可靠触发，复杂度更低。
- **自动重试/自动恢复候选写入**：可能覆盖磁盘上未确认或被外部修改的内容，违反现有存储冻结安全不变量，放弃。
- **按错误消息匹配“本地保存/核对磁盘”等文案**：脆弱且受本地化影响，无法区分 `StorageRecoveryError` 与普通 `LocalOperationError`，放弃。

## 后果

- 正向影响：设置页更简洁，恢复入口只在真正需要时全局出现；错误类别传播可测试且不泄露内部细节；原有自动加载、对账与恢复安全边界保留。
- 成本与风险：后台任务未触发 IPC 的存储失败只能在下次操作或诊断中体现；恢复按钮依赖当前已加载 snapshot，无 snapshot 时需重启降级；Renderer 增加一个全局恢复状态和桥调用统一上报包装，需保持非 storage 错误不误触发。
- 必须保持的行为不变量与测试锚点：Renderer 本地资源页不渲染常驻恢复区；仅 `StorageRecoveryError` 显示横幅与按钮；`recoverLocalStorage` 使用当前 snapshot scope/generation，pending 禁用/不重复，失败可重试，成功清横幅并更新 snapshot/scope 清理，无 snapshot 不调用；桌面 IPC 边界保留安全名称但脱敏普通错误；`recoverLocalStorage` 仍注册并经 schema/scope 校验。

## 验证

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`；相关测试 `apps/renderer/test/ipc-error.test.ts`、`apps/renderer/test/browser/storage-recovery-banner.test.tsx`、`apps/desktop/test/guarded-operation.test.ts`、`apps/desktop/test/ipc-boundary-guards.test.ts` 与既有的 `profile-confirmation.test.ts`、`automation-api.test.ts` Profile recover 测试。文档：[storage-recovery](../architecture/storage-recovery.md)、[renderer](../modules/renderer.md)、[error-catalog](../reference/error-catalog.md)、[troubleshooting](../runbooks/troubleshooting.md)。
