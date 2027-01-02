/**
 * Module: renderer/plugins/plugin-manager-model
 * Responsibility: pure plugin workspace view labels, status summaries and issue/row projections.
 * Boundary: presentation data only; catalog reads, IPC and lifecycle actions stay in plugin-manager-state.
 */
import type { PluginInspection, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'

export type PluginWorkspaceView = 'directory' | 'plugin' | 'add' | 'builtin' | 'diagnostics'
export type PluginDirectoryFilter = 'all' | 'installed' | 'builtin'
export type PluginBuiltinCapability = 'browser' | 'skills'
export type PluginStatusTone = 'ok' | 'warn' | 'off' | 'danger'

export interface PluginBuiltinItem {
  id: PluginBuiltinCapability
  title: string
  description: string
  meta: string
}

export interface PluginIssueItem {
  key: string
  kind: 'activation' | 'receipt'
  title: string
  description: string
  activationId?: string
  receipt?: PluginReceipt
}

export const pluginDirectoryFilters: readonly { id: PluginDirectoryFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'installed', label: '已安装' },
  { id: 'builtin', label: '内置' },
]

export const pluginBuiltinCatalog: Record<PluginBuiltinCapability, PluginBuiltinItem> = {
  browser: {
    id: 'browser',
    title: '浏览器操作',
    description: '每个会话使用独立 Chromium。登录和验证码由本机用户接管处理。',
    meta: '内置能力 · general',
  },
  skills: {
    id: 'skills',
    title: 'Skills',
    description: '从用户级与工作区根目录读取 Skill 文本。工作区根优先于内置 Skills。',
    meta: '内置能力 · general',
  },
}

export const pluginBuiltinItems: readonly PluginBuiltinItem[] = [pluginBuiltinCatalog.browser, pluginBuiltinCatalog.skills]

const receiptApplications: Record<PluginReceipt['application'], string> = {
  unchanged: '尚未应用',
  applied: '已生效',
  'restart-required': '需重启应用',
  failed: '失败',
  unknown: '结果未知，请核对磁盘',
}

/** User-facing Chinese label for one receipt application state. */
export const pluginReceiptApplicationLabel = (application: PluginReceipt['application']): string => receiptApplications[application]

/** Semantic dot/icon tone for receipt application state. */
export const pluginReceiptApplicationTone = (application: PluginReceipt['application']): 'ok' | 'warn' | 'danger' | 'off' => {
  if (application === 'applied') return 'ok'
  if (application === 'failed') return 'danger'
  if (application === 'restart-required' || application === 'unknown') return 'warn'
  return 'off'
}

/** Stable record identity: Agent Plugins records use their canonical name@marketplace id. */
export const pluginRecordId = (record: Pick<PluginRecord, 'id'>): string => record.id

export const pluginInspectionId = (inspection: Pick<PluginInspection, 'id'>): string => inspection.id

/** Component summary for an installed plugin manifest without inventing description metadata. */
export const pluginRecordSummary = (record: PluginRecord): string => {
  const { skills, mcpServers, hooks } = record.manifest
  const unsupported = (record.compatibility ?? record.manifest.compatibility ?? []).filter((item) => item.status === 'unsupported' || item.status === 'conflict').length
  const parts = [
    ...(skills.length ? [`${skills.length} 个技能`] : []),
    ...(mcpServers?.length ? [`${mcpServers.length} 个 MCP server`] : []),
    ...(hooks ? ['hooks（需审核信任）'] : []),
    ...(unsupported ? [`${unsupported} 个不支持项`] : []),
  ]
  return parts.length ? parts.join(' · ') : '未声明可用组件'
}

/** Runtime client can retry only a settled receipt that carries an error. */
export const pluginReceiptRetryable = (receipt: PluginReceipt): boolean => receipt.phase === 'settled' && receipt.error !== null

/** Stable target label for operation rows and issue cards. */
export const pluginReceiptLabel = (receipt: PluginReceipt): string =>
  receipt.request.pluginId ?? (receipt.inspection ? pluginInspectionId(receipt.inspection) : undefined) ?? receipt.request.source ?? receipt.request.action

const receiptTimeFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

/** Short receipt time in the current locale; keeps operation rows scannable without duplicating phase data. */
export const pluginReceiptTime = (startedAt: number): string => receiptTimeFormat.format(new Date(startedAt))

const receiptTargetId = (receipt: PluginReceipt): string | undefined => receipt.request.pluginId ?? (receipt.inspection ? pluginInspectionId(receipt.inspection) : undefined)

const lifecycleActions = new Set<PluginReceipt['request']['action']>(['install', 'update', 'enable', 'disable', 'remove'])

const sameActionTarget = (earlier: PluginReceipt, later: PluginReceipt): boolean => {
  if (earlier.request.action !== later.request.action) return false
  const earlierTarget = receiptTargetId(earlier)
  const laterTarget = receiptTargetId(later)
  if (earlierTarget && laterTarget) return earlierTarget === laterTarget
  const earlierSource = earlier.request.source
  const laterSource = later.request.source
  if (earlierSource && laterSource) return earlierSource === laterSource
  return !earlierTarget && !laterTarget && !earlierSource && !laterSource
}

const completedSuccessfully = (receipt: PluginReceipt): boolean => receipt.phase === 'settled' && receipt.error === null && receipt.application !== 'failed' && receipt.application !== 'unknown'

const laterLifecycleResolves = (earlier: PluginReceipt, later: PluginReceipt): boolean => {
  if (!completedSuccessfully(later) || !lifecycleActions.has(later.request.action)) return false
  const earlierTarget = receiptTargetId(earlier)
  const laterTarget = receiptTargetId(later)
  if (earlierTarget && laterTarget) return earlierTarget === laterTarget
  const earlierSource = earlier.request.source
  const laterSource = later.request.source
  if (!earlierSource || !laterSource || earlierSource !== laterSource) return false
  return (
    (earlier.request.action === 'install' || earlier.request.action === 'update' || earlier.request.action === 'inspect') && (later.request.action === 'install' || later.request.action === 'update')
  )
}

/** Newest-first failed receipts without a later same-action attempt or successful lifecycle operation for the same plugin/source. */
export const pluginUnresolvedErrorReceipts = (operations: readonly PluginReceipt[]): PluginReceipt[] => {
  const unresolved: PluginReceipt[] = []
  const laterOperations: PluginReceipt[] = []
  for (const receipt of operations.toReversed()) {
    if (receipt.error !== null && !laterOperations.some((later) => sameActionTarget(receipt, later) || laterLifecycleResolves(receipt, later))) unresolved.push(receipt)
    laterOperations.push(receipt)
  }
  return unresolved
}

/** Activation errors and unresolved operation errors shown under "需要处理" across directory and diagnostics views. */
export const pluginIssueItems = (activationErrors: Readonly<Record<string, string>>, operations: readonly PluginReceipt[]): PluginIssueItem[] => {
  const activation = Object.entries(activationErrors).map(([id, message]): PluginIssueItem => ({ key: `activation:${id}`, kind: 'activation', title: id, description: message, activationId: id }))
  const failed = pluginUnresolvedErrorReceipts(operations).map((receipt): PluginIssueItem => ({
    key: `receipt:${receipt.operationId}`,
    kind: 'receipt',
    title: pluginReceiptLabel(receipt),
    description: receipt.error ? `${receipt.error.code}: ${receipt.error.message}` : '插件操作失败，请查看问题与诊断。',
    receipt,
  }))
  return [...activation, ...failed]
}

/** Optional alphabetical ordering shared by directory sections. */
export const pluginItemsByTitle = <T extends { title: string }>(items: readonly T[], alphabetical: boolean): T[] =>
  alphabetical ? [...items].sort((left, right) => left.title.localeCompare(right.title, 'zh-CN')) : [...items]

/** Latest-first operation order used by the diagnostics view. */
export const pluginLatestOperations = (operations: readonly PluginReceipt[]): PluginReceipt[] => operations.toReversed()
