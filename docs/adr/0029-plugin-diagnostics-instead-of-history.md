# ADR-0029: 插件界面以问题诊断替代成功操作历史

- 状态：已接受；外部插件契约与数据模型部分由 [ADR-0030](0030-agent-plugins-portable-runtime.md) 取代
- 日期：2026-12-25
- 影响范围：`apps/renderer/src/plugins/plugin-manager*.{ts,tsx,css}`、`docs/modules/renderer.md`、`docs/modules/extensions.md` 与相关浏览器测试；部分取代 [ADR-0025](0025-plugin-directory-workspace.md) 的操作历史展示约定。

## 背景

插件工作区此前在三个界面重复展示同一份 `PluginManagerView.operations` 收据列表：目录首页“最近操作”分区、独立“错误与日志”页与插件详情“操作记录与日志”折叠区。收据包含 `inspect`、启停与更新等各类操作，成功流水会快速变成噪声，且用户已经可以从当前插件列表、版本、运行状态与 restart-required 提示确认结果。

业界调研结论类似：Claude Code `/plugin` 以 Installed / Built-in / Marketplaces / Errors 等当前状态与问题页管理插件，安装后只给当前摘要，不提供逐次操作时间线；OpenAI Codex `/plugins` 与 `codex plugin` 命令管当前安装与启停状态；VS Code 扩展管理提供当前扩展列表、更新/卸载与输出通道日志，安装/更新版本历史仍是单独 feature request；Chrome 扩展页以当前扩展与 Errors 诊断为主，Activity Log 与 Admin audit 属于开发或企业合规诊断，不是普通管理界面的操作流水。

同时 main 侧 `PluginState.operations` 收据不是纯展示数据：同一 `operationId` 的幂等校验、启动恢复把中断的 `started` 收据标记为 `unknown`、失败/未知状态核对与重试都依赖它。因此不能为了减少界面展示而直接删除收据。

## 决策

- **目录首页只展示当前状态与待处理问题**：分区收敛为“已安装 / 内置能力 / 需要处理”，删除“最近操作”分区与“记录”筛选；搜索框与空状态文案不再宣称记录操作流水。已安装分区保留展开与刷新，需要处理分区仅在存在未解决激活错误或操作错误时出现，仍沿用共享 issue 消解规则。
- **插件详情不再展示操作流水**：删除详情页“操作记录与日志”折叠区与对应 `onRetry` 展示；详情只保留当前状态、插件组件摘要、插件设置与移除。该插件的未解决问题继续通过目录/问题诊断的统一 issue 集合查看。
- **独立页改为“问题与诊断”**：把原“错误与日志”视图重命名为“问题与诊断”（内部视图 `diagnostics`），上方保留“需要处理”问题卡片与重试/激活重试操作；下方保留原始收据作为默认折叠的“全部操作记录（N）”诊断区，仅在排障支持时展开查看来源、错误与诊断信息。无问题时保留干净的清空状态并提示诊断记录仍在下方。
- **保留即时反馈与后端收据**：操作进行中状态、失败错误提示、重试、取消与重启提示保持不变；`PluginState.operations`、IPC schema、幂等与恢复语义不变。收据保留数量的长期存储压缩不在本 ADR 内，另行评审并以新 ADR 记录。

## 替代方案

- **三处继续展示成功操作历史**：误把内部幂等/恢复收据当作用户功能，重复且制造噪声，不采用。
- **全部删除 operation receipts 与恢复记录**：会破坏同一 `operationId` 幂等与中断恢复，必须保持，不采用。
- **把全部收据包装成“企业审计日志”**：当前 Profile 状态是可变本机数据，缺少防篡改、保留期、导出与权限模型，不符合合规审计要求，不采用。

## 后果

- 正向：插件首页与详情聚焦当前状态与行动，减少成功流水和重复入口；需要排障时仍能通过默认折叠诊断区看到完整技术细节；后端幂等、恢复与重试能力不受影响。
- 成本与风险：成功操作不再有主界面可回看记录，用户只能查看当前状态；若支持人员需要完整成功流水，必须展开诊断收据或后续完善脱敏导出。后端仍保留有界 100 条收据，长期存储成本留待后续收据保留策略解决。
- 不变量：目录、菜单计数、问题诊断页共用同一 issue 集合；插件激活错误、失败/未知收据仍可达且失败项可重试；安装/更新/启停/移除与设置写入仍走既有 IPC 与 main 原生确认。

## 验证

`apps/renderer/test/browser/plugin-workspace.test.tsx` 覆盖目录仅显示已安装/内置/需要处理、无“最近操作”与“记录”筛选、详情不含操作历史、问题诊断页默认折叠全部收据并支持重试/清空；`plugin-workspace.test.tsx` 覆盖卸载失败收据在问题诊断可达且不泄漏到插件详情。门禁：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:comments`、`pnpm check:maintainability`、`pnpm check:duplication`。
