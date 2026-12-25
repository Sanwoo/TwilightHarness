/**
 * Module: renderer/plugins/plugin-manager-workspace
 * Responsibility: navigation, directory filter state, breadcrumb registration and command flows for the plugin workspace.
 * Boundary: renderer-side view state only; catalog reads and plugin mutations remain delegated to plugin-manager-state actions.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PluginAction, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import type { SettingsBreadcrumbItem } from '@workspace/ui/composites/settings-breadcrumb'
import type { PluginBuiltinCapability, PluginDirectoryFilter, PluginSectionKey, PluginWorkspaceView } from './plugin-manager-model.ts'

export interface PluginWorkspaceNavigation {
  activeView: PluginWorkspaceView
  selectedId: string | null
  selectedRecord: PluginRecord | undefined
  builtin: PluginBuiltinCapability
  highlightId: string | null
  setView: (view: PluginWorkspaceView) => void
  setSelectedId: (id: string | null) => void
  setBuiltin: (capability: PluginBuiltinCapability) => void
  backToDirectory: () => void
  showInstalledPlugin: (pluginId: string) => boolean
}

/** Own workspace route state and new-plugin highlight timeout. */
export const usePluginWorkspaceNavigation = (view: PluginManagerView | null): PluginWorkspaceNavigation => {
  const [currentView, setView] = useState<PluginWorkspaceView>('directory')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [builtin, setBuiltin] = useState<PluginBuiltinCapability>('browser')
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const activeViewRef = useRef<PluginWorkspaceView>('directory')
  const selectedRecord = useMemo(() => (selectedId && view ? view.plugins.find((record) => record.manifest.id === selectedId) : undefined), [selectedId, view])
  const activeView: PluginWorkspaceView = currentView === 'plugin' && (!view || !selectedRecord) ? 'directory' : currentView

  useLayoutEffect(() => {
    activeViewRef.current = activeView
  }, [activeView])

  useEffect(() => {
    if (!highlightId) return
    const timeout = window.setTimeout(() => setHighlightId(null), 3200)
    return () => window.clearTimeout(timeout)
  }, [highlightId])

  const backToDirectory = useCallback((): void => {
    setSelectedId(null)
    setHighlightId(null)
    setView('directory')
  }, [])
  const showInstalledPlugin = (pluginId: string): boolean => {
    if (activeViewRef.current !== 'add') return false
    setSelectedId(null)
    setHighlightId(pluginId)
    setView('directory')
    return true
  }
  return { activeView, selectedId, selectedRecord, builtin, highlightId, setView, setSelectedId, setBuiltin, backToDirectory, showInstalledPlugin }
}

export interface PluginDirectoryState {
  filter: PluginDirectoryFilter
  query: string
  alphabetical: boolean
  installedExpanded: boolean
  logsExpanded: boolean
  setFilter: (filter: PluginDirectoryFilter) => void
  setQuery: (query: string) => void
  resetForInstall: () => void
  toggleSort: () => void
  toggleSection: (section: PluginSectionKey) => void
}

/** Own directory-only controls so filters and expansion survive detail navigation. */
export const usePluginDirectoryState = (): PluginDirectoryState => {
  const [filter, setFilter] = useState<PluginDirectoryFilter>('all')
  const [query, setQuery] = useState('')
  const [alphabetical, setAlphabetical] = useState(false)
  const [installedExpanded, setInstalledExpanded] = useState(false)
  const [logsExpanded, setLogsExpanded] = useState(false)
  const resetForInstall = (): void => {
    setFilter('all')
    setQuery('')
    setInstalledExpanded(true)
  }
  const toggleSort = (): void => setAlphabetical((value) => !value)
  const toggleSection = (section: PluginSectionKey): void => {
    if (section === 'installed') setInstalledExpanded((value) => !value)
    else setLogsExpanded((value) => !value)
  }
  return { filter, query, alphabetical, installedExpanded, logsExpanded, setFilter, setQuery, resetForInstall, toggleSort, toggleSection }
}

/** Keep the outer toolbar breadcrumb synchronized with workspace depth without duplicating navigation UI. */
export const usePluginBreadcrumbs = (navigation: PluginWorkspaceNavigation): SettingsBreadcrumbItem[] => {
  const { activeView, selectedRecord, backToDirectory } = navigation
  return useMemo(() => {
    if (activeView === 'directory') return [{ label: '本机设置' }, { label: '插件' }]
    const back: SettingsBreadcrumbItem = { label: '插件', onClick: backToDirectory }
    const current = activeView === 'plugin' ? selectedRecord?.manifest.id : activeView === 'add' ? '添加插件' : activeView === 'builtin' ? '内置能力' : '错误与日志'
    return [{ label: '本机设置' }, back, { label: current ?? '插件' }]
  }, [activeView, backToDirectory, selectedRecord?.manifest.id])
}

interface PluginCommandOptions {
  source: string
  inspection: PluginInspection | null
  setSource: (source: string) => void
  setInspection: (inspection: PluginInspection | null) => void
  run: (request: PluginAction) => Promise<PluginReceipt | null>
  resetDirectoryForInstall: () => void
  showInstalledPlugin: (pluginId: string) => boolean
}

export interface PluginWorkspaceCommands {
  changeSource: (source: string) => void
  inspectSource: () => void
  installFromInspection: () => Promise<void>
}

/** Compose source draft reset, inspect/install calls and post-install directory handoff. */
export const usePluginWorkspaceCommands = (options: PluginCommandOptions): PluginWorkspaceCommands => {
  const { source, inspection, setSource, setInspection, run, resetDirectoryForInstall, showInstalledPlugin } = options
  const changeSource = (value: string): void => {
    setSource(value)
    setInspection(null)
  }
  const inspectSource = (): void => {
    const trimmed = source.trim()
    if (trimmed) void run({ action: 'inspect', source: trimmed })
  }
  const installFromInspection = async (): Promise<void> => {
    if (!inspection || !inspection.compatible) return
    const receipt = await run({ action: 'install', source: inspection.source })
    if (!receipt || receipt.error) return
    setInspection(null)
    if (showInstalledPlugin(inspection.manifest.id)) resetDirectoryForInstall()
  }
  return { changeSource, inspectSource, installFromInspection }
}
