# ADR-0038: 模型 API Key 明文保存在 Profile 的 models.json

- 状态：已接受（Web 搜索 API Key 随后按同一本机明文模型改存 `web-search.json`，由 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md) 修订）
- 日期：2026-12-28
- 影响范围：`apps/desktop/src/execution/models/model-*`、`apps/desktop/src/app/privileged-actions/models.ts`、`packages/shared/src/capabilities/models.ts`、`apps/renderer/src/settings/model-*`、存储/恢复与模块文档、相关测试

## 背景

模型服务详情此前为每个服务提供“仅本次会话使用”开关（对应 ADR-0023 的凭据开关统一），随后改为依赖系统安全存储自动加密保存，不可用时退化为当前 Profile 的内存凭据。该方案要求跨平台系统加密后端始终可用，且不可用时重启后 Key 会丢失、用户需要重填；同时在模型服务表单中暴露“仅本次会话使用”容易被误解为对话会话。模型配置需要采用与同类本机工具（如 OpenCode）一致的本机明文安全模型：接受本机账户与磁盘权限作为信任边界，将 Provider 配置与 API Key 一并保存在 Profile 的本机配置文件中，不引入 SQLite 或系统加密依赖。

## 决策

- **API Key 明文写入 `models.json`。** 模型 Provider 元数据与 API Key 均由模型服务保存在 Profile 目录的 `models.json`（DurableStore v1），Provider 记录使用显式 `key: string | null` 字段。保存时新 Key 直接落盘，编辑时留空保留已有 Key，删除 Provider 同时移除记录与其 Key。文件以 `0600` 权限原子写入，Profile 目录保持 `0700`；`models.json` 不进入 Profile 备份。
- **移除模型专用 `persistence` 契约与内存回退。** `saveModelProvider` IPC 输入、`ModelProviderViewSchema`、`providerFingerprint` 移除 `persistence`；Renderer 模型设置不再读取 `LocalSnapshot.protectedStorage`。`hasKey` 仍表示是否存在已保存 Key，Provider 视图不返回明文 Key；API Key 字段不再显示明文保存在本机配置文件中的说明（由 [ADR-0043](0043-model-service-dialog-connection.md) 调整），仍不提供“仅本次会话使用”开关。
- **丢弃旧加密密文，不自动迁移。** 归一化旧 Provider（同时清理既有 `listing`/`retryPolicy`/`modelsMaxAgeMs`）时删除遗留 `encrypted` 字段；缺失 `key` 的记录统一补 `null`。不尝试解密旧密文，旧 Provider 升级后显示缺少 API Key，用户重新输入并确认保存后写入明文 Key。
- **不改动其他能力的凭据语义。** `credential-storage.ts` 与 MCP、自动化 HTTP API、插件等仍共用受保护存储/内存凭据路径保持不变；`LocalSnapshot.protectedStorage` 继续保留给这些能力使用。Web 搜索随后由 [ADR-0045](0045-web-search-plaintext-key-and-settings-simplification.md) 采用与模型 Key 一致的本机明文存储（`web-search.json`）与设置页精简，不再依赖受保护存储或 `persistence`。不引入 SQLite。

## 替代方案

- **系统安全存储加密或内存回退**：需要跨平台安全存储后端与 `protectedStorage` 分支，不可用时重启丢 Key、体验不一致，不采用。
- **保留“仅本次会话使用”开关**：仍无法解决重启丢 Key 与 `protectedStorage` 依赖，且表单语义容易与对话会话混淆，不采用。
- **SQLite 或自建弱加密封装**：仍无法抵御同用户本机进程读取，反而增加依赖与存储复杂度，不采用。
- **自动解密迁移旧 `encrypted`**：旧密文与平台系统密钥绑定，无法保证跨环境可解密；直接丢弃并由用户重填更简单可预期。

## 后果

- 正向：模型 Provider 与 API Key 跨平台行为一致，重启后保留；Renderer 不再依赖 `protectedStorage`，模型契约更简单。
- 成本与风险：API Key 以明文落盘，本机同用户进程或能读取 Profile 目录者可读取；安全依赖 `0600`/`0700` 文件权限与操作系统用户目录保护，Profile 目录被复制/同步时 Key 也会随之传播。密钥替换、端点/协议变化与 Provider 删除仍经原生确认保护，Renderer 不接收明文，配置不进入备份。
- 兼容成本：旧 `encrypted` 密文不迁移，升级后原有服务需重新输入一次 API Key。
- 不变量：`models.json` 不进入备份；Renderer 只会收到 `hasKey`，不会收到明文 Key；明文 Key 仅在 Host 内用于模型请求与目录发现；删除 Provider 会同步清除其 Key。

## 验证

- `apps/desktop/test/model-registry.test.ts`：明文 Key 落盘、重开恢复、留空保留、删除清除、旧 `encrypted`/缺失 `key` 归一化与首次写入清理。
- `apps/renderer/test/browser/model-settings.test.tsx`、`apps/renderer/test/browser/draft-forms.test.tsx`：不依赖 `protectedStorage`/`persistence` 的保存输入、明文说明与保存失败重试。
- 文档：[renderer](../modules/renderer.md)、[storage-layout](../reference/storage-layout.md)、[storage-recovery](../architecture/storage-recovery.md)、[ADR-0023](0023-local-settings-detail-pages.md)。
