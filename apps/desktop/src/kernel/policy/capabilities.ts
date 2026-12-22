/**
 * Module: kernel/policy/capabilities
 * Responsibility: confirmation builders and change predicates for Forge, MCP and Web settings.
 * Boundary: pure functions; never resolves secrets itself.
 */
import { homedir } from 'node:os'
import { type ForgeAction, type McpServer, type WebSearchConfig, webSearchConfigCredentialBinding } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { escapedText, jsonText, type TrustedConfirmationRequest } from './shared.ts'

/** Confirmation for merge or ready actions on a remote GitHub PR. */
export const forgeActionConfirmation = (input: Pick<ForgeAction, 'action' | 'bindingId' | 'headSha' | 'requestId' | 'method'>, referenceUrl?: string): TrustedConfirmationRequest => ({
  kind: 'forge-action',
  title: input.action === 'merge' ? '合并远端 Pull Request' : '标记远端 Pull Request 为 Ready',
  message: input.action === 'merge' ? '允许合并远端 GitHub PR 吗？' : '允许将远端 GitHub PR 标记为 Ready 吗？',
  detail: [
    ...(referenceUrl ? [`PR：${escapedText(referenceUrl)}`] : []),
    `动作：${input.action}${input.method ? `（${escapedText(input.method)}）` : ''}`,
    `Head SHA：${escapedText(input.headSha)}`,
    `绑定：${escapedText(input.bindingId)} · 操作：${escapedText(input.requestId)}`,
    '',
    '此操作会直接修改远端 GitHub 仓库，可能不可逆；Renderer 请求本身不构成授权，必须由真人确认。',
    '请核对 PR、提交 SHA 与合并方式后由真人确认。',
  ].join('\n'),
  confirmLabel: input.action === 'merge' ? '确认合并 PR' : '确认标记 Ready',
  cancelLabel: '取消',
})

const mcpBindingDisplay = (binding: { value: string } | { secretRef: string }): string => ('secretRef' in binding ? `<secretRef:${binding.secretRef}>` : binding.value)
const mcpResolvedDisplay = (binding: { value: string } | { secretRef: string }, resolved: Readonly<Record<string, string | null>>): string => {
  if (!('secretRef' in binding)) return binding.value
  const value = Object.hasOwn(resolved, binding.secretRef) ? resolved[binding.secretRef] : undefined
  return value === undefined ? `<secretRef:${binding.secretRef}>` : `<secretRef:${binding.secretRef}>=${value === null ? '（已清除）' : value}`
}
const mcpEntriesJson = (entries: [string, string][]): string => jsonText(Object.fromEntries(entries))

const mcpServerKey = (server: McpServer): string => canonicalJson(JSON.parse(JSON.stringify(server)) as unknown)

/** MCP stdio servers spawn processes with app-host privileges; enabling or changing an enabled server and any secret write are privileged. */
export const requiresMcpSettingsConfirmation = (previous: readonly McpServer[], next: readonly McpServer[], secrets: Readonly<Record<string, string | null>> = {}): boolean => {
  const before = new Map(previous.map((server) => [server.serverName, mcpServerKey(server)]))
  if (next.some((server) => server.enabled && before.get(server.serverName) !== mcpServerKey(server))) return true
  // Any secret write or clear is privileged even while no server is enabled: a later enable/change must not activate an unseen value.
  if (Object.keys(secrets).length) return true
  return false
}

/** Confirmation listing enabled MCP servers, commands, URLs and resolved secret bindings. */
export const mcpSettingsConfirmation = (
  next: readonly McpServer[],
  changedSecrets: readonly string[] = [],
  resolvedSecrets: Readonly<Record<string, string | null>> = {},
): TrustedConfirmationRequest => ({
  kind: 'mcp-settings',
  title: '保存并连接 MCP 服务器',
  message: '允许保存会启用 MCP 服务器、修改已启用服务器配置或更新密钥绑定的设置吗？',
  detail: [
    ...next
      .filter((server) => server.enabled)
      .map((server) => {
        if (server.transport === 'stdio') {
          const env = Object.entries(server.env)
          return [
            `- 服务器：${jsonText(server.serverName)}（stdio）`,
            `  argv（JSON）：${jsonText([server.command, ...server.args])}`,
            ...(server.cwd ? [`  cwd：${jsonText(server.cwd)}`] : [`  cwd：${jsonText(homedir())}（默认用户主目录）`]),
            ...(env.length ? [`  env 绑定（JSON）：${mcpEntriesJson(env.map(([key, binding]) => [key, mcpBindingDisplay(binding)]))}`] : []),
            ...(env.length ? [`  实际注入 env（JSON）：${mcpEntriesJson(env.map(([key, binding]) => [key, mcpResolvedDisplay(binding, resolvedSecrets)]))}`] : []),
          ].join('\n')
        }
        const headers = Object.entries(server.headers)
        return [
          `- 服务器：${jsonText(server.serverName)}（${server.transport}）`,
          `  URL：${jsonText(server.url)}`,
          ...(headers.length ? [`  headers 绑定（JSON）：${mcpEntriesJson(headers.map(([key, binding]) => [key, mcpBindingDisplay(binding)]))}`] : []),
          ...(headers.length ? [`  实际注入 headers（JSON）：${mcpEntriesJson(headers.map(([key, binding]) => [key, mcpResolvedDisplay(binding, resolvedSecrets)]))}`] : []),
        ].join('\n')
      }),
    ...(changedSecrets.length ? ['', `本次更新的密钥引用：${changedSecrets.map(escapedText).join('、')}`] : []),
    '',
    'MCP 服务器进程以应用宿主权限运行，不受工作区沙箱隔离；stdio 配置可启动任意本机命令并读取 env，HTTP 配置可连接远端服务并发送 headers 与会话上下文。',
    '请核对完整命令、参数、URL、env 与 headers 的实际注入值后由真人确认。',
  ].join('\n'),
  confirmLabel: '确认保存并连接',
  cancelLabel: '取消',
})

/** Return whether Web settings changes require trusted confirmation. */
export const requiresWebSettingsConfirmation = (previous: WebSearchConfig, next: WebSearchConfig, hasKeyChange: boolean): boolean => hasKeyChange || canonicalJson(previous) !== canonicalJson(next)

/** Credential mutation selected for a Web settings save. */
export type WebCredentialAction = 'keep' | 'replace' | 'clear' | 'clear-on-binding-change'

const webCredentialChangeLabels: Record<WebCredentialAction, string> = {
  keep: '保持',
  replace: '替换为新 Key',
  clear: '清除（需重新填写 Key）',
  'clear-on-binding-change': '端点或凭据引用变化，旧 Key 将被清除，需要重新填写 Key',
}

const webSearchKindLabels: Record<WebSearchConfig['kind'], string> = {
  keyless: '免费搜索（OpenCode keyless provider）',
  'anthropic-messages': '自备搜索 · Anthropic Messages',
  'openai-responses': '自备搜索 · OpenAI Responses',
  exa: '自备搜索 · Exa',
  firecrawl: '自备搜索 · Firecrawl',
  parallel: '自备搜索 · Parallel',
  tavily: '自备搜索 · Tavily',
  tinyfish: '自备搜索 · TinyFish',
  perplexity: '自备搜索 · Perplexity',
  'custom-http': '自备搜索 · 自定义 HTTP',
}

const webConfigField = (config: WebSearchConfig, field: 'baseURL' | 'credentialRef' | 'model' | 'maxTokens' | 'maxUses' | 'auth'): string => {
  if (field in config) return String((config as unknown as Record<string, unknown>)[field])
  return '—'
}

const webSettingsHeading = (providerChanged: boolean, endpointChanged: boolean, credentialOnly: boolean, clearingCredential: boolean): { title: string; message: string } => ({
  title: providerChanged ? '修改网页搜索服务' : endpointChanged ? '修改网页搜索服务端点' : credentialOnly ? (clearingCredential ? '清除网页搜索 API Key' : '替换网页搜索 API Key') : '修改网页搜索限额',
  message: providerChanged
    ? '允许修改网页搜索服务吗？'
    : endpointChanged
      ? '允许修改网页检索设置吗？'
      : credentialOnly
        ? clearingCredential
          ? '允许清除网页搜索 API Key 吗？'
          : '允许替换网页搜索 API Key 吗？'
        : '允许修改网页检索限额吗？',
})

const webSettingsChangeNote = (providerChanged: boolean, endpointChanged: boolean, credentialOnly: boolean, clearingCredential: boolean): string[] => {
  if (providerChanged) return ['保存后将切换 web_search 的搜索 provider；请核对服务类型、端点、模型与凭据绑定。']
  if (endpointChanged) return ['保存后 web_search 工具会把模型生成的对话派生查询发送到新的搜索端点；请核对端点、模型与凭据绑定。']
  if (!credentialOnly) return ['保存后 web_search 工具会按新的额度限制调用搜索服务，请核对限额变化。']
  return [clearingCredential ? '保存后现有 Key 将被清除，需重新填写 Key；搜索端点与限额保持不变。' : '保存后 web_search 工具会使用新的 Key 调用搜索；搜索端点与限额保持不变。']
}

/** Confirmation for changing Web search provider, endpoint, limits or credentials. */
export const webSettingsConfirmation = (previous: WebSearchConfig, next: WebSearchConfig, keyAction: WebCredentialAction): TrustedConfirmationRequest => {
  const providerChanged = previous.kind !== next.kind
  const endpointChanged =
    !providerChanged &&
    previous.kind !== 'keyless' &&
    next.kind !== 'keyless' &&
    (webSearchConfigCredentialBinding(previous) !== webSearchConfigCredentialBinding(next) || webConfigField(previous, 'model') !== webConfigField(next, 'model'))
  const configChanged = canonicalJson(previous) !== canonicalJson(next)
  const credentialOnly = !providerChanged && !endpointChanged && !configChanged && keyAction !== 'keep'
  const clearingCredential = keyAction === 'clear'
  const heading = webSettingsHeading(providerChanged, endpointChanged, credentialOnly, clearingCredential)
  return {
    kind: 'web-settings',
    title: heading.title,
    message: heading.message,
    detail: [
      `搜索方式：${webSearchKindLabels[previous.kind]} → ${webSearchKindLabels[next.kind]}`,
      `Base URL：${escapedText(webConfigField(previous, 'baseURL'))} → ${escapedText(webConfigField(next, 'baseURL'))}`,
      `凭据引用：${escapedText(webConfigField(previous, 'credentialRef'))} → ${escapedText(webConfigField(next, 'credentialRef'))}`,
      `模型：${escapedText(webConfigField(previous, 'model'))} → ${escapedText(webConfigField(next, 'model'))}`,
      `最大输出 Token：${webConfigField(previous, 'maxTokens')} → ${webConfigField(next, 'maxTokens')}`,
      `单次最多搜索次数：${webConfigField(previous, 'maxUses')} → ${webConfigField(next, 'maxUses')}`,
      `认证方式：${escapedText(webConfigField(previous, 'auth'))} → ${escapedText(webConfigField(next, 'auth'))}`,
      `凭据变更：${webCredentialChangeLabels[keyAction]}`,
      '',
      ...webSettingsChangeNote(providerChanged, endpointChanged, credentialOnly, clearingCredential),
      `完整新配置：${jsonText(next, 2)}`,
    ].join('\n'),
    confirmLabel: '确认修改网页检索',
    cancelLabel: '取消',
  }
}
