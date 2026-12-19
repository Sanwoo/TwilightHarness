/** Runtime state creation and root-scope helpers for the Pi actor scheduler. */
import type { BlobRef } from '@workspace/shared/common'
import { type ChildState, type TaskState, defaultExecutionSettings, taskTerminal } from '@workspace/shared/tasks'
import { actorActivations } from './actor-activations.ts'
import type { PiActor } from './pi-actor.ts'
import type { PiSchedulerOptions, SchedulerLatches, SchedulerRunning, SchedulerRuntime } from './pi-scheduler-contract.ts'

/** Create scheduler state and activation subscription for one Host resource scope. */
export const createSchedulerRuntime = (options: PiSchedulerOptions): SchedulerRuntime => {
  const { resources, task, signal, admit, runPi } = options
  const activations = actorActivations(resources.scope)
  const running = new Map<string, SchedulerRunning>()
  const latches: SchedulerLatches = { changed: Promise.withResolvers<void>(), turnIdleReported: false, mainBroker: undefined }
  return {
    options,
    resources,
    task,
    signal,
    admit,
    runPi,
    activations,
    running,
    latches,
    notify: (): void => {
      latches.changed.resolve()
    },
  }
}

/** Read the current effective execution settings for this scheduler runtime. */
export const schedulerSettings = (runtime: SchedulerRuntime): ReturnType<typeof defaultExecutionSettings> => runtime.resources.executionSettings?.().settings ?? defaultExecutionSettings()

/** Write scheduler-owned private artifact text in the task project scope. */
export const schedulerBlob = (runtime: SchedulerRuntime, text: string): BlobRef => runtime.resources.writeArtifact({ ...runtime.resources.scope, projectId: runtime.task.projectId }, Buffer.from(text))

/** Project the exact actor binding for a main root or child record. */
export const schedulerBinding = (child?: ChildState): PiActor => (child?.work ? { kind: 'child', id: child.id, attempt: child.attempt, role: child.work.role } : { kind: 'main' })

/** Read the generation-checked root task at the scheduler control boundary. */
export const schedulerCurrent = (runtime: SchedulerRuntime): TaskState => {
  const root = runtime.resources.readTask(runtime.task.taskId)
  if (root.version !== runtime.task.version || root.attempt !== runtime.task.attempt || root.generation !== runtime.task.generation || root.owner_device_id !== runtime.task.owner_device_id)
    throw new Error('Scheduler control boundary changed')
  return root
}

/** Report whether a child phase is terminal for scheduler admission and join checks. */
export const schedulerTerminal = (child: Pick<ChildState, 'phase'>): boolean => taskTerminal(child.phase)
