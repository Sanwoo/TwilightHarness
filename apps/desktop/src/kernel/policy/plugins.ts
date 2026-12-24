/**
 * Module: kernel/policy/plugins
 * Responsibility: confirmations and change predicates for plugin lifecycle, builds and built-in settings.
 * Boundary: pure functions over shared plugin DTOs.
 */
import { isValidPtcSettingsInput, ptcUserSettings, resolvePtcSettings, SkillRootsSchema, type PluginAction, type PluginInspection, type PluginRecord } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import type { Static } from 'typebox'
import { escapedText, jsonText, type TrustedConfirmationRequest } from './shared.ts'

/** Return whether a plugin lifecycle action requires trusted confirmation. */
export const requiresPluginActionConfirmation = (action: PluginAction['action']): boolean => action === 'install' || action === 'update' || action === 'enable'

interface PluginConfirmationTargets {
  verifiedRecord?: Pick<PluginRecord, 'packageName' | 'source' | 'manifest'> | undefined
  inspected?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'> | undefined
  source: string | undefined
  pluginId: string
}

const resolvePluginConfirmationTargets = (
  request: Pick<PluginAction, 'action' | 'source' | 'pluginId'>,
  record?: Pick<PluginRecord, 'packageName' | 'source' | 'manifest'>,
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>,
): PluginConfirmationTargets => {
  // Install/update identities come from the inspected package; enable identities come from the stored record.
  const verifiedRecord = request.action === 'install' ? undefined : record
  const inspected = request.action === 'install' || request.action === 'update' ? inspection : undefined
  const source = inspected?.source ?? (request.action === 'install' || request.action === 'update' ? (request.source ?? verifiedRecord?.source) : verifiedRecord?.source)
  const pluginId = inspected?.manifest.id ?? verifiedRecord?.manifest.id ?? (request.action === 'install' ? '（安装后由包清单确定，不采信请求中的 pluginId）' : '（未知或未安装）')
  return { verifiedRecord, inspected, source, pluginId }
}

const pluginActionLabels = (action: PluginAction['action']): { title: string; actionLabel: string; confirmLabel: string } => ({
  title: action === 'install' ? '安装并激活插件' : action === 'update' ? '更新并激活插件' : '启用插件',
  actionLabel: action === 'update' ? '更新并激活' : action === 'install' ? '安装并激活' : '启用',
  confirmLabel: action === 'enable' ? '确认启用插件' : action === 'update' ? '确认更新插件' : '确认安装插件',
})

const pluginTargetDetailLines = (request: Pick<PluginAction, 'action' | 'source' | 'pluginId'>, targets: PluginConfirmationTargets): string[] => {
  const { verifiedRecord, inspected, source, pluginId } = targets
  return [
    `动作：${request.action}`,
    `插件 ID：${escapedText(pluginId)}`,
    `${request.action === 'update' ? '目标来源' : '来源'}：${escapedText(source ?? '（未知）')}`,
    ...(inspected
      ? [
          `目标包名：${escapedText(inspected.packageName)}`,
          `目标版本：${escapedText(inspected.manifest.version)}`,
          `目标宿主入口：${escapedText(inspected.manifest.hostEntry)}`,
          ...(inspected.contentDigest ? [`目标内容摘要（SHA-256）：${escapedText(inspected.contentDigest)}`] : []),
        ]
      : []),
    ...(request.action === 'update' && verifiedRecord ? [`当前来源：${escapedText(verifiedRecord.source)}`] : []),
    ...(verifiedRecord
      ? [`当前已安装版本：${escapedText(verifiedRecord.manifest.version)}`, `包名：${escapedText(verifiedRecord.packageName)}`, `当前宿主入口：${escapedText(verifiedRecord.manifest.hostEntry)}`]
      : []),
    ...(request.action === 'update'
      ? [
          inspected?.contentDigest
            ? '更新包的实际版本、宿主入口与内容摘要将按来源包核验；身份、包名或内容不一致会拒绝。'
            : '更新包的实际版本与宿主入口将按来源包核验；身份或包名不一致会拒绝；来源包未提供内容摘要，不校验包文件字节。',
        ]
      : []),
    ...(inspected?.contentDigest ? ['本地包内容摘要绑定确认时的全部包文件；确认后文件被修改或替换会拒绝安装。'] : []),
  ]
}

/** Confirmation listing the target plugin, operation and source details. */
export const pluginActionConfirmation = (
  request: Pick<PluginAction, 'action' | 'source' | 'pluginId'>,
  record?: Pick<PluginRecord, 'packageName' | 'source' | 'manifest'>,
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>,
): TrustedConfirmationRequest => {
  const targets = resolvePluginConfirmationTargets(request, record, inspection)
  const labels = pluginActionLabels(request.action)
  return {
    kind: 'plugin-management',
    title: labels.title,
    message: `允许${labels.actionLabel}此插件吗？`,
    detail: [
      ...pluginTargetDetailLines(request, targets),
      '',
      '插件宿主代码会以应用宿主权限在 main 进程执行，不受工作区沙箱隔离，可访问本机文件、网络与宿主服务。',
      '仅在你信任该来源与代码时确认安装/启用。',
    ].join('\n'),
    confirmLabel: labels.confirmLabel,
    cancelLabel: '取消',
  }
}

/** Confirmation for running declared plugin build steps with host privileges. */
export const pluginBuildConfirmation = (builds: readonly string[], plugin?: { pluginId: string; packageName: string; version: string; source: string }): TrustedConfirmationRequest => ({
  kind: 'plugin-builds',
  title: '批准插件安装脚本',
  message: '仅本次运行以下依赖的安装脚本吗？',
  detail: [
    ...(plugin ? [`插件：${escapedText(plugin.pluginId)}`, `包名：${escapedText(plugin.packageName)}`, `版本：${escapedText(plugin.version)}`, `来源：${escapedText(plugin.source)}`, ''] : []),
    ...builds.map((build) => `- ${jsonText(build)}`),
    '',
    '脚本具有应用宿主权限，不受工作区沙箱隔离。',
  ].join('\n'),
  confirmLabel: '仅本次运行',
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
