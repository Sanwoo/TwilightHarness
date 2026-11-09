import { createSerialQueue } from '../storage/serial-queue.ts'
import { randomUUID } from 'node:crypto'
import {
  normalizeScheduleCreate,
  type ScheduleCreateRequest,
  canonicalJson,
  canonicalizeTimeZone,
  createAfterScheduleRecord,
  createAtScheduleRecord,
  createEveryScheduleRecord,
  createDailyScheduleRecord,
  createWeeklyScheduleRecord,
  createCronScheduleRecord,
  parseAtInput,
  parseDailyInput,
  parseWeeklyInput,
  parseCronInput,
  ScheduleInputError,
  type ScheduleCreate,
  type ScheduleRecord,
  type ScheduleState,
  type ScheduleUpdate,
  type ScheduleDirectory,
  type ScheduleTask,
} from '@workspace/shared'
import type { DurableStore } from '../storage/durable-store.ts'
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
  requestDrive: () => void
  suspend: () => void
  dispose: () => Promise<void>
}
interface Options {
  guard: () => void
  assertTarget: (binding: ScheduleBinding) => void
  resolve: (task: ScheduleTask) => Promise<ScheduleTarget>
  clock?: ScheduleClock
  report?: (error: unknown) => void
}

const createRecord = (id: string, request: ScheduleCreateRequest, now: number): ScheduleRecord => {
  const { timing, prompt, title } = request
  switch (timing.kind) {
    case 'after':
      return createAfterScheduleRecord(id, prompt, timing.after_seconds, now, title)
    case 'at':
      return createAtScheduleRecord(id, prompt, timing.at, now, title)
    case 'every':
      return createEveryScheduleRecord(id, prompt, timing.every_seconds, now, title)
    case 'daily':
      return createDailyScheduleRecord(id, prompt, timing.daily, now, title)
    case 'weekly':
      return createWeeklyScheduleRecord(id, prompt, timing.weekly, now, title)
    case 'cron':
      return createCronScheduleRecord(id, prompt, timing.cron, now, title)
  }
}

/** Management and dispatch share one queue; reads and no-op updates never drive the timer. */
export const createScheduleService = (store: DurableStore<ScheduleState>, options: Options): Schedules => {
  const clock = options.clock ?? scheduleClock
  const chain = createSerialQueue()
  let closed = false
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const work = chain.run((): Promise<T> => {
      if (closed) throw new Error('Schedule Host 已停止。')
      options.guard()
      return operation()
    })
    return work
  }
  const save = (update: (state: ScheduleState) => ScheduleState): Promise<ScheduleState> =>
    store.commit(store.read().revision, options.guard, (saved) => ({ ...update(saved), revision: saved.revision + 1 }))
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
  const addressed = (binding: ScheduleBinding, id: string): ScheduleTask | undefined =>
    store.read().tasks.find((task) => task.record.id === id && task.sessionId === binding.sessionId && task.projectId === binding.projectId)
  return {
    list: (binding = {}) => {
      if (closed) throw new Error('Schedule Host 已停止。')
      options.guard()
      const state = store.read()
      return {
        revision: state.revision,
        tasks: state.tasks
          .filter((task) => (!binding.sessionId || task.sessionId === binding.sessionId) && (!binding.projectId || task.projectId === binding.projectId))
          .sort((a, b) => a.record.scheduledAt.localeCompare(b.record.scheduledAt) || a.record.id.localeCompare(b.record.id)),
      }
    },
    create: (binding, request, signal) => {
      const record = createRecord(randomUUID(), normalizeScheduleCreate(request), clock.now())
      return serial(async () => {
        options.assertTarget(binding)
        signal?.throwIfAborted()
        await save((state) => ({
          ...state,
          tasks: [...state.tasks, { projectId: binding.projectId, sessionId: binding.sessionId, record, status: 'active', deliveries: [], earlierRecordsPruned: false }],
        }))
        runtime.requestDrive()
        return record
      })
    },
    update: (binding, request, signal) =>
      serial(async () => {
        options.assertTarget(binding)
        const task = addressed(binding, request.id)
        if (!task) throw new Error('日程不存在。')
        if (task.status === 'inactive') throw new Error('日程已结束，请新建日程。')
        if (canonicalJson(task.record) !== canonicalJson(request.expected)) throw new Error('日程已更新，请刷新后重试。')
        const current = task.record
        const title = request.title?.trim() ?? current.title
        const prompt = request.prompt?.trim() ?? current.prompt
        if (!title || title.length > 120 || !prompt) throw new ScheduleInputError('invalid_prompt', '请输入日程名称和投递内容。')
        const change = request.change
        let record: ScheduleRecord = { ...current, title, prompt }
        if (change) {
          const equivalent = ((): boolean => {
            switch (change.kind) {
              case 'at':
                return (current.kind === 'after' || current.kind === 'at') && parseAtInput(change.at) === Date.parse(current.scheduledAt)
              case 'every':
                return current.kind === 'every' && current.everySeconds === change.every_seconds
              case 'daily':
                return current.kind === 'daily' && canonicalJson(parseDailyInput(change.daily)) === canonicalJson({ time: current.time, timeZone: canonicalizeTimeZone(current.timeZone) })
              case 'weekly':
                return (
                  current.kind === 'weekly' &&
                  canonicalJson(parseWeeklyInput(change.weekly)) === canonicalJson({ time: current.time, timeZone: canonicalizeTimeZone(current.timeZone), weekdays: current.weekdays })
                )
              case 'cron':
                return current.kind === 'cron' && canonicalJson(parseCronInput(change.cron)) === canonicalJson({ expression: current.expression, timeZone: canonicalizeTimeZone(current.timeZone) })
            }
          })()
          if (!equivalent) {
            record = createRecord(current.id, { title, prompt, timing: change }, clock.now())
          }
        }
        signal?.throwIfAborted()
        if (canonicalJson(current) === canonicalJson(record)) return current
        await save((state) => ({ ...state, tasks: state.tasks.map((row) => (row.record.id === task.record.id ? { ...row, record } : row)) }))
        runtime.requestDrive()
        return record
      }),
    delete: (binding, id, signal) =>
      serial(async () => {
        signal?.throwIfAborted()
        if (!addressed(binding, id)) return false
        await save((state) => ({ ...state, tasks: state.tasks.filter((row) => row.record.id !== id) }))
        runtime.requestDrive()
        return true
      }),
    stopSession: (sessionId) =>
      serial(async () => {
        const ids = new Set(
          store
            .read()
            .tasks.filter((row) => row.sessionId === sessionId && row.status === 'active')
            .map((row) => row.record.id),
        )
        if (!ids.size) return 0
        await save((state) => ({ ...state, tasks: state.tasks.filter((row) => !ids.has(row.record.id)) }))
        runtime.requestDrive()
        return ids.size
      }),
    requestDrive: runtime.requestDrive,
    suspend: runtime.suspend,
    dispose: async (): Promise<void> => {
      await runtime.dispose()
      await chain.drain()
      closed = true
    },
  }
}
