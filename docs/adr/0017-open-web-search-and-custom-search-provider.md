# ADR-0017: OpenCode keyless Web Search 与通用自备搜索 API

- 状态：已接受（Web 搜索凭据改为本机明文存储与设置页字段精简由 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md) 修订）
- 日期：2026-12-22
- 影响范围：`packages/shared/src/capabilities/web.ts`、`apps/desktop/src/capabilities/web/`、`apps/desktop/src/kernel/policy/capabilities.ts`、`apps/desktop/src/app/privileged-actions/capabilities.ts`、Renderer 网页检索设置、测试与文档

## 背景

Twilight 原先的 `web_search` 只支持用户自行配置 DeepSeek Messages 兼容端点和 Key，默认没有可用搜索工具。OpenCode `v2.6.6` 在其 MIT 开源仓库中内置了 Exa、Firecrawl、Parallel、Tavily、TinyFish 的免 Key（keyless）MCP/HTTP 搜索实现，以及 session affinity、配额/429 冷却和 random failover 逻辑。用户希望默认获得同等 keyless 体验，同时保留自己的搜索服务作为可靠兜底，且自备接口不能被限定为 DeepSeek Messages。

## 决策

- **复制 OpenCode 实现而不是重写搜索逻辑。** 从 OpenCode `v2.6.6` 的 `packages/core/src/plugin/websearch/*` 与 `packages/core/src/websearch.ts` 复制 provider 端点、请求头/body、MCP JSON-RPC/SSE 解析、`isError`、25 秒超时、256 KiB 响应上限、TypeBox 响应 schema 校验、session affinity、15 分钟配额冷却、429 `Retry-After`/默认 60 秒冷却与 random failover。请求使用 OpenCode Desktop v2.6.6 的 `app` 身份（`User-Agent: opencode/latest/2.6.6/desktop`）；会话永久删除完成时清除对应 sessionID 的 affinity。保留 MIT 许可证与来源说明（`apps/desktop/src/capabilities/web/opencode/LICENSE`）。
- **不引入 Effect 依赖。** OpenCode 源码依赖 Effect/plugin 运行时；Twilight 只把外层 HttpClient/plugin 壳适配到现有 `undici` 和 main 进程，provider 业务行为不变。
- **默认选择规则。** 未配置自备搜索时默认使用 OpenCode keyless provider 链（Exa、Firecrawl、Parallel、Tavily、TinyFish）；用户保存自备搜索配置且凭据可用时默认使用自备搜索；自备搜索缺少/无法读取凭据或请求失败时自动降级使用 keyless 链。该规则通过 Select 当前选中项与保存的异常 reason 提示体现（旧的“免费默认可用/已配置自备搜索”状态行已移除）；页面直接以整行布局“搜索服务”标签 + 约 236px 宽的小型分组 Select 为入口，默认选中当前配置，选择服务后在其下方展开对应字段，不再使用模态 Dialog、完整服务目录或“默认搜索，无需 API Key”说明。
- **通用自备搜索配置。** `WebSearchConfig` 改为按 `kind` 区分的联合：`keyless`、`anthropic-messages`、`openai-responses`、`exa`、`firecrawl`、`parallel`、`tavily`、`tinyfish`、`perplexity`、`custom-http`。旧的 DeepSeek Messages 配置读取时迁移为 `anthropic-messages`，保留原 `baseURL`、`model`、`maxTokens`、`maxUses` 与内部凭据引用；迁移后若 `baseURL` 与官方端点不一致，设置页会展示该自定义 Base URL 与“恢复官方端点”入口，不再隐藏；旧 `encrypted` 密文不再读取或解密，统一归一化为 `key: null`，需用户重新填写（见 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md)）。
- **协议与自定义服务。** `anthropic-messages` 调用 `{baseURL}/messages` 的 `web_search_20250305`；`openai-responses` 调用 `{baseURL}/responses` 的 hosted `web_search`；`custom-http` 以 POST `{"query":"..."}` 调用用户 URL，期望 `{"results":[{url,title,snippet}]}`，支持 Bearer、`x-api-key` 或无认证。官方搜索 provider 的 Key 模式复用 OpenCode 同源端点与解析。
- **信任边界与隐私。** 搜索凭据以明文 `key: string|null` 保存在 main 进程 Profile 的 `web-search.json`（`0600` 文件、`0700` 目录，不进入备份），并按 provider/endpoint/内部 `credentialRef` 绑定；Renderer 不能提交任意请求头或读取 Key，只收到 `hasKey`；所有自备端点修改、凭据变更和 provider 切换继续经过 main trusted confirmation。keyless provider 查询会发给第三方；自备搜索读取或请求失败时设置页保留降级原因提示。
- **结果可观测。** `WebSearchResult.provider` 返回实际提供服务的 provider id；失败路径保留安全错误文案和上游 usage（若有，包括自备与免费搜索均失败的情况），不把 `isError`/配额错误/畸形响应伪装为空搜索结果；取消请求返回 `WEB_ABORTED`。

## 替代方案

- 引入 Effect 并原样复制 OpenCode 整个 websearch service：会引入一整套新生产依赖与 OpenCode 内部 plugin 兼容层，超出 Twilight 现有架构，拒绝。
- 只保留 DeepSeek Messages 自定义端点：用户需要自行购买/配置专用服务，且不兼容其他 API，拒绝。
- 把搜索绑定到聊天模型 API：Twilight 支持任意模型中转，无法保证其支持 hosted web_search，拒绝。
- 自备搜索失败时静默报错而不降级：降低可用性，拒绝。

## 后果

- 正向：默认无需用户购买搜索服务即可使用，同时提供可观测、可配置的稳定性兜底。
- 成本：维护复制的 provider 行为、多协议适配器、旧配置迁移与设置页；keyless provider 受第三方免费额度/地区限制，仍需真实环境探测。
- 不变量与锚点：`web-search-providers.test.ts` 断言 OpenCode provider 端点、请求头（含 User-Agent）、请求形状、SSE/MCP、isError、畸形响应拒绝、冷却/Retry-After/failover、session affinity 清理、取消与默认/优先自备/失败降级选路；`web-search-own.test.ts` 覆盖 Anthropic Messages、OpenAI Responses 和自定义 HTTP 请求/响应映射与 usage；`web-settings.test.ts` 覆盖旧配置迁移、明文 Key 落盘/保留/清除、确认文案与无认证配置；`web-settings.test.tsx` 覆盖设置页默认选中当前服务的整行“搜索服务”小 Select、服务切换与下方动态字段/草稿重置、保存默认禁用且仅在服务选择或表单值变化后启用、无“取消”按钮/无会话开关/无 API Key 引用/无任何高级选项面板、免费/官方（含旧自定义端点展示与恢复官方端点）/自备/第三方保存、凭据复用与无认证隐藏、撤销保留草稿、pending 禁用、保存失败与读取失败重试（字段与凭据模型详见 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md)）。

## 验证

`pnpm --filter @workspace/desktop test`、`pnpm --filter @workspace/renderer test`、`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm test:coverage`、`pnpm check:patch-coverage` 及相关质量门禁。
