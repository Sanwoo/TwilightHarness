# ADR-0042: 执行设置双维度权限、子代理边界与旧字段迁移

- 状态：已接受
- 日期：2026-12-29
- 影响范围：`packages/shared/src/tasks/{execution-settings,user-questions}.ts`、`apps/renderer/src/settings/execution-settings*`、`apps/desktop/src/execution/{agent,tools,control}`、`apps/desktop/src/app/profile-resources-*`、`apps/desktop/src/storage/{profile-storage-schema,local-backup-collect}.ts`、shared/desktop/renderer 测试与文档

## 背景

[ADR-0022](0022-execution-settings-secondary-pages.md) 将审批策略和子代理边界收进折叠的“高级选项”，主界面只保留权限预设与“提问等待”，并允许权限预设切换时自动覆盖审批策略。这让用户难以看清“沙箱权限 × 审批策略”的生效组合，也留下两个误导性全局开关：提问超时等待实际描述的是全任务行为，待办并行默认始终开启却可被隐藏配置关闭。同时最大活跃子代理与最大嵌套深度沿用无意义上限（`Number.MAX_SAFE_INTEGER`），缺少成本与认知边界。

## 决策

- **权限与审批双维度并列主界面。** “权限与审批”区块直接展示沙箱权限（`permissionPreset`：只读 / 工作区可写 / 完全访问，保留“高风险”标记）与审批策略（`approvalPolicy`：需要时询问 `ask` / 不询问，直接拒绝 `never`）并独立编辑；切换沙箱权限不再重置审批策略，不再显示重复的“当前生效”组合摘要，仅在选中完全访问或不询问时以短提示说明“保存时需系统原生确认”。已保存设置缺少 `approvalPolicy` 时仍按当前 `permissionPreset` 的默认审批策略回退读取；保存继续走 main 原生确认与漂移校验，提升为 `danger-full-access` 或有效策略变为 `never` 仍必须确认，Renderer 不能绕过。
- **子代理参数不再暴露，内部固定对齐 OpenCode 默认。** 参考 OpenCode 当前行为（`experimental.subagent_depth` 默认 `2`，没有官方并发上限配置），最大活跃子代理固定为现有内部安全上限 `64`、最大嵌套深度固定为 `2`。设置页移除“子代理”区块、范围说明与步进控件，执行与运行摘要不再展示并行子代理数量；`normalizeExecutionSettings` 忽略旧 Profile/旧 IPC 中的 `maxActiveSubagents`、`maxDepth` 并回填固定默认，首次确认写入后持久化固定值，`ExecutionSettingsSchema` 仍保留这两个必填内部字段供运行期与兼容校验，但用户无法再编辑。
- **移除误导性全局设置。** `userQuestions` 与 `allowParallelInProgress` 从 `ExecutionSettingsSchema`、Renderer 草稿/保存与“高级选项”中移除；`normalizeExecutionSettings` 删除旧持久化与旧备份中的这两个字段，精确 IPC DTO 继续拒绝它们。运行期 `ask_user_question` 固定使用 `{ mode: 'legacy' }`（持续等待），待办固定允许多项 `in_progress`，不再保留“界面不可见但仍生效”的配置。`userQuestions` 服务本体及 `QuestionTimeoutSchema`/`questionParameters` 仍保留显式 timed 配置能力，避免破坏服务既有能力与测试；`todo_write` 的描述与并发校验固定为允许多项进行。
- **移除空的高级区并明确保存语义。** 上述迁移后“高级选项”不再有内容，直接删除折叠壳；页面不提供“恢复默认”按钮或重置逻辑，底部右对齐操作区仅保留“保存”；整页显式保存、草稿保留、revision 冲突载入最新/采用最新版本及“已保存；用于后续启动，不中断正在执行的代理”语义保持不变。
- **范围边界。** 本轮只收敛现有 `permissionPreset` × `approvalPolicy` 与子代理边界。项目级权限覆盖、工具/命令级 `allow`/`ask`/`deny` 规则与“记住选择”等细粒度策略引擎不在本轮范围，需作为后续独立策略引擎与 ADR 设计项，不复用或扩展本轮全局两个维度来暗示已支持。

## 替代方案

- **保留审批策略和子代理边界在高级折叠区**：主路径看不到实际生效的审批策略，用户难以判断预设描述与覆盖的关系，放弃。
- **保留“提问等待”“待办并行”并仅从界面隐藏**：会形成不可见但仍影响 runtime 的隐藏配置，且前者与 `userQuestions` 服务显式 timed 能力重复，放弃；改为删除执行设置字段并固定 runtime 默认行为。
- **直接拒绝旧 Profile 中超出新边界的值**：实现简单但此前允许的正整数可能令 Profile 打开失败，放弃；采用归一化截断并在 ADR/测试中明确。
- **保留高级选项空壳或保留“恢复默认”文案/重置逻辑**：空折叠区与已移除的恢复默认语义增加噪声并造成文档与实现矛盾，放弃。
- **继续在主设置页暴露子代理并发/深度输入框或步进控件**：Codex、Claude Code、OpenCode 等现代 agent 都不把这类运行护栏作为主设置表单，保留只会增加视觉噪声并暗示用户需要调优；采用固定内部默认并移除 UI，旧值归一化覆盖。
- **本轮顺带实现项目级/工具级细粒度权限引擎**：需要独立策略求值、存储与确认模型，超出本轮范围，放弃。

## 后果

- 正向：主界面主路径直接展示两个独立权限维度及其生效组合；子代理并发/深度固定为 OpenCode 对齐默认并从 UI 移除，页面不再出现噪声控件；移除两个误导性全局开关后行为单一且可预测；旧 Profile/旧备份仍可读并在首次确认写入时清理或覆盖旧字段。
- 成本与风险：`ExecutionSettingsSchema` 排除 `userQuestions`/`allowParallelInProgress`，子代理字段仍保留内部校验但归一化始终覆盖为固定默认（最大活跃子代理 `64`、最大嵌套深度 `2`），旧 IPC/旧快照必须经 main 归一化；旧设置中的 timed 提问或单进行中待办会在运行期固定迁移为持续等待与允许多项进行中。旧 Profile 的自定义子代理上限会在打开时被固定默认替换。
- 不变量：保存执行设置仍校验 revision/有效性并由 main 原生确认与漂移重检；`danger-full-access` 与 `never` 的高风险确认与提示不降级；精确 DTO 拒绝未知/已移除字段；`userQuestions` 服务显式 timed 能力与 legacy 等待语义不被破坏；细粒度权限引擎仍为后续独立设计项。

## 验证

- `packages/shared/test/settings-simplification.test.ts`：归一化删除旧 `maxParallelToolCalls`/`allowParallelInProgress`/`userQuestions`，忽略旧子代理上限并固定回填 `64`/`2`，精确 schema 拒绝已移除字段。
- `apps/desktop/test/profile-storage.test.ts`：旧执行设置文件经归一化可被备份校验、打开读取并首次写入清理旧字段/截断旧上限。
- `apps/desktop/test/user-questions.test.ts`：explicit timed 提问拒绝 `timeout: 0`、`timeout: 1` 进入 pending 并写入 `mode`/`status`/`deadline`/`timedOutAt`，且任务保持 `running`。
- `apps/desktop/test/model-and-settings-guards.test.ts`、`capability-authorization.test.ts`、`policy-confirmations.test.ts`、`delegation.test.ts`、`pi-*`、`broker-boundaries.test.ts`：保存确认/漂移、子代理并发与深度边界、legacy 提问与待办/工具 schema 行为。
- `apps/renderer/test/browser/settings-pages.test.tsx`、`model-settings.test.tsx`（fixture）：主界面并列权限与审批、高风险原生确认提示、切换预设不重置审批、旧数据审批缺省回退、子代理 UI 与摘要并行数量已移除且保存固定 `64`/`2`、精简后的短说明、无“当前生效”摘要/计数成本提示、无恢复默认/重置按钮且仅保留显式保存、无高级选项/提问等待/待办并行入口。
- 门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:bundle-budget`。
