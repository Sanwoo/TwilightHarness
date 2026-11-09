import { replaceEqualDeep } from '@tanstack/react-query'
import { projectResourceKey } from '../resources/resource-projection.ts'
import { clearResources } from '../resources/resource-state.ts'
import { clearWorkbench, acceptTaskNotice } from './workbench-state.ts'
import { create } from 'zustand'
import type { LocalSnapshot, LocalNotice, ModelCatalogChange } from '@workspace/contracts'
import { clearPreferences, hydratePreferences } from '../settings/preferences.ts'

interface LocalView {
  snapshot: LocalSnapshot | null
  projectAccess: Record<string, string>
  accessKey: string
  busy: boolean
  error: string | null
}
export const useLocalView = create<LocalView>()((): LocalView => ({ snapshot: null, projectAccess: {}, accessKey: '{}', busy: false, error: null }))
let epoch = 0
let queue = Promise.resolve()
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
  queue = Promise.resolve()
  queuedRefresh = undefined
  noticeSequence = 0
  catalogs.clear()
  for (const finish of waiters) finish(false)
  waiters.clear()
  clearPreferences()
  clearWorkbench()
  clearResources()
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

/** Recover with snapshot-then-replay so missed pushes never determine authoritative state. */
export const refreshLocalView = (): Promise<boolean> => {
  if (queuedRefresh) return queuedRefresh
  const ownedEpoch = epoch
  const task = runLocal(async (): Promise<LocalSnapshot> => {
    if (queuedRefresh === task) queuedRefresh = undefined
    const bridge = window.harness!
    let snapshot = await bridge.getLocalSnapshot()
    if (ownedEpoch !== epoch) return snapshot
    const events = await bridge.getLocalEvents({ scopeId: snapshot.scopeId, generation: snapshot.generation, after: snapshot.sequence })
    if (ownedEpoch !== epoch) return snapshot
    if (events.resyncRequired || events.sequence > snapshot.sequence) snapshot = await bridge.getLocalSnapshot()
    return snapshot
  })
  queuedRefresh = task
  void task.then((): void => {
    if (queuedRefresh === task) queuedRefresh = undefined
  })
  return task
}

/** Serialize UI operations and reject responses belonging to a cleared profile epoch. */
export const runLocal = (operation: () => Promise<LocalSnapshot>): Promise<boolean> => {
  const ownedEpoch = epoch
  const task = queue.then(async (): Promise<boolean> => {
    if (ownedEpoch !== epoch || !window.harness) return false
    useLocalView.setState({ busy: true, error: null })
    try {
      const next = await operation()
      if (ownedEpoch !== epoch) return false
      const previous = useLocalView.getState().snapshot
      if (previous && (previous.scopeId !== next.scopeId || previous.generation !== next.generation)) {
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
      if (ownedEpoch === epoch) useLocalView.setState({ error: error instanceof Error ? error.message : '本地操作失败。' })
      return false
    } finally {
      if (ownedEpoch === epoch) useLocalView.setState({ busy: false })
    }
  })
  queue = task.then((): void => {})
  return new Promise<boolean>((finish): void => {
    waiters.add(finish)
    void task.then((saved): void => {
      waiters.delete(finish)
      finish(saved)
    })
  })
}
