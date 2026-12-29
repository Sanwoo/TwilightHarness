import type { CreateWorktree, WorktreeView } from '@workspace/shared/sessions'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { inspectWorktree, leaveWorktree, prepareWorktree, removeWorktree, type WorktreePlan, type WorktreeRemoval } from './worktree-operations.ts'
import type { WorktreeResources } from './worktree-context.ts'

export interface Worktrees {
  prepare: (taskId: string, request: CreateWorktree | 'restore' | 'enter', signal: AbortSignal) => Promise<WorktreePlan>
  inspect: (taskId: string) => Promise<WorktreeView>
  leave: (taskId: string, signal?: AbortSignal) => Promise<WorktreeView>
  remove: (taskId: string, signal?: AbortSignal) => Promise<WorktreeRemoval>
}

/** Retained checkouts use workspace authority, supervised processes and the existing Session journal. */
export const createWorktrees = (resources: WorktreeResources, host: ProcessHost, gitCommand = 'git'): Worktrees => {
  const runtime = { resources, host, gitCommand }
  return {
    inspect: (taskId) => inspectWorktree(runtime, taskId),
    leave: (taskId, signal) => leaveWorktree(runtime, taskId, signal),
    prepare: (taskId, request, signal) => prepareWorktree(runtime, taskId, request, signal),
    remove: (taskId, signal) => removeWorktree(runtime, taskId, signal),
  }
}
