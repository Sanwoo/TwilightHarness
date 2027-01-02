import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ValidationError, parseDto } from '@workspace/shared/common'
import {
  SCHEDULE_JITTER_MAX_SECONDS,
  ScheduleCreateInput,
  ScheduleCreateSchema,
  ScheduleGroupUpdateInput,
  SchedulePolicySchema,
  SchedulePolicyRetrySchema,
  ScheduleUpdateInput,
  ScheduleUpdateSchema,
  scheduleJitterOffsetMs,
  validateSchedulePolicy,
} from '@workspace/shared/schedules'

const isValidationError = (error: unknown): boolean => error instanceof ValidationError
const scope = { scopeId: 'scope', generation: 'gen' }

test('schedule policy schema accepts empty, full and boundary values and rejects malformed fields', () => {
  assert.doesNotThrow(() => parseDto(SchedulePolicySchema, {}))
  const full = {
    jitterSeconds: 3600,
    expiresAt: '2026-12-31T23:59:59.000Z',
    maxRuns: 1_000_000,
    overlap: 'parallel' as const,
    retry: { maxRetries: 5, backoffSeconds: 86400 },
  }
  assert.deepEqual(parseDto(SchedulePolicySchema, full), full)
  assert.doesNotThrow(() => parseDto(SchedulePolicySchema, { jitterSeconds: 0, maxRuns: 1, overlap: 'skip', retry: { maxRetries: 0, backoffSeconds: 30 } }))
  assert.doesNotThrow(() => parseDto(SchedulePolicyRetrySchema, { maxRetries: 1, backoffSeconds: 31 }))
  const invalid: unknown[] = [
    { jitterSeconds: -1 },
    { jitterSeconds: 3601 },
    { jitterSeconds: 1.5 },
    { expiresAt: '2026-01-01T00:00:00Z' },
    { maxRuns: 0 },
    { maxRuns: 1_000_001 },
    { overlap: 'serial' },
    { retry: { maxRetries: 6, backoffSeconds: 30 } },
    { retry: { maxRetries: 0, backoffSeconds: 29 } },
    { retry: { maxRetries: 0, backoffSeconds: 86401 } },
    { retry: { maxRetries: 0 } },
    { retry: { maxRetries: 0, backoffSeconds: 30, extra: true } },
    { extra: true },
  ]
  for (const policy of invalid) {
    assert.throws(() => parseDto(SchedulePolicySchema, policy), isValidationError)
  }
})

test('validateSchedulePolicy exposes schema bounds and canonical expiresAt', () => {
  const full = {
    jitterSeconds: 60,
    expiresAt: '2026-12-31T23:59:59.000Z',
    maxRuns: 10,
    overlap: 'skip' as const,
    retry: { maxRetries: 2, backoffSeconds: 60 },
  }
  assert.deepEqual(validateSchedulePolicy(full), full)
  assert.deepEqual(validateSchedulePolicy({}), {})
  assert.throws(() => validateSchedulePolicy({ jitterSeconds: 3601 }), isValidationError)
  assert.throws(() => validateSchedulePolicy({ maxRuns: 0 }), isValidationError)
  assert.throws(() => validateSchedulePolicy({ overlap: 'serial' }), isValidationError)
  assert.throws(() => validateSchedulePolicy({ retry: { maxRetries: 6, backoffSeconds: 30 } }), isValidationError)
  assert.throws(() => validateSchedulePolicy({ expiresAt: '2026-02-30T00:00:00.000Z' }), /policy expiresAt/)
  assert.throws(() => validateSchedulePolicy({ expiresAt: '2026-01-01T00:00:00Z' }), isValidationError)
  assert.throws(() => validateSchedulePolicy(null), isValidationError)
})

test('schedule create/update and IPC requests carry policy while empty object clears it', () => {
  assert.doesNotThrow(() => parseDto(ScheduleCreateSchema, { title: 'T', prompt: 'P', after_seconds: 60, policy: { jitterSeconds: 30, retry: { maxRetries: 2, backoffSeconds: 60 } } }))
  assert.doesNotThrow(() => parseDto(ScheduleCreateSchema, { title: 'T', prompt: 'P', after_seconds: 60 }))
  assert.doesNotThrow(() =>
    parseDto(ScheduleUpdateSchema, {
      id: 'sched',
      expected: { record: { id: 'sched', title: 'T', prompt: 'P', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' }, target: { kind: 'session', sessionId: 'session' } },
      policy: {},
    }),
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleCreateInput, {
      ...scope,
      projectId: 'project',
      target: { kind: 'session', sessionId: 'session' },
      request: { title: 'T', prompt: 'P', every_seconds: 60, policy: { overlap: 'skip', maxRuns: 5 } },
    }),
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleUpdateInput, {
      ...scope,
      projectId: 'project',
      request: {
        id: 'sched',
        expected: { record: { id: 'sched', title: 'T', prompt: 'P', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' }, target: { kind: 'session', sessionId: 'session' } },
        policy: { expiresAt: '2027-01-01T00:00:00.000Z', retry: { maxRetries: 3, backoffSeconds: 120 } },
      },
    }),
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleGroupUpdateInput, {
      ...scope,
      sourceProjectId: 'a',
      groupId: 'group-1',
      request: {
        id: 'sched',
        expected: {
          record: { id: 'sched', title: 'T', prompt: 'P', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' },
          target: {
            kind: 'new-session',
            model: { provider: 'p', model: 'm' },
            route: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions', summary: { provider: 'p', model: 'm' } },
            networkAllowlist: [],
          },
        },
        policy: { jitterSeconds: 10 },
      },
    }),
  )
  assert.throws(() => parseDto(ScheduleCreateSchema, { title: 'T', prompt: 'P', after_seconds: 60, policy: { jitterSeconds: 4000 } }), isValidationError)
})

test('scheduleJitterOffsetMs is deterministic, bounded and varies by schedule and occurrence', () => {
  assert.equal(SCHEDULE_JITTER_MAX_SECONDS, 3600)
  const occurrence = '2026-01-01T09:00:00.000Z'
  assert.equal(scheduleJitterOffsetMs('schedule-a', occurrence, 0), 0)
  assert.equal(scheduleJitterOffsetMs('schedule-a', occurrence, -1), 0)
  assert.equal(scheduleJitterOffsetMs('schedule-a', occurrence, -10), 0)
  assert.equal(scheduleJitterOffsetMs('schedule-a', occurrence, -3600), 0)
  assert.equal(scheduleJitterOffsetMs('schedule-a', occurrence, 60), scheduleJitterOffsetMs('schedule-a', occurrence, 60))
  const first = scheduleJitterOffsetMs('schedule-a', occurrence, 3600)
  assert.ok(Number.isInteger(first))
  assert.ok(first >= 0 && first < 3_600_000)
  const samples = Array.from({ length: 32 }, (_, index) => scheduleJitterOffsetMs(`schedule-${index}`, occurrence, 300))
  assert.ok(samples.every((value) => Number.isInteger(value) && value >= 0 && value < 300_000))
  assert.ok(new Set(samples).size > 1, 'different schedule ids should spread jitter offsets')
  const occurrences = Array.from({ length: 16 }, (_, index) => scheduleJitterOffsetMs('schedule-a', new Date(Date.parse(occurrence) + index * 86_400_000).toISOString(), 300))
  assert.ok(new Set(occurrences).size > 1, 'different occurrences should spread jitter offsets')
  assert.throws(() => scheduleJitterOffsetMs('', occurrence, 60), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', '', 60), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', '2026-02-30T00:00:00.000Z', 60), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', 'not-an-instant', 60), TypeError)
  assert.throws(() => scheduleJitterOffsetMs(1 as never, occurrence, 60), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', 1 as never, 60), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', occurrence, Number.NaN), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', occurrence, Number.POSITIVE_INFINITY), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', occurrence, 1.5), TypeError)
  assert.throws(() => scheduleJitterOffsetMs('schedule-a', occurrence, SCHEDULE_JITTER_MAX_SECONDS + 1), RangeError)
})
