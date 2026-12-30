# ADR-0022: 执行与运行二级页信息架构收敛

- 状态：已接受；执行设置信息架构与字段模型部分已由 [ADR-0042](0042-execution-settings-model-simplification.md) 修订；运行环境常驻设置页与进程沙箱合并展示部分已由 [ADR-0044](0044-runtime-resources-startup-self-check.md) 取代
- 日期：2026-12-24
- 影响范围：`apps/renderer/src/settings/execution-*`、`ptc-settings*`、`workbench/resources/runtime-resources.tsx`、`automation-api-settings.tsx`、Renderer 文档与浏览器测试

## 背景

本机设置一级页面已统一为单列 `720px` 列表/设置行语言，但“执行与运行”下的二级页仍混用双列表单、原始枚举值、分散诊断区块和独立进程沙箱入口。审批策略与权限预设并排出现，语义重叠且占主路径；运行环境与进程沙箱均为只读诊断却拆成两个入口，且“运行状态”与“内置运行环境”两个区块都展示状态与 Office 引擎信息；PTC 三种模式的下拉标签和状态说明难以直接比较；本机触发接口（原自动化 API）页的只读状态与表单后续由 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 精简为运行状态/令牌状态与启用/端口/保存/轮换。

## 决策

- **执行设置收敛主路径（已由 [ADR-0042](0042-execution-settings-model-simplification.md) 修订）。** 原决策中的折叠“高级选项”、全局提问等待/待办并行与“恢复默认值”均已由 ADR-0042 移除：现行界面并排独立展示沙箱权限与审批策略，子代理边界内部固定，页面仅保留显式“保存”操作且不提供恢复默认或重置逻辑；保存校验与 main 原生确认语义保持不变。
- **运行环境页与进程沙箱合并（已由 [ADR-0044](0044-runtime-resources-startup-self-check.md) 取代，常驻运行环境页已移除）。** 原决策为运行环境页只保留一个“运行状态”主区并展示应用 Runtime、内置运行环境、进程沙箱，后续改为设置页不提供该入口，内置运行环境仅在全局横幅中按需提示失败并提供修复/取消，应用 Runtime 与进程沙箱不并入该修复入口。设置页不展示本地探针入口、完成次数或探针错误反馈；Runtime probe IPC（`channels.probe` → `state.runtime!.probe()`）、`RuntimeStatus.completedProbes`/`probeRunning` 与 `shell-state.json` 检查点存储保留为内部自动化测试与排障能力，不向普通用户暴露。
- **Node 程序调用精简为单一选择行。** 保留三种模式和 Script JSON 状态字段，移除长副标题、每个模式的长说明与底部“当前模式/部署限额”摘要；调用模式改为 shadcn `SelectControl` 的紧凑“调用模式”设置行（选项短标签：单次函数 / 会话 REPL / 脚本语句），只在脚本语句模式显示“保留 Script JSON 状态”开关且不再配描述小字；保存按钮常驻右对齐并在未修改或无有效草稿时为 disabled，修改后启用，仅在读取失败时在保存按钮左侧显示“重新读取设置”（保存失败直接重试保存，冲突由 DraftConflict 恢复），保存、原生确认与 revision 冲突语义不变。
- **自动化 API 状态去重与权限分段（后由 ADR-0046 修订）。** 原调整将只读状态收敛为运行状态/能力范围/令牌状态，表单分“服务/权限范围”，一次性“新令牌”置顶并保留复制、不写入 storage/URL、scope 切换清除与确认/取消/漂移/错误语义。后续 [ADR-0046](0046-local-trigger-interface-untrusted-input.md) 移除 `manageSchedules` 与能力/权限范围，页面更名“本机触发接口”，只保留运行状态/令牌状态与启用/端口/保存/轮换和一句 loopback/Bearer/Profile/后台启动前提。
- **首页摘要化。** 执行与运行首页只列出执行设置、Node 程序调用与本机触发接口，副文案展示当前执行配置或准确的一句话能力摘要（Node 程序调用标明受管 Node 环境与 TypeScript 工具调用），不再罗列抽象能力描述或常驻运行环境入口。其余设置二级页采用同一套详情骨架与冗余收敛规则，见 [ADR-0023](0023-local-settings-detail-pages.md)。

## 替代方案

- **保留审批策略与权限预设并排**：用户容易误以为是两套独立规则，且切换预设会自动覆盖审批策略；收敛到高级覆盖更清晰，不采用并排主路径。（该权衡已由 [ADR-0042](0042-execution-settings-model-simplification.md) 重新评估：改为并排独立展示并去除自动覆盖。）
- **保留进程沙箱独立入口**：两页都是只读诊断，重复入口增加导航层级与信息噪声；合并后由同一页承载并同步文档与测试。
- **保留状态区与表单重复的自动化 API 字段**：只读状态区若原样重复启用状态、配置端口与日程管理，会与下方表单产生两份可能不一致的显示且挤占主路径；改为只保留运行事实与能力摘要。
- **删除 PTC 模式或持久化字段**：会改共享 schema、主进程执行语义与旧配置兼容，收益不明确，不采用。

## 后果

- 正向：执行与运行二级页与一级页共享单列、设置行、键值行与折叠详情语言；安全与体验主路径更短，技术细节仍可展开查看。
- 成本与风险：Renderer 布局与测试同步调整；不改变持久化格式、默认值或 main 授权确认。运行环境页后续已按 [ADR-0044](0044-runtime-resources-startup-self-check.md) 移除，内置运行环境失败仅由全局横幅提示；自动化 API 页面只调整呈现分节与文案，不改变 guarded 保存、原生确认或令牌生命周期。移除设置页探针 UI 不删除内部 probe IPC/store，自动化测试与内部排障继续使用同一协议。
- 不变量：执行设置保存仍校验 revision/有效性并触发 main 原生确认；执行设置部分已由 ADR-0042 更新为页面仅保留显式“保存”，不提供恢复默认或重置，旧 Profile 设置经归一化迁移，并移除全局提问等待/待办并行与高级选项；进程沙箱只读且 Renderer 不能注入路径或命令；PTC 部署限额不可被 Renderer 覆盖；本机触发接口的只读状态与表单精简不改 shared DTO、IPC、权限或确认契约（`manageSchedules` 由 ADR-0046 移除，旧 Profile 残留字段读取剥离、下次写入清理）；Runtime probe IPC 与 runtime-probe 存储（`startProbe`/`channels.probe`、runtime-worker `probe` 协议、`shell-state.json` 检查点）保持可用，仅用于自动化测试与内部排障。

## 验证

`apps/renderer/test/browser/settings-pages.test.tsx` 覆盖执行设置权限/审批与保存（不含恢复默认、重置、子代理控件或高级选项，执行设置部分已由 ADR-0042 更新），并断言“执行与运行”不再提供运行环境入口/运行状态页且不渲染本地探针、离线探针、完成次数、环境详情或 Office 引擎入口；内置运行环境启动自检、失败横幅、修复/取消与静默状态由 `apps/renderer/test/browser/runtime-resources-banner.test.tsx` 覆盖（见 [ADR-0044](0044-runtime-resources-startup-self-check.md)）；内部 probe 契约与 `shell-state.json` 检查点存储由 `apps/desktop/test/ipc-contracts.test.ts` 与 `apps/desktop/test/runtime-probe-store.test.ts` 覆盖；`apps/renderer/test/browser/settings-panels.test.tsx` 覆盖 PTC 模式选择、条件持久化与错误关联；`apps/renderer/test/browser/settings-automation-api.test.tsx` 覆盖本机触发接口（原自动化 API）状态去重、表单精简、保存/轮换按钮、顶部一次性令牌与前提说明（现行契约见 ADR-0046），`schedules-trigger.test.tsx` 覆盖日程外部触发命令复制与禁用态。门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused`。
