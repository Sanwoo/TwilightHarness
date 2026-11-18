import { parseDto } from '@workspace/shared/common'
import { type LocalCommitInput, type LocalNotice, type LocalScopeInput } from '@workspace/shared/shell'
import { type WorkbenchSnapshot } from '@workspace/shared/resources'
import { TaskStateSchema, taskTerminal, type BlobRef, type TaskControlState, type TaskState } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Type } from 'typebox'
import { type LocalIdentity } from '../app/profile.ts'
import { validateTaskState } from '../execution/control/task-validation.ts'
import type { DurableStore } from '../storage/durable-store.ts'
import { RevisionConflict } from '../storage/local-error.ts'
import { type ProjectState } from '../storage/profile-storage-schema.ts'
import type { SessionJournal } from './session-journal.ts'
import { openSessionTaskStore } from './session-task-store.ts'

export interface TaskApi {
  createTurnTask: (candidate: TaskState) => Promise<TaskState>
  openTask: (id: string) => Promise<TaskState>
  readTaskVersion: (id: string, version: number) => TaskState
  taskBoundary: (id: string, version: number, revision: number) => number
  listTasks: () => TaskState[]
  taskSummaries: () => WorkbenchSnapshot['localTasks']
  findTask: (id: string) => TaskState | undefined
  updateTask: (id: string, update: (state: TaskState) => TaskState, beforeCommit?: () => void) => Promise<TaskState>
  createTask: (input: LocalCommitInput & { projectId: string; control?: TaskControlState; taskId?: string }) => Promise<TaskState>
  readTask: (id: string) => TaskState
}

interface Options {
  directory: string
  journal: SessionJournal
  scope: LocalScopeInput
  identity: LocalIdentity
  project: (id: string) => ProjectState
  projectRevision: () => number
  guard: (input: LocalScopeInput, allowSuspended?: boolean) => void
  publish: (notice: LocalNotice) => void
}
interface TaskCheckpoints {
  api: TaskApi
  find: (id: string, version?: number) => TaskState | undefined
  seal: () => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

/** Own journal-backed task projections and atomic root/child commits. */
export const openTaskCheckpoints = async (options: Options): Promise<TaskCheckpoints> => {
  const { journal, directory, scope, identity, project, projectRevision, guard, publish } = options
  const artifacts = join(directory, 'artifacts')
  const handles: DurableStore<TaskState>[] = []
  try {
    const tasks = new Map<string, DurableStore<TaskState>>()
    const history = new Map<string, DurableStore<TaskState>>()
    const versions = new Map<string, number>()
    const validateTask = (value: unknown, verified?: Map<string, BlobRef>): TaskState => validateTaskState(value, artifacts, project, verified)
    const metadata = (task: TaskState) => ({
      taskId: task.taskId,
      projectId: task.projectId,
      version: task.version,
      revision: task.revision,
      sequence: task.sequence,
      phase: task.phase,
      owner: task.owner_device_id!,
      attempt: task.attempt,
      agentStatus: task.agent?.status ?? '',
      failure: task.phase === 'requires_review' && (task.runs?.at(-1)?.status === 'error' || !!task.reservations?.some((row): boolean => row.status === 'failed')),
    })
    const openTask = (initial: TaskState): DurableStore<TaskState> =>
      openSessionTaskStore(journal, { session: initial.conversation?.id ?? initial.taskId, key: `task:${initial.taskId}/${initial.version}`, initial, validate: validateTask, metadata })
    for (const entry of journal.entries('task:')) {
      const head = parseDto(
        Type.Object(
          {
            taskId: Type.String(),
            projectId: Type.String(),
            version: Type.Integer(),
            revision: Type.Integer(),
            sequence: Type.Integer(),
            phase: TaskStateSchema.properties.phase,
            owner: Type.String(),
            attempt: Type.Integer(),
            agentStatus: Type.String(),
            failure: Type.Boolean(),
          },
          { additionalProperties: false },
        ),
        entry.metadata,
      )
      const task = openSessionTaskStore(journal, { session: entry.session, key: entry.key, entry, validate: validateTask, metadata })
      handles.push(task)
      history.set(`${head.taskId}/${head.version}`, task)
      if ((versions.get(head.taskId) ?? 0) < head.version) {
        tasks.set(head.taskId, task)
        versions.set(head.taskId, head.version)
      }
    }
    const summaries = (): ReturnType<TaskApi['taskSummaries']> =>
      journal
        .entries('task:')
        .map((entry) => entry.metadata as ReturnType<typeof metadata>)
        .filter((task) => versions.get(task.taskId) === task.version)
        .map((task) => ({
          taskId: task.taskId,
          projectId: task.projectId,
          version: task.version,
          revision: task.revision,
          sequence: task.sequence,
          phase: task.phase,
          owner: task.owner,
          attempt: task.attempt,
          agentStatus: task.agentStatus,
          failure: task.failure,
        }))
    const api: TaskApi = {
      taskBoundary: (id, version, revision) => {
        guard(scope)
        const entry = journal.entry(`task:${id}/${version}`)
        const event = entry && journal.events(entry.session).find((event) => event.key === entry.key && event.revision === revision)
        if (!event) throw new Error('Task revision has no committed boundary')
        return event.seq
      },
      openTask: async (id): Promise<TaskState> => api.readTask(id),
      /** Read a pinned historical version for context; never substitute a different task version. */
      readTaskVersion: (id, version): TaskState => {
        guard(scope)
        const saved = history.get(`${id}/${version}`)?.read()
        if (!saved) throw new Error('Historical task unavailable')
        return saved
      },
      /** Materialize a claimed turn's preallocated task once; retries reuse the already committed file. */
      createTurnTask: async (candidate): Promise<TaskState> => {
        guard(scope)
        const old = tasks.get(candidate.taskId)?.read()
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
        if (!candidate.conversation || candidate.owner_device_id !== identity.deviceId || candidate.phase !== 'ready' || candidate.version !== 1 || candidate.attempt !== 1)
          throw new Error('Invalid turn task')
        const task = openTask(candidate)
        handles.push(task)
        const saved = await task.commit(
          0,
          (): void => guard(scope),
          (state): TaskState => ({ ...state, revision: 1 }),
        )
        tasks.set(saved.taskId, task)
        versions.set(saved.taskId, saved.version)
        history.set(`${saved.taskId}/1`, task)
        return saved
      },
      /** Read task list metadata without copying messages, tools or child checkpoints. */
      taskSummaries: (): ReturnType<TaskApi['taskSummaries']> => {
        guard(scope)
        return summaries()
      },
      /** Resolve one optional task within this installation. */
      findTask: (id): TaskState | undefined => {
        guard(scope)
        return tasks.get(id)?.read()
      },
      /** Enumerate only this account/installation's private task snapshots for reconciliation. */
      listTasks: (): TaskState[] => {
        guard(scope)
        return summaries()
          .filter((row) => row.owner === identity.deviceId)
          .map((row) => tasks.get(row.taskId)!.read())
      },
      /** Commit trusted main control effects, inbox dedupe and pending acknowledgements in one persist call. */
      updateTask: async (id: string, update: (state: TaskState) => TaskState, beforeCommit?: () => void): Promise<TaskState> => {
        const store = tasks.get(id)
        if (!store) throw new Error('Unknown task')
        /** Re-read and recompute on a concurrent child commit; never retry a disk failure. */
        const commitLatest = async (): Promise<TaskState> => {
          for (let retry = 0; ; retry++) {
            try {
              return await store.commit(
                store.revision(),
                (): void => {
                  guard(scope)
                  if (tasks.get(id) !== store) throw new Error('Task version changed')
                  beforeCommit?.()
                },
                (previous: TaskState): TaskState => {
                  if (!previous.control || previous.owner_device_id !== identity.deviceId) throw new Error('Original authenticated device required')
                  const next = update(previous)
                  if (next.owner_device_id !== previous.owner_device_id || next.taskId !== previous.taskId || next.projectId !== previous.projectId || next.version !== previous.version)
                    throw new Error('Task identity is immutable')
                  return { ...next, revision: previous.revision + 1, sequence: previous.sequence + 1, generation: scope.generation }
                },
              )
            } catch (error: unknown) {
              if (retry >= 63 || !(error instanceof RevisionConflict)) throw error
            }
          }
        }
        const saved = await commitLatest()
        publish({ ...scope, version: 1, taskId: saved.taskId, sequence: saved.sequence, revision: saved.revision })
        return saved
      },
      /** Mint a complete per-task/version checkpoint in main; it has no page IPC entry point. */
      createTask: async (input: LocalCommitInput & { projectId: string; control?: TaskControlState; taskId?: string }): Promise<TaskState> => {
        guard(input)
        const previous = input.taskId ? tasks.get(input.taskId)?.read() : undefined
        if (previous) {
          if (previous.projectId !== input.projectId) throw new Error('Task project mismatch')
          return previous
        }
        if (projectRevision() !== input.expectedRevision) throw new Error('Task admission conflict or limit')
        project(input.projectId)
        const initial: TaskState = {
          revision: 0,
          owner_device_id: identity.deviceId,
          ...(input.control ? { control: input.control } : {}),
          projectId: input.projectId,
          taskId: input.taskId ?? randomUUID(),
          version: 1,
          attempt: 1,
          generation: scope.generation,
          phase: 'ready',
          children: [],
          usage: { requests: 0, outputTokens: 0 },
          tools: [],
          messages: [],
          sequence: 0,
        }
        const task = openTask(initial)
        handles.push(task)
        tasks.set(initial.taskId, task)
        versions.set(initial.taskId, initial.version)
        history.set(`${initial.taskId}/1`, task)
        return task.commit(
          0,
          (): void => guard(input),
          (state: TaskState): TaskState => ({ ...state, revision: 1 }),
        )
      },
      /** Return a detached private checkpoint only to trusted main/Runtime code. */
      readTask: (id: string): TaskState => {
        guard(scope)
        const task = tasks.get(id)
        if (!task) throw new Error('Unknown task')
        return task.read()
      },
    }
    return {
      api,
      /** Read the selected immutable version or active checkpoint without exposing a store handle. */
      find: (id, version): TaskState | undefined => (version === undefined ? tasks.get(id) : history.get(`${id}/${version}`))?.read(),
      /** Seal committed task state after the enclosing account has stopped admission and drained writes. */
      seal: async (): Promise<void> => {
        for (const summary of summaries().filter((row) => row.owner === identity.deviceId && !taskTerminal(row.phase as TaskState['phase']))) {
          const task = tasks.get(summary.taskId)!
          const previous = task.read()
          if (taskTerminal(previous.phase)) continue
          await task.commit(
            previous.revision,
            (): void => guard(scope, true),
            (state: TaskState): TaskState => ({
              ...state,
              revision: state.revision + 1,
              phase: taskTerminal(state.phase)
                ? state.phase
                : state.control?.in_flight
                  ? 'requires_review'
                  : state.agent?.browser?.status === 'waiting_human' || state.children.some((child) => child.phase === 'waiting' && child.work?.browser?.status === 'waiting_human')
                    ? 'waiting'
                    : 'paused',
            }),
          )
        }
      },
      /** Drain every opened version, including stores created since hydration. */
      drain: async (): Promise<void> => {
        for (const handle of handles) await handle.drain()
      },
      /** Reconcile persisted bytes before the enclosing account reopens admission. */
      recover: async (): Promise<void> => {
        for (const handle of handles) await handle.recover()
      },
      /** Release task store ownership after lifecycle draining. */
      close: async (): Promise<void> => {
        for (const handle of handles) await handle.close()
      },
    }
  } catch (error: unknown) {
    for (const handle of handles) await handle.close().catch((): void => {})
    throw error
  }
}
