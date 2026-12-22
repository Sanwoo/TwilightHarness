/** Scoped catalog, source draft and mutation state for the plugin manager panel. */

import { createSessionDraft } from '../app/session-draft.ts'
import { useEffect, useState } from 'react'
import type { PluginAction, PluginInspection, PluginManagerView, PluginRecord, PluginReceipt } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { usePluginClientState } from './plugin-client-state.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/plugins.ts'

const sourceDrafts = createSessionDraft<{ source: string }>()

interface CatalogController {
  view: PluginManagerView | null
  setView: (view: PluginManagerView | null) => void
  readError: string | null
  setReadError: (error: string | null) => void
}

interface PluginActionContext {
  scopeId: string | undefined
  generation: string | undefined
  catalog: CatalogController
  setInspection: (inspection: PluginInspection | null) => void
  setBusy: (operationId: string | null) => void
  setError: (error: string | null) => void
}

const performPluginAction = async ({ scopeId, generation, catalog, setInspection, setBusy, setError }: PluginActionContext, request: PluginAction): Promise<void> => {
  if (!scopeId || !generation || !getDesktopBridge()) return
  const operationId = crypto.randomUUID()
  setBusy(operationId)
  setError(null)
  try {
    const receipt = await desktopClient.managePlugin({ scopeId, generation, operationId, ...request })
    if (request.action === 'inspect') setInspection(receipt.inspection ?? null)
    if (receipt.error) setError(receipt.error.message)
    catalog.setView(await desktopClient.getPluginManager({ scopeId, generation }))
    catalog.setReadError(null)
  } catch (error: unknown) {
    setError(ipcErrorMessage(error, '插件操作未确认，请查看操作记录后再重试'))
  } finally {
    setBusy(null)
  }
}

/** Read the plugin catalog view and subscribe to catalog change notifications. */
export const usePluginManagerCatalog = (scopeId: string | undefined, generation: string | undefined) => {
  const clients = usePluginClientState()
  const [view, setView] = useState<PluginManagerView | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!scopeId || !generation || !getDesktopBridge()) return
    let active = true
    const refresh = (): void => {
      void desktopClient
        .getPluginManager({ scopeId, generation })
        .then((value) => {
          if (active) {
            setView(value)
            setReadError(null)
          }
        })
        .catch((error: unknown) => {
          if (active) setReadError(error instanceof Error ? error.message : '无法读取插件')
        })
    }
    const unsubscribe = desktopClient.onPluginManagerChanged(refresh)
    const unsubscribeHost = desktopClient.onPluginsChanged(refresh)
    refresh()
    return () => {
      active = false
      unsubscribe()
      unsubscribeHost()
    }
  }, [scopeId, generation, attempt])
  const refreshCatalog = (): void => {
    setAttempt((value) => value + 1)
    clients.refresh()
  }
  return { clients, view, setView, readError, setReadError, refreshCatalog }
}

/** Own plugin inspection, operation busy state, error reporting and source draft. */
export const usePluginManagerActions = (snapshot: LocalSnapshot | null, scopeId: string | undefined, generation: string | undefined, catalog: CatalogController) => {
  const draft = sourceDrafts.useDraft(snapshot, 'source', { source: '' })
  const { source } = draft.value
  const setSource = (source: string): void => draft.change({ source })
  const [inspection, setInspection] = useState<PluginInspection | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const context: PluginActionContext = { scopeId, generation, catalog, setInspection, setBusy, setError }
  const run = (request: PluginAction): Promise<void> => performPluginAction(context, request)
  const activeOperation = catalog.view?.operations.filter((row) => row.phase === 'started').at(-1)?.operationId ?? busy
  const disabled = !!activeOperation || !getDesktopBridge()
  const update = (record: { manifest: { id: string }; source: string }): void => {
    // The source field makes every update target explicit, including a newer local build.
    void run({ action: 'update', pluginId: record.manifest.id, source: source.trim() || record.source })
  }
  const cancel = (operationId: string): void => {
    if (scopeId && generation)
      void getDesktopBridge()
        ?.cancelPluginOperation({ scopeId, generation, operationId })
        .catch((reason: unknown) => setError(String(reason)))
  }
  const retry = (receipt: { request: PluginAction; stage: string; inspection?: PluginInspection }): void => {
    void run(receipt.stage === 'activate' && receipt.inspection ? { action: 'enable', pluginId: receipt.inspection.manifest.id } : receipt.request)
  }
  return { source, setSource, inspection, setInspection, busy, error, activeOperation, disabled, run, update, cancel, retry }
}

/** Whether a saved plugin differs from the running client or requires an application restart. */
export const pluginRestartRequired = (view: PluginManagerView, record: PluginRecord, active: PluginManagerView['active'][number] | undefined): boolean =>
  view.restartRequired.includes(record.manifest.id) || (!!active && (!record.enabled || active.version !== record.manifest.version))

/** One-line saved/runtime status for plugin inventory rows and the detail heading. */
export const pluginStatusLabel = (record: PluginRecord, active: PluginManagerView['active'][number] | undefined, restartRequired: boolean): string => {
  if (!record.enabled) return '已停用'
  if (restartRequired) return '需重启应用'
  return active ? '运行中' : '已保存启用 · 未运行'
}

/** Whether a recorded plugin operation targets one installed plugin record. */
export const pluginReceiptBelongsTo = (receipt: PluginReceipt, pluginId: string): boolean => receipt.request.pluginId === pluginId || receipt.inspection?.manifest.id === pluginId

/** Compose snapshot, catalog and action state for the plugin manager panel. */
export const usePluginManagerController = () => {
  const snapshot = useLocalView((state) => state.snapshot)
  const scopeId = snapshot?.scopeId
  const generation = snapshot?.generation
  const catalog = usePluginManagerCatalog(scopeId, generation)
  const actions = usePluginManagerActions(snapshot, scopeId, generation, catalog)
  const [logsOpen, setLogsOpen] = useState(false)
  return { snapshot, scopeId, generation, catalog, actions, logsOpen, setLogsOpen }
}
