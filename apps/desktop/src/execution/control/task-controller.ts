/** Main task control entry: serial command admission, receipting, execution wakeup and projections. */
import { createSerialQueue } from '@workspace/shared/common'
import { createGoalDriver } from '../../automation/goals/goal-driver.ts'
import { goalHost } from '../../automation/goals/goal-host.ts'
import { createTaskControllerApi } from './task-controller-api.ts'
import { sendInboxInput, wakeTaskControl } from './task-controller-lifecycle.ts'
import { createTaskControlView } from './task-control-view.ts'
import type { TaskControllerContext, TaskControllerState } from './task-controller-runtime.ts'
import type { TaskController, TaskControllerOptions, TaskFlight } from './task-controller-types.ts'
export type { TaskController, TurnControl } from './task-controller-types.ts'

/**
 * main 内的任务控制入口：接收用户命令，保存回执，再唤醒由 ProfileController 注入的执行器。
 * applied 仅表示命令已受理，执行进度与最终结果仍从持久状态读取。
 * queue 串行化控制状态变更；flights 跟踪独立执行及取消，不能把整个模型/工具等待放入控制队列。
 */
export const createTaskController = (options: TaskControllerOptions): TaskController => {
  const resources = options.resources
  const flights = new Map<string, TaskFlight>()
  const state: TaskControllerState = { connected: true, closed: false, scheduled: false }
  const { observe } = createTaskControlView(resources, options.deviceId, (taskId) => {
    const flight = flights.get(taskId)
    return !!flight?.turn.signal.aborted && !flight.maintenance && !flight.turnIdle
  })
  const context: TaskControllerContext = {
    resources,
    options,
    deviceId: options.deviceId,
    goals: goalHost(resources.conversations),
    queue: createSerialQueue(),
    flights,
    state,
    observe,
    deleted: (projectId): boolean => !resources.projectSnapshot(projectId),
  }
  context.driver = createGoalDriver(
    resources,
    (id) => !flights.has(id) || flights.get(id)!.turnIdle,
    () => context.state.connected && !context.state.closed,
    (id, input) => sendInboxInput(context, id, input, false),
  )
  context.goals.notify = (): void => wakeTaskControl(context)
  return createTaskControllerApi(context)
}
