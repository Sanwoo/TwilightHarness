/** Task controller shared context and serial queue admission used by lifecycle, receipt and API modules. */
import type { TaskView } from '@workspace/shared/tasks'
import { createSerialQueue } from '@workspace/shared/common'
import type { createGoalDriver } from '../../automation/goals/goal-driver.ts'
import type { goalHost } from '../../automation/goals/goal-host.ts'
import type { TaskControllerOptions, TaskControllerResources, TaskFlight } from './task-controller-types.ts'

/** Mutable connection, close and wake-scheduling flags owned by one controller. */
export interface TaskControllerState {
  connected: boolean
  closed: boolean
  closing?: Promise<void> | undefined
  scheduled: boolean
}

/** Explicit context shared across task controller lifecycle, receipt and public API helpers. */
export interface TaskControllerContext {
  resources: TaskControllerResources
  options: TaskControllerOptions
  deviceId: string
  goals: ReturnType<typeof goalHost>
  queue: ReturnType<typeof createSerialQueue>
  flights: Map<string, TaskFlight>
  state: TaskControllerState
  observe: (taskId?: string) => Promise<TaskView>
  deleted: (projectId: string) => boolean
  driver?: ReturnType<typeof createGoalDriver>
}

/** Serialize inbox effects and persist acknowledgement state without blocking an in-flight abort. */
export const serialTaskControl = <T>(context: TaskControllerContext, action: () => Promise<T>): Promise<T> =>
  context.queue.run(async (): Promise<T> => {
    if (context.state.closed) throw new Error('Local task control closed')
    return action()
  })
