/**
 * Module: sessions/task-checkpoint-lifecycle
 * Responsibility: expose checkpoint lookup, sealing, draining and recovery over the shared context.
 * Boundary: delegates committed task rules; performs only store lifecycle orchestration.
 */
import { taskTerminal, type TaskState } from '@workspace/shared/tasks'
import type { TaskCheckpointContext } from './task-checkpoint-store.ts'
import type { TaskCheckpoints } from './task-checkpoints.ts'

/** Read the selected immutable version or active checkpoint without exposing a store handle. */
const findCheckpoint = (ctx: TaskCheckpointContext, id: string, version?: number): TaskState | undefined => (version === undefined ? ctx.tasks.get(id) : ctx.history.get(`${id}/${version}`))?.read()

/** Seal committed task state after the enclosing account has stopped admission and drained writes. */
const sealTaskCheckpoints = async (ctx: TaskCheckpointContext): Promise<void> => {
  for (const summary of ctx.summaries().filter((row) => row.owner === ctx.identity.deviceId && !taskTerminal(row.phase as TaskState['phase']))) {
    const task = ctx.tasks.get(summary.taskId)!
    const previous = task.read()
    if (taskTerminal(previous.phase)) continue
    await task.commit(
      previous.revision,
      (): void => ctx.guard(ctx.scope, true),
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
}

/** Build lifecycle handles bounded to the same opened checkpoint context. */
export const createTaskCheckpointLifecycle = (ctx: TaskCheckpointContext): Pick<TaskCheckpoints, 'find' | 'seal' | 'drain' | 'recover' | 'close'> => ({
  find: (id, version) => findCheckpoint(ctx, id, version),
  seal: () => sealTaskCheckpoints(ctx),
  drain: async (): Promise<void> => {
    for (const handle of ctx.handles) await handle.drain()
  },
  recover: async (): Promise<void> => {
    for (const handle of ctx.handles) await handle.recover()
  },
  close: async (): Promise<void> => {
    for (const handle of ctx.handles) await handle.close()
  },
})
