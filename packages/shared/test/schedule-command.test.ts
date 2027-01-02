import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ValidationError, parseDto } from '@workspace/shared/common'
import {
  ScheduleCommandTargetSchema,
  ScheduleCreateInput,
  ScheduleGroupCreateInput,
  ScheduleInputError,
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
const commandTarget = (overrides: Record<string, unknown> = {}) => ({
  kind: 'command' as const,
  timeoutSeconds: 60,
  permissionPreset: 'read-only' as const,
  networkAllowlist: [],
  ...overrides,
})

const commandTask = (record: ScheduleRecord, target: ScheduleTask['target'] = commandTarget(), overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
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

test('command target schemas accept the safe subset and reject unsafe fields', () => {
  assert.doesNotThrow(() => parseDto(ScheduleCommandTargetSchema, commandTarget()))
  assert.doesNotThrow(() => parseDto(ScheduleCommandTargetSchema, commandTarget({ cwd: 'scripts', timeoutSeconds: 300, permissionPreset: 'workspace-write' })))
  assert.doesNotThrow(() => parseDto(ScheduleCommandTargetSchema, commandTarget({ timeoutSeconds: 1 })))
  const invalid: unknown[] = [
    commandTarget({ timeoutSeconds: 0 }),
    commandTarget({ timeoutSeconds: 301 }),
    commandTarget({ timeoutSeconds: 3600 }),
    commandTarget({ timeoutSeconds: 1.5 }),
    commandTarget({ permissionPreset: 'danger-full-access' }),
    commandTarget({ permissionPreset: 'ask' }),
    commandTarget({ cwd: '' }),
    commandTarget({ cwd: 'x'.repeat(2049) }),
    commandTarget({ worktree: { repository: '/repo', from: 'HEAD' } }),
    commandTarget({ executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } }),
    commandTarget({ model: { provider: 'p', model: 'm' } }),
    { kind: 'command', permissionPreset: 'read-only' },
    { kind: 'command', timeoutSeconds: 60 },
  ]
  for (const target of invalid) assert.throws(() => parseDto(ScheduleCommandTargetSchema, target), isValidationError)
  for (const cwd of [' scripts', 'scripts ', 'scripts\0child']) {
    assert.throws(
      () => assertScheduleTarget(commandTarget({ cwd }) as never),
      (error: unknown) => error instanceof ScheduleInputError && /cwd/.test(error.message),
    )
  }
  assert.doesNotThrow(() => parseDto(ScheduleTargetSchema, commandTarget()))
  assert.doesNotThrow(() => parseDto(ScheduleTargetWishSchema, commandTarget({ cwd: 'subdir' })))
})

test('group and agent tool target wishes still exclude command targets', () => {
  const commandWish = commandTarget()
  assert.throws(() => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a', 'b'], target: commandWish, request: { title: 'T', prompt: 'P', after_seconds: 60 } }), isValidationError)
  assert.throws(() => parseDto(ScheduleToolTargetWishSchema, commandWish), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_create, { title: 'T', prompt: 'P', after_seconds: 60, target: commandWish }), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_update, { id: 'sched', target: commandWish }), isValidationError)
  assert.doesNotThrow(() =>
    parseDto(ScheduleCreateInput, {
      ...scope,
      projectId: 'project',
      target: commandTarget({ cwd: 'scripts' }),
      request: { title: 'Run script', prompt: 'npm test', every_seconds: 60, policy: { jitterSeconds: 5 } },
    }),
  )
})

test('command target states validate command prompt, forbid deliveries and cover all timing kinds', () => {
  const scheduledAt = '2026-01-01T09:00:00.000Z'
  const records: ScheduleRecord[] = [
    { id: 'after', title: 'After', prompt: 'echo after', kind: 'after', afterSeconds: 60, scheduledAt },
    { id: 'at', title: 'At', prompt: 'echo at', kind: 'at', scheduledAt },
    { id: 'every', title: 'Every', prompt: 'echo every', kind: 'every', everySeconds: 60, scheduledAt },
    { id: 'daily', title: 'Daily', prompt: 'echo daily', kind: 'daily', time: '09:00:00.000', timeZone: 'UTC', scheduledAt },
    { id: 'weekly', title: 'Weekly', prompt: 'echo weekly', kind: 'weekly', time: '09:00:00.000', timeZone: 'UTC', weekdays: [1], scheduledAt },
    { id: 'cron', title: 'Cron', prompt: 'echo cron', kind: 'cron', expression: '0 9 * * *', timeZone: 'UTC', scheduledAt },
    { id: 'rrule', title: 'RRULE', prompt: 'echo rrule', kind: 'rrule', expression: 'FREQ=DAILY', timeZone: 'UTC', dtstart: scheduledAt, scheduledAt },
  ]
  for (const record of records) {
    assert.equal(validateScheduleState({ revision: 1, tasks: [commandTask(record)], eventTriggers: [] }).tasks.length, 1)
  }
  const blank = commandTask({ id: 'blank', title: 'Blank', prompt: '   ', kind: 'at', scheduledAt })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [blank], eventTriggers: [] }), /Invalid Schedule content/)
  const padded = commandTask({ id: 'padded', title: 'Padded', prompt: ' echo ', kind: 'at', scheduledAt })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [padded], eventTriggers: [] }), /Invalid Schedule content/)
  assert.throws(
    () => assertScheduleTargetRecord(padded.record, padded.target),
    (error: unknown) => error instanceof ScheduleInputError && /命令内容/.test(error.message),
  )
  const withDelivery = commandTask({ id: 'delivery', title: 'Delivery', prompt: 'echo', kind: 'at', scheduledAt }, commandTarget(), {
    deliveries: [{ scheduledAt, deliveredAt: '2026-01-01T09:00:01.000Z', messageId: 'message-1', prompt: 'echo' }],
  })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [withDelivery], eventTriggers: [] }), /Command Schedule cannot carry Inbox deliveries/)
  for (const target of [commandTarget({ worktree: { repository: '/repo', from: 'HEAD' } }), commandTarget({ executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } })]) {
    assert.throws(
      () => validateScheduleState({ revision: 1, tasks: [commandTask({ id: 'bad-target', title: 'Bad', prompt: 'echo', kind: 'at', scheduledAt }, target as never)], eventTriggers: [] }),
      isValidationError,
    )
    assert.throws(() => assertScheduleTarget(target as never), ScheduleInputError)
  }
  assert.throws(
    () => assertScheduleTarget(commandTarget({ timeoutSeconds: 0 })),
    (error: unknown) => error instanceof ScheduleInputError && /1-300/.test(error.message),
  )
  assert.throws(
    () => assertScheduleTarget(commandTarget({ timeoutSeconds: 301 })),
    (error: unknown) => error instanceof ScheduleInputError && /1-300/.test(error.message),
  )
  assert.throws(
    () => assertScheduleTarget(commandTarget({ permissionPreset: 'danger-full-access' })),
    (error: unknown) => error instanceof ScheduleInputError && /permissionPreset/.test(error.message),
  )
})

test('command targets reject policy retry/overlap but accept jitter, expiresAt and maxRuns', () => {
  const record: ScheduleRecord = { id: 'cmd-policy', title: 'Cmd', prompt: 'echo hi', kind: 'at', scheduledAt: '2026-01-01T09:00:00.000Z' }
  for (const policy of [{}, { jitterSeconds: 5 }, { expiresAt: '2027-01-01T00:00:00.000Z' }, { maxRuns: 3 }, { jitterSeconds: 1, expiresAt: '2027-01-01T00:00:00.000Z', maxRuns: 2 }]) {
    assert.equal(validateScheduleState({ revision: 1, tasks: [commandTask(record, commandTarget(), { policy })], eventTriggers: [] }).tasks.length, 1)
  }
  for (const policy of [
    { retry: { maxRetries: 0, backoffSeconds: 30 } },
    { retry: { maxRetries: 2, backoffSeconds: 60 } },
    { overlap: 'skip' },
    { overlap: 'parallel' },
    { jitterSeconds: 1, overlap: 'skip' },
    { maxRuns: 3, retry: { maxRetries: 1, backoffSeconds: 30 } },
  ]) {
    assert.throws(
      () => validateScheduleState({ revision: 1, tasks: [commandTask(record, commandTarget(), { policy } as never)], eventTriggers: [] }),
      (error: unknown) => error instanceof ScheduleInputError && /command|命令|retry|overlap/.test(error.message),
    )
  }
})

test('old disk tasks without completedRuns or explicit targets are rejected while policy stays optional', () => {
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
  const task = commandTask({ id: 'current', title: 'Current', prompt: 'echo hi', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' }, commandTarget())
  const normalized = validateScheduleState({ revision: 1, tasks: [task], eventTriggers: [] })
  assert.equal(normalized.tasks[0]!.completedRuns, 0)
  assert.equal(normalized.tasks[0]!.policy, undefined)
  assert.equal(normalized.tasks[0]!.retryState, undefined)
  assert.deepEqual(validateScheduleState(normalized), normalized)
})
