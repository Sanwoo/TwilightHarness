import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ValidationError, parseDto } from '@workspace/shared/common'
import {
  ScheduleCreateInput,
  ScheduleGroupCreateInput,
  ScheduleGroupDeleteInput,
  ScheduleGroupGetInput,
  ScheduleGroupUpdateInput,
  scheduleMethods,
  scheduleToolSchemas,
  type ScheduleCreate,
} from '@workspace/shared/schedules'

const scope = { scopeId: 'scope', generation: 'gen' }
const isValidationError = (error: unknown): boolean => error instanceof ValidationError

test('agent schedule_create accepts session/new-session wishes with policy, rrule and executionPolicy', () => {
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_create, { title: 'T', prompt: 'P', after_seconds: 60 }))
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_create, { title: 'T', prompt: 'P', every_seconds: 60, target: { kind: 'session' } }))
  const newSession = parseDto(scheduleToolSchemas.schedule_create, {
    title: 'T',
    prompt: 'P',
    daily: { time: '09:00:00', time_zone: 'UTC' },
    target: {
      kind: 'new-session',
      model: { provider: 'p', model: 'm', reasoningEffort: 'high' },
      worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 30 },
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
    },
  })
  assert.deepEqual(newSession.target, {
    kind: 'new-session',
    model: { provider: 'p', model: 'm', reasoningEffort: 'high' },
    worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 30 },
    executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
  })
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_create, { title: 'T', prompt: 'P', every_seconds: 60, target: { kind: 'new-session' } }))
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_create, { title: 'T', prompt: 'P', weekly: { time: '09:00:00', time_zone: 'UTC', weekdays: [1] } }))
  assert.doesNotThrow(() =>
    parseDto(scheduleToolSchemas.schedule_create, {
      title: 'T',
      prompt: 'P',
      rrule: { expression: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' },
      policy: { jitterSeconds: 5, maxRuns: 10 },
    }),
  )
})

test('agent tool schemas reject project binding, group, command/script and invalid escalation', () => {
  const invalid: Record<string, unknown>[] = [
    { title: 'T', prompt: 'P', after_seconds: 60, projectId: 'other' },
    { title: 'T', prompt: 'P', after_seconds: 60, groupId: 'group' },
    { title: 'T', prompt: 'P', after_seconds: 60, rrule: { expression: '', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' } },
    { title: 'T', prompt: 'P', after_seconds: 60, target: { kind: 'session', sessionId: 'other-session' } },
    {
      title: 'T',
      prompt: 'P',
      after_seconds: 60,
      target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, executionPolicy: { permissionPreset: 'danger-full-access', approvalPolicy: 'never' } },
    },
    { title: 'T', prompt: 'P', after_seconds: 60, target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, worktree: { repository: '/repo', from: 'HEAD', name: 'branch' } } },
    { title: 'T', prompt: 'P', after_seconds: 60, target: { kind: 'new-session', model: { provider: '', model: 'm' } } },
    { title: 'T', prompt: 'P', after_seconds: 60, policy: { jitterSeconds: 5000 } },
    { title: 'T', prompt: 'P', after_seconds: 60, target: { kind: 'command', timeoutSeconds: 60, permissionPreset: 'read-only' } },
    { title: 'T', prompt: 'P', after_seconds: 60, target: { kind: 'script', timeoutSeconds: 60, permissionPreset: 'read-only' } },
    { title: 'T', prompt: 'P', after_seconds: 60, extra: true },
  ]
  for (const value of invalid) assert.throws(() => parseDto(scheduleToolSchemas.schedule_create, value), isValidationError)
  assert.throws(
    () =>
      parseDto(scheduleToolSchemas.schedule_update, {
        id: 'sched',
        target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, executionPolicy: { permissionPreset: 'danger-full-access', approvalPolicy: 'never' } },
      }),
    isValidationError,
  )
  assert.doesNotThrow(() =>
    parseDto(scheduleToolSchemas.schedule_update, {
      id: 'sched',
      policy: { maxRuns: 2 },
      rrule: { expression: 'FREQ=DAILY', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' },
    }),
  )
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_update, { id: 'sched', policy: {} }))
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_update, { id: 'sched', target: { kind: 'command', timeoutSeconds: 60, permissionPreset: 'read-only' } }), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_update, { id: 'sched', target: { kind: 'script', timeoutSeconds: 60, permissionPreset: 'read-only' } }), isValidationError)
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_update, { id: 'sched', title: 'New', target: { kind: 'new-session', worktree: { repository: '/repo', from: 'HEAD' } } }))
  assert.doesNotThrow(() =>
    parseDto(scheduleToolSchemas.schedule_update, {
      id: 'sched',
      rrule: { expression: 'FREQ=DAILY', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' },
      target: { kind: 'new-session', executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
    }),
  )
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_delete, { id: 'sched' }))
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_list, {}))
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_pause, { id: 'sched' }))
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_resume, { id: 'sched' }))
  assert.doesNotThrow(() => parseDto(scheduleToolSchemas.schedule_run, { id: 'sched' }))
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_delete, { id: 'sched', projectId: 'other' }), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_pause, { id: 'sched', extra: true }), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_resume, {}), isValidationError)
  assert.throws(() => parseDto(scheduleToolSchemas.schedule_run, { id: '' }), isValidationError)
})

test('IPC schedule create keeps rrule and advanced wish fields while tool schema stays minimal', () => {
  const rruleRequest: ScheduleCreate = {
    title: 'RRULE',
    prompt: 'Prompt',
    rrule: { expression: 'FREQ=DAILY', time_zone: 'UTC', start_at: '2026-01-01T00:00:00Z' },
  }
  assert.doesNotThrow(() =>
    parseDto(ScheduleCreateInput, {
      ...scope,
      projectId: 'project',
      target: {
        kind: 'new-session',
        model: { provider: 'p', model: 'm' },
        worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 90 },
        executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      },
      request: rruleRequest,
    }),
  )
  assert.throws(
    () =>
      parseDto(ScheduleCreateInput, {
        ...scope,
        projectId: 'project',
        target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, executionPolicy: { permissionPreset: 'danger-full-access', approvalPolicy: 'never' } },
        request: { title: 'T', prompt: 'P', after_seconds: 60 },
      }),
    isValidationError,
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleCreateInput, {
      ...scope,
      projectId: 'project',
      target: { kind: 'command', cwd: 'scripts', timeoutSeconds: 120, permissionPreset: 'workspace-write' },
      request: { title: 'Command', prompt: 'npm test', every_seconds: 60, policy: { jitterSeconds: 10, maxRuns: 10 } },
    }),
  )
  assert.ok(scheduleMethods.runSchedule.channel.includes('run'))
  assert.ok(scheduleMethods.listScheduleRuns.channel.includes('runs'))
  assert.ok(scheduleMethods.updateScheduleRun.channel.includes('runs'))
  assert.ok(scheduleMethods.cleanupScheduleWorktree.channel.includes('worktree'))
  assert.ok(scheduleMethods.pauseSchedule.channel.includes('pause'))
  assert.ok(scheduleMethods.reconfirmSchedule.channel.includes('reconfirm'))
})

test('multi-project group IPC schemas require 2-20 unique projects, new-session wishes and exact updates', () => {
  const target = { kind: 'new-session' as const, model: { provider: 'p', model: 'm' } }
  const request = { title: 'T', prompt: 'P', every_seconds: 60 }
  assert.doesNotThrow(() => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a', 'b'], target, request }))
  assert.doesNotThrow(() =>
    parseDto(ScheduleGroupCreateInput, {
      ...scope,
      projectIds: ['a', 'b'],
      target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
      request,
    }),
  )
  assert.throws(
    () => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a', 'b'], target: { kind: 'command', timeoutSeconds: 60, permissionPreset: 'read-only' }, request }),
    isValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a', 'b'], target: { kind: 'script', timeoutSeconds: 60, permissionPreset: 'read-only' }, request }),
    isValidationError,
  )
  assert.throws(() => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a'], target, request }), isValidationError)
  assert.throws(() => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a', 'a'], target, request }), isValidationError)
  assert.throws(() => parseDto(ScheduleGroupCreateInput, { ...scope, projectIds: ['a', 'b'], target: { kind: 'session', sessionId: 's' }, request }), isValidationError)
  assert.throws(
    () =>
      parseDto(ScheduleGroupCreateInput, {
        ...scope,
        projectIds: ['a', 'b'],
        target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, worktree: { repository: '/repo', from: 'HEAD' } },
        request,
      }),
    isValidationError,
  )
  const expected = {
    record: { id: 'sched', title: 'T', prompt: 'P', kind: 'at' as const, scheduledAt: '2026-01-01T00:00:00.000Z' },
    target: {
      kind: 'new-session' as const,
      model: { provider: 'p', model: 'm' },
      route: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const, summary: { provider: 'p', model: 'm' } },
      networkAllowlist: [],
    },
  }
  assert.doesNotThrow(() =>
    parseDto(ScheduleGroupUpdateInput, {
      ...scope,
      sourceProjectId: 'a',
      groupId: 'group-1',
      request: { id: 'sched', expected, prompt: 'New' },
    }),
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleGroupUpdateInput, {
      ...scope,
      sourceProjectId: 'a',
      groupId: 'group-1',
      request: {
        id: 'sched',
        expected,
        title: 'Updated',
        prompt: 'New',
        change: { kind: 'every', every_seconds: 120 },
        target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
      },
    }),
  )
  assert.throws(
    () =>
      parseDto(ScheduleGroupUpdateInput, {
        ...scope,
        sourceProjectId: 'a',
        groupId: 'group-1',
        request: { id: 'sched', expected, target: { kind: 'session', sessionId: 'session' } },
      }),
    isValidationError,
  )
  assert.throws(
    () =>
      parseDto(ScheduleGroupUpdateInput, {
        ...scope,
        sourceProjectId: 'a',
        groupId: 'group-1',
        request: { id: 'sched', expected, target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, worktree: { repository: '/repo', from: 'HEAD' } } },
      }),
    isValidationError,
  )
  assert.throws(
    () =>
      parseDto(ScheduleGroupUpdateInput, {
        ...scope,
        sourceProjectId: 'a',
        groupId: 'group-1',
        request: { id: 'sched', expected, target: { kind: 'command', timeoutSeconds: 60, permissionPreset: 'read-only' } },
      }),
    isValidationError,
  )
  assert.throws(
    () =>
      parseDto(ScheduleGroupUpdateInput, {
        ...scope,
        sourceProjectId: 'a',
        groupId: 'group-1',
        request: { id: 'sched', expected, target: { kind: 'script', timeoutSeconds: 60, permissionPreset: 'read-only' } },
      }),
    isValidationError,
  )
  assert.doesNotThrow(() => parseDto(ScheduleGroupDeleteInput, { ...scope, projectId: 'a', groupId: 'group-1' }))
  assert.throws(() => parseDto(ScheduleGroupDeleteInput, { ...scope, groupId: 'group-1' }), isValidationError)
  assert.doesNotThrow(() => parseDto(ScheduleGroupGetInput, { ...scope, projectId: 'a', groupId: 'group-1' }))
  assert.throws(() => parseDto(ScheduleGroupGetInput, { ...scope, groupId: 'group-1' }), isValidationError)
  assert.throws(() => parseDto(ScheduleGroupGetInput, { ...scope, projectId: 'a', groupId: 'group-1', extra: true }), isValidationError)
  assert.equal(scheduleMethods.getScheduleGroup.channel, 'harness:schedule:group:get')
  assert.equal(scheduleMethods.createScheduleGroup.channel, 'harness:schedule:group:create')
  assert.equal(scheduleMethods.updateScheduleGroup.channel, 'harness:schedule:group:update')
  assert.equal(scheduleMethods.deleteScheduleGroup.channel, 'harness:schedule:group:delete')
})
