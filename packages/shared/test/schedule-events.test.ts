import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ValidationError, parseDto } from '@workspace/shared/common'
import {
  SCHEDULE_EVENT_FILTER_MAX_LENGTH,
  ScheduleDiskStateSchema,
  ScheduleEventTargetSchema,
  ScheduleEventTargetWishSchema,
  ScheduleEventTriggerCreateInput,
  ScheduleEventTriggerDeleteInput,
  ScheduleEventTriggerListInput,
  ScheduleEventTriggerSchema,
  ScheduleEventTriggerUpdateInput,
  ScheduleInputError,
  matchesScheduleEventFilter,
  parseScheduleState,
  scheduleMethods,
  validateScheduleEventTrigger,
  validateScheduleState,
  type ScheduleEventTrigger,
} from '@workspace/shared/schedules'

const route = {
  provider: 'p',
  model: 'm',
  baseURL: 'https://example.invalid/v1',
  api: 'openai-completions' as const,
  summary: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const },
}

const trigger = (overrides: Partial<ScheduleEventTrigger> = {}): ScheduleEventTrigger => ({
  id: 'trigger-1',
  title: 'Tools changed',
  prompt: 'Refresh tools',
  projectId: 'project',
  target: { kind: 'session', sessionId: 'session' },
  serverName: 'mcp-server',
  method: 'notifications/tools/list_changed',
  status: 'active',
  completedRuns: 0,
  runs: [],
  ...overrides,
})

const run = {
  runId: 'run-1',
  source: 'mcp-event' as const,
  occurrenceAt: '2026-01-01T00:00:00.000Z',
  startedAt: '2026-01-01T00:00:01.000Z',
  status: 'launched' as const,
}

test('schedule state requires an explicit event trigger array', () => {
  const missing = { revision: 1, tasks: [] }
  assert.throws(() => parseScheduleState(missing), /Invalid request/)
  assert.throws(() => validateScheduleState(missing), /Invalid request/)
  const state = { revision: 1, tasks: [], eventTriggers: [] }
  assert.deepEqual(parseScheduleState(state), state)
  assert.deepEqual(validateScheduleState(state), state)
  const withTriggers = { revision: 1, tasks: [], eventTriggers: [trigger()] }
  assert.equal(validateScheduleState(withTriggers).eventTriggers.length, 1)
})

test('event triggers accept safe targets, JSON filters, bounded runs and explicit pending source', () => {
  const valid = trigger({
    target: {
      kind: 'new-session',
      model: { provider: 'p', model: 'm' },
      route,
      worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 7 },
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      networkAllowlist: [],
    },
    filter: { nested: [true, null, 'x'] },
    pendingLaunch: { runId: 'pending-run', source: 'mcp-event', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' },
    runs: [run],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:02.000Z',
  })
  const state = validateScheduleState({ revision: 1, tasks: [], eventTriggers: [valid] })
  assert.equal(state.eventTriggers?.[0]?.pendingLaunch?.source, 'mcp-event')
  assert.deepEqual(validateScheduleState(state), state)
  assert.equal(validateScheduleEventTrigger(trigger({ filter: null })).filter, null)
  for (const filter of [{ a: undefined }, () => 1, Number.NaN]) {
    assert.throws(
      () => validateScheduleEventTrigger(trigger({ filter: filter as never })),
      (error: unknown) => error instanceof ValidationError,
    )
  }
  assert.equal(matchesScheduleEventFilter(undefined, { any: 1 }), true)
  assert.equal(matchesScheduleEventFilter({ a: { b: [1, true] } }, { a: { b: [1, true] } }), true)
  assert.equal(matchesScheduleEventFilter({ a: 1 }, { a: 2 }), false)
  assert.equal(matchesScheduleEventFilter([1, 2], [2, 1]), false)
  const oversized = trigger({ filter: { payload: 'x'.repeat(SCHEDULE_EVENT_FILTER_MAX_LENGTH) } })
  assert.throws(() => validateScheduleEventTrigger(oversized), /事件过滤条件过长/)
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [], eventTriggers: [oversized] }), /事件过滤条件过长/)
})

test('event triggers reject unsafe targets, wrong run sources and duplicate identities', () => {
  const unsafePolicy = trigger({
    target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, route, executionPolicy: { permissionPreset: 'danger-full-access', approvalPolicy: 'never' }, networkAllowlist: [] } as never,
  })
  assert.throws(
    () => validateScheduleEventTrigger(unsafePolicy),
    (error: unknown) => error instanceof ValidationError,
  )
  const namedWorktree = trigger({
    target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, route, worktree: { repository: '/repo', from: 'HEAD', name: 'x' }, networkAllowlist: [] } as never,
  })
  assert.throws(
    () => validateScheduleEventTrigger(namedWorktree),
    (error: unknown) => error instanceof ValidationError,
  )
  const sessionWorktree = trigger({ target: { kind: 'session', sessionId: 'session', worktree: { repository: '/repo', from: 'HEAD' } } as never })
  assert.throws(
    () => validateScheduleEventTrigger(sessionWorktree),
    (error: unknown) => error instanceof ValidationError,
  )
  const readonlyWorktree = trigger({
    target: {
      kind: 'new-session',
      model: { provider: 'p', model: 'm' },
      route,
      worktree: { repository: '/repo', from: 'HEAD' },
      executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
      networkAllowlist: [],
    },
  })
  assert.throws(
    () => validateScheduleEventTrigger(readonlyWorktree),
    (error: unknown) => error instanceof ScheduleInputError && /read-only|只读|Worktree/.test(error.message),
  )
  assert.throws(() => validateScheduleEventTrigger(trigger({ runs: [{ ...run, source: 'timer' }] })), /run source/)
  assert.throws(() => validateScheduleEventTrigger(trigger({ runs: [{ ...run, source: 'api' }] })), /run source/)
  assert.throws(() => validateScheduleEventTrigger(trigger({ runs: [run, run] })), /run identity/)
  assert.throws(
    () =>
      validateScheduleEventTrigger(trigger({ pendingLaunch: { runId: 'run-1', source: 'mcp-event', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' }, runs: [run] })),
    /pending launch identity/,
  )
  assert.throws(
    () => validateScheduleEventTrigger(trigger({ pendingLaunch: { runId: 'pending', source: 'timer', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' } })),
    /pending source/,
  )
  assert.throws(
    () => validateScheduleEventTrigger(trigger({ pendingLaunch: { runId: 'pending', occurrenceAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:01.000Z' } as never })),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => validateScheduleEventTrigger(trigger({ completedRuns: undefined as never })),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(() => validateScheduleEventTrigger(trigger({ serverName: ' mcp-server' })), /server name/)
  assert.throws(() => validateScheduleEventTrigger(trigger({ method: 'notifications/tools ' })), /method/)
  assert.throws(() => validateScheduleState({ revision: 1, tasks: [], eventTriggers: [trigger(), trigger()] }), /event trigger identity/)
})

test('event trigger targets accept session, new-session, command and script with shared rules', () => {
  const scope = { scopeId: 'scope', generation: 'gen' }
  const commandTarget = { kind: 'command', timeoutSeconds: 60, permissionPreset: 'read-only', networkAllowlist: [] }
  const scriptTarget = { kind: 'script', timeoutSeconds: 30, permissionPreset: 'workspace-write', networkAllowlist: [] }
  assert.doesNotThrow(() => parseDto(ScheduleEventTargetSchema, commandTarget))
  assert.doesNotThrow(() => parseDto(ScheduleEventTargetWishSchema, commandTarget))
  assert.doesNotThrow(() => parseDto(ScheduleEventTargetSchema, scriptTarget))
  assert.doesNotThrow(() => parseDto(ScheduleEventTargetWishSchema, scriptTarget))
  assert.doesNotThrow(() =>
    parseDto(ScheduleEventTargetSchema, {
      kind: 'new-session',
      model: { provider: 'p', model: 'm' },
      route,
      worktree: { repository: '/repo', from: 'HEAD', cleanupAfterDays: 7 },
      executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' },
      networkAllowlist: [],
    }),
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleEventTargetWishSchema, {
      kind: 'new-session',
      model: { provider: 'p', model: 'm' },
      worktree: { repository: '/repo', from: 'HEAD' },
      executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' },
    }),
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleEventTriggerCreateInput, {
      ...scope,
      projectId: 'project',
      target: commandTarget,
      title: 'Command event',
      prompt: 'echo hi',
      serverName: 'mcp-server',
      method: 'notifications/tools/list_changed',
    }),
  )
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', target: scriptTarget }))
  const commandTrigger = trigger({ target: commandTarget as never, prompt: 'echo hi' })
  const scriptTrigger = trigger({ target: scriptTarget as never, prompt: 'console.log(1)' })
  for (const eventTrigger of [commandTrigger, scriptTrigger]) {
    assert.doesNotThrow(() => validateScheduleEventTrigger(eventTrigger))
    const state = validateScheduleState({ revision: 1, tasks: [], eventTriggers: [eventTrigger] })
    assert.equal(state.eventTriggers?.[0]?.completedRuns, 0)
    assert.deepEqual(validateScheduleState(state), state)
    assert.doesNotThrow(() => parseDto(ScheduleDiskStateSchema, { revision: 1, tasks: [], eventTriggers: [eventTrigger] }))
  }
  assert.throws(() => validateScheduleEventTrigger(trigger({ target: commandTarget as never, prompt: ' echo hi ' })), /命令内容/)
  assert.throws(() => validateScheduleEventTrigger(trigger({ target: scriptTarget as never, prompt: ' console.log(1)' })), /脚本内容/)
  for (const target of [
    { ...commandTarget, worktree: { repository: '/repo', from: 'HEAD' } },
    { ...commandTarget, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
    { ...scriptTarget, cwd: 'scripts' },
    { ...scriptTarget, model: { provider: 'p', model: 'm' } },
    { ...scriptTarget, worktree: { repository: '/repo', from: 'HEAD' } },
    { ...scriptTarget, executionPolicy: { permissionPreset: 'read-only', approvalPolicy: 'never' } },
  ]) {
    assert.throws(
      () => parseDto(ScheduleEventTargetSchema, target),
      (error: unknown) => error instanceof ValidationError,
    )
    assert.throws(
      () => validateScheduleState({ revision: 1, tasks: [], eventTriggers: [trigger({ target: target as never })] }),
      (error: unknown) => error instanceof ValidationError,
    )
  }
})

test('event trigger policy only allows expiresAt/maxRuns and completedRuns stays bounded', () => {
  const scope = { scopeId: 'scope', generation: 'gen' }
  const valid = trigger({ policy: { expiresAt: '2027-01-01T00:00:00.000Z', maxRuns: 5 }, completedRuns: 2 })
  assert.doesNotThrow(() => validateScheduleEventTrigger(valid))
  assert.equal(validateScheduleState({ revision: 1, tasks: [], eventTriggers: [valid] }).eventTriggers?.[0]?.completedRuns, 2)
  assert.doesNotThrow(() => validateScheduleEventTrigger(trigger({ policy: {} })))
  assert.doesNotThrow(() => validateScheduleEventTrigger(trigger({ policy: { maxRuns: 1 } })))
  assert.doesNotThrow(() =>
    parseDto(ScheduleEventTriggerCreateInput, {
      ...scope,
      projectId: 'project',
      target: { kind: 'session', sessionId: 'session' },
      title: 'Title',
      prompt: 'Prompt',
      serverName: 'mcp-server',
      method: 'notification',
      policy: { expiresAt: '2027-01-01T00:00:00.000Z', maxRuns: 3 },
    }),
  )
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', policy: {} }))
  for (const policy of [
    { jitterSeconds: 1 },
    { overlap: 'skip' },
    { overlap: 'parallel' },
    { retry: { maxRetries: 1, backoffSeconds: 30 } },
    { maxRuns: 2, jitterSeconds: 0 },
    { expiresAt: '2026-02-30T00:00:00.000Z' },
    { maxRuns: 0 },
  ]) {
    assert.throws(() => validateScheduleEventTrigger(trigger({ policy: policy as never })), /policy|策略|Invalid request/)
    assert.throws(() => validateScheduleState({ revision: 1, tasks: [], eventTriggers: [trigger({ policy: policy as never })] }), /policy|策略|Invalid request/)
  }
  for (const completedRuns of [-1, 1.5, '0' as never]) {
    assert.throws(
      () => parseDto(ScheduleEventTriggerSchema, trigger({ completedRuns })),
      (error: unknown) => error instanceof ValidationError,
    )
  }
})

test('event trigger IPC schemas validate scope, wishes, filters and update patches', () => {
  const scope = { scopeId: 'scope', generation: 'gen' }
  const filter = { uri: 'file:///tmp/a' }
  const created = parseDto(ScheduleEventTriggerCreateInput, {
    ...scope,
    projectId: 'project',
    target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, worktree: { repository: '/repo', from: 'HEAD' } },
    title: 'Title',
    prompt: 'Prompt',
    serverName: 'mcp-server',
    method: 'notifications/resources/updated',
    filter,
  })
  assert.deepEqual(created.filter, filter)
  assert.doesNotThrow(() =>
    parseDto(ScheduleEventTriggerCreateInput, {
      ...scope,
      projectId: 'project',
      target: { kind: 'session', sessionId: 'session' },
      title: 'Title',
      prompt: 'Prompt',
      serverName: 'mcp-server',
      method: 'notifications/tools/list_changed',
      filter: null,
    }),
  )
  assert.throws(
    () =>
      parseDto(ScheduleEventTriggerCreateInput, {
        ...scope,
        projectId: 'project',
        target: { kind: 'session', sessionId: 'session' },
        title: 'Title',
        prompt: 'Prompt',
        serverName: 'mcp-server',
        method: 'notifications/tools/list_changed',
        extra: true,
      }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.doesNotThrow(() =>
    parseDto(ScheduleEventTriggerCreateInput, {
      ...scope,
      projectId: 'project',
      target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, executionPolicy: { permissionPreset: 'workspace-write', approvalPolicy: 'never' } },
      title: 'Title',
      prompt: 'Prompt',
      serverName: 'mcp-server',
      method: 'notification',
    }),
  )
  assert.throws(
    () =>
      parseDto(ScheduleEventTriggerCreateInput, {
        ...scope,
        projectId: 'project',
        target: { kind: 'new-session', model: { provider: 'p', model: 'm' }, executionPolicy: { permissionPreset: 'danger-full-access', approvalPolicy: 'never' } },
        title: 'Title',
        prompt: 'Prompt',
        serverName: 'mcp-server',
        method: 'notification',
      }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerListInput, { ...scope, projectId: 'project' }))
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', status: 'inactive', title: 'New' }))
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', clearFilter: true }))
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', filter: null }))
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', filter: { a: 1 }, clearFilter: false }))
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', filter: { a: 1 }, clearFilter: true }))
  assert.throws(
    () => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', clearFilter: 'yes' }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.throws(
    () => parseDto(ScheduleEventTriggerUpdateInput, { ...scope, projectId: 'project', id: 'trigger-1', status: 'paused' }),
    (error: unknown) => error instanceof ValidationError,
  )
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerDeleteInput, { ...scope, projectId: 'project', id: 'trigger-1' }))
  assert.doesNotThrow(() => parseDto(ScheduleEventTriggerSchema, trigger()))
  assert.ok(scheduleMethods.getScheduleEventTriggers.channel.includes('event-trigger'))
  assert.ok(scheduleMethods.createScheduleEventTrigger.channel.includes('event-trigger'))
  assert.ok(scheduleMethods.updateScheduleEventTrigger.channel.includes('event-trigger'))
  assert.ok(scheduleMethods.deleteScheduleEventTrigger.channel.includes('event-trigger'))
})
