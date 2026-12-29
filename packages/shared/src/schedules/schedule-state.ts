import { parseDto } from '../common/validation.js'
import { canonicalizeCronExpression } from './cron-expression.js'
import { canonicalizeRruleExpression } from './rrule-expression.js'
import { validateScheduleEventTrigger, type ScheduleEventTrigger } from './schedule-events.js'
import { assertSchedulePolicyForTarget, validateSchedulePolicy } from './schedule-policy.js'
import { parseDailyInput, parseWeeklyInput } from './schedule-records.js'
import { SCHEDULE_RUN_LIMIT, type ScheduleRun, type ScheduleRunSource } from './schedule-run.js'
import { canonicalScheduleInstant } from './schedule-instant-schema.js'
import { ScheduleInputError, canonicalizeTimeZone } from './schedule-validation.js'
import { assertScheduleTarget } from './schedule-target.js'
import { ScheduleDiskStateSchema, type ScheduleDiskState, type ScheduleDiskTask, type ScheduleRecord, type ScheduleState, type ScheduleTask } from './schedule.js'

const validateScheduleInstant = (text: string, label: string): void => {
  if (!canonicalScheduleInstant(text)) throw new Error(`Invalid ${label} instant`)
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
  } else if (record.kind === 'rrule') {
    if (canonicalizeRruleExpression(record.expression) !== record.expression) throw new Error('Noncanonical Schedule rrule')
    if (canonicalizeTimeZone(record.timeZone) !== record.timeZone) throw new Error('Noncanonical Schedule rrule time zone')
    validateScheduleInstant(record.dtstart, 'Schedule rrule dtstart')
    if (Date.parse(record.scheduledAt) < Date.parse(record.dtstart)) throw new Error('Schedule rrule scheduledAt must not precede dtstart')
  }
}

const validateScheduleRecord = (record: ScheduleRecord): void => {
  validateScheduleInstant(record.scheduledAt, 'Schedule')
  validateScheduleContent(record)
  validateScheduleInterval(record)
  validateScheduleRecurrence(record)
}

const normalizePendingLaunch = <Pending extends { source?: ScheduleRunSource }>(pending: Pending, source: ScheduleRunSource): Pending =>
  pending.source !== undefined ? pending : { ...pending, source }

const normalizeDiskTask = (task: ScheduleDiskTask): ScheduleTask =>
  'target' in task
    ? {
        ...task,
        completedRuns: task.completedRuns ?? 0,
        ...(task.pendingLaunch !== undefined ? { pendingLaunch: normalizePendingLaunch(task.pendingLaunch, 'timer') } : {}),
      }
    : {
        projectId: task.projectId,
        target: { kind: 'session', sessionId: task.sessionId },
        record: task.record,
        status: task.status,
        deliveries: task.deliveries,
        earlierRecordsPruned: task.earlierRecordsPruned,
        completedRuns: 0,
        runs: [],
      }

const normalizeEventTrigger = (trigger: ScheduleEventTrigger): ScheduleEventTrigger => {
  const normalized = { ...trigger, completedRuns: trigger.completedRuns ?? 0 }
  return trigger.pendingLaunch !== undefined && trigger.pendingLaunch.source === undefined ? { ...normalized, pendingLaunch: normalizePendingLaunch(trigger.pendingLaunch, 'mcp-event') } : normalized
}

const RUN_SOURCES: readonly ScheduleRunSource[] = ['timer', 'manual', 'mcp-event', 'api']
const RECORD_KINDS: readonly ScheduleRecord['kind'][] = ['after', 'at', 'every', 'daily', 'weekly', 'cron', 'rrule']
const LOCAL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/

const validateRun = (run: ScheduleRun): void => {
  validateScheduleInstant(run.occurrenceAt, 'Schedule run occurrence')
  validateScheduleInstant(run.startedAt, 'Schedule run start')
  if (!RUN_SOURCES.includes(run.source)) throw new Error('Invalid Schedule run source')
  if (!['launched', 'failed', 'skipped'].includes(run.status)) throw new Error('Invalid Schedule run status')
}

export { assertScheduleTarget } from './schedule-target.js'

/** Persisted target/record invariants shared by schedule tasks and event triggers. */
export const assertScheduleTargetRecord = (record: ScheduleRecord, target: ScheduleTask['target']): void => {
  if (!RECORD_KINDS.includes(record.kind)) throw new ScheduleInputError('invalid_rule', 'Unsupported schedule rule kind.')
  assertScheduleTarget(target)
  if (target.kind === 'command' && (record.prompt !== record.prompt.trim() || !record.prompt.trim())) {
    throw new ScheduleInputError('invalid_prompt', '命令内容不能为空且首尾不能包含空白。')
  }
  if (target.kind === 'script' && (record.prompt !== record.prompt.trim() || !record.prompt.trim())) {
    throw new ScheduleInputError('invalid_prompt', '脚本内容不能为空且首尾不能包含空白。')
  }
}

const validateScheduleTask = (task: ScheduleTask): void => {
  validateScheduleRecord(task.record)
  if (task.target.kind === 'new-session' && task.deliveries.length) throw new Error('New-session Schedule cannot carry Inbox deliveries')
  if (task.target.kind === 'command' && task.deliveries.length) throw new Error('Command Schedule cannot carry Inbox deliveries')
  if (task.target.kind === 'script' && task.deliveries.length) throw new Error('Script Schedule cannot carry Inbox deliveries')
  if (task.groupId !== undefined && !LOCAL_ID_PATTERN.test(task.groupId)) throw new Error('Invalid Schedule group id')
  if (task.policy !== undefined) {
    validateSchedulePolicy(task.policy)
    assertSchedulePolicyForTarget(task.policy, task.target)
  }
  if (task.completedRuns !== undefined && (!Number.isSafeInteger(task.completedRuns) || task.completedRuns < 0)) throw new Error('Invalid Schedule completedRuns')
  if (task.retryState !== undefined) {
    validateScheduleInstant(task.retryState.occurrenceAt, 'Schedule retry occurrence')
    validateScheduleInstant(task.retryState.dueAt, 'Schedule retry due')
    if (!Number.isInteger(task.retryState.attempts) || task.retryState.attempts < 1 || task.retryState.attempts > 5) {
      throw new Error('Invalid Schedule retry attempts')
    }
    if (Date.parse(task.retryState.dueAt) < Date.parse(task.retryState.occurrenceAt)) throw new Error('Invalid Schedule retry state ordering')
  }
  assertScheduleTargetRecord(task.record, task.target)
  if (new Set(task.deliveries.map((delivery) => delivery.messageId)).size !== task.deliveries.length) throw new Error('Duplicate Schedule delivery')
  for (const delivery of task.deliveries) {
    validateScheduleInstant(delivery.scheduledAt, 'Schedule delivery')
    validateScheduleInstant(delivery.deliveredAt, 'Schedule delivery')
  }
  if (task.runs.length > SCHEDULE_RUN_LIMIT) throw new Error('Schedule run history exceeds limit')
  if (new Set(task.runs.map((run) => run.runId)).size !== task.runs.length) throw new Error('Duplicate Schedule run identity')
  task.runs.forEach(validateRun)
  if (task.pendingLaunch) {
    validateScheduleInstant(task.pendingLaunch.occurrenceAt, 'Schedule pending launch')
    validateScheduleInstant(task.pendingLaunch.startedAt, 'Schedule pending launch')
    if (task.pendingLaunch.source !== undefined && !RUN_SOURCES.includes(task.pendingLaunch.source)) throw new Error('Invalid Schedule pending launch source')
    if (task.runs.some((run) => run.runId === task.pendingLaunch!.runId)) throw new Error('Duplicate Schedule pending launch identity')
  }
}

/** Parse legacy/new disk records and normalize them into the current target shape without writing storage. */
export const normalizeScheduleState = (value: unknown): ScheduleState => {
  const disk: ScheduleDiskState = parseDto(ScheduleDiskStateSchema, value)
  return {
    revision: disk.revision,
    tasks: disk.tasks.map(normalizeDiskTask),
    eventTriggers: (disk.eventTriggers ?? []).map(normalizeEventTrigger),
  }
}

/** Validate normalized schedule state invariants; idempotent for legacy input. */
export const validateScheduleState = (value: unknown): ScheduleState => {
  const state = normalizeScheduleState(value)
  if (new Set(state.tasks.map((task) => task.record.id)).size !== state.tasks.length) throw new Error('Duplicate Schedule identity')
  state.tasks.forEach(validateScheduleTask)
  const triggers = state.eventTriggers ?? []
  if (new Set(triggers.map((trigger) => trigger.id)).size !== triggers.length) throw new Error('Duplicate Schedule event trigger identity')
  triggers.forEach((trigger) => {
    validateScheduleEventTrigger(trigger)
  })
  return state
}

/** Append one bounded run summary newest-first. */
export const appendScheduleRun = <T extends { runs: ScheduleRun[] }>(item: T, run: ScheduleRun): T => ({
  ...item,
  runs: [run, ...item.runs].slice(0, SCHEDULE_RUN_LIMIT),
})
