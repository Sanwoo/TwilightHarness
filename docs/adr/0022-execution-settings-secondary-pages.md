# ADR-0022: 执行与运行二级页信息架构收敛

- 状态：已接受
- 日期：2026-12-24
- 影响范围：`apps/renderer/src/settings/execution-*`、`sandbox-settings.tsx`、`ptc-settings*`、`runtime-diagnostics-section.tsx`、`workbench/resources/runtime-resources.tsx`、Renderer 文档与浏览器测试

## 背景

本机设置一级页面已统一为单列 `720px` 列表/设置行语言，但“执行与运行”下的二级页仍混用双列表单、原始枚举值、分散诊断区块和独立进程沙箱入口。审批策略与权限预设并排出现，语义重叠且占主路径；运行环境与进程沙箱均为只读诊断却拆成两个入口；PTC 三种模式的下拉标签和状态说明难以直接比较。

## 决策

- **执行设置收敛主路径。** 主界面只保留权限预设与“提问超时等待”（默认持续等待）；独立审批策略覆盖、最大活跃子代理、最大嵌套深度与待办并行收进折叠的“高级选项”，保留原有字段、校验、保存与 main 原生确认。高级选项提供单一“恢复默认值”，恢复并发/待办默认值以及当前权限预设的默认审批策略。此条细化 [ADR-0019](0019-settings-simplification.md)，不改变 `ExecutionSettingsSchema`、IPC DTO、默认值或授权边界。
- **合并运行环境与进程沙箱。** 运行环境页依次展示运行状态、内置运行环境与进程沙箱区块；移除独立进程沙箱入口，沙箱区块保留只读支持状态与“重新检查”操作。组件版本与 Python 文档依赖收进折叠详情。设置页不展示本地探针入口、完成次数或探针错误反馈；Runtime probe IPC（`channels.probe` → `state.runtime!.probe()`）、`RuntimeStatus.completedProbes`/`probeRunning` 与 `shell-state.json` 检查点存储保留为内部自动化测试与排障能力，不向普通用户暴露。
- **Node 程序调用仅重构可读性。** 保留三种模式和 Script JSON 状态字段，改为带中文说明的单选选项行；只在 Script 模式显示持久化开关，保存、重新读取与 revision 冲突语义不变。
- **首页摘要化。** 执行与运行首页只列出执行设置、Node 程序调用与运行环境三项，副文案展示当前执行配置或运行状态摘要，不再罗列抽象能力描述。其余设置二级页采用同一套详情骨架与冗余收敛规则，见 [ADR-0023](0023-local-settings-detail-pages.md)。

## 替代方案

- **保留审批策略与权限预设并排**：用户容易误以为是两套独立规则，且切换预设会自动覆盖审批策略；收敛到高级覆盖更清晰，不采用并排主路径。
- **保留进程沙箱独立入口**：两页都是只读诊断，重复入口增加导航层级与信息噪声；合并后由同一页承载并同步文档与测试。
- **删除 PTC 模式或持久化字段**：会改共享 schema、主进程执行语义与旧配置兼容，收益不明确，不采用。

## 后果

- 正向：执行与运行二级页与一级页共享单列、设置行、键值行与折叠详情语言；安全与体验主路径更短，技术细节仍可展开查看。
- 成本与风险：Renderer 布局与测试同步调整；不改变持久化格式、IPC 协议、默认值或 main 授权确认。运行环境页同时展示内外运行环境与沙箱，错误状态需互不吞没。移除设置页探针 UI 不删除内部 probe IPC/store，自动化测试与内部排障继续使用同一协议。
- 不变量：执行设置保存仍校验 revision/有效性并触发 main 原生确认；高级选项“恢复默认值”只修改草稿，不自动保存；进程沙箱只读且 Renderer 不能注入路径或命令；PTC 部署限额不可被 Renderer 覆盖；旧 Profile 设置保持可读；Runtime probe IPC 与 runtime-probe 存储（`startProbe`/`channels.probe`、runtime-worker `probe` 协议、`shell-state.json` 检查点）保持可用，仅用于自动化测试与内部排障。

## 验证

`apps/renderer/test/browser/settings-pages.test.tsx` 覆盖执行设置高级区/权限预设摘要/默认值恢复/合并后的运行环境与进程沙箱，并断言运行环境页不再渲染本地探针、运行离线探针与完成次数入口；内部 probe 契约与 `shell-state.json` 检查点存储由 `apps/desktop/test/ipc-contracts.test.ts` 与 `apps/desktop/test/runtime-probe-store.test.ts` 覆盖；`apps/renderer/test/browser/settings-panels.test.tsx` 覆盖 PTC 模式说明与条件持久化。门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`。
