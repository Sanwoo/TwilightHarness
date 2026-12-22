import { type LocalCommitInput, type LocalNotice, type LocalScopeInput } from '@workspace/shared/shell'
import { type WorkbenchSnapshot } from '@workspace/shared/resources'
import { type TaskControlState, type TaskState } from '@workspace/shared/tasks'
import { type LocalIdentity } from '../profile/directory.ts'
import type { DurableStore } from '../storage/durable-store.ts'
import { type ProjectState } from '../storage/profile-storage-schema.ts'
import type { SessionJournal } from './session-journal.ts'
import { createTaskCheckpointApi } from './task-checkpoint-api.ts'
import { createTaskCheckpointLifecycle } from './task-checkpoint-lifecycle.ts'
import { createTaskCheckpointContext } from './task-checkpoint-store.ts'

/** Task operations shared by trusted main and runtime services. */
export interface TaskApi {
  createTurnTask: (candidate: TaskState) => Promise<TaskState>
  openTask: (id: string) => Promise<TaskState>
  removeTasks: (ids: readonly string[]) => Promise<void>
  readTaskVersion: (id: string, version: number) => TaskState
  taskBoundary: (id: string, version: number, revision: number) => number
  listTasks: () => TaskState[]
  taskSummaries: () => WorkbenchSnapshot['localTasks']
  findTask: (id: string) => TaskState | undefined
  updateTask: (id: string, update: (state: TaskState) => TaskState, beforeCommit?: () => void) => Promise<TaskState>
  createTask: (input: LocalCommitInput & { projectId: string; control?: TaskControlState; taskId?: string }) => Promise<TaskState>
  readTask: (id: string) => TaskState
}

/** Inputs required to open a journal-backed task checkpoint collection. */
export interface Options {
  directory: string
  journal: SessionJournal
  scope: LocalScopeInput
  identity: LocalIdentity
  project: (id: string) => ProjectState
  projectRevision: () => number
  guard: (input: LocalScopeInput, allowSuspended?: boolean) => void
  publish: (notice: LocalNotice) => void
}

/** Opened task API plus checkpoint lifecycle controls. */
export interface TaskCheckpoints {
  api: TaskApi
  find: (id: string, version?: number) => TaskState | undefined
  seal: () => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
  close: () => Promise<void>
}

/** Own journal-backed task projections and atomic root/child commits. */
export const openTaskCheckpoints = async (options: Options): Promise<TaskCheckpoints> => {
  const handles: DurableStore<TaskState>[] = []
  try {
    const context = createTaskCheckpointContext(options, handles)
    const api = createTaskCheckpointApi(context)
    const lifecycle = createTaskCheckpointLifecycle(context)
    return { api, ...lifecycle }
  } catch (error: unknown) {
    for (const handle of handles) await handle.close().catch((): void => {})
    throw error
  }
}
