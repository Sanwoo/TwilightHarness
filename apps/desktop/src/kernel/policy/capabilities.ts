/**
 * Module: kernel/policy/capabilities
 * Responsibility: confirmation builders and change predicates for Forge, MCP and Web settings.
 * Boundary: pure functions; never resolves secrets itself.
 */
import { type ForgeAction, type McpServer, type WebSearchConfig, webSearchConfigCredentialBinding } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { escapedText, jsonText, pathLabel, type TrustedConfirmationRequest } from './shared.ts'

/** Confirmation for merge or ready actions on a remote GitHub PR. */
export const forgeActionConfirmation = (input: Pick<ForgeAction, 'action' | 'bindingId' | 'headSha' | 'requestId' | 'method'>, referenceUrl?: string): TrustedConfirmationRequest => ({
  kind: 'forge-action',
  title: input.action === 'merge' ? '合并远端 Pull Request' : '标记远端 Pull Request 为 Ready',
  message: input.action === 'merge' ? '合并远端 GitHub PR？' : '将远端 GitHub PR 标记为 Ready？',
  detail: [
    ...(referenceUrl ? [`PR：${escapedText(referenceUrl)}`] : []),
    `动作：${input.action}${input.method ? `（${escapedText(input.method)}）` : ''} · Head：${escapedText(input.headSha)}`,
    '将直接修改远端仓库，可能不可逆。',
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

/** MCP stdio servers spawn processes with app-host privileges; enabling or changing an enabled server and any secret write or implicit cleanup are privileged. */
export const requiresMcpSettingsConfirmation = (
  previous: readonly McpServer[],
  next: readonly McpServer[],
  secrets: Readonly<Record<string, string | null>> = {},
  changedSecrets: readonly string[] = [],
): boolean => {
  const before = new Map(previous.map((server) => [server.serverName, mcpServerKey(server)]))
  if (next.some((server) => server.enabled && before.get(server.serverName) !== mcpServerKey(server))) return true
  // Any explicit secret write/clear or implicit cleanup of unreferenced refs is privileged even while no server is enabled.
  if (Object.keys(secrets).length || changedSecrets.length) return true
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
  message: '保存会启用或修改 MCP 服务器/密钥的设置？',
  detail: [
    ...next
      .filter((server) => server.enabled)
      .map((server) => {
        if (server.transport === 'stdio') {
          const env = Object.entries(server.env)
          return [
            `- ${escapedText(server.serverName)}（stdio）：${pathLabel(server.command)}${server.args.length ? ` ${jsonText(server.args)}` : ''} · cwd=${server.cwd ? pathLabel(server.cwd) : '用户主目录'}${env.length ? ` · env=${mcpEntriesJson(env.map(([key, binding]) => [key, mcpBindingDisplay(binding)]))}` : ''}`,
            ...(env.length ? [`  实际 env：${mcpEntriesJson(env.map(([key, binding]) => [key, mcpResolvedDisplay(binding, resolvedSecrets)]))}`] : []),
          ].join('\n')
        }
        const headers = Object.entries(server.headers)
        return [
          `- ${escapedText(server.serverName)}（${server.transport}）：${escapedText(server.url)}${headers.length ? ` · headers=${mcpEntriesJson(headers.map(([key, binding]) => [key, mcpBindingDisplay(binding)]))}` : ''}`,
          ...(headers.length ? [`  实际 headers：${mcpEntriesJson(headers.map(([key, binding]) => [key, mcpResolvedDisplay(binding, resolvedSecrets)]))}`] : []),
        ].join('\n')
      }),
    ...(changedSecrets.length ? [`本次更新的密钥引用：${changedSecrets.map(escapedText).join('、')}`] : []),
    'MCP 进程以应用权限运行，不受沙箱隔离；stdio 可执行本机命令并读取 env，HTTP 可发送 headers 与会话上下文。',
  ].join('\n'),
  confirmLabel: '确认保存并连接',
  cancelLabel: '取消',
})

/** Confirmation for starting or clearing manual MCP OAuth; never includes a client secret. */
export const mcpOAuthConfirmation = (input: {
  serverName: string
  serverUrl?: string
  authorizationUrl?: string
  tokenUrl?: string
  registrationUrl?: string
  discovery?: boolean
  clientMode?: 'provided' | 'dcr' | 'cimd'
  clientId?: string
  resource?: string
  clearing: boolean
}): TrustedConfirmationRequest => {
  const origin = (value: string | undefined): string | undefined => {
    if (!value) return undefined
    try {
      return new URL(value).origin
    } catch {
      return undefined
    }
  }
  const clientOrigin = origin(input.clientId)
  const authorizationOrigin = origin(input.authorizationUrl)
  const tokenOrigin = origin(input.tokenUrl)
  const registrationOrigin = origin(input.registrationUrl)
  const resourceOrigin = origin(input.resource)
  return {
    kind: 'mcp-oauth',
    title: input.clearing ? '清除 MCP 服务 OAuth 授权' : '授权 MCP 服务 OAuth',
    message: input.clearing ? '清除此 MCP 服务的 OAuth 凭据？' : '打开浏览器完成此 MCP 服务的 OAuth 授权？',
    detail: [
      `MCP 服务：${escapedText(input.serverName)}`,
      ...(input.serverUrl ? [`服务 URL：${escapedText(input.serverUrl)}`] : []),
      ...(authorizationOrigin ? [`授权：${escapedText(authorizationOrigin)}`] : []),
      ...(tokenOrigin ? [`令牌：${escapedText(tokenOrigin)}`] : []),
      ...(registrationOrigin ? [`注册：${escapedText(registrationOrigin)}`] : []),
      ...(resourceOrigin ? [`资源：${escapedText(resourceOrigin)}`] : []),
      ...(input.discovery ? ['端点：自动发现'] : []),
      ...(input.clientMode
        ? [
            `客户端：${escapedText(input.clientMode)}${input.clientMode === 'cimd' && clientOrigin ? `（${escapedText(clientOrigin)}）` : input.clientId && input.clientMode !== 'cimd' ? `（clientId：${escapedText(input.clientId.slice(0, 160))}）` : ''}`,
          ]
        : []),
      input.clearing ? '将删除令牌与动态客户端注册。' : '回调仅监听 127.0.0.1；令牌写入受保护存储（不可用时仅存本次会话）。',
    ].join('\n'),
    confirmLabel: input.clearing ? '确认清除' : '确认授权',
    cancelLabel: '取消',
  }
}

/** Return whether Web settings changes require trusted confirmation. */
export const requiresWebSettingsConfirmation = (previous: WebSearchConfig, next: WebSearchConfig, hasKeyChange: boolean): boolean => hasKeyChange || canonicalJson(previous) !== canonicalJson(next)

/** Credential mutation selected for a Web settings save. */
export type WebCredentialAction = 'keep' | 'replace' | 'clear' | 'clear-on-binding-change'

const webSearchConfigRequiresKey = (config: WebSearchConfig): boolean => config.kind !== 'keyless' && !(config.kind === 'custom-http' && config.auth === 'none')

const webCredentialChangeLabel = (keyAction: WebCredentialAction, previousHasKey: boolean, nextRequiresKey: boolean): string => {
  if (keyAction === 'keep') return '保持'
  if (keyAction === 'replace') return previousHasKey ? '替换为新 Key' : '设置新的 Key'
  if (!previousHasKey) return nextRequiresKey ? '无已保存 Key，保存后需填写' : '无已保存 Key，目标无需 Key'
  if (keyAction === 'clear') return nextRequiresKey ? '清除已保存 Key，需重新填写' : '清除已保存 Key（目标无需 Key）'
  return nextRequiresKey ? '已保存 Key 将清除，需重新填写' : '目标无需 Key，将清除旧 Key'
}

const webSearchKindLabels: Record<WebSearchConfig['kind'], string> = {
  keyless: '免费搜索',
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

const webSettingsHeading = (
  providerChanged: boolean,
  endpointChanged: boolean,
  credentialOnly: boolean,
  keyAction: WebCredentialAction,
  previousHasKey: boolean,
): { title: string; message: string } => {
  const credentialTitle = keyAction === 'clear' ? '清除网页搜索 API Key' : previousHasKey ? '替换网页搜索 API Key' : '设置网页搜索 API Key'
  const credentialMessage = keyAction === 'clear' ? '清除网页搜索 API Key？' : previousHasKey ? '替换网页搜索 API Key？' : '设置网页搜索 API Key？'
  return {
    title: providerChanged ? '修改网页搜索服务' : endpointChanged ? '修改网页搜索服务端点' : credentialOnly ? credentialTitle : '修改网页搜索限额',
    message: providerChanged ? '修改网页搜索服务？' : endpointChanged ? '修改网页搜索服务端点？' : credentialOnly ? credentialMessage : '修改网页搜索限额？',
  }
}

const webSettingsChangeNote = (providerChanged: boolean, endpointChanged: boolean, credentialOnly: boolean, keyAction: WebCredentialAction, previousHasKey: boolean): string[] => {
  if (providerChanged) return ['搜索请求将发送到新服务。']
  if (endpointChanged) return ['后续搜索查询会发送到新端点。']
  if (!credentialOnly) return ['将应用新的搜索限额。']
  if (keyAction === 'clear') return []
  return [previousHasKey ? '将使用新 Key 调用搜索。' : '将设置新的 Key。']
}

const webSettingsDiffLines = (previous: WebSearchConfig, next: WebSearchConfig): string[] => {
  const fields: [string, 'baseURL' | 'credentialRef' | 'model' | 'maxTokens' | 'maxUses' | 'auth'][] = [
    ['Base URL', 'baseURL'],
    ['凭据引用', 'credentialRef'],
    ['模型', 'model'],
    ['最大输出 Token', 'maxTokens'],
    ['单次最多搜索次数', 'maxUses'],
    ['认证方式', 'auth'],
  ]
  return fields.flatMap(([label, field]) => {
    const before = webConfigField(previous, field)
    const after = webConfigField(next, field)
    return before === after ? [] : [`${label}：${escapedText(before)} → ${escapedText(after)}`]
  })
}

/** Confirmation for changing Web search provider, endpoint, limits or credentials. */
export const webSettingsConfirmation = (
  previous: WebSearchConfig,
  next: WebSearchConfig,
  keyAction: WebCredentialAction,
  previousHasKey: boolean = webSearchConfigRequiresKey(previous),
): TrustedConfirmationRequest => {
  const providerChanged = previous.kind !== next.kind
  const endpointChanged =
    !providerChanged &&
    previous.kind !== 'keyless' &&
    next.kind !== 'keyless' &&
    (webSearchConfigCredentialBinding(previous) !== webSearchConfigCredentialBinding(next) || webConfigField(previous, 'model') !== webConfigField(next, 'model'))
  const configChanged = canonicalJson(previous) !== canonicalJson(next)
  const credentialOnly = !providerChanged && !endpointChanged && !configChanged && keyAction !== 'keep'
  const nextRequiresKey = webSearchConfigRequiresKey(next)
  const heading = webSettingsHeading(providerChanged, endpointChanged, credentialOnly, keyAction, previousHasKey)
  return {
    kind: 'web-settings',
    title: heading.title,
    message: heading.message,
    detail: [
      ...(providerChanged ? [`搜索方式：${webSearchKindLabels[previous.kind]} → ${webSearchKindLabels[next.kind]}`] : []),
      ...webSettingsDiffLines(previous, next),
      ...(keyAction === 'keep' ? [] : [`凭据：${webCredentialChangeLabel(keyAction, previousHasKey, nextRequiresKey)}`]),
      ...webSettingsChangeNote(providerChanged, endpointChanged, credentialOnly, keyAction, previousHasKey),
    ].join('\n'),
    confirmLabel: '确认修改网页检索',
    cancelLabel: '取消',
  }
}
