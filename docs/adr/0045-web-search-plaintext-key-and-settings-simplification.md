# ADR-0045: Web 搜索 API Key 明文保存在 Profile 的 web-search.json 与设置页精简

- 状态：已接受；修订 [ADR-0017](0017-open-web-search-and-custom-search-provider.md)、[ADR-0023](0023-local-settings-detail-pages.md) 与 [ADR-0038](0038-model-key-storage-without-session-toggle.md) 中 Web 搜索凭据与设置页语义
- 日期：2026-12-29
- 影响范围：`packages/shared/src/capabilities/web.ts`、`apps/desktop/src/capabilities/web/web-settings.ts`、`apps/desktop/src/app/profile-resources-stores.ts`、`apps/desktop/src/app/privileged-actions/capabilities.ts`、`apps/renderer/src/settings/web-settings*`、`apps/renderer/src/settings/web-service-catalog.ts`、测试与文档

## 背景

Web 搜索设置此前沿用受保护存储别名 `credential-storage` 与系统安全存储加解密保存 API Key，并保留“仅本次会话使用”内存回退与 `persistence`/`protectedStorage` 视图字段；Renderer 还暴露“API Key 引用”输入、凭据存储说明与会话开关。该方案与 [ADR-0038](0038-model-key-storage-without-session-toggle.md) 已移除的模型凭据模型不一致：系统加密后端不可用时重启丢 Key、需要 `openWebSettings` 注入 crypto/platform 依赖，且表单主路径被低频字段与说明占据。移除引用输入后，自定义 HTTP 与第三方搜索的高级选项面板已无实际字段，继续渲染会留下空折叠面板。

## 决策

- **API Key 明文写入 `web-search.json`。** `StoredWebSettings` 由 `encrypted: string|null` 改为显式 `key: string|null`，直接保存在 Profile 目录的 `web-search.json`（DurableStore v1）。沿用 `0600` 文件权限与 `0700` Profile 目录约定、`onWriteFailure` freeze 行为和文件不进入 Profile 备份的边界；Renderer 视图只返回 `hasKey`，不返回明文 Key。
- **移除 Web 专用受保护存储与 `persistence` 契约。** `WebSettings` 视图移除 `persistence` 与 `protectedStorage`，`saveWebSettings` IPC 输入移除 `persistence`，`webSettingsBaseline` 不再包含 `persistence`；`openWebSettings` 只接收目录与 freeze 回调，不再创建或接收 crypto/platform 凭据依赖。`web-settings.ts` 直接读取已保存的 `key`，保留现有异常 reason、自动降级免费搜索与 trusted confirmation/漂移校验语义。
- **保存语义对齐模型 Key。** 新 Key 直接覆盖落盘；同一绑定编辑留空保留已有 Key，重新填写则覆盖旧 Key；显式 `clearKey` 清除；provider/endpoint/binding 变化且没有新 Key 时清除旧 Key；`keyless` 不需要 Key 并拒绝随 keyless 保存新 Key；无认证的自定义 HTTP 隐藏 Key 字段、由绑定变化清除旧 Key，并在主进程拒绝携带 Key 保存；`key` 与 `clearKey` 同时提交一律拒绝。上述 keyless/无认证/冲突校验在共享校验入口执行，`saveWebSettingsGuarded` 在弹出 trusted confirmation 前即拒绝，`webSettings.save` 复用同一校验；trusted confirmation 的凭据变更文案结合当前 `hasKey` 与目标配置是否需要 Key 生成，区分移除已保存 Key、当前无旧 Key 可清除与目标无需 Key，且不承诺不会发生的重新填写。对无需 Key 的配置（keyless 或无认证自定义 HTTP），视图 `hasKey` 始终为 `false`、解析始终返回 `key: null`，保存时清除磁盘残留 Key。凭据绑定仍由内部 `credentialRef` 与端点/认证方式决定，但不再向用户展示或编辑。
- **旧密文不尝试解密。** 旧 `web-search.json` 中的 `encrypted` 字段在归一化时删除且缺失 `key` 补 `null`，不调用系统解密，用户需重新填写；旧 DeepSeek Messages 配置仍按既有逻辑迁移为 `anthropic-messages` 并递增 revision，迁移与首次确认写入同时清理旧 `encrypted` 字段。`DurableStore` 磁盘漂移比较同样使用归一化状态，避免旧字段触发误冻结。
- **设置页按服务类型收敛。** 移除“仅本次会话使用”开关、`memory`/`setMemory` 状态与 props、“API Key 引用”字段以及字段下方凭据存储长说明（保留 API Key placeholder 的留空保留提示）。免费搜索无字段且无“默认搜索，无需 API Key”说明；第三方搜索仅 API Key；官方模型搜索（OpenAI / Anthropic hosted web_search）仅“搜索模型”+ API Key（搜索模型预填默认模型且允许用户编辑，切换服务到官方搜索时使用官方端点，常规官方配置不展示 Base URL；为兼容 ADR-0017 迁移的旧 DeepSeek/自定义 Messages 配置，若已保存或草稿端点与官方端点不一致则展示可编辑 Base URL 与“恢复官方端点”入口；最大输出 Token 与 Anthropic 单次最多搜索次数使用默认配置，全部服务不再提供“高级选项”）；自定义 HTTP 为 URL + 认证方式 + API Key，无高级选项；无认证时隐藏 API Key；不再出现空折叠面板。搜索服务 Select 分组为“默认”（免费搜索）、“官方模型搜索”（OpenAI / Anthropic hosted search）、“自备搜索接口”（自定义 HTTP）与“第三方搜索 API”；自定义 HTTP 默认 URL 为空并使用 placeholder，官方模型搜索“搜索模型”字段提示需使用支持 hosted web_search 的模型，API Key placeholder 统一为“留空保留已保存的 Key”/“输入 API Key”。保存默认 disabled、仅在存在未保存变更时启用、无取消按钮；“撤销搜索凭据…”仅按已保存配置 `saved.hasKey` 显示于保存左侧（不受草稿服务类型影响，不再放进独立危险区，也不长期显示禁用态）；撤销只操作已保存配置与 Key，存在未保存草稿时不清空草稿，成功后将保留的草稿按新 revision 重基，避免静默丢弃修改；草稿冲突时保存与撤销同时禁用并在控制器拒绝保存，避免以旧 revision 提交；reason/冲突重试/保存与撤销/ pending 禁用等既有交互保持一致，保存与撤销结果通过 toast 反馈而非表单内联错误。

## 替代方案

- **继续使用系统安全存储或内存回退**：与模型 Key 行为不一致，重启丢 Key 且维护 crypto 依赖，不采用。
- **保留“仅本次会话使用”开关与 API Key 引用字段**：会持续暴露已退役语义，引用字段也无法再改变实际绑定（仅内部默认值使用），不采用。
- **自动解密迁移旧 `encrypted`**：旧密文与平台系统密钥绑定且兼容性不可保证，直接丢弃并由用户重填更简单可控，不采用。
- **保留“高级选项”折叠面板**：自定义 HTTP、第三方与官方模型搜索均不再需要用户调整低频字段（官方模型搜索的辅助模型/输出 Token/搜索次数使用默认配置），折叠面板只增加噪音，不采用。

## 后果

- 正向：Web 搜索与模型 Key 使用一致的本机明文安全模型与契约，重启后保留，Renderer 不依赖 `protectedStorage`；设置页仅展示各服务实际需要的字段。
- 成本与风险：API Key 以明文落盘，安全依赖本机账户与 `0600`/`0700` 文件权限；Profile 目录被复制/同步时 Key 随之传播；旧 `encrypted` 密文不迁移，升级后需重新填写一次 Key。密钥替换、端点/协议变化仍经原生确认保护，Renderer 不接收明文，配置不进入备份。
- 不变量：`web-search.json` 不进入备份；Renderer 只收到 `hasKey`；主进程仅在搜索请求/解析时读取明文 Key；`credentialRef` 仅作为内部绑定字段保留；免费搜索与无认证自定义 HTTP 不要求 Key；写入失败冻结与显式恢复行为保持。
- 文档同步：ADR-0017/0023/0038、模块文档、存储布局/恢复、权限矩阵与开发手册移除 Web 搜索受保护存储/会话开关/引用字段的当前语义描述。

## 验证

- `apps/desktop/test/web-settings.test.ts`：明文落盘与跨重开保留、`0600` 权限、编辑留空保留、同一绑定新 Key 覆盖旧 Key、`clearKey` 与 `key + clearKey` 同时提交拒绝、绑定变化后磁盘 Key 为 `null`、官方 OpenAI / 第三方 Exa / 自定义 HTTP bearer 与 `x-api-key` 携带 Key 保存、各协议明文解析、keyless 携带 Key 拒绝、无认证自定义 HTTP 携带 Key 拒绝与无 Key 解析、残留 Key 在无认证配置下视图/解析归零并在保存时清除、`saveWebSettingsGuarded` 确认前拒绝校验、旧 `encrypted` 归一化丢弃（不依赖 crypto）、legacy config 迁移保留自定义端点及首次写入清理旧字段、freeze 回调接线与确认文案，以及无旧 Key → 需 Key、有 Key → keyless、有 Key → 无认证自定义 HTTP 等确认文案与最终持久化一致性。
- `apps/desktop/test/web-search-providers.test.ts`、`web-search-own.test.ts`、`web-settings.test.ts`（其余用例）、`ipc-confirmation.test.ts`、`model-and-settings-guards.test.ts`、`execution-guards.test.ts`：明文 Key 选路/协议请求、确认与漂移校验、无 `persistence` baseline。
- `apps/renderer/test/browser/web-settings.test.tsx`：服务类型字段边界、无会话开关/无 API Key 引用/无任何高级选项面板、官方 OpenAI 与第三方 Exa 保存、旧官方自定义端点展示 Base URL 并可恢复官方端点、凭据复用与无认证隐藏、撤销仅按已保存 Key 显示且保留并重基未保存草稿、冲突时保存与撤销同时禁用并拒绝提交、toast 错误与成功反馈及表单无内联错误、pending/读取重试。
- 门禁：受影响 workspace 的 `lint`、`check-types`、测试，以及根级 `check:docs`、`check:architecture`、`check:unused` 与可行的整体检查。
