# ADR-0008: 平台适配器、IPC 基础设施与沙箱

- 状态：已接受
- 影响范围：`platform/`、`storage/`、`capabilities/native/`、`capabilities/browser/`

## 背景

Windows ConPTY、macOS/Linux 进程、打包资源与 Electron API 差异需要隔离；同时领域 IPC 需要统一的注册与错误边界，但不能让领域依赖组合根。

## 决策

- 平台差异留在 `platform/` 与对应适配器；worker 资源通过 `platform/resources/packaged-resources.ts` 单点声明。
- IPC 注册与 preload 校验基础设施位于 `platform/ipc/`；可信文档/窗口策略位于 `platform/electron/window-policy.ts`。
- 领域 IPC 文件（`*-ipc.ts`）作为适配器可调用 `app/privileged-actions/`；其余领域文件禁止引用 `app/`。
- 打包平台元数据由 `packaging-platforms.ts` / `packaged-dependencies.ts` 单表驱动；审计脚本验证打包内容。
- Windows 沙箱/ConPTY 行为通过独立 platform 测试或平台条件测试验证。
- 文件系统 canonical path 统一使用 `realpathSync.native()`（与 `fs/promises.realpath` 返回的长路径一致），授权、workspace containment 与插件/技能路径比较不得混用 Windows 8.3 短路径。
- Windows 子进程的 fd 7 控制管道使用 `'overlapped'` stdio，避免 `net.Socket` 在同步全双工管道上读写死锁。

## 后果

- 正向：领域逻辑可测试且不绑定 Electron 入口；平台条件不散落业务代码。
- 成本：新增跨平台能力需放在 `platform/` 并提供 fake 单测。
- 不变量：`pnpm check:architecture` 拦截图层违规；`platform/` 不反向依赖 `app/`。

## 验证

`pnpm check:architecture`、`packaging-target.test.ts`、`windows-sandbox.test.ts`、`ptc-result-transfer.test.ts`、`audit-package.ts`。
