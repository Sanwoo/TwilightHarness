import {
  type ScheduleRecord,
  type ScheduleState,
  type ScheduleTask,
  canonicalizeCronExpression,
  canonicalizeTimeZone,
  parseDailyInput,
  parseWeeklyInput,
  ScheduleStateSchema,
} from '@workspace/shared/schedules'
import { parseDto } from '@workspace/shared/common'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'

const validateScheduleInstant = (text: string): void => {
  const epoch = Date.parse(text)
  if (!Number.isFinite(epoch) || new Date(epoch).toISOString() !== text) throw new Error('Invalid Schedule instant')
}

const validateScheduleContent = (record: ScheduleRecord): void => {
  if (record.title !== record.title.trim() || record.prompt !== record.prompt.trim() || !record.title.trim() || !record.prompt.trim()) throw new Error('Invalid Schedule content')
}

const validateScheduleInterval = (record: ScheduleRecord): void => {
  if (record.kind === 'after' && !Number.isSafeInteger(record.afterSeconds * 1000)) throw new Error('Invalid Schedule delay')
  if (record.kind === 'every' && !Number.isSafeInteger(record.everySeconds * 1000)) throw new Error('Invalid Schedule interval')
}

const validateScheduleRecurrence = (record: ScheduleRecord): void => {
  if (record.kind === 'daily' || record.kind === 'weekly') {
    const input = { time: record.time, time_zone: record.timeZone }
    if (record.kind === 'daily') parseDailyInput(input)
    else parseWeeklyInput({ ...input, weekdays: record.weekdays })
  } else if (record.kind === 'cron') {
    canonicalizeTimeZone(record.timeZone)
    if (canonicalizeCronExpression(record.expression) !== record.expression) throw new Error('Noncanonical Schedule cron')
  }
}

const validateScheduleRecord = (record: ScheduleRecord): void => {
  validateScheduleInstant(record.scheduledAt)
  validateScheduleContent(record)
  validateScheduleInterval(record)
  validateScheduleRecurrence(record)
}

const validateScheduleTask = (task: ScheduleTask): void => {
  validateScheduleRecord(task.record)
  if (new Set(task.deliveries.map((delivery) => delivery.messageId)).size !== task.deliveries.length) throw new Error('Duplicate Schedule delivery')
  for (const delivery of task.deliveries) {
    validateScheduleInstant(delivery.scheduledAt)
    validateScheduleInstant(delivery.deliveredAt)
  }
}

/** Validate saved targets without recomputing them with today's clock or zone database. */
export const validateSchedules = (value: unknown): ScheduleState => {
  const state = parseDto(ScheduleStateSchema, value)
  if (new Set(state.tasks.map((task) => task.record.id)).size !== state.tasks.length) throw new Error('Duplicate Schedule identity')
  for (const task of state.tasks) validateScheduleTask(task)
  return state
}

export const openScheduleStorage = (directory: string, onWriteFailure: () => void): Promise<DurableStore<ScheduleState>> =>
  openDurableStore({ directory, name: 'schedules', limit: 16 * 1024 * 1024, initial: { revision: 0, tasks: [] }, validate: validateSchedules, onWriteFailure })
