# 模块：profile

**责任范围**：Profile 目录定位与格式初始化（`directory.ts`）、Profile 生命周期状态机（`profile-state-machine.ts`）。
**不拥有**：Electron 窗口、Profile 服务创建（`app/profile-controller.ts`）与领域业务。

## 公开边界

- `directory.ts`：`hostProfile(argv)`、`localDirectory(userData, identity)`、`initializeProfile`、`LocalIdentity`。
- `profile-state-machine.ts`：`transitionProfileLifecycle` 纯函数与单实例状态机 harness。

## 数据与不变量

- Profile 名称来自 host 参数，不允许 Renderer 指定目录；目录名为 SHA-256。
- 空目录初始化写入 `store-format`（`wx`、`0600`）；`conversation-v1` 归档后重建；未知格式/缺 marker 保留并报错。
- 状态机相位与正交字段统一管理；非法转移抛错，不静默修正。

## 测试入口

`apps/desktop/test/profile-state-machine.test.ts`、`profile-storage.test.ts`、`test/fixtures/inbox.ts`。

文档：[生命周期](../architecture/profile-lifecycle.md)、[存储布局](../reference/storage-layout.md)。
