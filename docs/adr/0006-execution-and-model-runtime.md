# ADR-0006: 任务执行状态机与真实模型/Harness 边界

- 状态：已接受
- 日期：2026-12-21
- 合并来源：ADR-0006、ADR-0014
- 影响范围：`execution/`、`sessions/inbox-execution.ts`、`automation/`、`apps/desktop/src/bootstrap.ts`、`main.ts`、`preload.ts`、Renderer 新会话与旧假数据展示、`apps/desktop/test/harness/`、测试脚本与打包配置

## 背景

任务执行包含模型流、工具调用、子代理、审批/浏览器等待与取消；陈旧执行器、未知外部效果与崩溃恢复需要确定行为。

“模拟模式”此前作为正式界面中的执行方式选择存在，并把 `mode: 'fake' | 'real'` 带入产品 IPC、结构化草稿、任务创建和继续执行路径。普通用户可能把固定脚本的假回答误认为真实模型结果，也难区分正式授权行为与测试替身。与此同时，确定性 Desktop/Runtime/Renderer 测试与 Electron 冒烟仍需可控的 fake 模型流来验证 Pi 工具循环、恢复和只读兼容。因此需要分别约束执行状态机与真实模型/测试 Harness 的装配边界。

## 决策

### 任务 / Turn / Tool 执行状态机

- 持久任务状态以 `TaskState` 为准；纯转移函数放 `task-state-transitions.ts` / `task-transition.ts`，并用 `version + attempt` 拒绝陈旧执行器。
- 未知外部效果进入 `requires_review`，暂停/恢复不自动重放工具或浏览器动作。
- 停止范围：普通 Stop 停当前会话；已受理普通子代理、后台 Job 与后台 Workflow 独立；前台 Workflow 随当前执行取消。
- 模型/工具请求通过 Pi Runtime 协议与 `pi-broker` 权限 gate；真实模型发送需逐类确认。
- 后台自动化有界输出与独立历史；定时投递回执仅表示输入已持久受理。

### 正式版仅装配真实模型

- 正式 `main.ts` 仅调用 `bootstrapDesktop()` 默认选项；不在正式代码中提供模拟模式环境变量、设置项、UI 选择器或桥方法。缺少可用模型时，新会话显示配置引导并禁用任务创建，主进程同样拒绝无模型的创建请求。

### 独立测试 Harness 装配与桥边界

- `bootstrapDesktop(options)` 只供 `apps/desktop/test/harness/main.ts` 传入 `allowFakeModel`、`preloadPath`、`registerHarnessIpc` 等测试接缝；测试脚本通过 `scripts/build-harness.ts` 把入口构建到 `apps/desktop/.harness/`（ESM `main.js` + CJS `preload.cjs`），外部引用 `dist/**/*.js` 与 workspace 包，不进入 `dist`、安装包或 ASAR。`.harness/` 由 `.gitignore`、`scripts/clean.js` 和 ESLint ignore 排除。
- `desktop-preload.ts` 导出 `createDesktopBridge(extension?)` 与 `seedPreloadTheme`；正式 `preload.ts` 只暴露固定 `DesktopBridge`，不含 `testHarness`。Harness preload 附加窄测试能力 `testHarness`（固定标记 `twilight-desktop-test-harness` 与唯一固定 channel `test-harness:create-fake-task`），输入输出复用 `taskMethods.createLocalTask` 的 `PiSubmission` DTO，不接受任意 channel。Renderer 仅 `app/clients/desktop-bridge.ts` 可读取 `window.harness`，并以 `isTestHarness()` 判断标记。

### 协议、旧假数据兼容与拒绝执行

- **正式协议不携带执行模式。** 产品 `createLocalTask` 使用 `PiSubmissionSchema`（无 `mode`），主进程固定绑定真实模型并确认；结构化草稿、保存、恢复和编辑读取路径剥离旧 `ChatDocument.mode`，不写入该字段，身份比较也不包含模式。旧草稿加载时清理 mode，旧提交仍可兼容读取。
- **正式入口拒绝旧假数据继续执行。** 正式 `runPi` 拒绝 `fake` 运行；正式任务命令、inbox/goal/schedule/team/job 取消操作、任务创建、维护动作与 fork 来源校验拒绝旧 fake 任务或 fake 来源（`演示会话仅用于开发与测试…`）。正式启动、Profile 修复、重连、唤醒、退出、对话推进与提示清理同样跳过旧 fake 根任务或会话，不创建新 fake turn 任务、不暂停或挂起旧 fake 任务与对话、不settle旧 fake 问题与审批。Harness 通过 `allowFakeModel` 允许 fake 任务创建、命令、日程投递、Job 取消与 fork；Job 取消在来源任务已不存在时仍允许清理 orphan job；Renderer 在 Harness 下创建新会话/分支任务时统一使用窄 `testHarness.createFakeTask` 通道；内部单元测试夹具显式开启该选项。
- **旧 fake 数据只读保留且不迁移。** 保留 `TaskState.agent.mode`、`TaskViewState.mode`、`PiView.mode` 与 `ChatDocument.mode` 的兼容读取，不删除任务存储字段、不新增迁移。Renderer 对旧 fake 任务显示只读提示，禁用编辑、附件、提交、Goal、日程、Fork、队列及 Job 取消操作；Harness 标记下保持测试可交互。

### 端到端验证覆盖正式与测试两套入口

B01/B02/B04 通过 Harness 启动覆盖 fake 主流程、权限取消与陈旧命令；B03/B05 通过正式入口覆盖沙箱、无模型配置引导、无模拟文案/选择器、无 `testHarness` 桥与无任务创建；性能冒烟通过正式入口等待稳定的 `data-app-ready="true"` 标记且断言不存在模拟选择器。B01–B04、存储冒烟、性能冒烟与依赖 fake 的 Desktop/Runtime/Renderer 单元测试全部保留。

## 替代方案与边界

- 不重写 Pi Runtime 或工具循环根基；不扩大到无界并行子代理。
- **保留隐藏开关或仅移除 UI 控件**：正式代码仍包含可触发假执行的路径，且 IPC/草稿仍携带模式字段，拒绝。
- **长期依赖环境变量启用 fake**：与产品缺少模型即拒绝的语义冲突，也无法让 Renderer 以稳定只读/测试标记区分两套装配，拒绝。
- **把 Release 包排除在测试之外**：会失去真实 Electron main/preload/Renderer + Pi 工具循环的确定性覆盖，拒绝。
- **删除或迁移旧 fake 任务**：会破坏已有本机历史与备份兼容，且无需为只读保留付出迁移风险，拒绝。

## 后果

- 执行状态机：
  - 正向：取消、恢复与所有权判断可预测、可测试。
  - 成本：执行器每个状态写入需携带版本/attempt 与所有权。
  - 不变量：终态不可静默回到运行；未知效果必须人工核验后解除。
- 真实模型与测试 Harness 边界：
  - 正向：正式产品没有模拟模式文案、选择器或测试桥；缺少模型时用户得到明确配置引导；测试仍可通过独立 Harness 与确定性 fixture 覆盖 fake 模型流；旧历史可读且不会继续执行。
  - 成本：测试运行前需先构建 `dist` 与 `.harness`；新增测试专用 IPC 必须保持固定窄 DTO 并同步隔离检查；正式入口出错提示经 IPC 脱敏。Harness 入口、preload 与构建脚本必须持续排除在打包审计之外。
  - 不变量与锚点：`bootstrap.ts` 默认拒绝 fake；`task-controller`/`privileged-actions`/`session-fork`/`schedule-host` 校验；`desktop-bridge.ts` 唯一桥访问与 `isTestHarness()`；`packages/shared/src/shell/test-harness.ts` 窄契约；B05 与 Renderer 旧假任务/草稿清理回归测试。

## 验证

- 执行状态机：`execution-guards.test.ts`、`pi-agent-runtime.test.ts`、`delegation.test.ts`、`context-compaction.test.ts`、`inbox-execution.test.ts`。
- 真实模型与测试 Harness：`apps/desktop/test/workbench-electron.ts`（B01–B05）、`apps/desktop/test/legacy-fake-readonly.test.ts`（Profile 修复/打开/退出、重连/唤醒与 Job 取消/清理守卫）、`apps/desktop/test/chat-submission.test.ts`、`apps/desktop/test/execution-guards.test.ts`、`apps/desktop/test/ipc-boundary-guards.test.ts`、`apps/renderer/test/browser/new-task.test.tsx`、`apps/renderer/test/browser/draft-forms.test.tsx`、`apps/renderer/test/browser/capability-panels.test.tsx`、`pnpm test:storage`、`pnpm test:workbench`、`pnpm test:perf:desktop`、`pnpm check:architecture`、`pnpm check:docs`。
