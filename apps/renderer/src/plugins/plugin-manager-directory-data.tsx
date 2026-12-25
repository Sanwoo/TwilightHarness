/**
 * Module: renderer/plugins/plugin-manager-directory-data
 * Responsibility: pure projections from plugin manager state into directory rows and section models.
 * Boundary: presentation data only; callbacks navigate and never call IPC directly.
 */
import type { ReactElement } from 'react'
import { AlertCircle, BookOpen, Globe, ListFilter, Package, Plug, Power, RefreshCw, Trash2, Wrench } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import {
  pluginBuiltinItems,
  pluginItemsByTitle,
  pluginLatestOperations,
  pluginReceiptApplicationLabel,
  pluginReceiptApplicationTone,
  pluginReceiptLabel,
  pluginReceiptTime,
  pluginRecordSummary,
  type PluginBuiltinCapability,
  type PluginDirectoryFilter,
  type PluginIssueItem,
  type PluginSectionKey,
  type PluginStatusTone,
} from './plugin-manager-model.ts'
import { pluginRestartRequired, pluginStatusLabel, pluginStatusTone } from './plugin-manager-state.ts'

export interface PluginDirectoryEntry {
  key: string
  title: string
  description: string
  meta: string
  search: string
  icon: ReactElement
  dot?: PluginStatusTone | undefined
  tone?: 'danger' | undefined
  highlight?: boolean | undefined
  onSelect: () => void
}

export interface PluginDirectorySection {
  key: string
  title: string
  count: number
  entries: PluginDirectoryEntry[]
  expanded?: boolean
  onToggle?: () => void
  refresh?: boolean
}

export interface PluginDirectorySectionOptions {
  activationErrors: Readonly<Record<string, string>>
  issues: readonly PluginIssueItem[]
  filter: PluginDirectoryFilter
  query: string
  alphabetical: boolean
  installedExpanded: boolean
  logsExpanded: boolean
  highlightId: string | null
  onOpenPlugin: (record: PluginRecord) => void
  onOpenBuiltin: (capability: PluginBuiltinCapability) => void
  onOpenLogs: () => void
  onToggleSection: (section: PluginSectionKey) => void
}

const receiptIcons: Record<string, LucideIcon> = {
  install: Package,
  update: RefreshCw,
  'approve-builds': Wrench,
  remove: Trash2,
  enable: Power,
  disable: Power,
}

const installedEntries = (records: readonly PluginRecord[], view: PluginManagerView, highlightId: string | null, onOpen: (record: PluginRecord) => void): PluginDirectoryEntry[] => {
  const activeById = new Map(view.active.map((row) => [row.id, row]))
  return records.map((record) => {
    const active = activeById.get(record.manifest.id)
    const restartRequired = pluginRestartRequired(view, record, active)
    const status = pluginStatusLabel(record, active, restartRequired)
    const dot = pluginStatusTone(record, active, restartRequired)
    return {
      key: record.manifest.id,
      title: record.manifest.id,
      description: pluginRecordSummary(record),
      meta: `v${record.manifest.version} · ${status} · ${record.packageName}`,
      search: `${record.packageName} ${record.source} ${record.manifest.version} ${status}`,
      icon: <Plug aria-hidden="true" />,
      dot,
      highlight: highlightId === record.manifest.id,
      onSelect: () => onOpen(record),
    }
  })
}

const builtinEntries = (activationErrors: Readonly<Record<string, string>>, onOpen: (capability: PluginBuiltinCapability) => void): PluginDirectoryEntry[] =>
  pluginBuiltinItems.map((item) => {
    const failed = Boolean(activationErrors.general)
    const Icon = item.id === 'browser' ? Globe : BookOpen
    return {
      key: `builtin:${item.id}`,
      title: item.title,
      description: item.description,
      meta: failed ? `${item.meta} · 客户端加载失败` : item.meta,
      search: `${item.meta} browser skills 内置`,
      icon: <Icon aria-hidden="true" />,
      dot: failed ? 'danger' : undefined,
      onSelect: () => onOpen(item.id),
    }
  })

const issueEntries = (issues: readonly PluginIssueItem[], onOpenLogs: () => void): PluginDirectoryEntry[] =>
  issues.map((issue) => ({
    key: issue.key,
    title: issue.title,
    description: issue.description,
    meta: issue.kind === 'activation' ? '激活错误' : `操作失败 · ${issue.receipt ? pluginReceiptTime(issue.receipt.startedAt) : ''}`,
    search: `${issue.description} 失败 错误`,
    icon: <AlertCircle aria-hidden="true" />,
    dot: 'danger',
    tone: 'danger',
    onSelect: onOpenLogs,
  }))

const logEntries = (operations: readonly PluginReceipt[], onOpenLogs: () => void): PluginDirectoryEntry[] =>
  pluginLatestOperations(operations).map((receipt) => {
    const label = pluginReceiptApplicationLabel(receipt.application)
    const target = pluginReceiptLabel(receipt)
    const Icon = receiptIcons[receipt.request.action] ?? ListFilter
    return {
      key: receipt.operationId,
      title: target,
      description: `${receipt.request.action} · ${label} · ${receipt.changed ? '有变更' : '无变更'}`,
      meta: `${pluginReceiptTime(receipt.startedAt)} · ${receipt.request.source ?? receipt.inspection?.source ?? target}`,
      search: `${receipt.request.action} ${receipt.phase} ${receipt.stage} ${label} ${receipt.error?.message ?? ''} ${receipt.request.source ?? ''}`,
      icon: <Icon aria-hidden="true" />,
      dot: pluginReceiptApplicationTone(receipt.application),
      onSelect: onOpenLogs,
    }
  })

const filterEntries = (entries: readonly PluginDirectoryEntry[], query: string): PluginDirectoryEntry[] => {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return [...entries]
  return entries.filter((entry) => [entry.title, entry.description, entry.meta, entry.search].some((value) => value.toLowerCase().includes(normalized)))
}

const previewEntries = (entries: readonly PluginDirectoryEntry[], limit: number, expanded: boolean, query: string): PluginDirectoryEntry[] =>
  query.trim() || expanded ? [...entries] : entries.slice(0, limit)

const installedSection = (view: PluginManagerView, options: PluginDirectorySectionOptions): PluginDirectorySection | null => {
  const all = pluginItemsByTitle(installedEntries(view.plugins, view, options.highlightId, options.onOpenPlugin), options.alphabetical)
  const matching = filterEntries(all, options.query)
  if (!matching.length) return null
  const searching = Boolean(options.query.trim())
  return {
    key: 'installed',
    title: '已安装',
    count: searching ? matching.length : all.length,
    entries: previewEntries(matching, 4, options.installedExpanded, options.query),
    expanded: options.installedExpanded,
    ...(!searching && matching.length > 4 ? { onToggle: () => options.onToggleSection('installed') } : {}),
    refresh: true,
  }
}

const builtinSection = (options: PluginDirectorySectionOptions): PluginDirectorySection | null => {
  const all = pluginItemsByTitle(builtinEntries(options.activationErrors, options.onOpenBuiltin), options.alphabetical)
  const matching = filterEntries(all, options.query)
  return matching.length ? { key: 'builtin', title: '内置能力', count: options.query.trim() ? matching.length : all.length, entries: matching } : null
}

const historySections = (view: PluginManagerView, options: PluginDirectorySectionOptions): PluginDirectorySection[] => {
  const sections: PluginDirectorySection[] = []
  const issues = pluginItemsByTitle(issueEntries(options.issues, options.onOpenLogs), options.alphabetical)
  const matchingIssues = filterEntries(issues, options.query)
  if (matchingIssues.length) sections.push({ key: 'attention', title: '需要处理', count: matchingIssues.length, entries: matchingIssues })
  const allLogs = pluginItemsByTitle(logEntries(view.operations, options.onOpenLogs), options.alphabetical)
  const matchingLogs = filterEntries(allLogs, options.query)
  if (matchingLogs.length) {
    const searching = Boolean(options.query.trim())
    sections.push({
      key: 'logs',
      title: '最近操作',
      count: searching ? matchingLogs.length : allLogs.length,
      entries: previewEntries(matchingLogs, 2, options.logsExpanded, options.query),
      expanded: options.logsExpanded,
      ...(!searching && matchingLogs.length > 2 ? { onToggle: () => options.onToggleSection('logs') } : {}),
    })
  }
  return sections
}

/** Compose visible directory sections in the order established by the approved workspace layout. */
export const pluginDirectorySections = (view: PluginManagerView | null, options: PluginDirectorySectionOptions): PluginDirectorySection[] => {
  if (!view) return []
  const sections: PluginDirectorySection[] = []
  if (options.filter === 'all' || options.filter === 'installed') {
    const section = installedSection(view, options)
    if (section) sections.push(section)
  }
  if (options.filter === 'all' || options.filter === 'builtin') {
    const section = builtinSection(options)
    if (section) sections.push(section)
  }
  if (options.filter === 'all' || options.filter === 'logs') sections.push(...historySections(view, options))
  return sections
}

/** Empty-state copy for search, filter and first-run directory states. */
export const pluginDirectoryEmptyCopy = (filter: PluginDirectoryFilter, query: string): { title: string; description: string } => {
  if (query.trim()) return { title: '没有匹配的插件', description: '没有找到与当前搜索匹配的插件、能力或记录。' }
  if (filter === 'logs') return { title: '还没有操作记录', description: '安装、更新或启停插件后，操作结果会保留在这里。' }
  if (filter === 'builtin') return { title: '内置能力不可用', description: '当前工作区尚未加载内置能力，请稍后刷新重试。' }
  return { title: '尚未安装外部插件', description: '从本地目录或包名@版本安装插件，安装前会先检查兼容性与将安装的内容。' }
}
