import type { LocalSnapshot, LocalNotice } from '@workspace/shared/shell'
import type { ModelCatalogChange } from '@workspace/shared/capabilities'
import { createSerialQueue } from '@workspace/shared/common'
import { replaceEqualDeep } from '@tanstack/react-query'
import { projectResourceKey } from '../workbench/resources/resource-projection.ts'
import { clearResources } from '../workbench/resources/resource-state.ts'
import { clearWorkbench, acceptTaskNotice } from '../workbench/workbench-state.ts'
import { create } from 'zustand'
import { clearSessionDrafts } from './session-draft.ts'
import { ipcErrorMessage } from './ipc-error.ts'
import { clearStorageRecovery, useStorageRecovery } from './storage-recovery-state.ts'
import { desktopClient, getDesktopBridge } from './clients/app.ts'

import { clearPreferences, hydratePreferences } from '../settings/preferences.ts'
import { resetPendingSessionDeletes } from '../workbench/sessions/pending-session-deletes.ts'

interface LocalView {
  snapshot: LocalSnapshot | null
  projectAccess: Record<string, string>
  accessKey: string
  busy: boolean
  error: string | null
}
export const useLocalView = create<LocalView>()((): LocalView => ({ snapshot: null, projectAccess: {}, accessKey: '{}', busy: false, error: null }))
// 本地 epoch 使清理前发出的异步读取失效；scope/generation 则负责核验来自 main 的资源身份。
let epoch = 0
let queue = createSerialQueue()
let queuedRefresh: Promise<boolean> | undefined
let noticeSequence = 0
const waiters = new Set<(saved: boolean) => void>()
const catalogs = new Map<string, ModelCatalogChange>()

/** Patch one provider; catalog pushes never trigger a page read or reset an editing draft. */
export const acceptModelCatalogChange = (change: ModelCatalogChange): void => {
  const snapshot = useLocalView.getState().snapshot
  if (!snapshot || snapshot.scopeId !== change.scopeId || snapshot.generation !== change.generation) return
  const previous = snapshot.models.providers.find((provider) => provider.id === change.providerId)
  if (change.revision < Math.max(previous?.catalog.revision ?? 0, catalogs.get(change.providerId)?.revision ?? 0)) return
  catalogs.set(change.providerId, change)
  useLocalView.setState({ snapshot: replaceEqualDeep(snapshot, mergeModelCatalogs(snapshot)) })
}

const mergeModelCatalogs = (snapshot: LocalSnapshot): LocalSnapshot => {
  const providers = new Map(snapshot.models.providers.map((provider) => [provider.id, provider]))
  catalogs.forEach((change): void => {
    if (change.scopeId !== snapshot.scopeId || change.generation !== snapshot.generation || change.revision < (providers.get(change.providerId)?.catalog.revision ?? 0)) return
    if (change.provider) providers.set(change.providerId, change.provider)
    else providers.delete(change.providerId)
  })
  return { ...snapshot, models: { ...snapshot.models, providers: [...providers.values()] } }
}

/** Clear profile-local projections and preference instances before rendering another profile. */
export const clearLocalView = (): void => {
  epoch++
  clearSessionDrafts()
  resetPendingSessionDeletes()
  queue = createSerialQueue()
  queuedRefresh = undefined
  noticeSequence = 0
  catalogs.clear()
  for (const finish of waiters) finish(false)
  waiters.clear()
  clearPreferences()
  clearWorkbench()
  clearResources()
  clearStorageRecovery()
  useLocalView.setState({ snapshot: null, projectAccess: {}, accessKey: '{}', busy: false, error: null })
}

/** Ignore duplicates and fetch persisted state only for events advancing the current scope. */
export const acceptLocalNotice = (notice: LocalNotice): void => {
  if ('domain' in notice) return
  if ('cleared' in notice) {
    clearLocalView()
    return
  }
  if ('taskId' in notice) {
    acceptTaskNotice(notice)
    return
  }
  const current = useLocalView.getState().snapshot
  if (!current || current.scopeId !== notice.scopeId || current.generation !== notice.generation || notice.sequence <= Math.max(current.sequence, noticeSequence)) return
  noticeSequence = notice.sequence
  void refreshLocalView()
}

/**
 * 先读持久快照，再核对 sequence 是否已被新提交推进；期间发生变化则重新读取快照。
 * 推送只用于提示刷新，因此窗口隐藏、重建或错过通知后仍能恢复到 main 已确认的状态。
 */
export const refreshLocalView = (): Promise<boolean> => {
  if (queuedRefresh) return queuedRefresh
  const ownedEpoch = epoch
  const startedAt = noticeSequence
  const task = runLocal(async (): Promise<LocalSnapshot> => {
    const bridge = desktopClient
    let snapshot = await bridge.getLocalSnapshot()
    if (ownedEpoch !== epoch) return snapshot
    const sequence = await bridge.checkLocalSequence({ scopeId: snapshot.scopeId, generation: snapshot.generation, after: snapshot.sequence })
    if (ownedEpoch !== epoch) return snapshot
    if (sequence.resyncRequired || sequence.sequence > snapshot.sequence) snapshot = await bridge.getLocalSnapshot()
    return snapshot
  })
  queuedRefresh = task
  void task.then((saved): void => {
    if (queuedRefresh !== task) return
    queuedRefresh = undefined
    if (saved && noticeSequence > startedAt && noticeSequence > (useLocalView.getState().snapshot?.sequence ?? 0)) void refreshLocalView()
  })
  return task
}

/** Serialize UI operations and reject responses belonging to a cleared profile epoch. */
export const runLocal = (operation: () => Promise<LocalSnapshot>): Promise<boolean> => {
  const ownedEpoch = epoch
  const task = queue.run(async (): Promise<boolean> => {
    if (ownedEpoch !== epoch || !getDesktopBridge()) return false
    useLocalView.setState({ busy: true, error: null })
    try {
      const next = await operation()
      if (ownedEpoch !== epoch) return false
      const previous = useLocalView.getState().snapshot
      if (previous && (previous.scopeId !== next.scopeId || previous.generation !== next.generation)) {
        clearSessionDrafts()
        resetPendingSessionDeletes()
        clearPreferences()
        clearResources()
        noticeSequence = 0
        catalogs.clear()
      }
      const snapshot = replaceEqualDeep(previous, mergeModelCatalogs(next))!
      const projectAccess = Object.fromEntries(snapshot.projects.map((project) => [project.id, projectResourceKey(project)]))
      useLocalView.setState({ snapshot, projectAccess: replaceEqualDeep(useLocalView.getState().projectAccess, projectAccess), accessKey: JSON.stringify(projectAccess) })
      await hydratePreferences({ scopeId: next.scopeId, generation: next.generation })
      return ownedEpoch === epoch
    } catch (error: unknown) {
      if (ownedEpoch === epoch) useLocalView.setState({ error: ipcErrorMessage(error, '本机操作失败，请检查权限与存储后重试。') })
      return false
    } finally {
      if (ownedEpoch === epoch) useLocalView.setState({ busy: false })
    }
  })
  return new Promise<boolean>((finish): void => {
    waiters.add(finish)
    void task.then((saved): void => {
      waiters.delete(finish)
      finish(saved)
    })
  })
}

/** Explicit one-shot recovery from the global error toast; never runs without a usable snapshot. */
export const reloadLocalData = async (): Promise<void> => {
  const snapshot = useLocalView.getState().snapshot
  if (!snapshot) {
    useStorageRecovery.setState({ notice: '当前没有可用的本机数据，请重启应用后重试。' })
    return
  }
  if (useStorageRecovery.getState().recovering) return
  useStorageRecovery.setState({ recovering: true, notice: null })
  try {
    const saved = await runLocal(async (): Promise<LocalSnapshot> => desktopClient.recoverLocalStorage({ scopeId: snapshot.scopeId, generation: snapshot.generation }))
    if (saved) {
      useLocalView.setState({ error: null })
      useStorageRecovery.setState({ required: false, notice: null })
    }
  } finally {
    useStorageRecovery.setState({ recovering: false })
  }
}
