import {
  type ScheduleCreate,
  type ScheduleDirectory,
  type ScheduleRecord,
  type ScheduleState,
  type ScheduleTask,
  type ScheduleUpdate,
  createScheduleRecord,
  resolveScheduleTiming,
  ScheduleInputError,
} from '@workspace/shared/schedules'
import { canonicalJson, createSerialQueue } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import type { DurableStore } from '../../storage/durable-store.ts'
import { createScheduleRuntime, scheduleClock, type ScheduleClock, type ScheduleTarget } from './schedule-runtime.ts'

export interface ScheduleBinding {
  projectId: string
  sessionId: string
}
export interface Schedules {
  list: (binding?: Partial<ScheduleBinding>) => ScheduleDirectory
  create: (binding: ScheduleBinding, request: ScheduleCreate, signal?: AbortSignal) => Promise<ScheduleRecord>
  update: (binding: ScheduleBinding, request: ScheduleUpdate, signal?: AbortSignal) => Promise<ScheduleRecord>
  delete: (binding: ScheduleBinding, id: string, signal?: AbortSignal) => Promise<boolean>
  stopSession: (sessionId: string) => Promise<number>
  removeSession: (sessionId: string) => Promise<number>
  requestDrive: () => void
  suspend: () => void
  dispose: () => Promise<void>
}
interface Options {
  guard: () => void
  assertTarget: (binding: ScheduleBinding) => void
  resolve: (task: ScheduleTask) => Promise<ScheduleTarget>
  clock?: ScheduleClock | undefined
  report?: (error: unknown) => void
}
interface ScheduleServiceContext {
  store: DurableStore<ScheduleState>
  options: Options
  clock: ScheduleClock
  runtime: ReturnType<typeof createScheduleRuntime>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  save: (update: (state: ScheduleState) => ScheduleState) => Promise<ScheduleState>
  isClosed: () => boolean
  addressed: (binding: ScheduleBinding, id: string) => ScheduleTask | undefined
}

const listSchedules = (context: ScheduleServiceContext, binding: Partial<ScheduleBinding>): ScheduleDirectory => {
  if (context.isClosed()) throw new Error('Schedule Host 已停止。')
  context.options.guard()
  const state = context.store.read()
  return {
    revision: state.revision,
    tasks: state.tasks
      .filter((task) => (!binding.sessionId || task.sessionId === binding.sessionId) && (!binding.projectId || task.projectId === binding.projectId))
      .sort((a, b) => a.record.scheduledAt.localeCompare(b.record.scheduledAt) || a.record.id.localeCompare(b.record.id)),
  }
}

const createSchedule = (context: ScheduleServiceContext, binding: ScheduleBinding, request: ScheduleCreate, signal?: AbortSignal): Promise<ScheduleRecord> => {
  const record = createScheduleRecord(randomUUID(), request, context.clock.now())
  return context.serial(async () => {
    context.options.assertTarget(binding)
    signal?.throwIfAborted()
    await context.save((state) => ({
      ...state,
      tasks: [...state.tasks, { projectId: binding.projectId, sessionId: binding.sessionId, record, status: 'active', deliveries: [], earlierRecordsPruned: false }],
    }))
    context.runtime.requestDrive()
    return record
  })
}

const updateSchedule = (context: ScheduleServiceContext, binding: ScheduleBinding, request: ScheduleUpdate, signal?: AbortSignal): Promise<ScheduleRecord> =>
  context.serial(async () => {
    context.options.assertTarget(binding)
    const task = context.addressed(binding, request.id)
    if (!task) throw new Error('日程不存在。')
    if (task.status === 'inactive') throw new Error('日程已结束，请新建日程。')
    if (canonicalJson(task.record) !== canonicalJson(request.expected)) throw new Error('日程已更新，请刷新后重试。')
    const current = task.record
    const title = request.title?.trim() ?? current.title
    const prompt = request.prompt?.trim() ?? current.prompt
    if (!title || title.length > 120 || !prompt) throw new ScheduleInputError('invalid_prompt', '请输入日程名称和投递内容。')
    const { timing } = resolveScheduleTiming({ current, ...(request.change !== undefined ? { change: request.change } : {}) }, context.clock.now())
    const record: ScheduleRecord = { id: current.id, title, prompt, ...timing }
    signal?.throwIfAborted()
    if (canonicalJson(current) === canonicalJson(record)) return current
    await context.save((state) => ({ ...state, tasks: state.tasks.map((row) => (row.record.id === task.record.id ? { ...row, record } : row)) }))
    context.runtime.requestDrive()
    return record
  })

const deleteSchedule = (context: ScheduleServiceContext, binding: ScheduleBinding, id: string, signal?: AbortSignal): Promise<boolean> =>
  context.serial(async () => {
    signal?.throwIfAborted()
    if (!context.addressed(binding, id)) return false
    await context.save((state) => ({ ...state, tasks: state.tasks.filter((row) => row.record.id !== id) }))
    context.runtime.requestDrive()
    return true
  })

const stopSessionSchedules = (context: ScheduleServiceContext, sessionId: string): Promise<number> =>
  context.serial(async () => {
    const ids = new Set(
      context.store
        .read()
        .tasks.filter((row) => row.sessionId === sessionId && row.status === 'active')
        .map((row) => row.record.id),
    )
    if (!ids.size) return 0
    await context.save((state) => ({ ...state, tasks: state.tasks.filter((row) => !ids.has(row.record.id)) }))
    context.runtime.requestDrive()
    return ids.size
  })

/** Remove every schedule bound to a session that is being permanently deleted. */
const removeSessionSchedules = (context: ScheduleServiceContext, sessionId: string): Promise<number> =>
  context.serial(async () => {
    const ids = new Set(
      context.store
        .read()
        .tasks.filter((row) => row.sessionId === sessionId)
        .map((row) => row.record.id),
    )
    if (!ids.size) return 0
    await context.save((state) => ({ ...state, tasks: state.tasks.filter((row) => !ids.has(row.record.id)) }))
    context.runtime.requestDrive()
    return ids.size
  })

/** Management and dispatch share one queue; reads and no-op updates never drive the timer. */
export const createScheduleService = (store: DurableStore<ScheduleState>, options: Options): Schedules => {
  const clock = options.clock ?? scheduleClock
  const chain = createSerialQueue()
  let closed = false
  const serial = <T>(operation: () => Promise<T>): Promise<T> =>
    chain.run((): Promise<T> => {
      if (closed) throw new Error('Schedule Host 已停止。')
      options.guard()
      return operation()
    })
  const save = (update: (state: ScheduleState) => ScheduleState): Promise<ScheduleState> =>
    store.commit(store.revision(), options.guard, (saved) => ({ ...update(saved), revision: saved.revision + 1 }))
  const runtime = createScheduleRuntime({
    tasks: () => store.read().tasks,
    transact: serial,
    resolve: options.resolve,
    clock,
    report: options.report ?? ((error): void => console.warn('Schedule delivery not acknowledged:', error)),
    commit: async (task): Promise<void> => {
      await save((state) => ({ ...state, tasks: state.tasks.map((row) => (row.record.id === task.record.id ? task : row)) }))
    },
  })
  const context: ScheduleServiceContext = {
    store,
    options,
    clock,
    runtime,
    serial,
    save,
    isClosed: () => closed,
    addressed: (binding, id) => store.read().tasks.find((task) => task.record.id === id && task.sessionId === binding.sessionId && task.projectId === binding.projectId),
  }
  return {
    list: (binding = {}) => listSchedules(context, binding),
    create: (binding, request, signal) => createSchedule(context, binding, request, signal),
    update: (binding, request, signal) => updateSchedule(context, binding, request, signal),
    delete: (binding, id, signal) => deleteSchedule(context, binding, id, signal),
    stopSession: (sessionId) => stopSessionSchedules(context, sessionId),
    removeSession: (sessionId) => removeSessionSchedules(context, sessionId),
    requestDrive: runtime.requestDrive,
    suspend: runtime.suspend,
    dispose: async (): Promise<void> => {
      await runtime.dispose()
      await chain.drain()
      closed = true
    },
  }
}
