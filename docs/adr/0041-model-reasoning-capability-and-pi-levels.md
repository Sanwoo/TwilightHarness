# ADR-0041: 按模型解析推理能力并映射到 Pi 推理档位

- 状态：已接受
- 日期：2026-12-31
- 影响范围：`packages/shared` 模型 DTO，`apps/desktop` 模型目录/注册表/Pi Runtime，`apps/renderer` 模型选择器与自动化新建会话字段，模型路由快照

## 背景

供应商 `/models` 可能返回布尔推理标记，也可能返回包含 `supported_efforts`、`default_effort`、`mandatory` 等字段的对象（例如 OpenRouter）。此前 Twilight 只解析布尔值，并在界面与选择 DTO 中全局硬编码固定档位；运行时不携带模型级 `thinkingLevelMap`，且缺省选择会被当作 `off`，无法表达“使用模型默认”和显式关闭推理的区别。

Pi 固定使用 `off/minimal/low/medium/high/xhigh/max` 作为内部档位，并通过 `thinkingLevelMap` 将 Pi 档位映射为供应商请求值；协议适配器负责决定请求字段。Twilight 需要在该约束内动态表达能力，而不引入第二套档位或请求映射。

## 决策

- **Pi 档位是唯一内部选择词汇。** `ModelSelection.reasoningEffort` 使用 Pi 档位枚举（包含 `off`）；缺省表示“模型/供应商默认”，显式 `off` 才表示关闭推理。`ModelDefinition` 保留 `reasoning` 布尔字段，并新增当前可选字段 `reasoningCapability: { levels, map, default? }`；`levels` 是可用 Pi 档位，`map` 是 Pi 档位到供应商字符串/`null` 的映射，`default` 是供应商默认值对应的 Pi 档位。缺少该字段的模型定义仍是合法的“能力未解析”状态，但 `supportsReasoningLevel` 在无能力时返回 `false`，不放行任何显式档位。
- **模型目录解析优先级：** 当前接口 `/models` 显式返回的推理档位表 > Pi 内置模型目录（覆盖 OpenAI、Anthropic、DeepSeek、Google、xAI、Groq、Mistral、Cerebras、Fireworks、Together、GitHub Copilot、OpenCode Zen/Go、OpenRouter 等；按 provider 匹配，未知中转站再按模型 ID 有序回退）中该模型的 `reasoning`/`thinkingLevelMap` > 无可确认档位时只暴露“默认”。适配的主流接口形状：
  - OpenRouter / Reflection / Openference：顶层 `reasoning`（`supported_efforts` 为空数组/`null`、`default_effort`、`default_enabled`、`mandatory`、`toggle`、`control`，`null` 允许列表表示网关接受全部标准 effort）；
  - models.dev / OpenCode Zen & Go：嵌套 `capabilities.reasoning`（`supported`/`effort`/`toggle`/`default`/`budget`）及模型 `api.<protocol>.capabilities.reasoning` 按所选 API 覆盖；
  - Anthropic `/v1/models`：`capabilities.effort` 的逐档 `{supported}` 与 `capabilities.thinking.types.disabled`；
  - xAI / GitHub Copilot / FlexAI 等列表字段：`capabilities.reasoning_effort`、`capabilities.supports.reasoning_effort`、`reasoning_efforts` 与默认值字段；
  - Vercel AI Gateway：`tags` 中的 `reasoning` 与 `reasoning_options`（`effort.values`/`toggle`/`budget_tokens`）；
  - Google Gemini 原生 `/models`：`models[]`、`name: "models/..."`、`thinking`、`inputTokenLimit`/`outputTokenLimit`。
    布尔 `reasoning: true`、`capabilities.reasoning` 布尔值或 `supported_parameters`（数组或对象布尔）只表示支持推理，不推导全部档位；显式对象仅声明 `supported: true` 且无控制字段时与布尔形式一致，不虚构档位。粗粒度布尔（含负向 `false`）不得短路同行显式档位表或 Pi 内置兜底；显式档位表优先，仅控制字段对象与显式表/兜底合并而非短路为空，显式 `false` 在没有任何其他信号时仍为 `false`；`{ supported: true }` 与 `true` 语义一致。推理对象为空或所有字段未知/非法时视为未提供，不产生推理信号覆盖已知模型；显式 `supported: false` 优先于同一对象中的 `supported_efforts: null` 等档位字段，仅在无其他独立显式信号时返回不推理。`reasoning_efforts`/`capabilities.reasoning_effort` 为 `null` 时视为未提供列表，不等同于 OpenRouter `supported_efforts: null` 的全部标准档位语义；`reasoning_options` 仅在 `effort.values` 非空、`toggle` 或 `budget`/`budget_tokens` 等真实信号下标记推理支持，仅 `effort.values` 非空时作为显式档位表优先，`toggle` 作为控制信号、`budget` 作为粗粒度信号与 Pi 已知兜底合并，仅 budget 选项不虚构 Pi 档位。`/models` 返回空响应、缺少模型数组或模型为空时应报格式错误而不是覆盖为空目录；单个坏行被隔离跳过，仅无可用 `id`/`name` 的行被跳过，`id` 为 `null`/空时回退到 `name`，超长名称截断到共享 schema 上限；未知或形状异常的可选扩展字段被忽略，不使整行或整目录失效。OpenRouter `architecture.input_modalities`/`modality` 计入输入模态且数组输入统一 trim/大小写，数组为空时继续回退到 `modality` 等来源。内置 provider id 与 baseURL host 冲突时以实际 host 为准，内置 id 仅作未知 host 回退并仅匹配自有键；已识别 provider 未命中具体模型时不做跨 provider 的全局模型 ID 回退。
- **映射规则单一方向。** 显式档位表中，`none`/`off` 映射到 Pi `off` 可行时保留供应商原始 token；`mandatory: true` 使 `off` 不可用；其余 Pi 档位明确写为供应商字符串或 `null`，未声明档位显式写 `null`，避免未声明档位被 Pi 默认视为可用；无 effort 表时同样补齐未声明档位为 `null`，保证 Pi `getSupportedThinkingLevels()` 与 `levels` 一致。`default_effort` 单独保存为 `default`。Pi 内置预设按 Pi 的 `thinkingLevelMap` 语义计算可用档位并补齐一致映射。共享 schema 校验跨字段不变量：`default` 必须属于 `levels`、`map` 与 `levels` 一致、`reasoning: false` 不得携带 `reasoningCapability`；缺少可选 `reasoningCapability` 的模型表示能力未解析，不推导或放行显式档位。Twilight 不引入 OpenCode `Variant` 请求覆盖体系，也不做 Magpie 式自动降档/重试。
- **运行时按路由能力解析。** 解析出的 `reasoningCapability` 随路由与任务路由快照保留（纳入 route hash）；`sameModelRoute` 严格比较能力字段，缺失 `reasoningCapability` 的路由快照不再忽略能力差异；`RecordedModelRouteSchema = ModelRouteSnapshotSchema` 仅接受快照，旧 full route 记录与旧 `retryPolicy` 字段由精确 schema 拒绝。`runtimeModel()` 将其 `map` 传给 Pi 的 `thinkingLevelMap`，并按实际 provider/host、模型 ID 与 API 匹配从 Pi 内置目录读取 `compat`（不写入路由或快照；未匹配的自定义 provider 不注入目录 compat），保持 Anthropic adaptive effort、Moonshot deepseek、zai 等协议字段与 Pi 内置定义一致。选择缺省时使用能力中的 `default`（若存在）；显式 `off` 不向 Pi 传递推理 token，仅把档位留给 Pi 的关闭语义。凭证/流桥接只向 Pi 传非 `off` 的 Pi 档位，由 Pi 协议适配器写入最终请求字段；`openai-completions` 显式 `off` 缺少 `map.off` 映射时补 `none` 关闭字段，避免静默不发送。没有 `default` 时“默认”选择不得退化为 `off`：流桥接根据 Pi 适配器实际行为识别忽略 `thinkingLevelMap.off` 仍会隐式发送关闭字段的 `openai-completions` 格式（`zai`、`together`、`qwen`、`qwen-chat-template`、`baseten` 的 `chat_template_args.enable_thinking`、`chat-template`），在这些格式下抑制模型推理标记并把默认留给供应商；其余格式通过临时 `off: null` 抑制 Pi 隐含 off 字段。仅显式 `off` 才发送供应商关闭字段，显式档位正常映射。模型注册表拒绝不在当前能力中的显式档位；超范围档位返回受控公开错误。
- **任务模型切换可保留 Profile 默认。** `selectTaskModel` 输入新增可选 `preserveProfileDefault`：为 `true` 时仍完成路由、能力、上下文与确认校验，只提交任务模型，不修改 Profile 默认 `selection`，因而不触发双写回滚；缺省/`false` 保持原行为，同时更新 Profile 默认，第二写失败时回滚任务模型。模型目录列表与手动模型合并后的 providerView 遵守共享 `ModelCatalogSchema` 上限（10000 列表项 + 最多 1000 手动模型 = 11000）。同 id 的手动模型覆盖目录条目：手动模型自带 `reasoningCapability` 时以其为准；手动 `reasoning: false` 不携带能力；手动 `reasoning: true` 且未自带能力时保留合法目录 `reasoningCapability`，否则丢弃，避免产出不合法 `CatalogModel`。
- **UI 动态消费解析结果。** 模型选择器与自动化新建会话字段共享 `model-reasoning.ts` 的选项投影，只显示当前模型的 Pi 档位与独立的“默认（默认档位提示）”选项；未知档位模型仅显示“默认”。切换模型清除显式档位；目录刷新后失效的档位由模型选择器或日程草稿归一化为默认，不保留无效或未知显式档位（含缺少 `reasoningCapability` 的模型）。
- **不新增加密/目录依赖。** 暂不引入 models.dev 或 OpenCode 目录服务；后续如需补全只能作为缺失时的能力线索，且不得覆盖接口显式能力。

## 替代方案

- 继续使用全局硬编码档位：无法匹配不同供应商/模型真实支持档位，且把默认与 `off` 混为一谈，放弃。
- UI 直接保存供应商原始 effort 字符串：绕过 Pi 固定档位与协议映射，产生第二套词汇并可能发送不支持的档位，放弃。
- 把未配置的能力基档位保持 `undefined`：Pi 会把缺省的基础档位视为可用，导致界面与运行时能力不一致；显式档位表改为明确写 `null`，放弃缺省推导。
- 引入 OpenCode Variant/协议适配器或 Magpie 自动拟合：与 Pi 运行时协议适配重复并增加冲突面，超出当前需求，放弃。
- 将 models.dev 作为强依赖：需要远端缓存/降级目录且不能覆盖当前接口能力；当前直接使用接口与 Pi 预设已覆盖目标，暂不引入。

## 后果

- 正向：各模型显示实际可用的 Pi 档位；供应商特殊值与默认值可保留；任务路由快照可重现当时的映射；默认与显式关闭语义清晰；OpenRouter 对象形式不再导致整个模型列表校验失败。
- 成本与兼容：`ModelSelectionSchema` 枚举新增 `off`，缺省值的语义由“实际按 off 发送”调整为“使用模型默认（若目录提供）或 Pi 默认未指定行为”；`reasoningCapability` 仍是当前可选字段，缺少能力字段的模型定义合法但仅提供“默认”，路由与任务快照严格比较且不忽略能力缺失；旧 full route/任务记录与旧 `retryPolicy` 由精确 schema 拒绝，需清理本地数据或从已验证备份恢复；首次目录刷新后可能把失效档位归一化为默认，需要 UI 回归测试覆盖。
- 不变量：UI 不显示原始推理内容；供应商请求格式仍由 Pi 决定；`reasoningCapability` 仅包含 Pi 档位键，`levels` 是实际可选集合；强制推理模型不提供 `off`；外部列表的未知字段不会使目录解析整体失败；模型注册表/路由/快照必须保留能力字段，不能只保留 `reasoning` 布尔值。

## 验证

- `apps/desktop/test/model-reasoning.test.ts`：`/models` 顶层与嵌套 `capabilities.reasoning` 的布尔/对象能力解析、未知字段与强制/可关闭语义、Pi 预设定向、档位校验、路由与任务快照能力保留、Pi `getSupportedThinkingLevels` 对齐、默认与 `off` 的 Pi Agent 初始化与 Pi 适配器请求字段（含 Pi 目录 compat 下 Anthropic adaptive、Moonshot deepseek、zai、baseten `chat_template_args` 默认不关闭/`off` 关闭/显式档位映射与非 OpenRouter `off` 字段）、`PiLoad`/`PiCredential` DTO、跨字段 schema 不变量与未解析能力（缺少能力不放行显式档位、路由快照严格比较）；`model-listing-providers.test.ts`：Anthropic、xAI、Copilot、Vercel、Google 原生、OpenCode API 覆盖、稀疏目录、未知中转站全局回退与已识别 provider 隔离、OpenRouter `null` 允许列表与默认/强制语义、空/全非法推理对象忽略、显式 `supported: false` 优先于 null 允许列表、粗粒度负值/控制字段与显式表及 Pi 兜底合并、`reasoning_options` toggle/budget 与已知模型兜底合并及显式 effort 表优先、`reasoning_efforts` 信号、provider/host 冲突、数组输入 trim/大小写与空数组回退模态。
- `apps/desktop/test/model-registry.test.ts`：模型目录解析、空响应/坏行隔离、扩展字段容错与安全 id/name 回退、注册表持久化与能力一致性、手动模型合并覆盖/清空/保留能力（含 `parseDto` 校验）及 ProviderView 上限、明文密钥持久化与精确 schema 拒绝旧 Provider 字段/缺失 `key`、未解析模型读取；`model-switch-commit.test.ts`：任务模型提交回滚、`preserveProfileDefault` shared schema 与 guard/commit 行为；`model-and-settings-guards.test.ts`：`preserveProfileDefault` 仍走确认与路由校验。
- `apps/renderer/test/model-settings-status.test.ts`：日程模型选项保留能力、归一化过期档位并在缺少能力时剥离显式档位。
- `apps/renderer/test/browser/model-settings.test.tsx`：推理档位动态选项、默认与显式 `off` 的选择提交、目录刷新后失效档位归一化、缺少能力时归一化为默认并移除未知显式档位。
- `apps/renderer/test/browser/schedules-new-session.test.tsx`：自动化新建会话字段动态档位与 `off` 提交。
- 门禁：受影响工作区 `check-types`、`lint`、`test` 与 `build`。
