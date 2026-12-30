# 模块：app（组合根）

**责任范围**：启动编排（`main.ts`）、窗口/IPC 注册、应用与 Profile 生命周期、退出流程、可信确认实现、授权动作组装与 Profile 服务装配。
**不拥有**：业务规则（在 `kernel/policy` 与领域模块）、持久化格式细节（`storage`）、平台适配（`platform`）。

## 公开边界与端口

- `main.ts` / `bootstrap.ts`：`main.ts` 只调用 `bootstrapDesktop()`；`bootstrap.ts` 负责启动编排与 `allowFakeModel` / preload / 测试 IPC 接缝，正式默认不启用 fake。
- `preload.ts` / `app/ipc/desktop-preload.ts`：正式 preload 经 `createDesktopBridge()` 暴露固定桥（无 `testHarness`）；测试 Harness preload 位于 `apps/desktop/test/harness/`，经测试脚本构建到 `.harness/`。preload 经 esbuild 压缩并保留名称，见 `apps/desktop/scripts/build-preload.ts`。
- `app/profile-controller.ts`：Profile 生命周期实现，实现 `kernel/contracts/controller.ts` 的 `ProfileController`。
- `app/profile-resources.ts`：唯一组装完整 `ProfileResources` 的地方；领域只接收窄 facet。
- `app/lifecycle/registry.ts`：跨域退出顺序与依赖。
- `app/guarded-operation.ts`：泛型 guarded operation 管线。
- `app/diagnostics.ts` / `diagnostics-log.ts` / `diagnostics-menu.ts`：有界脱敏诊断快照、JSONL 日志轮转与原生查看/导出入口；`platform/ipc/ipc-observer.ts` 只汇报 IPC 拒绝/失败计数。
- 领域 `*-ipc.ts` 适配器可调用 `app/privileged-actions/`；非适配器禁止导入 `app/`。

## 依赖方向

`app → domains / storage / platform / profile / kernel`；不得被非适配器领域反向导入。`kernel/contracts` 对领域只允许 `import type`。

## 拥有的数据/生命周期

App 状态机、窗口引用、ProfileController、主服务（插件宿主、Runtime resolver、process host、native、speech、storage）、Profile 生命周期状态机。

## 核心不变量与失败模式

- 启动失败逆序清理已创建资源；退出失败保留游标可重试/取消/强制 finalize。退出失败同时记录脱敏 `quit_failure` 诊断事件。
- 单实例锁与 host profile 解析发生在 ready 前；测试 userData 必须在临时目录前缀下。
- `--background`/`--hidden` 在存在托盘或 macOS Dock 恢复入口时以无窗口方式进入 ready；托盘创建失败在非 macOS 回退创建可见窗口，macOS 保留 Dock fallback；托盘/Dock/`second-instance` 经 `restoreWindow` 创建或显示窗口。托盘菜单提供可选“登录时启动（后台）”。有启用日程且无可用窗口时退出确认 fail-closed（取消退出），不为了弹窗新建窗口；详见 [ADR-0037](../adr/0037-schedule-agent-management-background-and-api-management.md)。
- 诊断只记录固定 token 字段与计数；任何路径/凭据/自由文本被替换为 `redacted`；诊断或日志写入失败绝不阻塞启动、IPC 或退出。
- 启动首屏不等待内置运行环境自检；`AppLayout` 异步挂载全局运行环境横幅，仅在内置运行环境真正失败时提示修复/取消，不把应用 Runtime 或进程沙箱状态混入同一修复入口（见 [ADR-0044](../adr/0044-runtime-resources-startup-self-check.md)）。
- IPC 只绑定可信窗口与文档，重复 dispose 幂等；Harness IPC disposer 与普通窗口 IPC 同一生命周期释放。
- 正式装配拒绝 fake 运行，旧 fake 任务/来源的继续、分支与自动化执行在 main 侧拒绝；Profile 打开/恢复时的中断修复、问题与审批清理以及退出清理跳过旧 fake 任务与会话；Harness 才开启测试替身。详见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)。

## 测试与扩展

`lifecycle-registry.test.ts`、`guarded-operation.test.ts`、`ipc-boundary-guards.test.ts`、`ipc-confirmation.test.ts`、`profile-state-machine.test.ts`、`lifecycle` 状态机测试。
新增授权动作放 `kernel/policy` 纯策略 + `app/privileged-actions` 组装，并同步权限矩阵与确认测试。

文档：[架构总览](../architecture/overview.md)、[授权](../architecture/authorization.md)、[生命周期](../architecture/profile-lifecycle.md)。
