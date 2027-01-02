/**
 * Module: sessions/task-checkpoint-api
 * Responsibility: implement journal-backed TaskApi actions over a shared checkpoint context.
 * Boundary: delegates validation and commit ordering; never opens storage or exposes raw handles.
 */
import { randomUUID } from 'node:crypto'
import type { LocalCommitInput } from '@workspace/shared/shell'
import { type TaskControlState, type TaskState } from '@workspace/shared/tasks'
import type { DurableStore } from '../storage/durable-store.ts'
import { RevisionConflict } from '../kernel/errors/domain-error.ts'
import { closeSessionTaskActors } from './session-task-store.ts'
import type { TaskCheckpointContext } from './task-checkpoint-store.ts'
import type { TaskApi } from './task-checkpoints.ts'

type CreateTaskInput = LocalCommitInput & { projectId: string; control?: TaskControlState; taskId?: string }

const taskBoundary = (ctx: TaskCheckpointContext, id: string, version: number, revision: number): number => {
  ctx.guard(ctx.scope)
  const entry = ctx.journal.entry(`task:${id}/${version}`)
  const event = entry && ctx.journal.events(entry.session).find((event) => event.key === entry.key && event.revision === revision)
  if (!event) throw new Error('Task revision has no committed boundary')
  return event.seq
}

/** Read a pinned historical version for context; never substitute a different task version. */
const readTaskVersion = (ctx: TaskCheckpointContext, id: string, version: number): TaskState => {
  ctx.guard(ctx.scope)
  const saved = ctx.history.get(`${id}/${version}`)?.read()
  if (!saved) throw new Error('Historical task unavailable')
  return saved
}

/** Materialize a claimed turn's preallocated task once; retries reuse the already committed file. */
const createTurnTask = async (ctx: TaskCheckpointContext, candidate: TaskState): Promise<TaskState> => {
  ctx.guard(ctx.scope)
  const old = ctx.tasks.get(candidate.taskId)?.read()
  if (old) {
    if (
      old.conversation?.id !== candidate.conversation?.id ||
      old.conversation?.turnId !== candidate.conversation?.turnId ||
      old.projectId !== candidate.projectId ||
      old.owner_device_id !== candidate.owner_device_id
    )
      throw new Error('Turn task identity conflict')
    return old
  }
  if (!candidate.conversation || candidate.owner_device_id !== ctx.identity.deviceId || candidate.phase !== 'ready' || candidate.version !== 1 || candidate.attempt !== 1)
    throw new Error('Invalid turn task')
  const task = ctx.openTask(candidate)
  ctx.handles.push(task)
  const saved = await task.commit(
    0,
    (): void => ctx.guard(ctx.scope),
    (state): TaskState => ({ ...state, revision: 1 }),
  )
  ctx.tasks.set(saved.taskId, task)
  ctx.versions.set(saved.taskId, saved.version)
  ctx.history.set(`${saved.taskId}/1`, task)
  return saved
}

const guardedTaskSummaries = (ctx: TaskCheckpointContext): ReturnType<TaskApi['taskSummaries']> => {
  ctx.guard(ctx.scope)
  return ctx.summaries()
}

/** Resolve one optional task within this installation. */
const findTask = (ctx: TaskCheckpointContext, id: string): TaskState | undefined => {
  ctx.guard(ctx.scope)
  return ctx.tasks.get(id)?.read()
}

/** Enumerate only this account/installation's private task snapshots for reconciliation. */
const listTasks = (ctx: TaskCheckpointContext): TaskState[] => {
  ctx.guard(ctx.scope)
  return ctx
    .summaries()
    .filter((row) => row.owner === ctx.identity.deviceId)
    .map((row) => ctx.tasks.get(row.taskId)!.read())
}

/** Re-read and recompute on a concurrent child commit; never retry a disk failure. */
const commitLatestTask = async (ctx: TaskCheckpointContext, id: string, store: DurableStore<TaskState>, update: (state: TaskState) => TaskState, beforeCommit?: () => void): Promise<TaskState> => {
  for (let retry = 0; ; retry++) {
    try {
      return await store.commit(
        store.revision(),
        (): void => {
          ctx.guard(ctx.scope)
          if (ctx.tasks.get(id) !== store) throw new Error('Task version changed')
          beforeCommit?.()
        },
        (previous: TaskState): TaskState => {
          if (!previous.control || previous.owner_device_id !== ctx.identity.deviceId) throw new Error('Original authenticated device required')
          const next = update(previous)
          if (next.owner_device_id !== previous.owner_device_id || next.taskId !== previous.taskId || next.projectId !== previous.projectId || next.version !== previous.version)
            throw new Error('Task identity is immutable')
          return { ...next, revision: previous.revision + 1, sequence: previous.sequence + 1, generation: ctx.scope.generation }
        },
      )
    } catch (error: unknown) {
      if (retry >= 63 || !(error instanceof RevisionConflict)) throw error
    }
  }
}

/** Commit trusted main control effects, inbox dedupe and pending acknowledgements in one persist call. */
const updateTask = async (ctx: TaskCheckpointContext, id: string, update: (state: TaskState) => TaskState, beforeCommit?: () => void): Promise<TaskState> => {
  const store = ctx.tasks.get(id)
  if (!store) throw new Error('Unknown task')
  const saved = await commitLatestTask(ctx, id, store, update, beforeCommit)
  ctx.publish({ ...ctx.scope, version: 1, taskId: saved.taskId, sequence: saved.sequence, revision: saved.revision })
  return saved
}

/** Mint a complete per-task/version checkpoint in main; it has no page IPC entry point. */
const createTask = async (ctx: TaskCheckpointContext, input: CreateTaskInput): Promise<TaskState> => {
  ctx.guard(input)
  const previous = input.taskId ? ctx.tasks.get(input.taskId)?.read() : undefined
  if (previous) {
    if (previous.projectId !== input.projectId) throw new Error('Task project mismatch')
    return previous
  }
  if (ctx.projectRevision() !== input.expectedRevision) throw new Error('Task admission conflict or limit')
  ctx.project(input.projectId)
  const initial: TaskState = {
    revision: 0,
    owner_device_id: ctx.identity.deviceId,
    ...(input.control ? { control: input.control } : {}),
    projectId: input.projectId,
    taskId: input.taskId ?? randomUUID(),
    version: 1,
    attempt: 1,
    generation: ctx.scope.generation,
    phase: 'ready',
    children: [],
    usage: { requests: 0, outputTokens: 0 },
    tools: [],
    messages: [],
    sequence: 0,
  }
  const task = ctx.openTask(initial)
  ctx.handles.push(task)
  ctx.tasks.set(initial.taskId, task)
  ctx.versions.set(initial.taskId, initial.version)
  ctx.history.set(`${initial.taskId}/1`, task)
  return task.commit(
    0,
    (): void => ctx.guard(input),
    (state: TaskState): TaskState => ({ ...state, revision: 1 }),
  )
}

/** Close task checkpoints and actor stores for deleted conversations after active guards passed. */
const removeTasks = async (ctx: TaskCheckpointContext, ids: readonly string[]): Promise<void> => {
  ctx.guard(ctx.scope)
  const taskIds = new Set(ids)
  const stores = new Set<DurableStore<TaskState>>()
  const actorIds = new Set<string>()
  const historyKeys: string[] = []
  for (const key of ctx.history.keys()) {
    const taskId = key.slice(0, key.lastIndexOf('/'))
    if (!taskIds.has(taskId)) continue
    const store = ctx.history.get(key)!
    for (const child of store.read().children) actorIds.add(child.id)
    stores.add(store)
    historyKeys.push(key)
  }
  for (const id of taskIds) {
    const store = ctx.tasks.get(id)
    if (!store) continue
    for (const child of store.read().children) actorIds.add(child.id)
    stores.add(store)
  }
  for (const store of stores) await store.close()
  await closeSessionTaskActors(ctx.journal, [...actorIds])
  for (const key of historyKeys) ctx.history.delete(key)
  for (const id of taskIds) {
    ctx.tasks.delete(id)
    ctx.versions.delete(id)
  }
  for (const store of stores) {
    const index = ctx.handles.indexOf(store)
    if (index >= 0) ctx.handles.splice(index, 1)
  }
}

/** Return a detached private checkpoint only to trusted main/Runtime code. */
const readTask = (ctx: TaskCheckpointContext, id: string): TaskState => {
  ctx.guard(ctx.scope)
  const task = ctx.tasks.get(id)
  if (!task) throw new Error('Unknown task')
  return task.read()
}

/** Build the guarded task API bound to one opened checkpoint collection. */
export const createTaskCheckpointApi = (ctx: TaskCheckpointContext): TaskApi => ({
  taskBoundary: (id, version, revision) => taskBoundary(ctx, id, version, revision),
  openTask: async (id): Promise<TaskState> => readTask(ctx, id),
  readTaskVersion: (id, version): TaskState => readTaskVersion(ctx, id, version),
  createTurnTask: (candidate) => createTurnTask(ctx, candidate),
  removeTasks: (ids) => removeTasks(ctx, ids),
  taskSummaries: (): ReturnType<TaskApi['taskSummaries']> => guardedTaskSummaries(ctx),
  findTask: (id) => findTask(ctx, id),
  listTasks: () => listTasks(ctx),
  updateTask: (id, update, beforeCommit) => updateTask(ctx, id, update, beforeCommit),
  createTask: (input) => createTask(ctx, input),
  readTask: (id) => readTask(ctx, id),
})
