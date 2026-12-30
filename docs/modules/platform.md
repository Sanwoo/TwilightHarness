# 模块：platform

**责任范围**：Electron/Node 平台适配器：主运行时解析与 payload 验证、进程宿主与 worker、多平台沙箱（Windows runner/进程）、网络出站代理、IPC 注册/预加载校验基础设施、可信窗口策略、打包资源声明。
**不拥有**：业务授权策略（kernel/policy/app）、领域规则。

## 关键文件

- `ipc/ipc-registration.ts`：sender/URL/参数校验、错误脱敏与 handler dispose。
- `ipc/preload-invoke.ts`：preload 侧 DTO 校验与固定方法映射；正式 preload 与独立测试 Harness preload 共用该基础设施，Harness 仅通过固定窄通道追加 `testHarness`（见 [ADR-0014](../adr/0014-formal-model-only-and-test-harness.md)）。
- `electron/window-policy.ts`：可信文档匹配、权限/请求/导航/预览窗口策略。
- `resources/packaged-resources.ts`：worker/static/module 资源清单。
- `primary-runtime/`：目标平台/架构定义、运行时解析器、payload 哈希验证；`status()` 轻量校验清单锚点/兼容性/清单结构与入口存在性，`resolve()`/`prepare()` 保留全量逐字节 SHA-256 与发布前烟测/复核，轻量检查、完整 inspection 与准备 job 单飞并协调取消（见 [ADR-0044](../adr/0044-runtime-resources-startup-self-check.md)）。
- `process/`：ProcessHost、process-tools、worker、平台 PTY 适配。
- `sandbox/`：macOS/Windows 沙箱与受限 token 进程。
- `network/`：出站代理环境与安装。

## 依赖规则

`platform` 不得引用 `app/`；`kernel` 契约对领域只允许 type-only 引用。平台条件留在适配器，不在领域散落。

## 不变量

- IPC 注册校验 sender、senderFrame、可信文档 URL、参数个数；错误只透传 `LocalOperationError` 消息。
- 打包资源哈希/供应链固定；Windows 沙箱与 ConPTY 差异由适配器处理。
- 内置运行环境轻量状态校验不读取 payload 字节；真正使用或准备运行环境前仍完成全量哈希校验并保留首次使用自动准备语义（见 [ADR-0044](../adr/0044-runtime-resources-startup-self-check.md)）。
- 文件路径 canonical 身份统一使用 native realpath 长路径。
- Windows 控制子进程的 fd 7 管道使用 overlapped 模式。
- 出站代理仅接受 HTTP(S) 代理；无效或不受支持的代理环境变量安全回退为直连或由显式协议代理覆盖，并按变量名/原因写入主进程诊断（不输出原始 URL），Runtime 进程不重复告警。
- 出站代理 finalizer 在退出时释放。

## 测试入口

`packaging-target.test.ts`、`preview-window-policy.test.ts`、`ipc-boundary-guards.test.ts`、`broker-boundaries.test.ts`、`ptc-result-transfer.test.ts`、`windows-sandbox.test.ts`（Windows 平台）。

文档：[进程模型](../architecture/process-model.md)、[平台适配 ADR](../adr/0008-platform-adapters-and-sandbox.md)。
