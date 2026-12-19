import { localQueries } from '../app/query-client.ts'
import { replaceEqualDeep } from '@tanstack/react-query'
import { resourceCatalogRevisions } from './resources/resource-projection.ts'
import { clearStructuredDrafts } from './conversation/editor/structured-drafts.ts'
import { create } from 'zustand'
import type { WorkbenchSnapshot, WorkbenchDetails, WorkbenchSelection } from '@workspace/shared/resources'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { desktopClient } from '../app/clients/sessions.ts'

interface WorkbenchView {
  scope: string
  snapshot: WorkbenchSnapshot | null
  details: WorkbenchDetails | null
  projectId: string
  taskId: string
  busy: boolean
  error: string | null
  catalogRevisions: Record<string, string>
  accessKey: string
  titles: Record<string, string>
}
/** Create an empty non-persisted view for a new profile generation. */
const empty = (): WorkbenchView => ({ scope: '', snapshot: null, details: null, projectId: '', taskId: '', busy: false, error: null, titles: {}, catalogRevisions: {}, accessKey: '{}' })
export const useWorkbench = create<WorkbenchView>()(empty)
let epoch = 0
let navigation = 0
/** Distinguish a later navigation even when the user returns to the same selection. */
export const workbenchNavigation = (): number => navigation
let detailKey = ''
let detailAccess = ''
interface RefreshBatch {
  key: string
  epoch: number
  reloadDetails: boolean
  scope: LocalScopeInput
  promise: Promise<void>
  finish: () => void
  next?: RefreshBatch
}
let flight: RefreshBatch | undefined
const taskSequences = new Map<string, { sequence: number; revision: number }>()
/** Invalidate late reads and release waiters when the profile generation changes. */
export const clearWorkbench = (): void => {
  navigation++
  clearStructuredDrafts()
  localQueries.clear()
  epoch++
  detailKey = ''
  detailAccess = ''
  flight?.finish()
  flight?.next?.finish()
  flight = undefined
  taskSequences.clear()
  useWorkbench.setState(empty(), true)
}
/** Allocate one read whose callers finish independently of subsequent notifications. */
const batch = (scope: LocalScopeInput, key: string, reloadDetails = true): RefreshBatch => {
  const { promise, resolve: finish } = Promise.withResolvers<void>()
  return { scope: { scopeId: scope.scopeId, generation: scope.generation }, key, epoch, reloadDetails, promise, finish }
}
/** Resolve page and detail selection from one metadata snapshot, retaining explicit IDs outside this projection. */
export const resolveWorkbenchSelection = (snapshot: WorkbenchSnapshot | null, { projectId, taskId }: Pick<WorkbenchView, 'projectId' | 'taskId'>): WorkbenchSelection | null => {
  if (!snapshot) return null
  const project = snapshot.projects.find((row) => row.id === projectId) ?? snapshot.projects[0]
  if (!project) return null
  const tasks = snapshot.control?.tasks.filter((row): boolean => row.task.project_id === project.id) ?? []
  const selected = tasks.find((row): boolean => row.task.task_id === taskId) ?? tasks[0]
  const task = tasks.find((row): boolean => row.task.task_id === selected?.task.conversation?.latestTaskId) ?? selected
  return { scopeId: snapshot.scopeId, generation: snapshot.generation, projectId: project.id, taskId: task?.task.task_id ?? null }
}
/** Compare only immutable query identities, never a previous profile's response. */
const sameSelection = (a: WorkbenchSelection | null, b: WorkbenchSelection | null): boolean =>
  a?.scopeId === b?.scopeId && a?.generation === b?.generation && a?.projectId === b?.projectId && a?.taskId === b?.taskId
interface DetailTarget {
  snapshot: WorkbenchSnapshot
  selected: WorkbenchSelection
  key: string
  access: string
  accessChanged: boolean
}

/** Discard responses belonging to a replaced profile or an invalidated read. */
const isCurrentBatch = (pending: RefreshBatch): boolean => pending.epoch === epoch && flight === pending

const publishSnapshot = (pending: RefreshBatch, received: WorkbenchSnapshot): DetailTarget | null => {
  const previous = useWorkbench.getState()
  const snapshot = replaceEqualDeep(previous.snapshot, received)!
  for (const task of snapshot.localTasks) {
    const before = taskSequences.get(task.taskId)
    taskSequences.set(task.taskId, { sequence: Math.max(task.sequence, before?.sequence ?? 0), revision: Math.max(task.revision, before?.revision ?? 0) })
  }
  const catalogRevisions =
    previous.snapshot && previous.snapshot.localTasks === snapshot.localTasks && previous.snapshot.control?.tasks === snapshot.control?.tasks
      ? previous.catalogRevisions
      : resourceCatalogRevisions(snapshot)
  useWorkbench.setState({
    snapshot,
    error: null,
    accessKey: JSON.stringify(snapshot.projectAccess),
    catalogRevisions: replaceEqualDeep(previous.catalogRevisions, catalogRevisions),
    titles:
      previous.snapshot?.sessions.entries === snapshot.sessions.entries
        ? previous.titles
        : replaceEqualDeep(previous.titles, Object.fromEntries(snapshot.sessions.entries.map((entry) => [entry.taskId, entry.title]))),
  })
  const selected = resolveWorkbenchSelection(snapshot, useWorkbench.getState())
  if (!selected) {
    detailKey = ''
    useWorkbench.setState({ details: null })
    return null
  }
  const task = snapshot.localTasks.find((row): boolean => row.taskId === selected.taskId)
  const conversationRevision = snapshot.control?.tasks.find((row) => row.task.task_id === selected.taskId)?.task.conversation?.revision
  const key = JSON.stringify([pending.key, selected.projectId, selected.taskId, snapshot.projectAccess[selected.projectId], task?.version, task?.revision, conversationRevision])
  const access = snapshot.projectAccess[selected.projectId] ?? ''
  return { snapshot, selected, key, access, accessChanged: access !== detailAccess }
}

const loadSelectedDetails = async (pending: RefreshBatch, target: DetailTarget): Promise<void> => {
  const { snapshot, selected, key, access } = target
  if (!sameSelection(selected, useWorkbench.getState().details)) useWorkbench.setState({ details: null })
  if (!pending.reloadDetails && key === detailKey) return
  const details = await desktopClient.getWorkbenchDetails(selected)
  if (!isCurrentBatch(pending) || !sameSelection(selected, resolveWorkbenchSelection(snapshot, useWorkbench.getState()))) return
  if (!sameSelection(selected, details)) throw new Error('Workspace response changed')
  detailKey = key
  detailAccess = access
  useWorkbench.setState({ details: replaceEqualDeep(useWorkbench.getState().details, details) })
}

const markBatchFailure = (accessChanged: boolean): void => {
  // Keep active edits mounted during successful revalidation; failed authority changes discard stale detail.
  if (accessChanged) useWorkbench.setState({ details: null })
  useWorkbench.setState((state: WorkbenchView): Pick<WorkbenchView, 'snapshot' | 'error'> => ({
    snapshot: state.snapshot ? { ...state.snapshot, connected: false } : null,
    error: '连接未确认。已显示的内容保留，请重试；执行状态以原电脑确认结果为准。',
  }))
}

const finishBatch = (pending: RefreshBatch): void => {
  if (isCurrentBatch(pending)) {
    flight = pending.next
    if (flight) void readBatch(flight)
    else useWorkbench.setState({ busy: false })
  }
  pending.finish()
}

/** Publish one authenticated snapshot and start, without awaiting, the next coalesced batch. */
const readBatch = async (pending: RefreshBatch): Promise<void> => {
  let accessChanged = false
  try {
    const received = await desktopClient.getWorkbenchSnapshot({
      ...pending.scope,
      ...(useWorkbench.getState().projectId ? { projectId: useWorkbench.getState().projectId } : {}),
      ...(useWorkbench.getState().taskId ? { taskId: useWorkbench.getState().taskId } : {}),
    })
    if (!isCurrentBatch(pending)) return
    const target = publishSnapshot(pending, received)
    if (!target) return
    accessChanged = target.accessChanged
    await loadSelectedDetails(pending, target)
  } catch {
    if (isCurrentBatch(pending)) markBatchFailure(accessChanged)
  } finally {
    finishBatch(pending)
  }
}
/** Coalesce new hints into the next read; polling reuses the active read without extending the queue. */
export const refreshWorkbench = (scope: LocalScopeInput, mode: 'latest' | 'poll' | 'notice' = 'latest'): Promise<void> => {
  const key = `${scope.scopeId}:${scope.generation}`
  if (flight?.key === key) {
    if (mode === 'poll') return flight.promise
    flight.next ??= batch(scope, key, mode === 'latest')
    flight.next.reloadDetails ||= mode === 'latest'
    return flight.next.promise
  }
  if (useWorkbench.getState().scope && useWorkbench.getState().scope !== key) clearWorkbench()
  const pending = batch(scope, key, mode === 'latest')
  flight = pending
  useWorkbench.setState({ scope: key, busy: true })
  void readBatch(pending)
  return pending.promise
}
/** Deduplicate committed task hints by both sequence and revision before requesting a main snapshot. */
export const acceptTaskNotice = (notice: LocalScopeInput & { taskId: string; sequence: number; revision: number }): void => {
  if (useWorkbench.getState().scope !== `${notice.scopeId}:${notice.generation}`) return
  const previous = taskSequences.get(notice.taskId)
  if (previous && (notice.sequence <= previous.sequence || notice.revision <= previous.revision)) return
  taskSequences.set(notice.taskId, notice)
  void refreshWorkbench(notice, 'notice')
}

/** Change selection and fetch its detail without retaining another project's body. */
export const selectWorkbench = (projectId: string, taskId = ''): void => {
  navigation++
  const snapshot = useWorkbench.getState().snapshot
  detailKey = ''
  useWorkbench.setState({ projectId, taskId, details: null })
  if (snapshot) void refreshWorkbench(snapshot)
}
