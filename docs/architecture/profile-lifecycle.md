# 生命周期：Application / Profile / Runtime / Window / Quit

## Application 状态机

`app/lifecycle/app-state-machine.ts` 以纯转移表管理应用阶段：

```mermaid
stateDiagram-v2
  [*] --> starting
  starting --> ready: ready
  starting --> quitting: quit-begin
  ready --> quitting: quit-begin
  quitting --> draining: drain
  quitting --> ready: cancel-quit
  draining --> failed: fail
  draining --> exited: exit
  failed --> ready: cancel-quit
  failed --> exited: exit
  quitting --> exited: exit
```

- `quitting` 为 true 覆盖 `quitting / draining / failed`；窗口创建、草稿准备与确认期间拒绝新操作。
- 退出失败保留已完成步骤（`LifecycleRegistry.completedCount()`），重试从失败步骤继续；取消退出回到 `ready`。
- 强制退出仍运行 finalizer（例如 outbound proxy、生命周期清理），随后 `exit`。

## Profile 状态机

`profile/profile-state-machine.ts` 将原先分散的 `phase / connection / quitting / retiringRuntime / taskCloseStarted` 收拢为一个显式状态对象：

```mermaid
stateDiagram-v2
  [*] --> closed
  closed --> opening: open
  opening --> ready: activated
  opening --> closed: close-complete
  ready --> suspended: suspended
  suspended --> ready: activated
  suspended --> suspended: suspended
  ready --> recovering: recover-start
  suspended --> recovering: recover-start
  recovering --> recovering: recover-start
  recovering --> ready: activated
  ready --> closing: close-start
  suspended --> closing: close-start
  recovering --> closing: close-start
  opening --> closing: close-start
  closing --> releasing: release-start
  closing --> closed: close-complete
  releasing --> closed: close-complete
```

正交字段：

- `connection: online | sleeping | lost`：挂起/唤醒/运行时丢失都会记录；`lost` 必须显式 `recover()`，不能自动恢复。
- `quitting`：只阻止新准入，不改变资源所有权。
- `retiringRuntime`：恢复期间替换 Runtime 时的重入保护。
- `taskCloseStarted`：恢复中 `taskControl.close()` 已启动但可能未完成，用于在冻结存储失败后补齐清理；`close-complete` 重置。

非法转移直接抛错，避免静默漂移。对应测试：`apps/desktop/test/profile-state-machine.test.ts`、`apps/desktop/test/lifecycle-registry.test.ts`。

## 生命周期注册表

`app/lifecycle/registry.ts` 支持：

- `register(order, name, stop)`：兼容既有跨域统一顺序（`quitOrder`）。
- `registerService({ id, scope, order, dependencies, stop, finalize })`：声明式服务；按 order 优先、依赖约束做拓扑排序。
- 幂等重试：失败步骤保持为第一个未完成项；已成功步骤不重复执行。
- 重复 id、自依赖、未知依赖、循环依赖均在运行前拒绝；运行开始后禁止继续注册。
- `finalize` 在有序 stop 之后即使强制退出也会执行。

## Profile 恢复语义

1. 校验请求 scope/generation 与当前 scope 或已保存的 recovery scope 一致。
2. `quiesce('recover')` 按序停止服务并记录已完成项；冻结存储；退休旧 Runtime（`retiringRuntime`）。
3. `storage.reconcile()` 核对磁盘、重新分配 scope/generation、修复中断任务。
4. 重新装配服务并 `activate`：恢复浏览器交接、启动新 Runtime、重连 TaskController、恢复日程驱动。

## 窗口重建

关闭窗口只隐藏或退出应用；Renderer 崩溃重建只替换窗口及其 IPC sender 绑定，Profile 与 Runtime 不在窗口生命周期内。`main-window.ts` 的 `state.disposeWindowIpc` 清理由 `createIpcRegistration` 拥有的 handler。

ADR：[ADR-0003](../adr/0003-profile-scope-generation-lifecycle.md)
