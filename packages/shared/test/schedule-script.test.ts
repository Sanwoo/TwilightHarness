import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ValidationError, parseDto } from '@workspace/shared/common'
import {
  ScheduleGroupCreateInput,
  ScheduleInputError,
  ScheduleScriptTargetSchema,
  ScheduleTargetSchema,
  ScheduleTargetWishSchema,
  ScheduleToolTargetWishSchema,
  assertScheduleTarget,
  assertScheduleTargetRecord,
  scheduleToolSchemas,
  validateScheduleState,
  type ScheduleRecord,
  type ScheduleTask,
} from '@workspace/shared/schedules'

const isValidationError = (error: unknown): boolean => error instanceof ValidationError
const scope = { scopeId: 'scope', generation: 'gen' }
const scriptTarget = (overrides: Record<string, unknown> = {}) => ({
  kind: 'script' as const,
  timeoutSeconds: 60,
  permissionPreset: 'read-only' as const,
  networkAllowlist: [],
  ...overrides,
})
const scriptTask = (record: ScheduleRecord, target: ScheduleTask['target'] = scriptTarget(), overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
  projectId: 'project',
  target,
  record,
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  completedRuns: 0,
  runs: [],
  ...overrides,
})

test('script target schemas accept valid fields and reject cwd/worktree/executionPolicy/model', () => {
  assert.doesNotThrow(() => parseDto(ScheduleScriptTargetSchema, scriptTarget()))
  assert.doesNotThrow(() => parseDto(ScheduleScriptTargetSchema, scriptTarget({ timeoutSeconds: 1 })))
  assert.doesNotThrow(() => parseDto(ScheduleScriptTargetSchema, scriptTarget({ timeoutSeconds: 300, permissionPreset: 'workspace-write' })))
  for (const target of [
    scriptTarget({ timeoutSeconds: 0 }),
    scriptTarget({ timeoutSeconds: 301 }),
    scriptTarget({ timeoutSeconds: 1.5 }),
    scriptTarget({ permissionPreset: 'danger-full-access' }),
    scriptTarget({ permissionPreset: 'ask' }),
    scriptTarget({ cwd: 'scripts' }),
    scriptTarget({ worktree: { repository: '/repo', from: 'HEAD' } }),
    scriptTarget({ executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } }),
    scriptTarget({ model: { provider: 'p', model: 'm' } }),
    { kind: 'script', permissionPreset: 'read-only' },
    { kind: 'script', timeoutSeconds: 60 },
  ]) {
    assert.throws(() => parseDto(ScheduleScriptTargetSchema, target), isValidationError)
  }
  assert.doesNotThrow(() => parseDto(ScheduleTargetSchema, scriptTarget()))
  assert.doesNotThrow(() => parseDto(ScheduleTargetWishSchema, scriptTarget({ timeoutSeconds: 300 })))
})

test('group and agent tool wishes exclude script targets', () => {
  const scriptWish = scriptTarget()
  assert.throws(() => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a', 'b'], target: scriptWish, request: { title: 'T', prompt: 'P', after_seconds: 60 } }), isValidationError)
  assert.throws(() => parseDto(ScheduleToolTargetWishSchema, scriptWish), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_create, { title: 'T', prompt: 'P', after_seconds: 60, target: scriptWish }), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_update, { id: 'sched', target: scriptWish }), isValidationError)
})

test('script target states validate script content, forbid deliveries and cover all timing kinds', () => {
  const scheduledAt = '2026-01-01T09:00:00.000Z'
  const records: ScheduleRecord[] = [
    { id: 'after', title: 'After', prompt: 'console.log("after")', kind: 'after', afterSeconds: 60, scheduledAt },
    { id: 'at', title: 'At', prompt: 'console.log("at")', kind: 'at', scheduledAt },
    { id: 'every', title: 'Every', prompt: 'console.log("every")', kind: 'every', everySeconds: 60, scheduledAt },
    { id: 'daily', title: 'Daily', prompt: 'console.log("daily")', kind: 'daily', time: '09:00:00.000', timeZone: 'UTC', scheduledAt },
    { id: 'weekly', title: 'Weekly', prompt: 'console.log("weekly")', kind: 'weekly', time: '09:00:00.000', timeZone: 'UTC', weekdays: [1], scheduledAt },
    { id: 'cron', title: 'Cron', prompt: 'console.log("cron")', kind: 'cron', expression: '0 9 * * *', timeZone: 'UTC', scheduledAt },
    { id: 'rrule', title: 'RRULE', prompt: 'console.log("rrule")', kind: 'rrule', expression: 'FREQ=DAILY', timeZone: 'UTC', dtstart: scheduledAt, scheduledAt },
  ]
  for (const record of records) {
    assert.equal(validateScheduleState({ revision: 1, tasks: [scriptTask(record)], eventTriggers: [] }).tasks.length, 1)
  }
  const blank = scriptTask({ id: 'blank', title: 'Blank', prompt: '   ', kind: 'at', scheduledAt })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [blank], eventTriggers: [] }), /Invalid Schedule content/)
  const padded = scriptTask({ id: 'padded', title: 'Padded', prompt: ' console.log(1) ', kind: 'at', scheduledAt })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [padded], eventTriggers: [] }), /Invalid Schedule content/)
  assert.throws(
    () => assertScheduleTargetRecord(padded.record, padded.target),
    (error: unknown) => error instanceof ScheduleInputError && /脚本内容/.test(error.message),
  )
  const withDelivery = scriptTask({ id: 'delivery', title: 'Delivery', prompt: 'console.log(1)', kind: 'at', scheduledAt }, scriptTarget(), {
    deliveries: [{ scheduledAt, deliveredAt: '2026-01-01T09:00:01.000Z', messageId: 'message-1', prompt: 'console.log(1)' }],
  })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [withDelivery], eventTriggers: [] }), /Script Schedule cannot carry Inbox deliveries/)
  for (const target of [
    scriptTarget({ cwd: 'x' }),
    scriptTarget({ worktree: { repository: '/repo', from: 'HEAD' } }),
    scriptTarget({ executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } }),
    scriptTarget({ model: { provider: 'p', model: 'm' } }),
  ]) {
    assert.throws(
      () => validateScheduleState({ revision: 1, tasks: [scriptTask({ id: 'bad-target', title: 'Bad', prompt: 'console.log(1)', kind: 'at', scheduledAt }, target as never)], eventTriggers: [] }),
      isValidationError,
    )
    assert.throws(() => assertScheduleTarget(target as never), ScheduleInputError)
  }
  assert.throws(
    () => assertScheduleTarget(scriptTarget({ timeoutSeconds: 0 })),
    (error: unknown) => error instanceof ScheduleInputError && /1-300/.test(error.message),
  )
  assert.throws(
    () => assertScheduleTarget(scriptTarget({ timeoutSeconds: 301 })),
    (error: unknown) => error instanceof ScheduleInputError && /1-300/.test(error.message),
  )
  assert.throws(
    () => assertScheduleTarget(scriptTarget({ permissionPreset: 'danger-full-access' })),
    (error: unknown) => error instanceof ScheduleInputError && /permissionPreset/.test(error.message),
  )
})

test('script targets share command policy restrictions and accept only jitter, expiresAt and maxRuns', () => {
  const record: ScheduleRecord = { id: 'script-policy', title: 'Script', prompt: 'console.log(1)', kind: 'at', scheduledAt: '2026-01-01T09:00:00.000Z' }
  for (const policy of [{}, { jitterSeconds: 5 }, { expiresAt: '2027-01-01T00:00:00.000Z' }, { maxRuns: 3 }, { jitterSeconds: 1, expiresAt: '2027-01-01T00:00:00.000Z', maxRuns: 2 }]) {
    assert.equal(validateScheduleState({ revision: 1, tasks: [scriptTask(record, scriptTarget(), { policy })], eventTriggers: [] }).tasks.length, 1)
  }
  for (const policy of [
    { retry: { maxRetries: 0, backoffSeconds: 30 } },
    { overlap: 'skip' },
    { overlap: 'parallel' },
    { jitterSeconds: 1, overlap: 'skip' },
    { maxRuns: 3, retry: { maxRetries: 1, backoffSeconds: 30 } },
  ]) {
    assert.throws(
      () => validateScheduleState({ revision: 1, tasks: [scriptTask(record, scriptTarget(), { policy } as never)], eventTriggers: [] }),
      (error: unknown) => error instanceof ScheduleInputError && /script|脚本|retry|overlap/.test(error.message),
    )
  }
})

test('old disk tasks without completedRuns or explicit targets are rejected', () => {
  const oldDisk = {
    revision: 1,
    eventTriggers: [],
    tasks: [
      {
        projectId: 'project',
        sessionId: 'session',
        record: { id: 'legacy', title: 'Legacy', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
        status: 'active',
        deliveries: [],
        earlierRecordsPruned: false,
      },
    ],
  }
  assert.throws(() => validateScheduleState(oldDisk), /Invalid request/)
})
