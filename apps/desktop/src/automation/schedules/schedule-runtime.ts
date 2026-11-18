import { randomUUID } from 'node:crypto'
import type { ScheduleTask, ScheduleDelivery, InboxReceipt } from '@workspace/shared'
import { isRecurringScheduleRecord, resolveRecurringOccurrence, renderReminderFraming, renderRecurringReminderBatchFraming } from '@workspace/shared/schedules'

export interface ScheduleClock {
  now: () => number
  setTimer: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>
  clearTimer: (timer: ReturnType<typeof setTimeout>) => void
}
export const scheduleClock: ScheduleClock = {
  now: Date.now,
  setTimer: (callback, delay) => {
    const timer = setTimeout(callback, delay)
    timer.unref()
    return timer
  },
  clearTimer: clearTimeout,
}
export interface ScheduleTarget {
  followup: (messageId: string, text: string) => Promise<InboxReceipt>
  flush: () => Promise<void>
}
interface RuntimeOptions {
  tasks: () => ScheduleTask[]
  transact: (operation: () => Promise<void>) => Promise<void>
  commit: (task: ScheduleTask) => Promise<void>
  resolve: (task: ScheduleTask) => Promise<ScheduleTarget>
  report: (error: unknown) => void
  clock?: ScheduleClock
}
export interface ScheduleRuntime {
  requestDrive: () => void
  suspend: () => void
  dispose: () => Promise<void>
}

/** One Host timer; a failed obligation stays durable but receives no independent retry timer. */
export const createScheduleRuntime = (options: RuntimeOptions): ScheduleRuntime => {
  const clock = options.clock ?? scheduleClock
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined
  let requested = false
  let suspended = true
  let stopping = false
  const clear = (): void => {
    if (timer !== undefined) clock.clearTimer(timer)
    timer = undefined
  }
  const commit = async (task: ScheduleTask, scheduledAt: string, messageId: string, deliveredAt: string, next?: string): Promise<void> => {
    const receipt: ScheduleDelivery = { scheduledAt, messageId, deliveredAt, prompt: task.record.prompt }
    const appended = [...task.deliveries, receipt]
    const deliveries = appended.filter((row) => Date.parse(row.deliveredAt) >= Date.parse(deliveredAt) - 30 * 86400000).slice(-200)
    await options.commit({
      ...task,
      status: next ? 'active' : 'inactive',
      record: { ...task.record, scheduledAt: next ?? scheduledAt },
      deliveries,
      earlierRecordsPruned: task.earlierRecordsPruned || deliveries.length < appended.length,
    })
  }
  const drive = async (): Promise<void> => {
    clear()
    const failed = new Set<string>()
    const handled = new Set<string>()
    const scanNow = clock.now()
    const due = options.tasks().filter((task) => task.status === 'active' && Date.parse(task.record.scheduledAt) <= scanNow)
    for (const task of due) {
      if (stopping || suspended) return
      if (handled.has(task.record.id)) continue
      const group = [task]
      if (isRecurringScheduleRecord(task.record)) {
        for (const row of due) {
          if (row.record.id === task.record.id || handled.has(row.record.id) || row.sessionId !== task.sessionId || !isRecurringScheduleRecord(row.record)) continue
          const text = renderRecurringReminderBatchFraming(
            [...group, row].flatMap((entry) => (isRecurringScheduleRecord(entry.record) ? [{ record: entry.record, occurrenceAt: entry.record.scheduledAt }] : [])),
          )
          // Keep each message within the schedule Inbox's total text budget, including JSON escaping.
          if (text.length > 100000) break
          group.push(row)
        }
      }
      group.forEach((row) => handled.add(row.record.id))
      let admitted = group
      const committed = new Set<string>()
      try {
        const target = await options.resolve(task)
        if (stopping || suspended) return
        const now = clock.now()
        admitted = group.filter((row) => Date.parse(row.record.scheduledAt) <= now)
        if (!admitted.length) continue
        const occurrences = admitted.flatMap((row) => (isRecurringScheduleRecord(row.record) ? [{ task: row, record: row.record, occurrence: resolveRecurringOccurrence(row.record, now) }] : []))
        const text = isRecurringScheduleRecord(task.record)
          ? renderRecurringReminderBatchFraming(occurrences.map(({ record, occurrence }) => ({ record, occurrenceAt: occurrence.occurrenceAt })))
          : renderReminderFraming(task.record)
        const message = await target.followup(randomUUID(), text)
        await target.flush()
        const deliveredAt = new Date(clock.now()).toISOString()
        // Session admission/flush and this domain write are separate durable operations. A crash here may duplicate delivery.
        if (!isRecurringScheduleRecord(task.record)) {
          await commit(task, task.record.scheduledAt, message.messageId, deliveredAt)
          committed.add(task.record.id)
        }
        for (const row of occurrences) {
          await commit(row.task, row.occurrence.occurrenceAt, message.messageId, deliveredAt, row.occurrence.nextScheduledAt)
          committed.add(row.task.record.id)
        }
      } catch (error: unknown) {
        admitted.filter((row) => !committed.has(row.record.id) && Date.parse(row.record.scheduledAt) <= clock.now()).forEach((row) => failed.add(row.record.id))
        options.report(error)
      }
    }
    if (stopping || suspended) return
    const next = options
      .tasks()
      .filter((task) => task.status === 'active' && !failed.has(task.record.id))
      .reduce<number | undefined>((at, task) => (at === undefined ? Date.parse(task.record.scheduledAt) : Math.min(at, Date.parse(task.record.scheduledAt))), undefined)
    if (next !== undefined)
      timer = clock.setTimer(
        (): void => {
          timer = undefined
          requestDrive()
        },
        Math.max(0, Math.min(next - clock.now(), 2147483647)),
      )
  }
  const requestDrive = (): void => {
    if (stopping) return
    suspended = false
    requested = true
    clear()
    if (running) return
    running = (async (): Promise<void> => {
      while (requested && !stopping && !suspended) {
        requested = false
        await options.transact(drive)
      }
    })()
    void running.catch(options.report).finally((): void => {
      running = undefined
      if (requested && !stopping && !suspended) requestDrive()
    })
  }
  return {
    requestDrive,
    suspend: (): void => {
      suspended = true
      requested = false
      clear()
    },
    dispose: async (): Promise<void> => {
      stopping = true
      requested = false
      clear()
      await running?.catch((): void => {})
    },
  }
}
