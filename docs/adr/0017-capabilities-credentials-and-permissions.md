# ADR-0017: 搜索、模型凭据与 Native 系统权限边界

- 状态：已接受
- 日期：2026-12-22（合并修订至 2026-12-29）
- 合并来源：ADR-0017、ADR-0038、ADR-0039、ADR-0045
- 影响范围：`packages/shared/src/capabilities/{web,models,native}.ts`、`apps/desktop/src/capabilities/{web,native}/`、`apps/desktop/src/execution/models/model-*`、`apps/desktop/src/kernel/policy/{capabilities,native}.ts`、`apps/desktop/src/app/privileged-actions/{capabilities,models}.ts`、`apps/desktop/src/app/profile-resources-stores.ts`、`apps/renderer/src/settings/{web-settings*,model-*,native-settings*,web-service-catalog.ts}`、`apps/renderer/src/workbench/resources/native-resource-parts.tsx`、存储/恢复与模块文档、相关测试

## 背景

Web 搜索原先仅支持用户自行配置 DeepSeek Messages 兼容端点和 Key，默认没有可用搜索工具；OpenCode `v2.6.6` 内置免 Key（keyless）搜索实现，可提供默认能力与自备搜索兜底。随后 Web 搜索凭据从系统安全存储与“仅本次会话使用”回退收敛为本机明文 `web-search.json`，并精简设置页字段（最后修订见本 ADR）。

模型服务此前为每个服务提供“仅本次会话使用”开关，并依赖系统安全存储自动加密；不可用时重启丢 Key、需要重填，且该表述容易与对话会话混淆。模型配置改为与本机工具一致的本机明文安全模型，将 Provider 配置与 API Key 保存在 Profile 的 `models.json`。

Native 控制此前除 macOS 系统权限外，还在 Profile 内使用 `native-permissions` DurableStore 按应用身份记录 `always`/Session `allow`/`deny`，设置页提供逐应用授权 UI。该层与 macOS 系统权限并行，增加白名单、撤销与存储失败冻结路径；最终移除，仅依赖 macOS 系统权限。

## 决策

### Web 搜索 provider 与默认选路

- **复制 OpenCode 实现而不是重写搜索逻辑。** 从 OpenCode `v2.6.6` 的 `packages/core/src/plugin/websearch/*` 与 `packages/core/src/websearch.ts` 复制 provider 端点、请求头/body、MCP JSON-RPC/SSE 解析、`isError`、25 秒超时、256 KiB 响应上限、TypeBox 响应 schema 校验、session affinity、15 分钟配额冷却、429 `Retry-After`/默认 60 秒冷却与 random failover。请求使用 OpenCode Desktop v2.6.6 的 `app` 身份（`User-Agent: opencode/latest/2.6.6/desktop`）；会话永久删除完成时清除对应 sessionID 的 affinity。保留 MIT 许可证与来源说明（`apps/desktop/src/capabilities/web/opencode/LICENSE`）。
- **不引入 Effect 依赖。** OpenCode 源码依赖 Effect/plugin 运行时；Twilight 只把外层 HttpClient/plugin 壳适配到现有 `undici` 和 main 进程，provider 业务行为不变。
- **默认选择规则。** 未配置自备搜索时默认使用 OpenCode keyless provider 链（Exa、Firecrawl、Parallel、Tavily、TinyFish）；用户保存自备搜索配置且凭据可用时默认使用自备搜索；自备搜索缺少/无法读取凭据或请求失败时自动降级使用 keyless 链。该规则通过 Select 当前选中项与保存的异常 reason 提示体现（旧的“免费默认可用/已配置自备搜索”状态行已移除）；页面直接以整行布局“搜索服务”标签 + 约 236px 宽的小型分组 Select 为入口，默认选中当前配置，选择服务后在其下方展开对应字段，不再使用模态 Dialog、完整服务目录或“默认搜索，无需 API Key”说明。
- **keyless 查询与隐私。** keyless provider 查询会发给第三方；自备搜索读取或请求失败时设置页保留降级原因提示。

### 通用自备搜索配置与协议

- **通用自备搜索配置。** `WebSearchConfig` 改为按 `kind` 区分的联合：`keyless`、`anthropic-messages`、`openai-responses`、`exa`、`firecrawl`、`parallel`、`tavily`、`tinyfish`、`perplexity`、`custom-http`。旧的 DeepSeek Messages 配置读取时迁移为 `anthropic-messages`，保留原 `baseURL`、`model`、`maxTokens`、`maxUses` 与内部凭据引用；迁移后若 `baseURL` 与官方端点不一致，设置页展示该自定义 Base URL 与“恢复官方端点”入口，不再隐藏。旧 `encrypted` 密文不再读取或解密，统一归一化为 `key: null`，需用户重新填写。
- **协议与自定义服务。** `anthropic-messages` 调用 `{baseURL}/messages` 的 `web_search_20250305`；`openai-responses` 调用 `{baseURL}/responses` 的 hosted `web_search`；`custom-http` 以 POST `{"query":"..."}` 调用用户 URL，期望 `{"results":[{url,title,snippet}]}`，支持 Bearer、`x-api-key` 或无认证。官方搜索 provider 的 Key 模式复用 OpenCode 同源端点与解析。
- **结果可观测。** `WebSearchResult.provider` 返回实际提供服务的 provider id；失败路径保留安全错误文案和上游 usage（若有，包括自备与免费搜索均失败的情况），不把 `isError`/配额错误/畸形响应伪装为空搜索结果；取消请求返回 `WEB_ABORTED`。

### Web 搜索凭据明文存储与设置页语义

- **API Key 明文写入 `web-search.json`。** `StoredWebSettings` 由 `encrypted: string|null` 改为显式 `key: string|null`，直接保存在 main 进程 Profile 目录的 `web-search.json`（DurableStore v1）。沿用 `0600` 文件权限与 `0700` 目录约定、`onWriteFailure` freeze 行为和文件不进入 Profile 备份的边界；凭据按 provider/endpoint/内部 `credentialRef` 绑定，Renderer 只返回 `hasKey`，不返回明文 Key，也不能提交任意请求头。所有自备端点修改、凭据变更和 provider 切换继续经过 main trusted confirmation。
- **移除 Web 专用受保护存储与 `persistence` 契约。** `WebSettings` 视图移除 `persistence` 与 `protectedStorage`，`saveWebSettings` IPC 输入移除 `persistence`，`webSettingsBaseline` 不再包含 `persistence`；`openWebSettings` 只接收目录与 freeze 回调，不再创建或接收 crypto/platform 凭据依赖。`web-settings.ts` 直接读取已保存的 `key`，保留现有异常 reason、自动降级免费搜索与 trusted confirmation/漂移校验语义。
- **保存语义对齐模型 Key。** 新 Key 直接覆盖落盘；同一绑定编辑留空保留已有 Key，重新填写则覆盖旧 Key；显式 `clearKey` 清除；provider/endpoint/binding 变化且没有新 Key 时清除旧 Key；`keyless` 不需要 Key 并拒绝随 keyless 保存新 Key；无认证的自定义 HTTP 隐藏 Key 字段、由绑定变化清除旧 Key，并在主进程拒绝携带 Key 保存；`key` 与 `clearKey` 同时提交一律拒绝。上述 keyless/无认证/冲突校验在共享校验入口执行，`saveWebSettingsGuarded` 在弹出 trusted confirmation 前即拒绝，`webSettings.save` 复用同一校验；trusted confirmation 的凭据变更文案结合当前 `hasKey` 与目标配置是否需要 Key 生成，区分移除已保存 Key、当前无旧 Key 可清除与目标无需 Key，且不承诺不会发生的重新填写。对无需 Key 的配置（keyless 或无认证自定义 HTTP），视图 `hasKey` 始终为 `false`、解析始终返回 `key: null`，保存时清除磁盘残留 Key。凭据绑定仍由内部 `credentialRef` 与端点/认证方式决定，但不再向用户展示或编辑。
- **旧密文不尝试解密。** 旧 `web-search.json` 中的 `encrypted` 字段在归一化时删除且缺失 `key` 补 `null`，不调用系统解密，用户需重新填写；旧 DeepSeek Messages 配置仍按既有逻辑迁移为 `anthropic-messages` 并递增 revision，迁移与首次确认写入同时清理旧 `encrypted` 字段。`DurableStore` 磁盘漂移比较同样使用归一化状态，避免旧字段触发误冻结。
- **设置页按服务类型收敛。** 移除“仅本次会话使用”开关、`memory`/`setMemory` 状态与 props、“API Key 引用”字段以及字段下方凭据存储长说明（保留 API Key placeholder 的留空保留提示）。免费搜索无字段且无“默认搜索，无需 API Key”说明；第三方搜索仅 API Key；官方模型搜索（OpenAI / Anthropic hosted web_search）仅“搜索模型”+ API Key（搜索模型预填默认模型且允许用户编辑，切换服务到官方搜索时使用官方端点，常规官方配置不展示 Base URL；为兼容迁移的旧 DeepSeek/自定义 Messages 配置，若已保存或草稿端点与官方端点不一致则展示可编辑 Base URL 与“恢复官方端点”入口；最大输出 Token 与 Anthropic 单次最多搜索次数使用默认配置，全部服务不再提供“高级选项”）；自定义 HTTP 为 URL + 认证方式 + API Key，无高级选项；无认证时隐藏 API Key；不再出现空折叠面板。
- **设置页分组与交互细节。** 搜索服务 Select 分组为“默认”（免费搜索）、“官方模型搜索”（OpenAI / Anthropic hosted search）、“自备搜索接口”（自定义 HTTP）与“第三方搜索 API”；自定义 HTTP 默认 URL 为空并使用 placeholder，官方模型搜索“搜索模型”字段提示需使用支持 hosted web_search 的模型，API Key placeholder 统一为“留空保留已保存的 Key”/“输入 API Key”。保存默认 disabled、仅在存在未保存变更时启用、无取消按钮；“撤销搜索凭据…”仅按已保存配置 `saved.hasKey` 显示于保存左侧（不受草稿服务类型影响，不再放进独立危险区，也不长期显示禁用态）；撤销只操作已保存配置与 Key，存在未保存草稿时不清空草稿，成功后将保留的草稿按新 revision 重基，避免静默丢弃修改；草稿冲突时保存与撤销同时禁用并在控制器拒绝保存，避免以旧 revision 提交；reason/冲突重试/保存与撤销/pending 禁用等既有交互保持一致，保存与撤销结果通过 toast 反馈而非表单内联错误。

### 模型 API Key 明文存储与契约

- **API Key 明文写入 `models.json`。** 模型 Provider 元数据与 API Key 均由模型服务保存在 Profile 目录的 `models.json`（DurableStore v1），Provider 记录使用显式 `key: string | null` 字段。保存时新 Key 直接落盘，编辑时留空保留已有 Key，删除 Provider 同时移除记录与其 Key。文件以 `0600` 权限原子写入，Profile 目录保持 `0700`；`models.json` 不进入 Profile 备份。
- **移除模型专用 `persistence` 契约与内存回退。** `saveModelProvider` IPC 输入、`ModelProviderViewSchema`、`providerFingerprint` 移除 `persistence`；Renderer 模型设置不再读取 `LocalSnapshot.protectedStorage`。`hasKey` 仍表示是否存在已保存 Key，Provider 视图不返回明文 Key；API Key 字段不再显示明文保存在本机配置文件中的说明（由 [ADR-0019](0019-settings-and-ui-simplification.md) 调整），仍不提供“仅本次会话使用”开关。
- **丢弃旧加密密文，不自动迁移。** 归一化旧 Provider（同时清理既有 `listing`/`retryPolicy`/`modelsMaxAgeMs`）时删除遗留 `encrypted` 字段；缺失 `key` 的记录统一补 `null`。不尝试解密旧密文，旧 Provider 升级后显示缺少 API Key，用户重新输入并确认保存后写入明文 Key。
- **不改动其他能力的凭据语义。** `credential-storage.ts` 与 MCP、自动化 HTTP API、插件等仍共用受保护存储/内存凭据路径保持不变；`LocalSnapshot.protectedStorage` 继续保留给这些能力使用。Web 搜索已采用与模型 Key 一致的本机明文存储（`web-search.json`）与设置页精简，不再依赖受保护存储或 `persistence`。不引入 SQLite。

### Native 控制仅依赖 macOS 系统权限

- **唯一授权层**：Native 控制仅依赖 macOS 系统权限 `accessibility`（辅助功能）与 `screenRecording`（屏幕录制）。设置分类与页面统一命名为“系统权限”，保留权限状态检查、“请求权限”“系统设置”“刷新”，不提供冗余只读排查区；系统权限请求继续经 main 原生确认 `native-os-permission`（`requestNativeOsPermissionGuarded`）。系统权限未授予时 `screenshot`、`getState` 等操作继续拒绝。
- **移除应用级白名单与同意**：删除 `NativePermissionsSchema`/`NativePermissions`、`native-permissions` DurableStore 的读写、consent/revoke 输入与 IPC、`requestNativeConsentGuarded`、`nativeConsentConfirmation` 与 `native-consent` 确认类型、`native:application` 操作审批、`NativeStatus.applications`，以及设置页的已授权应用、应用身份检查、授权范围 UI。`getApp` 后无需应用同意即可选择并操作应用；Native 工具不再因应用未授权触发操作审批。
- **保留非白名单安全不变量**：会话/任务/scope guard、观察 60s TTL、坐标必须依赖精确截图、`authorizeImage` 与项目 fileAccess 校验、取消与 `NATIVE_EFFECT_UNKNOWN`、helper 生命周期与不重放、Renderer 不接触 helper 路径/命令。Native 工具描述说明依赖 macOS 系统权限，并保留先观察后输入、不可信应用内容等约束。
- **旧存储停止读写**：旧 `native-permissions.json` 不再读写，不迁移、不删除，也不进入任何新读取路径；旧 Profile 目录中的该文件可能继续存在，但不再读取、不要求迁移或删除。

## 替代方案与边界

- **引入 Effect 并原样复制 OpenCode 整个 websearch service**：会引入一整套新生产依赖与 OpenCode 内部 plugin 兼容层，超出 Twilight 现有架构，拒绝。
- **只保留 DeepSeek Messages 自定义端点**：用户需要自行购买/配置专用服务，且不兼容其他 API，拒绝。
- **把搜索绑定到聊天模型 API**：Twilight 支持任意模型中转，无法保证其支持 hosted web_search，拒绝。
- **自备搜索失败时静默报错而不降级**：降低可用性，拒绝。
- **继续使用系统安全存储或内存回退**：与模型 Key 行为不一致，重启丢 Key、维护 `protectedStorage` 与 crypto 依赖，不采用。
- **保留“仅本次会话使用”开关与 API Key 引用字段**：仍无法解决重启丢 Key，且暴露已退役语义；引用字段也无法再改变实际绑定（仅内部默认值使用），不采用。
- **自动解密迁移旧 `encrypted`**：旧密文与平台系统密钥绑定，无法保证跨环境可解密；直接丢弃并由用户重填更简单可控。
- **SQLite 或自建弱加密封装**：仍无法抵御同用户本机进程读取，反而增加依赖与存储复杂度，不采用。
- **保留“高级选项”折叠面板或完整服务目录**：自定义 HTTP、第三方与官方模型搜索均不再需要用户调整低频字段（官方模型搜索的辅助模型/输出 Token/搜索次数使用默认配置），只会增加噪音，不采用。
- **保留 Native 逐应用白名单但默认允许所有应用 / 迁移旧白名单**：仍需维护存储、撤销 UI 与失败冻结路径，或把旧 Profile 授权继续带入新模型增加迁移风险与兼容层；选择移除额外授权层，以 macOS 系统设置作为统一授权与撤销入口。

## 后果

- **正向**：默认无需购买搜索服务即可使用并保留自备搜索可观测兜底；模型 Provider 与 API Key、Web 搜索凭据跨平台行为一致，重启后保留；Renderer 不再依赖 `protectedStorage`，契约与设置页更简单；Native 权限模型与 macOS 一致，用户可在 macOS 系统设置中统一撤销权限，设置页、IPC 与 Native 服务状态更简单。
- **成本与风险**：Web 搜索 keyless provider 受第三方免费额度/地区限制，仍需真实环境探测；需维护复制的 provider 行为、多协议适配器、旧配置迁移与设置页。API Key 以明文落盘，本机同用户进程或能读取 Profile 目录者可读取；安全依赖 `0600`/`0700` 文件权限与操作系统用户目录保护，Profile 目录被复制/同步时 Key 也会随之传播。授予 Native 系统权限后，提示词注入或误操作可观察、截图并控制任意本机应用，不再有按应用最小权限或拒绝列表，依赖系统权限状态、helper 运行边界以及观察 TTL、精确截图坐标、项目 fileAccess 等不变量降低误操作与数据外泄。
- **兼容与迁移**：旧 `encrypted` 密文（模型 Provider 与 Web 搜索）均不迁移、不尝试解密，升级后原有服务需重新输入一次 Key；旧 DeepSeek Messages 配置迁移为 `anthropic-messages` 并保留自定义端点展示与恢复入口。旧 `native-permissions.json` 不迁移、不删除。密钥替换、端点/协议变化、Provider 删除仍经原生确认保护。
- **不变量**：`models.json` 与 `web-search.json` 不进入备份；Renderer 只收到 `hasKey`，不会收到明文 Key；模型明文 Key 仅在 Host 内用于模型请求与目录发现，Web 搜索明文 Key 由主进程仅在搜索请求/解析时读取，`credentialRef` 仅作为内部绑定字段保留；删除 Provider 会同步清除其 Key；写入失败冻结与显式恢复行为保持；免费搜索与无认证自定义 HTTP 不要求 Key；Native 工具不因应用未授权触发操作审批。
- **文档同步**：相关模块文档、存储布局/恢复、权限矩阵与开发手册已移除 Web 搜索受保护存储/会话开关/引用字段的当前语义描述。

## 验证

- Web 搜索与设置：
  - `apps/desktop/test/web-search-providers.test.ts` 断言 OpenCode provider 端点、请求头（含 User-Agent）、请求形状、SSE/MCP、isError、畸形响应拒绝、冷却/Retry-After/failover、session affinity 清理、取消与默认/优先自备/失败降级选路。
  - `apps/desktop/test/web-search-own.test.ts` 覆盖 Anthropic Messages、OpenAI Responses 和自定义 HTTP 请求/响应映射与 usage。
  - `apps/desktop/test/web-settings.test.ts` 覆盖明文落盘与跨重开保留、`0600` 权限、编辑留空保留、同一绑定新 Key 覆盖旧 Key、`clearKey` 与 `key + clearKey` 同时提交拒绝、绑定变化后磁盘 Key 为 `null`、官方 OpenAI / 第三方 Exa / 自定义 HTTP bearer 与 `x-api-key` 携带 Key 保存、各协议明文解析、keyless 携带 Key 拒绝、无认证自定义 HTTP 携带 Key 拒绝与无 Key 解析、残留 Key 在无认证配置下视图/解析归零并在保存时清除、`saveWebSettingsGuarded` 确认前拒绝校验、旧 `encrypted` 归一化丢弃（不依赖 crypto）、legacy config 迁移保留自定义端点及首次写入清理旧字段、freeze 回调接线与确认文案（含无旧 Key → 需 Key、有 Key → keyless、有 Key → 无认证自定义 HTTP 等确认文案与最终持久化一致性），以及旧配置迁移、确认文案与无认证配置其余用例。
  - `apps/renderer/test/browser/web-settings.test.tsx` 覆盖设置页服务字段边界、无会话开关/无 API Key 引用/无任何高级选项面板、设置页默认选中当前服务的整行“搜索服务”小 Select、服务切换与下方动态字段/草稿重置、保存默认禁用且仅在服务选择或表单值变化后启用、无“取消”按钮、免费/官方（含旧自定义端点展示 Base URL 并可恢复官方端点）/自备/第三方保存、凭据复用与无认证隐藏、撤销仅按已保存 Key 显示且保留并重基未保存草稿、冲突时保存与撤销同时禁用并拒绝提交、toast 错误与成功反馈及表单无内联错误、pending/读取重试。
  - `ipc-confirmation.test.ts`、`model-and-settings-guards.test.ts`、`execution-guards.test.ts` 覆盖明文 Key 选路/协议请求、确认与漂移校验、无 `persistence` baseline。
- 模型凭据：
  - `apps/desktop/test/model-registry.test.ts`：明文 Key 落盘、重开恢复、留空保留、删除清除、旧 `encrypted`/缺失 `key` 归一化与首次写入清理。
  - `apps/renderer/test/browser/model-settings.test.tsx`、`apps/renderer/test/browser/draft-forms.test.tsx`：不依赖 `protectedStorage`/`persistence` 的保存输入、明文说明与保存失败重试。
  - 文档：[renderer](../modules/workbench.md)、[storage-layout](../architecture/storage.md)、[storage-recovery](../architecture/storage.md)、[ADR-0019](0019-settings-and-ui-simplification.md)。
- Native 权限：`apps/desktop/test/native-service.test.ts`（无白名单直接选择/执行、系统权限拒绝、guard、图片授权、无 store）、`capability-authorization.test.ts`、`ipc-boundary-guards.test.ts`、`apps/renderer/test/browser/native-settings.test.tsx`。
- 命令与门禁：`pnpm --filter @workspace/desktop test`、`pnpm --filter @workspace/renderer test`、`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm test:coverage`、`pnpm check:docs`、`pnpm check:architecture`、`pnpm check:unused` 及其他相关质量门禁。
