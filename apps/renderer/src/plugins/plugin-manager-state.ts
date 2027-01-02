/** Scoped catalog, source draft and mutation state for the plugin manager panel. */

import { createSessionDraft } from '../app/session-draft.ts'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { PluginAction, PluginInspection, PluginManagerView, PluginRecord, PluginReceipt } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { usePluginClientState } from './plugin-client-state.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { desktopClient, getDesktopBridge } from '../app/clients/plugins.ts'
import { pluginInspectionId, pluginRecordId, type PluginStatusTone } from './plugin-manager-model.ts'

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
  setSourceError: (error: string | null) => void
  setBusy: (operation: { id: string; label: string } | null) => void
}

const pluginActionLabels: Record<PluginAction['action'], string> = {
  inspect: '检查插件来源',
  list: '读取插件列表',
  install: '安装插件',
  enable: '启用插件',
  disable: '停用插件',
  remove: '移除插件',
  update: '更新插件',
  'trust-hooks': '信任插件 Hooks',
  'revoke-hooks': '撤销插件 Hooks 信任',
  'clear-retained-credentials': '清理插件凭据',
}

const performPluginAction = async ({ scopeId, generation, catalog, setInspection, setSourceError, setBusy }: PluginActionContext, request: PluginAction): Promise<PluginReceipt | null> => {
  if (!scopeId || !generation || !getDesktopBridge()) return null
  const operationId = crypto.randomUUID()
  setBusy({ id: operationId, label: pluginActionLabels[request.action] })
  if (request.action === 'inspect') setSourceError(null)
  try {
    const receipt = await desktopClient.managePlugin({ scopeId, generation, operationId, ...request })
    if (request.action === 'inspect') {
      setInspection(receipt.inspection ?? null)
      if (receipt.error) setSourceError(receipt.error.message)
    } else if (request.action === 'list') {
      if (receipt.error) catalog.setReadError(receipt.error.message)
    } else if (receipt.error) {
      toast.error(`${pluginActionLabels[request.action]}失败：${receipt.error.message}`, { id: 'plugin-operation-error' })
    }
    catalog.setView(await desktopClient.getPluginManager({ scopeId, generation }))
    if (request.action !== 'list' || !receipt.error) catalog.setReadError(null)
    return receipt
  } catch (error: unknown) {
    const message = ipcErrorMessage(error, `${pluginActionLabels[request.action]}失败，请查看问题与诊断后重试。`)
    if (request.action === 'inspect') setSourceError(message)
    else if (request.action === 'list') catalog.setReadError(message)
    else toast.error(message, { id: 'plugin-operation-error' })
    return null
  } finally {
    setBusy(null)
  }
}

/** Read the plugin catalog view and subscribe to catalog change notifications. */
const usePluginManagerCatalog = (scopeId: string | undefined, generation: string | undefined) => {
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
          if (active) setReadError(ipcErrorMessage(error, '读取插件目录失败，请刷新后重试。'))
        })
    }
    const unsubscribe = desktopClient.onPluginManagerChanged(refresh)
    const unsubscribeHost = desktopClient.onBuiltinChanged(refresh)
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

/** Own plugin inspection, operation busy state and source draft. */
const usePluginManagerActions = (snapshot: LocalSnapshot | null, scopeId: string | undefined, generation: string | undefined, catalog: CatalogController) => {
  const draft = sourceDrafts.useDraft(snapshot, 'source', { source: '' })
  const { source } = draft.value
  const [inspection, setInspection] = useState<PluginInspection | null>(null)
  const [sourceError, setSourceError] = useState<string | null>(null)
  const [busy, setBusy] = useState<{ id: string; label: string } | null>(null)
  const setSource = (source: string): void => {
    setSourceError(null)
    draft.change({ source })
  }
  const context: PluginActionContext = { scopeId, generation, catalog, setInspection, setSourceError, setBusy }
  const run = (request: PluginAction): Promise<PluginReceipt | null> => performPluginAction(context, request)
  const activeOperationRow = catalog.view?.operations.findLast((row) => row.phase === 'started')
  const activeOperation = activeOperationRow?.operationId ?? busy?.id
  const operationLabel = activeOperationRow ? pluginActionLabels[activeOperationRow.request.action] : busy?.label
  const disabled = !!activeOperation || !getDesktopBridge()
  const update = (record: Pick<PluginRecord, 'id' | 'source'>): void => {
    // Detail updates use the installed record's source; the add-view draft must not redirect an installed plugin.
    void run({ action: 'update', pluginId: pluginRecordId(record), source: record.source })
  }
  const cancel = (operationId: string): void => {
    if (scopeId && generation)
      void getDesktopBridge()
        ?.cancelPluginOperation({ scopeId, generation, operationId })
        .catch((reason: unknown) => {
          toast.error(ipcErrorMessage(reason, '取消插件操作失败，请刷新后重试。'), { id: 'plugin-operation-error' })
        })
  }
  const retry = (receipt: { request: PluginAction; stage: string; inspection?: PluginInspection }): void => {
    void run(receipt.stage === 'activate' && receipt.inspection ? { action: 'enable', pluginId: pluginInspectionId(receipt.inspection) } : receipt.request)
  }
  return { source, setSource, inspection, setInspection, sourceError, setSourceError, busy, activeOperation, operationLabel, disabled, run, update, cancel, retry }
}

/** Whether a saved plugin differs from the running client or requires an application restart. */
export const pluginRestartRequired = (view: PluginManagerView, record: PluginRecord, active: PluginManagerView['active'][number] | undefined): boolean =>
  view.restartRequired.includes(pluginRecordId(record)) || (!!active && (!record.enabled || active.version !== record.manifest.version))

/** One-line saved/runtime status for plugin inventory rows and the detail heading. */
export const pluginStatusLabel = (record: PluginRecord, active: PluginManagerView['active'][number] | undefined, restartRequired: boolean): string => {
  if (!record.enabled) return '已停用'
  if (restartRequired) return '需重启应用'
  return active ? '运行中' : '已保存启用 · 未运行'
}

/** Status dot tone shared by plugin inventory rows and the detail heading. */
export const pluginStatusTone = (record: PluginRecord, active: PluginManagerView['active'][number] | undefined, restartRequired: boolean): PluginStatusTone => {
  if (!record.enabled) return 'off'
  if (restartRequired) return 'warn'
  return active ? 'ok' : 'warn'
}

/** Compose snapshot, catalog and action state for the plugin manager panel. */
export const usePluginManagerController = () => {
  const snapshot = useLocalView((state) => state.snapshot)
  const scopeId = snapshot?.scopeId
  const generation = snapshot?.generation
  const catalog = usePluginManagerCatalog(scopeId, generation)
  const actions = usePluginManagerActions(snapshot, scopeId, generation, catalog)
  return { snapshot, scopeId, generation, catalog, actions }
}
