/**
 * Module: renderer/workbench/sessions/pending-session-deletes
 * Responsibility: hide deleted sessions immediately, offer an eight-second undo and send the irreversible delete only after it expires.
 * Boundary: renderer-side optimistic state; durable deletion and failures remain owned by the main session manager.
 */
import type { SessionDirectory, SessionEntry } from '@workspace/shared/sessions'
import { create } from 'zustand'
import { desktopClient } from '../../app/clients/sessions.ts'
import { ipcErrorMessage } from '../../app/ipc-error.ts'
import { refreshWorkbench, useWorkbench } from '../workbench-state.ts'

export const sessionDeleteUndoMs = 8000

interface SessionScope {
  scopeId: string
  generation: string
}
interface PendingSessionDeletes {
  pending: SessionEntry[]
  offers: SessionEntry[]
  error: string
}

export const usePendingSessionDeletes = create<PendingSessionDeletes>()(() => ({ pending: [], offers: [], error: '' }))
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const scopes = new Map<string, SessionScope>()
const sending = new Map<string, Promise<void>>()
let sendChain: Promise<void> = Promise.resolve()

const sameScope = (left: SessionScope | undefined, right: SessionScope): boolean => !!left && left.scopeId === right.scopeId && left.generation === right.generation

const isCurrentScope = (scope: SessionScope): boolean => {
  const snapshot = useWorkbench.getState().snapshot
  return !!snapshot && snapshot.scopeId === scope.scopeId && snapshot.generation === scope.generation
}

const forget = (id: string, scope?: SessionScope): void => {
  if (scope && !sameScope(scopes.get(id), scope)) return
  const timer = timers.get(id)
  if (timer) clearTimeout(timer)
  timers.delete(id)
  scopes.delete(id)
  usePendingSessionDeletes.setState((state) => ({
    ...state,
    pending: state.pending.filter((entry) => entry.id !== id),
    offers: state.offers.filter((entry) => entry.id !== id),
  }))
}

const performDelete = async (entry: SessionEntry, scope: SessionScope): Promise<void> => {
  if (!sameScope(scopes.get(entry.id), scope) || !isCurrentScope(scope)) {
    forget(entry.id, scope)
    return
  }
  const snapshot = useWorkbench.getState().snapshot
  if (!snapshot) {
    forget(entry.id, scope)
    return
  }
  let sessions: SessionDirectory
  try {
    sessions = await desktopClient.manageSession({ ...scope, revision: snapshot.sessions.revision, action: { kind: 'delete', id: entry.id } })
  } catch (error: unknown) {
    forget(entry.id, scope)
    if (isCurrentScope(scope)) {
      usePendingSessionDeletes.setState({ error: ipcErrorMessage(error, '会话删除未完成，请刷新后重试。') })
      void refreshWorkbench(scope)
    }
    return
  }
  if (!isCurrentScope(scope)) {
    forget(entry.id, scope)
    return
  }
  useWorkbench.setState((saved) => ({
    snapshot: saved.snapshot ? { ...saved.snapshot, sessions } : null,
    titles: Object.fromEntries(sessions.entries.map((row) => [row.taskId, row.title])),
  }))
  forget(entry.id, scope)
  await refreshWorkbench(scope)
}

const sendDelete = (id: string, scope: SessionScope): Promise<void> => {
  const active = sending.get(id)
  if (active) return active
  if (!sameScope(scopes.get(id), scope)) return Promise.resolve()
  const entry = usePendingSessionDeletes.getState().pending.find((row) => row.id === id)
  if (!entry) return Promise.resolve()
  const task = sendChain
    .then((): Promise<void> => performDelete(entry, scope))
    .finally((): void => {
      if (sending.get(id) === task) sending.delete(id)
    })
  sending.set(id, task)
  sendChain = task.then(
    (): void => {},
    (): void => {},
  )
  return task
}

/** Start the undo window for one session; the row is hidden immediately and no IPC is sent until it expires. */
export const scheduleSessionDelete = (entry: SessionEntry): void => {
  const snapshot = useWorkbench.getState().snapshot
  if (!snapshot || usePendingSessionDeletes.getState().pending.some((row) => row.id === entry.id)) return
  const scope: SessionScope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
  scopes.set(entry.id, scope)
  usePendingSessionDeletes.setState((state) => ({ ...state, pending: [...state.pending, entry], offers: [...state.offers, entry], error: '' }))
  const previous = timers.get(entry.id)
  if (previous) clearTimeout(previous)
  timers.set(
    entry.id,
    setTimeout((): void => {
      timers.delete(entry.id)
      if (!sameScope(scopes.get(entry.id), scope)) return
      usePendingSessionDeletes.setState((state) => ({ ...state, offers: state.offers.filter((row) => row.id !== entry.id) }))
      void sendDelete(entry.id, scope)
    }, sessionDeleteUndoMs),
  )
}

/** Cancel a scheduled delete and restore the row without touching durable state. */
export const undoSessionDelete = (id: string): void => {
  forget(id)
}

/** Send all still-reversible or already queued deletes immediately before application exit. */
export const flushPendingSessionDeletes = async (): Promise<void> => {
  const entries = usePendingSessionDeletes.getState().pending.slice()
  for (const entry of entries) {
    const timer = timers.get(entry.id)
    if (timer) clearTimeout(timer)
    timers.delete(entry.id)
  }
  if (entries.length) usePendingSessionDeletes.setState((state) => ({ ...state, offers: [] }))
  await Promise.all(
    entries.map((entry): Promise<void> => {
      const scope = scopes.get(entry.id)
      return scope ? sendDelete(entry.id, scope) : Promise.resolve()
    }),
  )
}

/** Drop optimistic state and timers when the profile view is cleared or replaced. */
export const resetPendingSessionDeletes = (): void => {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  scopes.clear()
  sending.clear()
  sendChain = Promise.resolve()
  usePendingSessionDeletes.setState({ pending: [], offers: [], error: '' })
}

export const dismissPendingDeleteError = (): void => {
  usePendingSessionDeletes.setState({ error: '' })
}
