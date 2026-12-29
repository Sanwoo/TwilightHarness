# ADR-0020: 第三方底层库替换（CUA、Windows ACL 沙箱、日程、PTC、表格虚拟化）

- 状态：已接受
- 日期：2026-12-23
- 影响范围：`packages/shared/src/schedules/*`、`apps/desktop/src/capabilities/native/*`、`apps/desktop/src/platform/sandbox/*`、`apps/desktop/src/execution/ptc/*`、`apps/renderer/src/workbench/resources/spreadsheet-*`、打包与许可证清单

## 背景

Twilight 在 CUA（macOS Swift 原生 helper）、Windows ACL 沙箱、日程 Temporal-like/cron、PTC（Node VM worker/REPL/await transform）与表格滚动窗口上维护了较多自写底层实现。本次将这些机制替换为已验证的第三方库，同时保留 Twilight 的权限、审批、DTO、Profile/DurableStore、IPC 与打包边界。不引入 DSH/Cordis 插件体系，也不把第三方库对象交给模型或 Renderer。

## 决策

- **CUA**：使用 `agent-desktop` 的 macOS 原生 CLI，由受 `ProcessHost` 管理的 Node helper 进程通过既有 JSONL 协议调用；保留 `NativeService` 的窗口/快照（60s TTL）校验、截图坐标换算、`dispatched/verified` 回执与未知效果停止逻辑。应用身份授权、会话允许/拒绝/撤销与逐应用同意部分已被 [ADR-0039](0039-native-control-system-permissions-only.md) 取代：Native 控制仅依赖 macOS 辅助功能与屏幕录制系统权限；`NativeIdentity.id` 继续使用 Swift 规则：优先 `sha256("macos:bundle-id:"+bundleId)`，否则 `sha256("macos:executable-path:"+realpath)`。`agent-desktop` 的 ref 由 helper 映射到 Twilight elementIndex 和 snapshotId；窗口 ID 在 `w-<number>` 与数值 DTO 之间映射。截图经 PNG 尺寸解析与窗口点 bounds 适配到既有 capture DTO。缺少窗口级图层输入的通用元素操作通过最后一次观察的 focused/editable ref 和窗口坐标转换实现；需要焦点的命令显式使用 `--headed`。PoC 在本机 macOS 实测了用法、权限查询、应用选择/启动、窗口列表、快照/元素与日志输出；屏幕录制未授权的拒绝路径也保持 `PERMISSION_DENIED`。缺少的带按键/修饰键拖拽与 `holdMs` 按住点击由 `@crowecawcaw/xa11y` 的 `InputSim.drag` / `moveTo+keyDown+mouseDown+mouseUp+keyUp` 补底层（取消时先平衡释放按键/鼠标再报告取消）；旧 Swift `CuaNative` 与 `build-native.ts` 删除后保留 agent-desktop + xa11y 的纯适配，不保留 Swift helper。
- **Windows ACL 沙箱**：使用 `@deepseek-ai/dsh-sandbox-windows-acl` 的 `AclSandbox` / `AclWriteGrant` / `workspaceWriteSid` 程序化 API，经新的薄 runner 适配 `sandbox.ts` 的 `ConfinedProcess` 与 `ProcessHost` 契约。workspace-write 保留私有 temp 目录（`dsh-*`）、TMP/TEMP 重写、workspace ACE 常驻复用、temp ACE 退出撤销；read-only 零 grant；兼容包的 `--write-sid` seam-managed 参数形状。控制 FD 7 在受限 Node 子进程上通过 runner 内的命名管道桥接（`TWILIGHT_PROCESS_CONTROL_PIPE`），stdout/stderr 继承与 Job Object 清理由包的 kill-on-close job 与既有 supervisor scope 负责。旧 `platform/sandbox/windows/**` 全部删除。Windows 行为等价条件：真机测试必须覆盖 read-only/workspace-write、私有 temp、ACL 复用/撤销、取消与退出 127、stdio/控制通道、Job 清理；本机非 Windows 环境无法执行这些测试，交付前须在 Windows 真机/CI 验证。
- **日程/时间**：PoC 发现 `temporal-polyfill` 与现有 DTO 错误契约（RFC 9557/属性 coercion/calendar 拒绝的精确 RangeError 文案）不兼容，因此选用 `@js-temporal/polyfill`（ISC）替换本地 Temporal-like 实现；保留 `schedule-zone/fields/instant/calendar` 的薄适配签名、四位数年份范围、calendar 白名单与错误消息。cron 使用 `croner` 的 `CronPattern` 解析与字段展开，保留 Twilight/DSH 的 canonical 文本、5 字段限制、星期/日期 OR 语义、400 年搜索范围与错误消息；PoC 发现 croner/cron-parser 对 DST gap 采用前移而非 DSH 的跳过本地不存在的时刻，因此 next/previous occurrence 仍按 Temporal 时区解析与既有日程算法计算。
- **PTC**：全量改用 `@earendil-works/pi-codemode`（QuickJS WASM，MIT）与 `quickjs-wasi`（MIT）。沿用现有受管 Node PTC 环境进程和 JSONL 控制协议；每次求值在 worker thread QuickJS VM 中执行，工具 RPC、审批、取消、结果分块、输出/消息预算继续走既有 host 策略链。支持 `function-body`、`repl`/`script` 的顶层语句与最终表达式适配、TypeScript 类型剥离、`inspect(...values)`/`text`/console 日志、`tools.*` JSON 参数/结果。持久状态语义变更为同步 JSON `store(key, value)` / `load(key)`，单值上限 `MAX_STORE_VALUE_CHARS`（256 KiB），总量上限 `MAX_STORE_TOTAL_CHARS`（1 MiB）；按环境进程保存，`per-call` 每次新 VM、`persistent-in-memory` 与 `vm-script` 且 `scriptPersistence: true` 共享 JSON 状态。**不再承诺跨调用保留 live JS 变量、函数、闭包或计时器**；失败求值不提交 store 写入，超时/输出超限/取消/权限变化清空状态。模型指令、设置文案与文档同步更新。旧的 `ptc-script-await*`、Node VM/REPL worker 实现删除。
- **表格预览**：`@tanstack/react-virtual`（MIT）替换自写滚动窗口计算与滚动监听；使用其核心 `Virtualizer` 与观察器（避免 React Compiler 对 `useVirtualizer` 的 incompatible-library 规则），保留自写合并单元格、冻结行列、样式、公式栏、键盘/焦点导航与可访问性。
- **不替换**：Skill frontmatter 继续使用 `yaml`；Workflow schema 校验保留当前受限子集；Office 转换继续使用 `@deepseek-ai/libreoffice-kit` supply-lock；`pi-agent-core`、`pi-ai`、`playwright-core`、MCP client、`sharp` 继续保留；Profile/DurableStore/Trusted Confirmation/插件宿主与现有 IPC DTO 不动。

## 许可证与供应链

- `agent-desktop` 1.4.1：npm 元数据与包 README 标注 Apache-2.0；仓库 LICENSE 文件在离线环境未能直接取回，正式发布前须核对上游仓库实际 LICENSE 并随包保留全文（与 npm 元数据不一致时停止发布）。
- `@crowecawcaw/xa11y` 0.17.0（MIT）用于拖拽输入底层；`@deepseek-ai/dsh-sandbox-windows-acl` 0.0.1-rc.1（BSD-3-Clause）、`@js-temporal/polyfill` 0.5.1（ISC）、`croner` 11.2.0（MIT）、`@earendil-works/pi-codemode` 1.11.0（MIT）、`@tanstack/react-virtual` 3.15.4（MIT）均锁定精确版本并纳入 `pnpm-workspace.yaml` catalog 与 lockfile。
- `quickjs.wasm`、codemode worker、agent-desktop helper 与 Windows ACL adapter 进入 `execution-manifest` 的 unpacked 清单；新增 `THIRD-PARTY-NOTICES.md` 与 `electron-builder.json` 的 `agent-desktop` / `dsh-sandbox-windows-acl` unpack 规则；`pnpm check:licenses`、`check:audit`、`check:unused`、`check:bundle-budget` 通过。第三方库对象仅在 main/helper 进程内部使用，不传递给 Renderer 或 LLM。

## 回退与删除条件

- 每个模块独立适配层保留原有公共 DTO/API；如第三方行为与真实平台测试不兼容，可在对应 adapter 边界回退到原实现，不改变上层调用方。
- 旧 CUA Swift 源码、`build-native.ts` 与 Swift manifest/sha256 预期的删除条件：macOS 真机通过权限、应用发现/启动、观察、点击、截图（授权后）、取消与 helper 退出清理回归。
- 旧 Windows ACL 源码的删除条件：Windows 真机通过上述等价条件与打包审计；非 Windows 本地测试仅验证接口与打包映射。
- PTC 持久化语义变更不可静默回退到 live 变量承诺；如回退 Node worker，必须同步恢复指令/设置/测试并更新本 ADR。
- 旧自写日程实现与表格窗口计算已删除；若 polyfill/croner 或 react-virtual 在后续 bundle/性能预算回归中不可接受，按本 ADR 记录替代选型后再移除当前实现。

## 验证

`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:unused`、`check:architecture`、`check:comments`、`check:docs`、`check:maintainability`、`check:duplication`、`check:licenses`、`check:audit`、`test:scripts`、`test:coverage`、`check:patch-coverage`、`check:bundle-budget`；相关模块测试 `packages/shared/test/schedule-*.test.ts`、`apps/desktop/test/native-service.test.ts`、`windows-sandbox.test.ts`、`ptc-result-transfer.test.ts`、`ptc-codemode.test.ts`、`apps/renderer/test/browser/spreadsheet-preview.test.tsx`、`native-settings.test.tsx`、`settings-*.test.tsx`。
