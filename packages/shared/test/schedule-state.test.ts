import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SCHEDULE_RUN_LIMIT, appendScheduleRun, parseScheduleState, validateScheduleState, type ScheduleTask } from '@workspace/shared/schedules'

const legacyTask = {
  projectId: 'project',
  sessionId: 'session',
  record: { id: 'sched', title: 'Title', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
}

const newSessionTask = (overrides: Partial<ScheduleTask> = {}): ScheduleTask => ({
  projectId: 'project',
  target: {
    kind: 'new-session',
    model: { provider: 'p', model: 'm' },
    route: {
      provider: 'p',
      model: 'm',
      baseURL: 'https://example.invalid/v1',
      api: 'openai-completions',
      summary: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions' },
    },
    worktree: { repository: '/repo', from: 'HEAD' },
    networkAllowlist: [],
  },
  record: { id: 'sched-new', title: 'New', prompt: 'Prompt', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' },
  completedRuns: 0,
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  runs: [],
  ...overrides,
})

const newSessionRoute = {
  provider: 'p',
  model: 'm',
  baseURL: 'https://example.invalid/v1',
  api: 'openai-completions' as const,
  summary: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const },
}

test('legacy sessionId disk tasks are rejected while current targets stay idempotent', () => {
  const disk = { revision: 3, tasks: [legacyTask], eventTriggers: [] }
  assert.throws(() => parseScheduleState(disk), /Invalid request/)
  const current = newSessionTask({
    target: { kind: 'session', sessionId: 'session' },
    runs: [],
  })
  const normalized = parseScheduleState({ revision: 3, tasks: [current], eventTriggers: [] })
  assert.deepEqual(normalized.tasks[0]!.target, { kind: 'session', sessionId: 'session' })
  assert.deepEqual(normalized.eventTriggers, [])
  assert.deepEqual(validateScheduleState(normalized), normalized, 'normalization is idempotent')
})

test('pending launches require an explicit source and stay idempotent', () => {
  const missingSource = {
    ...newSessionTask(),
    pendingLaunch: { runId: 'run-pending', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
  }
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [missingSource], eventTriggers: [] }), /Invalid request/)
  const timerPending = {
    ...newSessionTask(),
    pendingLaunch: { runId: 'run-pending-timer', source: 'timer' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
  }
  const withTimerSource = validateScheduleState({ revision: 1, tasks: [timerPending], eventTriggers: [] })
  assert.equal(withTimerSource.tasks[0]!.pendingLaunch?.source, 'timer')
  assert.deepEqual(validateScheduleState(withTimerSource), withTimerSource)
  const apiPending = {
    ...newSessionTask(),
    pendingLaunch: { runId: 'run-pending-api', source: 'api' as const, occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
  }
  const withApiSource = validateScheduleState({ revision: 1, tasks: [apiPending], eventTriggers: [] })
  assert.equal(withApiSource.tasks[0]!.pendingLaunch?.source, 'api')
  assert.deepEqual(validateScheduleState(withApiSource), withApiSource)
})

test('worktree is allowed on recurring new-session schedules and enforces cleanup bounds', () => {
  const recurring = newSessionTask({ record: { id: 'sched-new', title: 'New', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' } })
  assert.equal(validateScheduleState({ revision: 1, tasks: [recurring], eventTriggers: [] }).tasks.length, 1)
  const withCleanup = newSessionTask({
    ...{},
    target: { ...newSessionTask().target, worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 90 } } as ScheduleTask['target'],
  })
  assert.equal(validateScheduleState({ revision: 1, tasks: [withCleanup], eventTriggers: [] }).tasks.length, 1)
  const invalidCleanup = newSessionTask({
    target: { ...newSessionTask().target, worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 91 } } as ScheduleTask['target'],
  })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [invalidCleanup], eventTriggers: [] }), /Invalid request/)
  const namedWorktree = newSessionTask({
    target: { ...newSessionTask().target, worktree: { repository: '/repo', from: 'HEAD', name: 'feature' } } as never,
  })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [namedWorktree], eventTriggers: [] }), /Invalid request|Worktree/)
  const invalidRoute = newSessionTask()
  assert.throws(
    () =>
      validateScheduleState({
        revision: 1,
        tasks: [
          {
            ...invalidRoute,
            target: {
              ...invalidRoute.target,
              route: {
                provider: 'p',
                model: 'm',
                baseURL: 'https://example.invalid/v1',
                api: 'openai-completions',
                summary: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'invalid-api' },
              },
            },
          },
        ],
        eventTriggers: [],
      }),
    /Invalid request/,
  )
})

test('executionPolicy is restricted to unattended safe presets and new-session targets', () => {
  const validTarget = {
    kind: 'new-session' as const,
    model: { provider: 'p', model: 'm' },
    route: newSessionRoute,
    executionPolicy: { permissionPreset: 'workspace-write' as const, approvalPolicy: 'never' as const },
    networkAllowlist: [],
  }
  const valid = newSessionTask({ target: validTarget, record: { id: 'sched-exec', title: 'Exec', prompt: 'Prompt', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' } })
  assert.equal(validateScheduleState({ revision: 1, tasks: [valid], eventTriggers: [] }).tasks.length, 1)
  const readOnly = newSessionTask({ target: { ...validTarget, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } } })
  assert.equal(validateScheduleState({ revision: 1, tasks: [readOnly], eventTriggers: [] }).tasks.length, 1)
  const writableWorktree = newSessionTask({
    target: {
      kind: 'new-session',
      model: { provider: 'p', model: 'm' },
      route: newSessionRoute,
      worktree: { repository: '/repo', from: 'HEAD' },
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      networkAllowlist: [],
    },
  })
  assert.equal(validateScheduleState({ revision: 1, tasks: [writableWorktree], eventTriggers: [] }).tasks.length, 1)
  const readonlyWorktree = newSessionTask({
    target: {
      kind: 'new-session',
      model: { provider: 'p', model: 'm' },
      route: newSessionRoute,
      worktree: { repository: '/repo', from: 'HEAD' },
      executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
      networkAllowlist: [],
    },
  })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [readonlyWorktree], eventTriggers: [] }), /read-only|只读|Worktree/)
  for (const policy of [
    { permissionPreset: 'danger-full-access', approvalPolicy: 'never' },
    { permissionPreset: 'workspace-write', approvalPolicy: 'ask' },
    { permissionPreset: 'read-only', approvalPolicy: 'never', extra: true },
  ]) {
    const task = newSessionTask({ target: { ...validTarget, executionPolicy: policy } as never })
    assert.throws(() => validateScheduleState({ revision: 1, tasks: [task], eventTriggers: [] }), /Invalid request/)
  }
  const sessionPolicy = newSessionTask({ target: { kind: 'session', sessionId: 'session', executionPolicy: validTarget.executionPolicy } as never })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [sessionPolicy], eventTriggers: [] }), /Invalid request/)
})

test('policy, completedRuns and retryState validate canonical instants, ranges and ordering', () => {
  const record = { id: 'sched-policy', title: 'Policy', prompt: 'Prompt', kind: 'at' as const, scheduledAt: '2026-01-01T09:00:00.000Z' }
  const sessionTarget = { kind: 'session' as const, sessionId: 'session' }
  const task = newSessionTask({
    target: sessionTarget,
    record,
    policy: {
      jitterSeconds: 30,
      expiresAt: '2026-12-31T23:59:59.000Z',
      maxRuns: 100,
      overlap: 'skip',
      retry: { maxRetries: 3, backoffSeconds: 60 },
    },
    completedRuns: 2,
    retryState: { occurrenceAt: '2026-01-01T09:00:00.000Z', attempts: 2, dueAt: '2026-01-01T09:02:00.000Z' },
  })
  const validated = validateScheduleState({ revision: 1, tasks: [task], eventTriggers: [] })
  assert.equal(validated.tasks[0]!.completedRuns, 2)
  assert.equal(validated.tasks[0]!.policy?.jitterSeconds, 30)
  assert.equal(validated.tasks[0]!.policy?.overlap, 'skip')
  const maxAttempts = newSessionTask({
    target: sessionTarget,
    record: { ...record, id: 'sched-max-attempts' },
    retryState: { occurrenceAt: '2026-01-01T09:00:00.000Z', attempts: 5, dueAt: '2026-01-01T09:05:00.000Z' },
  })
  assert.equal(validateScheduleState({ revision: 1, tasks: [maxAttempts], eventTriggers: [] }).tasks[0]!.retryState?.attempts, 5)
  const emptyPolicy = newSessionTask({ target: sessionTarget, record: { ...record, id: 'sched-empty-policy' }, policy: {} })
  assert.deepEqual(validateScheduleState({ revision: 1, tasks: [emptyPolicy], eventTriggers: [] }).tasks[0]!.policy, {})
  for (const policy of [{ jitterSeconds: 3601 }, { maxRuns: 0 }, { expiresAt: '2026-02-30T00:00:00.000Z' }, { retry: { maxRetries: 6, backoffSeconds: 60 } }]) {
    const badPolicy = newSessionTask({ target: sessionTarget, record: { ...record, id: 'sched-bad-policy' }, policy: policy as never })
    assert.throws(() => validateScheduleState({ revision: 1, tasks: [badPolicy], eventTriggers: [] }), /Invalid request|policy expiresAt/)
  }
  const badCompleted = newSessionTask({ target: sessionTarget, record: { ...record, id: 'sched-bad-count' }, completedRuns: -1 })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [badCompleted], eventTriggers: [] }), /Invalid request|completedRuns/)
  for (const retryState of [
    { occurrenceAt: '2026-02-30T00:00:00.000Z', attempts: 1, dueAt: '2026-01-01T09:02:00.000Z' },
    { occurrenceAt: '2026-01-01T09:00:00.000Z', attempts: 6, dueAt: '2026-01-01T09:02:00.000Z' },
    { occurrenceAt: '2026-01-01T09:00:00.000Z', attempts: 11, dueAt: '2026-01-01T09:02:00.000Z' },
    { occurrenceAt: '2026-01-01T09:00:00.000Z', attempts: 0, dueAt: '2026-01-01T09:02:00.000Z' },
    { occurrenceAt: '2026-01-01T09:00:00.000Z', attempts: 1, dueAt: '2025-12-31T09:00:00.000Z' },
  ]) {
    const badRetry = newSessionTask({ target: sessionTarget, record: { ...record, id: 'sched-bad-retry' }, retryState: retryState as never })
    assert.throws(() => validateScheduleState({ revision: 1, tasks: [badRetry], eventTriggers: [] }), /Invalid request|instant|retryState|retry/)
  }
})

test('groupId accepts local ids and rejects malformed values', () => {
  const grouped = newSessionTask({ groupId: 'group_1-A' })
  assert.equal(validateScheduleState({ revision: 1, tasks: [grouped], eventTriggers: [] }).tasks[0]!.groupId, 'group_1-A')
  const invalid = newSessionTask({ groupId: 'bad id!' })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [invalid], eventTriggers: [] }), /Invalid request|group id/)
})

test('run summaries accept all sources, optional message ids, unique ids, canonical instants and stay bounded', () => {
  const run = {
    runId: 'run-1',
    source: 'timer' as const,
    occurrenceAt: '2026-01-01T00:00:00.000Z',
    startedAt: '2026-01-01T00:00:01.000Z',
    status: 'launched' as const,
  }
  assert.equal(validateScheduleState({ revision: 1, tasks: [newSessionTask({ runs: [run] })], eventTriggers: [] }).tasks[0]!.runs.length, 1)
  for (const source of ['manual', 'mcp-event', 'api'] as const) {
    const task = newSessionTask({ runs: [{ ...run, runId: `run-${source}`, source, messageId: 'message-1' }] })
    assert.equal(validateScheduleState({ revision: 1, tasks: [task], eventTriggers: [] }).tasks[0]!.runs[0]!.source, source)
  }
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [newSessionTask({ runs: [{ ...run, source: 'other' as never }] })], eventTriggers: [] }), /Invalid request|source/)
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [newSessionTask({ runs: [run, run] })], eventTriggers: [] }), /run identity/)
  assert.throws(
    () =>
      validateScheduleState({
        revision: 1,
        tasks: [newSessionTask({ runs: [{ ...run, startedAt: '0000-01-01T00:00:01.000Z' }] })],
        eventTriggers: [],
      }),
    /Invalid request|instant|pattern/,
  )
  const runs = Array.from({ length: SCHEDULE_RUN_LIMIT + 3 }, (_, index) => ({ ...run, runId: `run-${index}` }))
  let task = newSessionTask()
  for (const entry of runs) task = appendScheduleRun(task, entry)
  assert.equal(task.runs.length, SCHEDULE_RUN_LIMIT)
  assert.equal(task.runs[0]!.runId, `run-${SCHEDULE_RUN_LIMIT + 2}`)
})

test('rrule schedule records validate canonical expressions, zones and dtstart ordering', () => {
  const record = {
    id: 'sched-rrule',
    title: 'RRULE',
    prompt: 'Prompt',
    kind: 'rrule' as const,
    expression: 'FREQ=WEEKLY;BYDAY=MO,WE',
    timeZone: 'UTC',
    dtstart: '2026-01-05T09:00:00.000Z',
    scheduledAt: '2026-01-05T09:00:00.000Z',
  }
  const task = newSessionTask({ target: { kind: 'session', sessionId: 'session' }, record })
  assert.equal(validateScheduleState({ revision: 1, tasks: [task], eventTriggers: [] }).tasks.length, 1)
  const lower = newSessionTask({ record: { ...record, expression: 'freq=weekly;byday=MO,WE' } })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [lower], eventTriggers: [] }), /Noncanonical Schedule rrule/)
  const zone = newSessionTask({ record: { ...record, timeZone: 'Etc/UTC' } })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [zone], eventTriggers: [] }), /Noncanonical Schedule rrule time zone/)
  const beforeStart = newSessionTask({ record: { ...record, scheduledAt: '2026-01-01T00:00:00.000Z' } })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [beforeStart], eventTriggers: [] }), /must not precede dtstart/)
  const unsupported = newSessionTask({ record: { ...record, expression: 'FREQ=WEEKLY;BYDAY=MO;BYSETPOS=1' } })
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [unsupported], eventTriggers: [] }), /not supported/)
})
