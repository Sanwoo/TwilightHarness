import { type ScheduleState, validateScheduleState } from '@workspace/shared/schedules'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'

/** Validate saved targets without recomputing them with today's clock or zone database; legacy session ids normalize to targets. */
export const validateSchedules = (value: unknown): ScheduleState => validateScheduleState(value)

export const openScheduleStorage = (directory: string, onWriteFailure: () => void): Promise<DurableStore<ScheduleState>> =>
  openDurableStore({ directory, name: 'schedules', limit: 16 * 1024 * 1024, initial: { revision: 0, tasks: [] }, validate: validateSchedules, onWriteFailure })
