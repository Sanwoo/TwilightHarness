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
import { escapedText, jsonText, pathLabel, type TrustedConfirmationRequest } from './shared.ts'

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
  const pluginId = inspected?.manifest.id ?? verifiedRecord?.manifest.id ?? (request.action === 'install' ? '（安装后由包清单确定）' : '（未知或未安装）')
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
      lines.push(
        `MCP ${server.serverName}（stdio）：\`${pathLabel(server.command ?? '')}${args ? ` ${args}` : ''}\`；cwd=${server.cwd ? pathLabel(server.cwd) : '插件根'}；env=${Object.keys(server.env ?? {}).join('、') || '无'}`,
      )
    } else {
      lines.push(`MCP ${server.serverName}（HTTP）：${server.url}；headers 键=${Object.keys(server.headers ?? {}).join('、') || '无'}`)
    }
  }
  if (manifest.hooks) {
    lines.push(`Hooks：${manifest.hooks.files.map(pathLabel).join('、') || '内联声明'}；事件=${manifest.hooks.events.join('、') || '未知'}`)
    for (const entry of manifest.hooks.entries ?? []) {
      const target =
        entry.type === 'command'
          ? `command=\`${pathLabel(entry.command ?? '')}${entry.args?.length ? ` ${entry.args.join(' ')}` : ''}\``
          : `mcp_tool server=${entry.server ?? ''} tool=${entry.tool ?? ''}`
      const windows = entry.commandWindows ? `；Windows=\`${pathLabel(entry.commandWindows.command)}${entry.commandWindows.args?.length ? ` ${entry.commandWindows.args.join(' ')}` : ''}\`` : ''
      lines.push(
        `Hook ${entry.event}${entry.matcher ? ` [${entry.matcher}]` : ''}（${entry.type}）：${target}${windows}；timeout=${entry.timeoutSeconds !== undefined ? `${entry.timeoutSeconds}s` : '默认'}${entry.async ? '；async' : ''}`,
      )
    }
  }
  for (const item of manifest.compatibility?.filter((entry) => entry.status !== 'ignored') ?? []) lines.push(`${item.status === 'conflict' ? '冲突' : '不支持'} ${item.component}：${item.message}`)
  return lines
}

const locationLabel = (value: string): string => (/^[a-z][a-z0-9+.-]*:\/\//iu.test(value) ? escapedText(value) : pathLabel(value))

const pluginTargetDetailLines = (request: Pick<PluginAction, 'action' | 'source' | 'pluginId' | 'removeData' | 'retainCredentials'>, targets: PluginConfirmationTargets): string[] => {
  const { verifiedRecord, inspected, source, pluginId } = targets
  return [
    `动作：${request.action} · 插件：${escapedText(pluginId)}`,
    `来源：${source ? locationLabel(source) : '未知'}`,
    ...(inspected
      ? [
          `目标：${escapedText(inspected.packageName)} ${escapedText(inspected.manifest.version)}（${escapedText(inspected.manifest.format)}）· ${escapedText(summaryFor(inspected.manifest))}`,
          ...(inspected.contentDigest ? [`摘要：${escapedText(inspected.contentDigest)}`] : []),
          ...(inspected.gitSha ? [`Git：${escapedText(inspected.gitSha)}`] : []),
          ...pluginExecutionSummary(inspected.manifest).map((line) => `执行：${escapedText(line)}`),
        ]
      : []),
    ...(request.action === 'update' && verifiedRecord ? [`当前：${escapedText(verifiedRecord.manifest.version)}（${escapedText(summaryFor(verifiedRecord.manifest))}）`] : []),
    ...(targets.inspected?.marketplace || targets.verifiedRecord?.marketplace ? [`Marketplace：${locationLabel(targets.inspected?.marketplace ?? targets.verifiedRecord?.marketplace ?? '')}`] : []),
    ...(verifiedRecord && request.action !== 'update'
      ? [
          `当前：${escapedText(verifiedRecord.manifest.version)}（${escapedText(summaryFor(verifiedRecord.manifest))}）`,
          ...pluginExecutionSummary(verifiedRecord.manifest).map((line) => `当前执行：${escapedText(line)}`),
        ]
      : []),
    ...(request.action === 'update' ? [inspected?.contentDigest ? '按来源包核验版本、组件与摘要。' : '按来源包核验版本与组件（未提供摘要）。'] : []),
    ...(request.action === 'remove'
      ? [request.removeData === true ? '将删除插件缓存与数据目录。' : '保留数据目录。', request.retainCredentials === true ? '保留 MCP 密钥与 OAuth 授权。' : '清除 MCP 密钥与 OAuth 授权。']
      : []),
    ...(request.action === 'trust-hooks' ? ['信任绑定当前内容摘要与 Hooks 配置；变化后失效。'] : []),
    ...(request.action === 'revoke-hooks' ? ['将停止执行该插件的 Hooks，直到重新允许。'] : []),
    '插件不执行 JS；MCP 进程以用户权限运行，不受沙箱隔离。仅在信任来源与代码时继续。',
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
  const actionMessage = request.action === 'trust-hooks' ? '信任此插件的 Hooks？' : request.action === 'revoke-hooks' ? '撤销此插件的 Hooks 信任？' : `${labels.actionLabel}此插件？`
  return {
    kind: 'plugin-management',
    title: labels.title,
    message: clearingRetained ? '清除此插件保留的凭据？' : actionMessage,
    detail: [
      ...(clearingRetained
        ? [
            `动作：${request.action} · 插件：${escapedText(request.pluginId ?? '未知')}`,
            `保留：${retained?.secretRefCount ?? 0} 个 MCP 密钥引用、${retained?.oauthKeyCount ?? 0} 个 OAuth 授权`,
            '将清除保留凭据，不影响已安装插件。',
          ]
        : pluginTargetDetailLines(request, targets)),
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
    message: input.clearing ? '清除此插件的 MCP OAuth 凭据？' : '打开浏览器完成此插件的 MCP OAuth 授权？',
    detail: [
      `插件：${escapedText(input.pluginName)} · MCP server：${escapedText(input.serverName)}`,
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

/** Confirmation for setting or clearing one plugin MCP secret; never includes the secret value. */
export const pluginMcpSecretConfirmation = (input: { pluginName: string; serverName: string; key: string; clearing: boolean; protectedStorage: boolean }): TrustedConfirmationRequest => ({
  kind: 'plugin-settings',
  title: input.clearing ? '清除插件 MCP 秘密' : '配置插件 MCP 秘密',
  message: input.clearing ? '清除此插件 MCP 秘密？' : '保存此插件 MCP 秘密？',
  detail: [
    `插件：${escapedText(input.pluginName)} · MCP server：${escapedText(input.serverName)} · 字段：${escapedText(input.key)}`,
    input.clearing ? '将删除已保存的秘密，回退到包内公开值。' : `将写入${input.protectedStorage ? '受保护存储' : '本次会话内存（受保护存储不可用）'}，不进插件包、日志或模型上下文。`,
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
    message: '启用内置浏览器工具？',
    detail: '开启后，项目会话可驱动真实浏览器访问网站、读取页面、截图和下载。',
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
    message: '修改 PTC 脚本工具设置？',
    detail: `旧：${jsonText(displayPtc(previousValue))}\n新：${jsonText(displayPtc(next))}\nPTC 允许模型生成脚本调用已授权工具。`,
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
    message: '添加新的技能根目录？',
    detail: [
      ...added.map((root) => `- ${escapedText(root.scope)}${root.scope === 'workspace' && root.projectId ? `（项目 ${escapedText(root.projectId)}）` : ''}：${pathLabel(root.path)}`),
      '新增目录会读取本地文件并暴露给模型。',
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
