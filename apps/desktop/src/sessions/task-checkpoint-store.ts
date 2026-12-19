/**
 * Module: sessions/task-checkpoint-store
 * Responsibility: open journal-backed task stores and build shared checkpoint metadata projections.
 * Boundary: owns store hydration and summary reads; commit and lifecycle rules live in sibling helpers.
 */
import { parseDto } from '@workspace/shared/common'
import { type LocalNotice, type LocalScopeInput } from '@workspace/shared/shell'
import { TaskStateSchema, type BlobRef, type TaskState } from '@workspace/shared/tasks'
import { join } from 'node:path'
import { Type, type Static } from 'typebox'
import { type LocalIdentity } from '../profile/directory.ts'
import { validateTaskState } from '../execution/control/task-validation.ts'
import type { DurableStore } from '../storage/durable-store.ts'
import { type ProjectState } from '../storage/profile-storage-schema.ts'
import type { SessionJournal } from './session-journal.ts'
import { openSessionTaskStore } from './session-task-store.ts'
import type { Options, TaskApi } from './task-checkpoints.ts'

const TaskHeadSchema = Type.Object(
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
)

/** Persisted task summary metadata stored on journal entries. */
export interface TaskMetadata {
  taskId: string
  projectId: string
  version: number
  revision: number
  sequence: number
  phase: TaskState['phase']
  owner: string
  attempt: number
  agentStatus: string
  failure: boolean
}

/** Shared state and main-owned callbacks for one task checkpoint collection. */
export interface TaskCheckpointContext {
  journal: SessionJournal
  scope: LocalScopeInput
  identity: LocalIdentity
  project: (id: string) => ProjectState
  projectRevision: () => number
  guard: (input: LocalScopeInput, allowSuspended?: boolean) => void
  publish: (notice: LocalNotice) => void
  artifacts: string
  handles: DurableStore<TaskState>[]
  tasks: Map<string, DurableStore<TaskState>>
  history: Map<string, DurableStore<TaskState>>
  versions: Map<string, number>
  validateTask: (value: unknown, verified?: Map<string, BlobRef>) => TaskState
  metadata: (task: TaskState) => TaskMetadata
  openTask: (initial: TaskState) => DurableStore<TaskState>
  summaries: () => ReturnType<TaskApi['taskSummaries']>
}

/** Derive the persisted journal head metadata for one task checkpoint. */
const taskMetadata = (task: TaskState): TaskMetadata => ({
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

/** Read task list metadata without copying messages, tools or child checkpoints. */
const taskSummaries = (journal: SessionJournal, versions: Map<string, number>): ReturnType<TaskApi['taskSummaries']> =>
  journal
    .entries('task:')
    .map((entry) => entry.metadata as TaskMetadata)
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

/** Open each persisted task version and record the latest version per task id. */
const loadTaskEntries = (ctx: TaskCheckpointContext, handles: DurableStore<TaskState>[]): void => {
  for (const entry of ctx.journal.entries('task:')) {
    const head = parseDto(TaskHeadSchema, entry.metadata) as Static<typeof TaskHeadSchema>
    const task = openSessionTaskStore(ctx.journal, { session: entry.session, key: entry.key, entry, validate: ctx.validateTask, metadata: ctx.metadata })
    handles.push(task)
    ctx.history.set(`${head.taskId}/${head.version}`, task)
    if ((ctx.versions.get(head.taskId) ?? 0) < head.version) {
      ctx.tasks.set(head.taskId, task)
      ctx.versions.set(head.taskId, head.version)
    }
  }
}

/** Own journal-backed task projections and prepare their shared store context. */
export const createTaskCheckpointContext = (options: Options, handles: DurableStore<TaskState>[]): TaskCheckpointContext => {
  const { journal, directory, scope, identity, project, projectRevision, guard, publish } = options
  const artifacts = join(directory, 'artifacts')
  const tasks = new Map<string, DurableStore<TaskState>>()
  const history = new Map<string, DurableStore<TaskState>>()
  const versions = new Map<string, number>()
  const validateTask = (value: unknown, verified?: Map<string, BlobRef>): TaskState => validateTaskState(value, artifacts, project, verified)
  const openTask = (initial: TaskState): DurableStore<TaskState> =>
    openSessionTaskStore(journal, { session: initial.conversation?.id ?? initial.taskId, key: `task:${initial.taskId}/${initial.version}`, initial, validate: validateTask, metadata: taskMetadata })
  const ctx: TaskCheckpointContext = {
    journal,
    scope,
    identity,
    project,
    projectRevision,
    guard,
    publish,
    artifacts,
    handles,
    tasks,
    history,
    versions,
    validateTask,
    metadata: taskMetadata,
    openTask,
    summaries: () => taskSummaries(journal, versions),
  }
  loadTaskEntries(ctx, handles)
  return ctx
}
