/**
 * Module: kernel/policy/plugins
 * Responsibility: confirmations and change predicates for plugin lifecycle and built-in settings.
 * Boundary: pure functions over shared plugin DTOs.
 */
import {
  isValidPtcSettingsInput,
  ptcUserSettings,
  resolvePtcSettings,
  SkillRootsSchema,
  type PluginAction,
  type PluginInspection,
  type PluginRecord,
  type PluginRetainedCredential,
} from '@workspace/shared/capabilities'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import type { Static } from 'typebox'
import { escapedText, jsonText, type TrustedConfirmationRequest } from './shared.ts'

/** Return whether a plugin lifecycle action requires trusted confirmation. */
export const requiresPluginActionConfirmation = (action: PluginAction['action']): boolean =>
  action === 'install' || action === 'update' || action === 'enable' || action === 'remove' || action === 'trust-hooks' || action === 'clear-retained-credentials'

interface PluginConfirmationTargets {
  verifiedRecord?: Pick<PluginRecord, 'packageName' | 'source' | 'manifest' | 'marketplace' | 'gitSha'> | undefined
  inspected?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest' | 'marketplace' | 'gitSha'> | undefined
  source: string | undefined
  pluginId: string
}

const resolvePluginConfirmationTargets = (
  request: Pick<PluginAction, 'action' | 'source' | 'pluginId'>,
  record?: Pick<PluginRecord, 'packageName' | 'source' | 'manifest' | 'marketplace' | 'gitSha'>,
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest' | 'marketplace' | 'gitSha'>,
): PluginConfirmationTargets => {
  // Install/update identities come from the inspected package; enable identities come from the stored record.
  const verifiedRecord = request.action === 'install' ? undefined : record
  const inspected = request.action === 'install' || request.action === 'update' ? inspection : undefined
  const source = inspected?.source ?? (request.action === 'install' || request.action === 'update' ? (request.source ?? verifiedRecord?.source) : verifiedRecord?.source)
  const pluginId = inspected?.manifest.id ?? verifiedRecord?.manifest.id ?? (request.action === 'install' ? '（安装后由包清单确定，不采信请求中的 pluginId）' : '（未知或未安装）')
  return { verifiedRecord, inspected, source, pluginId }
}

const pluginActionLabels = (action: PluginAction['action']): { title: string; actionLabel: string; confirmLabel: string } => {
  if (action === 'trust-hooks') return { title: '审核并信任插件 Hooks', actionLabel: '审核并信任 Hooks', confirmLabel: '确认信任 Hooks' }
  if (action === 'revoke-hooks') return { title: '撤销插件 Hooks 信任', actionLabel: '撤销 Hooks 信任', confirmLabel: '确认撤销' }
  if (action === 'clear-retained-credentials') return { title: '清除保留的插件凭据', actionLabel: '清除保留凭据', confirmLabel: '确认清除凭据' }
  return {
    title: action === 'install' ? '安装并激活插件' : action === 'update' ? '更新并激活插件' : action === 'remove' ? '移除插件' : '启用插件',
    actionLabel: action === 'update' ? '更新并激活' : action === 'install' ? '安装并激活' : action === 'remove' ? '移除' : '启用',
    confirmLabel: action === 'enable' ? '确认启用插件' : action === 'update' ? '确认更新插件' : action === 'remove' ? '确认移除插件' : '确认安装插件',
  }
}

type PluginManifestSummary = Pick<import('@workspace/shared/capabilities').PluginManifest, 'skills' | 'mcpServers' | 'hooks' | 'compatibility'>
const summaryFor = (manifest: PluginManifestSummary): string => {
  const parts = [
    ...(manifest.skills.length ? [`${manifest.skills.length} 个技能`] : []),
    ...(manifest.mcpServers?.length ? [`${manifest.mcpServers.length} 个 MCP server`] : []),
    ...(manifest.hooks?.entries?.length ? [`${manifest.hooks.entries.length} 个 hook handler`] : manifest.hooks ? ['hooks（未声明可执行 handler）'] : []),
    ...(manifest.compatibility?.filter((item) => item.status === 'unsupported').length ? [`${manifest.compatibility.filter((item) => item.status === 'unsupported').length} 个不支持项`] : []),
  ]
  return parts.length ? parts.join('、') : '未声明可用组件'
}

/** Execution surface lines safe to show in trusted confirmations and tool approvals; never includes secret values. */
export const pluginExecutionSummary = (manifest: PluginManifestSummary): string[] => {
  const lines: string[] = []
  for (const server of manifest.mcpServers ?? []) {
    if (server.transport === 'stdio') {
      const args = (server.args ?? []).join(' ')
      lines.push(`MCP ${server.serverName}（stdio）：\`${server.command}${args ? ` ${args}` : ''}\`；cwd=${server.cwd ?? '插件根'}；env 键=${Object.keys(server.env ?? {}).join('、') || '无'}`)
    } else {
      lines.push(`MCP ${server.serverName}（HTTP）：${server.url}；headers 键=${Object.keys(server.headers ?? {}).join('、') || '无'}`)
    }
  }
  if (manifest.hooks) {
    lines.push(`Hooks：${manifest.hooks.files.join('、') || '内联声明'}；事件=${manifest.hooks.events.join('、') || '未知'}；需单独审核信任后执行`)
    for (const entry of manifest.hooks.entries ?? []) {
      const target =
        entry.type === 'command' ? `command=\`${entry.command ?? ''}${entry.args?.length ? ` ${entry.args.join(' ')}` : ''}\`` : `mcp_tool server=${entry.server ?? ''} tool=${entry.tool ?? ''}`
      const windows = entry.commandWindows ? `；Windows=\`${entry.commandWindows.command}${entry.commandWindows.args?.length ? ` ${entry.commandWindows.args.join(' ')}` : ''}\`` : ''
      lines.push(
        `Hook ${entry.event}${entry.matcher ? ` [${entry.matcher}]` : ''}（${entry.type}）：${target}${windows}；timeout=${entry.timeoutSeconds !== undefined ? `${entry.timeoutSeconds}s` : '默认'}${entry.async ? '；async' : ''}`,
      )
    }
  }
  for (const item of manifest.compatibility?.filter((entry) => entry.status !== 'ignored') ?? []) lines.push(`${item.status === 'conflict' ? '冲突' : '不支持'} ${item.component}：${item.message}`)
  return lines
}

const pluginTargetDetailLines = (request: Pick<PluginAction, 'action' | 'source' | 'pluginId' | 'removeData' | 'retainCredentials'>, targets: PluginConfirmationTargets): string[] => {
  const { verifiedRecord, inspected, source, pluginId } = targets
  return [
    `动作：${request.action}`,
    `插件 ID：${escapedText(pluginId)}`,
    `${request.action === 'update' ? '目标来源' : '来源'}：${escapedText(source ?? '（未知）')}`,
    ...(inspected
      ? [
          `目标包名：${escapedText(inspected.packageName)}`,
          `目标版本：${escapedText(inspected.manifest.version)}`,
          `目标格式：${escapedText(inspected.manifest.format)}`,
          `目标组件：${escapedText(summaryFor(inspected.manifest))}`,
          ...(inspected.contentDigest ? [`目标内容摘要（SHA-256）：${escapedText(inspected.contentDigest)}`] : []),
          ...(inspected.gitSha ? [`目标 Git commit：${escapedText(inspected.gitSha)}`] : []),
          ...pluginExecutionSummary(inspected.manifest).map((line) => `执行面：${escapedText(line)}`),
        ]
      : []),
    ...(request.action === 'update' && verifiedRecord ? [`当前来源：${escapedText(verifiedRecord.source)}`] : []),
    ...(targets.inspected?.marketplace || targets.verifiedRecord?.marketplace ? [`Marketplace：${escapedText(targets.inspected?.marketplace ?? targets.verifiedRecord?.marketplace ?? '')}`] : []),
    ...(verifiedRecord
      ? [
          `当前已安装版本：${escapedText(verifiedRecord.manifest.version)}`,
          `包名：${escapedText(verifiedRecord.packageName)}`,
          ...(verifiedRecord.gitSha ? [`当前 Git commit：${escapedText(verifiedRecord.gitSha)}`] : []),
          `当前格式：${escapedText(verifiedRecord.manifest.format)}`,
          `当前组件：${escapedText(summaryFor(verifiedRecord.manifest))}`,
          ...pluginExecutionSummary(verifiedRecord.manifest).map((line) => `当前执行面：${escapedText(line)}`),
        ]
      : []),
    ...(request.action === 'update'
      ? [
          inspected?.contentDigest
            ? '更新包的实际版本、组件与内容摘要将按来源包核验；身份不符合会拒绝。'
            : '更新包的实际版本与组件将按来源包核验；身份不一致会拒绝；来源包未提供内容摘要，不校验包文件字节。',
        ]
      : []),
    ...(inspected?.contentDigest ? ['本地包内容摘要绑定确认时的全部包文件；确认后文件被修改或替换会拒绝安装。'] : []),
    ...(request.action === 'remove'
      ? [
          request.removeData === true ? '将删除插件的缓存与 PLUGIN_DATA 数据目录。' : '将删除插件的缓存；PLUGIN_DATA 数据目录默认保留。',
          request.retainCredentials === true ? '将保留该插件已保存的 MCP 秘密引用与 OAuth 授权，便于重新安装后继续使用。' : '将清除该插件已保存的 MCP 秘密引用与 OAuth 授权（默认不静默保留）。',
        ]
      : []),
    ...(request.action === 'trust-hooks' ? ['将对当前内容摘要与该 Hooks 配置哈希绑定信任；包内容或 hook 配置变化后失效并要求重新审核。'] : []),
    ...(request.action === 'revoke-hooks' ? ['将立即停止执行该插件的所有 Hooks，直到重新审核信任。'] : []),
    '该插件只提供 Skills、MCP servers 与元数据，不会在 main 或 Renderer 内执行插件 JavaScript。',
  ]
}

/** Confirmation listing the target plugin, operation and source details. */
export const pluginActionConfirmation = (
  request: Pick<PluginAction, 'action' | 'source' | 'pluginId' | 'removeData' | 'retainCredentials'>,
  record?: Pick<PluginRecord, 'packageName' | 'source' | 'manifest' | 'marketplace' | 'gitSha'>,
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest' | 'marketplace' | 'gitSha'>,
  retained?: Pick<PluginRetainedCredential, 'secretRefCount' | 'oauthKeyCount'>,
): TrustedConfirmationRequest => {
  const targets = resolvePluginConfirmationTargets(request, record, inspection)
  const labels = pluginActionLabels(request.action)
  const clearingRetained = request.action === 'clear-retained-credentials'
  return {
    kind: 'plugin-management',
    title: labels.title,
    message: clearingRetained ? '允许清除此插件保留的凭据吗？' : `允许${labels.actionLabel}此插件吗？`,
    detail: [
      ...(clearingRetained
        ? [
            `动作：${request.action}`,
            `插件 ID：${escapedText(request.pluginId ?? '（未知）')}`,
            `保留的 MCP 秘密引用数量：${retained?.secretRefCount ?? 0}`,
            `保留的 OAuth 授权数量：${retained?.oauthKeyCount ?? 0}`,
            '将清除该插件保留的 MCP 秘密引用与 OAuth 授权，不影响当前已安装的插件。',
          ]
        : [...pluginTargetDetailLines(request, targets), '']),
      ...(clearingRetained
        ? []
        : [
            'MCP stdio server 等外部进程仍以当前用户权限运行，不受工作区沙箱隔离，可访问本机文件与网络。',
            request.action === 'remove' ? '仅在你确认移除该插件及其缓存/数据范围时继续。' : '仅在你信任该来源与代码时确认安装/启用。',
          ]),
    ].join('\n'),
    confirmLabel: labels.confirmLabel,
    cancelLabel: '取消',
  }
}

/** Confirmation for starting or clearing plugin MCP OAuth; never includes a client secret. */
export const pluginOAuthConfirmation = (input: {
  pluginName: string
  serverName: string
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
    kind: 'plugin-settings',
    title: input.clearing ? '清除插件 MCP OAuth 授权' : '授权插件 MCP OAuth',
    message: input.clearing ? '允许清除此插件的 MCP OAuth 凭据吗？' : '允许打开浏览器完成此插件的 MCP OAuth 授权吗？',
    detail: [
      `插件：${escapedText(input.pluginName)}`,
      `MCP server：${escapedText(input.serverName)}`,
      ...(authorizationOrigin ? [`授权端点：${escapedText(authorizationOrigin)}`] : []),
      ...(tokenOrigin ? [`令牌端点：${escapedText(tokenOrigin)}`] : []),
      ...(registrationOrigin ? [`注册端点：${escapedText(registrationOrigin)}`] : []),
      ...(resourceOrigin ? [`资源端点：${escapedText(resourceOrigin)}`] : []),
      ...(input.discovery ? ['端点发现：通过 OAuth protected-resource 与 authorization-server 元数据自动解析授权/令牌/注册端点（HTTPS 或 loopback HTTP）。'] : []),
      ...(input.clientMode
        ? [
            `客户端：${escapedText(input.clientMode)}${input.clientMode === 'cimd' && clientOrigin ? `（客户端元数据文档来源：${escapedText(clientOrigin)}）` : input.clientId && input.clientMode !== 'cimd' ? `（clientId：${escapedText(input.clientId.slice(0, 160))}）` : ''}`,
          ]
        : []),
      input.clearing ? '将删除已保存的访问/刷新令牌与动态客户端注册信息。' : '浏览器回调仅监听 127.0.0.1 临时端口；访问/刷新令牌写入受保护存储（不可用时仅本次会话内存）。',
    ].join('\n'),
    confirmLabel: input.clearing ? '确认清除' : '确认授权',
    cancelLabel: '取消',
  }
}

/** Confirmation for setting or clearing one plugin MCP secret; never includes the secret value. */
export const pluginMcpSecretConfirmation = (input: { pluginName: string; serverName: string; key: string; clearing: boolean; protectedStorage: boolean }): TrustedConfirmationRequest => ({
  kind: 'plugin-settings',
  title: input.clearing ? '清除插件 MCP 秘密' : '配置插件 MCP 秘密',
  message: input.clearing ? '允许清除此插件 MCP 秘密吗？' : '允许保存此插件 MCP 秘密吗？',
  detail: [
    `插件：${escapedText(input.pluginName)}`,
    `MCP server：${escapedText(input.serverName)}`,
    `字段：${escapedText(input.key)}`,
    input.clearing
      ? '将删除当前保存的秘密值，插件 MCP 将回退到包内公开字面量。'
      : `秘密将写入${input.protectedStorage ? '受保护存储' : '仅本次会话内存存储（受保护存储不可用）'}；不会出现在插件包、诊断日志或模型上下文。`,
  ].join('\n'),
  confirmLabel: input.clearing ? '确认清除' : '确认保存秘密',
  cancelLabel: '取消',
})

/** Built-in settings expose read envelopes ({revision,value} or {revision,roots}); unwrap the previous value defensively. */
const builtinSettingPrevious = (input: { pluginId: string; id: string }, previous: unknown): unknown => {
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) return previous
  const key = input.pluginId === 'general' && input.id === 'skills' ? 'roots' : 'value'
  return key in previous ? (previous as Record<string, unknown>)[key] : previous
}

const builtinBrowserChange = (previousValue: unknown, next: unknown): TrustedConfirmationRequest | null => {
  if (next !== true || previousValue === true) return null
  return {
    kind: 'plugin-settings',
    title: '启用内置浏览器能力',
    message: '允许启用内置浏览器工具吗？',
    detail: '启用后，已获得项目和文件授权的会话可驱动真实浏览器访问网站，并读取页面内容、截图和下载。请确认这是你的真实操作。',
    confirmLabel: '确认启用浏览器',
    cancelLabel: '取消',
  }
}

const builtinPtcChange = (previousValue: unknown, next: unknown): TrustedConfirmationRequest | null => {
  const canonicalPtc = (value: unknown): unknown => (isValidPtcSettingsInput(value) ? resolvePtcSettings(value) : value)
  if (canonicalJson(canonicalPtc(previousValue)) === canonicalJson(canonicalPtc(next))) return null
  const displayPtc = (value: unknown): unknown => (isValidPtcSettingsInput(value) ? ptcUserSettings(value) : value)
  return {
    kind: 'plugin-settings',
    title: '修改 PTC 脚本工具设置',
    message: '允许修改 PTC 设置吗？',
    detail: `将修改 PTC 脚本工具配置：\n旧：${jsonText(displayPtc(previousValue), 2)}\n新：${jsonText(displayPtc(next), 2)}\n\nPTC 允许模型生成并运行脚本调用已授权工具；请核对配置变化后确认。`,
    confirmLabel: '确认修改 PTC',
    cancelLabel: '取消',
  }
}

const parseSkillRoots = (value: unknown): Static<typeof SkillRootsSchema> | null => {
  try {
    return parseDto(SkillRootsSchema, value)
  } catch {
    return null
  }
}

const builtinSkillsChange = (previousValue: unknown, next: unknown): TrustedConfirmationRequest | null => {
  const nextRoots = parseSkillRoots(next)
  const previousRoots = parseSkillRoots(previousValue) ?? []
  if (!nextRoots) return null
  /** Only enabled path/scope/project authority counts; disabling or removing roots lowers access. */
  const authorityKey = (root: Static<typeof SkillRootsSchema>[number]): string => canonicalJson([root.path, root.scope, root.scope === 'workspace' ? (root.projectId ?? null) : null])
  const known = new Set(previousRoots.filter((root) => root.enabled).map(authorityKey))
  const added = nextRoots.filter((root) => root.enabled && !known.has(authorityKey(root)))
  if (!added.length) return null
  return {
    kind: 'plugin-settings',
    title: '添加技能根目录',
    message: '允许添加新的技能根目录吗？',
    detail: [
      ...added.map((root) => `- ${escapedText(root.scope)}${root.scope === 'workspace' && root.projectId ? `（项目 ${escapedText(root.projectId)}）` : ''}：${escapedText(root.path)}`),
      '',
      '新增根目录由 Host 直接读取本地文件并暴露给模型/用户；请核对完整绝对路径与作用域后确认。',
    ].join('\n'),
    confirmLabel: '确认添加根目录',
    cancelLabel: '取消',
  }
}

/** Built-in plugin settings can expand host/agent capabilities; sensitive changes require main confirmation. */
export const builtinPluginSettingChange = (input: { pluginId: string; id: string }, previous: unknown, next: unknown): TrustedConfirmationRequest | null => {
  if (input.pluginId !== 'general') return null
  const previousValue = builtinSettingPrevious(input, previous)
  if (input.id === 'browser') return builtinBrowserChange(previousValue, next)
  if (input.id === 'ptc') return builtinPtcChange(previousValue, next)
  if (input.id === 'skills') return builtinSkillsChange(previousValue, next)
  return null
}
