# ADR-0019: 设置界面简化与引擎细节下沉

- 状态：已接受；执行设置字段与界面部分后续由 [ADR-0022](0022-execution-settings-secondary-pages.md) 与 [ADR-0042](0042-execution-settings-model-simplification.md) 修订，模型服务与模型高级选项部分由 [ADR-0043](0043-model-service-dialog-connection.md) 修订
- 日期：2026-12-23
- 影响范围：`packages/shared` 设置/模型/PTC/重试 DTO、`apps/desktop` 存储与模型/PTC/插件/重试、`apps/renderer` 设置页与插件设置表单、测试与文档

## 背景

主设置界面暴露了过多执行引擎内部参数：并发与子代理上限、PTC 资源限额、压缩策略覆盖、模型请求重试、目录刷新间隔、工具并行上限等。这些参数让普通用户误以为自己需要调优，也形成了错误承诺：持续重试可能绕过鉴权/4xx 失败并持续计费，手调 PTC/工具上限与部署安全边界耦合，旧配置字段长期留在新协议中。设置页应优先展示权限、审批、提问等待等安全与体验主路径，同时保留高级覆盖能力与旧 Profile 的可读性。

## 决策

- **执行设置分层（界面与字段模型已由 [ADR-0022](0022-execution-settings-secondary-pages.md)、[ADR-0042](0042-execution-settings-model-simplification.md) 修订）。** 主界面只保留权限预设、审批策略和“提问超时等待”单一开关加秒数（默认持续等待）；子代理并发/嵌套深度、待办并行移入折叠的“高级选项”，保留默认值重置与成本/费用提示。`maxParallelToolCalls` 从 `ExecutionSettingsSchema` 移除，`normalizeExecutionSettings` 在读取旧 Profile 和保存入口删除该字段、补齐缺失的必填默认值，精确 IPC DTO 继续拒绝未知字段。后续将独立审批策略覆盖移入“高级选项”、统一恢复默认值并把进程沙箱并入运行环境页，见 [ADR-0022](0022-execution-settings-secondary-pages.md)。
- **PTC 用户面与部署面分离。** `PtcUserSettings` 只包含 `executionMode` 与 `scriptPersistence`；六个执行/输出/消息/堆限额由 `ptcDeploymentLimits` 固定为部署常量。`PtcSettingsInputSchema` 联合用户对象与完整旧对象，旧完整对象仍可由 Profile 和插件槽读取，但 `resolvePtcSettings` 始终以部署限额覆盖旧限额；内置插件写入落盘规范化为用户对象，权限确认比较解析后的完整运行配置。
- **模型目录自动同步。** 模型 Provider 不再暴露远端目录开关与刷新间隔；默认缓存周期由共享 `defaultModelCatalogMaxAgeMs` 单一提供，只保留手动刷新。旧 Provider 记录中的 `listing`、`retryPolicy`、`modelsMaxAgeMs` 在打开 Profile 时经 `normalizeModelRegistryState` 原始输入归一化后按精确 `StateSchema` 校验，首次确认写回后从磁盘移除；`DurableStore` 磁盘漂移校验比较归一化后的已确认状态，使旧字段可在首次写入时安全清理。
- **模型重试有界化。** 移除 `retryPolicy: always` 配置与无限重试；`pi-request-retry.ts` 使用共享 `boundedModelRetry`（500ms 起步、10s 上限、最多 5 次、10% 抖动）和 `retryableModelFailureCodes`（空响应、限流、服务端、超时、传输），鉴权/4xx/上下文溢出不重试。历史 `RetryPolicySchema` 和 `ModelRetrySchema` 保留以解析旧事件/任务记录，新 Provider 保存不再写入 `retryPolicy`。
- **工具并发内置。** 工具批次上限由共享 `automaticToolBatchLimit = 10`（对齐 DSH agent-loop 默认值）决定，移除主界面的工具并发设置与内置插件 `parallel` 设置槽；是否并行由工具元数据 `isConcurrencySafe` 判定。MCP 仅在显式只读或非破坏性幂等且非开放世界注解下保守选入并行批次。
- **模型与压缩高级化（模型服务部分已由 [ADR-0043](0043-model-service-dialog-connection.md) 修订）。** 官方服务 Dialog 主路径仅保留 API Key，不提供“高级选项”；自定义兼容接口与额外自定义服务直接展示 Base URL、API Key、API 协议、可编辑接口名称并自动获取模型列表预览，手动模型条目仅在获取失败/返回空/手动配置或已有手动条目时显示，不再使用“高级选项”折叠壳，Provider ID 由系统自动生成且不显示编辑框；模型条目的上下文容量、最大输出与压缩策略覆盖收进模型条目内的折叠高级区，默认压缩策略保持自动；`imagePolicy` 等自动/高级能力不占主路径。
- **插件设置声明式表单。** Renderer 将主进程目录投影的 `settingSchemas` 传入声明式设置编辑器；支持简单对象 schema（布尔、字符串、整数/数字及范围、枚举/字面量 `anyOf`、可选字段）并即时校验、按字段类型提交，未设置的可选布尔/文本字段保存时省略。空 schema、数组/嵌套对象、允许额外属性或含未建模关键字的 schema，以及已保存值含表单外键时回退原始 JSON 文本区，同时保留 revision 冲突、重新读取与保存失败回读语义。

## 替代方案

- **保留主界面全部参数但加说明**：仍暴露引擎内部概念和大量无效组合，普通用户难以判断风险，放弃。
- **直接删除旧字段并拒绝旧 Profile**：实现简单但破坏用户已保存配置与历史记录读取，放弃；采用入口归一化与联合可读 schema。
- **继续使用无界 `always` 重试**：可为临时故障重试，但鉴权/参数错误会无限计费且掩盖真实故障，放弃。
- **用单一全局并发常量替代工具元数据**：实现最小，但无法表达只读工具与有副作用工具的安全差异，放弃。
- **只把插件 schema 留给插件自行实现表单**：需要每个插件重复 UI 与校验，无法统一 revision/冲突语义，放弃；复杂 schema 仍可用 JSON 回退。

## 后果

- 正向：设置页主路径只保留用户能理解且与安全/成本相关的控制；默认值由 shared 与 main 单点提供；旧 Profile、旧 PTC 完整配置、旧模型 Provider 与历史重试事件仍可读。
- 成本与风险：新增/修改了设置、模型、PTC、插件 schema 的边界校验与归一化；`DurableStore` 的漂移校验改为按归一化状态比较，需要继续由存储测试覆盖；声明式表单只承诺简单对象 schema，复杂 schema 走 JSON 回退。
- 不变量：精确 TypeBox DTO 继续拒绝未知字段；PTC 部署限额不可被 Renderer 覆盖；模型重试不重试鉴权/4xx/上下文溢出；工具默认不并行，只有元数据显式声明安全才并行；旧模型字段仅在归一化后可被首次写入清理；增权仍由 main 原生确认。

## 验证

- `packages/shared/test/ptc-settings.test.ts`、`settings-simplification.test.ts`：PTC 用户/部署分离、旧完整对象可读、执行设置归一化、有界重试与历史策略可读。
- `apps/desktop/test/model-request-retry.test.ts`、`mcp-concurrency.test.ts`：五次上限、鉴权/4xx 不重试、MCP 注解并行准入。
- `apps/desktop/test/model-registry.test.ts`：旧 Provider 字段归一化、精确状态校验与首次写回清理。
- `apps/desktop/test/capability-authorization.test.ts`、`builtin-plugin-settings.test.ts`：PTC 权限确认、插件槽与设置写入边界、旧完整 PTC 规范化写回。
- `apps/renderer/test/browser/{settings-panels,model-settings,draft-forms,settings-pages,plugin-workspace,plugin-runtime-regressions}.test.tsx`：高级选项折叠（执行设置部分已由 ADR-0022/ADR-0042 收敛）、PTC/模型设置简化、执行设置高级区（已由 ADR-0022/ADR-0042 更新）、内置目录读取失败重试与过期 scope 结果丢弃、声明式设置表单与 JSON 回退、冲突与读取重试；`apps/renderer/test/plugin-client-module.test.ts`：内建客户端白名单拒绝外部 clientEntry。
- 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 与相关质量门禁。
