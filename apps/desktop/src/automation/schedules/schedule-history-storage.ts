import { type ScheduleHistoryState, validateScheduleHistoryState } from '@workspace/shared/schedules'
import { openDurableStore, type DurableStore } from '../../storage/durable-store.ts'

/** Validate saved run history; records stay bounded by the shared schema and service pruning. */
export const validateScheduleHistory = (value: unknown): ScheduleHistoryState => validateScheduleHistoryState(value)

export const openScheduleHistoryStorage = (directory: string, onWriteFailure: () => void): Promise<DurableStore<ScheduleHistoryState>> =>
  openDurableStore({
    directory,
    name: 'schedule-history',
    limit: 16 * 1024 * 1024,
    initial: { revision: 0, records: [] },
    validate: validateScheduleHistory,
    onWriteFailure,
  })
