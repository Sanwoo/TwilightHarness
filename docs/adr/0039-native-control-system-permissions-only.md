# ADR-0039: Native 控制仅依赖 macOS 系统权限

- 状态：已接受
- 日期：2026-12-28
- 影响范围：`packages/shared/src/capabilities/native.ts`、`apps/desktop/src/capabilities/native/*`、`apps/desktop/src/kernel/policy/native.ts`、`apps/desktop/src/app/privileged-actions/capabilities.ts`、`apps/renderer/src/settings/native-settings*`、`apps/renderer/src/workbench/resources/native-resource-parts.tsx`、文档与测试

## 背景

原 Native/CUA 实现除 macOS 系统权限（辅助功能与屏幕录制）外，还在 Profile 内使用 `native-permissions` DurableStore 按应用身份记录 `always`/Session `allow`/`deny`，在 `getApp` 无持久许可时触发 `native:application` 操作级审批，并在设置页提供“已授权应用”“检查应用身份”“授权范围”等逐应用授权 UI。该层增加了一套与 macOS 系统权限并行的白名单、撤销与存储失败冻结路径；本次确认移除它，只依赖 macOS 系统权限。

## 决策

- **唯一授权层**：Native 控制仅依赖 macOS 系统权限 `accessibility`（辅助功能）与 `screenRecording`（屏幕录制）。设置分类与页面统一命名为“系统权限”，保留权限状态检查、“请求权限”“系统设置”“刷新”，不提供冗余只读排查区；系统权限请求继续经 main 原生确认 `native-os-permission`（`requestNativeOsPermissionGuarded`）。系统权限未授予时 `screenshot`、`getState` 等操作继续拒绝。
- **移除应用级白名单与同意**：删除 `NativePermissionsSchema`/`NativePermissions`、`native-permissions` DurableStore 的读写、consent/revoke 输入与 IPC、`requestNativeConsentGuarded`、`nativeConsentConfirmation` 与 `native-consent` 确认类型、`native:application` 操作审批、`NativeStatus.applications`，以及设置页的已授权应用、应用身份检查、授权范围 UI。`getApp` 后无需应用同意即可选择并操作应用；Native 工具不再因应用未授权触发操作审批。
- **保留非白名单安全不变量**：会话/任务/scope guard、观察 60s TTL、坐标必须依赖精确截图、`authorizeImage` 与项目 fileAccess 校验、取消与 `NATIVE_EFFECT_UNKNOWN`、helper 生命周期与不重放、Renderer 不接触 helper 路径/命令。Native 工具描述说明依赖 macOS 系统权限，并保留先观察后输入、不可信应用内容等约束。
- **旧存储停止读写**：旧 `native-permissions.json` 不再读写，不迁移、不删除，也不进入任何新读取路径。

## 替代方案

- **保留逐应用白名单但默认允许所有应用**：仍需维护存储、撤销 UI 与失败冻结路径，且与“仅依赖 macOS 系统权限”目标冲突。
- **迁移旧白名单**：会把旧 Profile 的应用授权继续带入新模型，增加迁移风险与不必要的兼容层。

选择移除额外授权层，以 macOS 系统设置作为统一授权与撤销入口。

## 后果

- 正向影响：权限模型与 macOS 一致，设置页、IPC 与 Native 服务状态更简单；用户可在 macOS 系统设置中统一撤销权限。
- 风险与信任边界：授予系统权限后，提示词注入或误操作可观察、截图并控制任意本机应用，不再有按应用最小权限或拒绝列表；依赖系统权限状态、helper 运行边界以及观察 TTL、精确截图坐标、项目 fileAccess 等不变量降低误操作与数据外泄。
- 遗留：旧 Profile 目录中的 `native-permissions.json` 可能继续存在，但不再读取、不要求迁移或删除。

## 验证

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`；相关测试 `apps/desktop/test/native-service.test.ts`（无白名单直接选择/执行、系统权限拒绝、guard、图片授权、无 store）、`capability-authorization.test.ts`、`ipc-boundary-guards.test.ts`、`apps/renderer/test/browser/native-settings.test.tsx`。
