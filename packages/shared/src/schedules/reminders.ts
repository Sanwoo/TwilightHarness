import type { RecurringScheduleRecord, OneShotScheduleRecord } from './schedule.js'

export const SCHEDULED_MESSAGE_FRAMING = 'This is a scheduled message from the user'

export const renderReminderFraming = (record: OneShotScheduleRecord): string => {
  return [
    '[SCHEDULE REMINDER]',
    SCHEDULED_MESSAGE_FRAMING,
    `schedule_id_json: ${JSON.stringify(record.id)}`,
    `occurrence_at: ${record.scheduledAt}`,
    `reminder_prompt_json: ${JSON.stringify(record.prompt)}`,
  ].join('\n')
}

export const renderRecurringReminderBatchFraming = (
  reminders: readonly {
    readonly record: RecurringScheduleRecord
    readonly occurrenceAt: string
  }[],
): string => {
  const payload = reminders.map(({ record, occurrenceAt }) => ({
    schedule_id: record.id,
    occurrence_at: occurrenceAt,
    reminder_prompt: record.prompt,
  }))
  return ['[SCHEDULE REMINDER BATCH]', SCHEDULED_MESSAGE_FRAMING, `reminders_json: ${JSON.stringify(payload)}`].join('\n')
}
