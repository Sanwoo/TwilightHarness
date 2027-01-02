import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ScheduleHistoryRecord } from '@workspace/shared/schedules'
import { snapshotEnvelope } from '../src/storage/envelope.ts'
import { createScheduleRuntime } from '../src/automation/schedules/schedule-runtime.ts'
import { openScheduleServiceFixture, scheduleBaseNow } from './fixtures/schedule-service.ts'

const settle = async (check: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 1))
  }
  assert.fail('schedule reliability did not settle')
}

const quick = async <T>(promise: Promise<T>): Promise<T> => {
  const timeout = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('operation was blocked by slow external I/O')), 500)
    timer.unref()
  })
  return Promise.race([promise, timeout])
}

test('suspend during the final transact cannot arm a stale timer or re-enter drive', async () => {
  const timers = new Set<object>()
  const reports: unknown[] = []
  const now = Date.parse('2026-01-01T00:00:00.000Z')
  const task = {
    projectId: 'project',
    target: { kind: 'session' as const, sessionId: 'session-1' },
    record: { id: 'task-1', title: 'Timer race', prompt: 'Prompt', kind: 'every' as const, everySeconds: 3600, scheduledAt: '2026-01-01T01:00:00.000Z' },
    completedRuns: 0,
    status: 'active' as const,
    deliveries: [],
    earlierRecordsPruned: false,
    runs: [],
  }
  let suspendedDuringTransact = false
  const runtime: ReturnType<typeof createScheduleRuntime> = createScheduleRuntime({
    tasks: () => [task],
    eventTriggers: () => [],
    clock: {
      now: () => now,
      setTimer: (callback, delay) => {
        const token = { callback, delay } as unknown as ReturnType<typeof setTimeout>
        timers.add(token)
        return token
      },
      clearTimer: (timer) => {
        timers.delete(timer)
      },
    },
    transact: async (operation) => {
      const result = operation()
      if (typeof result === 'number' && !suspendedDuringTransact) {
        suspendedDuringTransact = true
        runtime.suspend()
      }
      return result
    },
    commit: async () => {},
    commitEvent: async () => {},
    resolve: async () => {
      throw new Error('unused')
    },
    report: (error) => reports.push(error),
  })
  try {
    runtime.requestDrive()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(suspendedDuringTransact, true)
    assert.equal(timers.size, 0, 'suspended context must not arm a timer after final transact')
    runtime.requestDrive()
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(reports.length, 0)
  } finally {
    await runtime.dispose()
  }
})

test('session batch delivery records failed runs for retry and commits every row before history writes fail safely', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const first = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'First', prompt: 'One', every_seconds: 60 })
  const second = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Second', prompt: 'Two', every_seconds: 60 })
  f.deliveryControl.fail = 'followup'
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(first.id).runs.length === 1 && f.task(second.id).runs.length === 1)
  for (const id of [first.id, second.id]) {
    assert.equal(f.task(id).status, 'active')
    assert.equal(f.task(id).record.scheduledAt, '2026-01-01T00:01:00.000Z')
    assert.deepEqual(f.task(id).deliveries, [])
    assert.equal(f.task(id).runs[0]!.status, 'failed')
    assert.equal(f.task(id).runs[0]!.reason, '投递失败')
    assert.equal(f.records().find((record) => record.scheduleId === id)?.status, 'failed')
  }
  f.deliveryControl.fail = undefined
  f.schedules.requestDrive()
  await settle(() => f.task(first.id).deliveries.length === 1 && f.task(second.id).deliveries.length === 1)
  for (const id of [first.id, second.id]) {
    assert.equal(f.task(id).status, 'active')
    assert.equal(f.task(id).record.scheduledAt, '2026-01-01T00:02:00.000Z')
    assert.equal(f.task(id).runs.length, 2)
    assert.equal(f.task(id).runs[0]!.status, 'launched')
    assert.equal(f.task(id).runs[0]!.messageId, f.task(id).deliveries[0]!.messageId)
  }
  assert.equal(f.records().filter((record) => record.status === 'failed').length, 2)
  assert.equal(f.records().filter((record) => record.status === 'launched').length, 2)

  const f2 = await openScheduleServiceFixture(context, { history: true })
  const third = await f2.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Third', prompt: 'Three', every_seconds: 60 })
  const fourth = await f2.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Fourth', prompt: 'Four', every_seconds: 60 })
  const originalCommit = f2.historyStore!.commit
  let failHistory = true
  f2.historyStore!.commit = (...args) => {
    if (failHistory) return Promise.reject(new Error('Snapshot exceeds limit'))
    return originalCommit(...args)
  }
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await settle(() => f2.task(third.id).deliveries.length === 1 && f2.task(fourth.id).deliveries.length === 1 && f2.task(third.id).runs.length === 1 && f2.task(fourth.id).runs.length === 1)
  assert.equal(f2.task(third.id).record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(f2.task(fourth.id).record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(f2.records().length, 0)
  failHistory = false
  f2.schedules.requestDrive()
  await settle(() => f2.records().length === 2)
  assert.equal(f2.task(third.id).deliveries.length, 1, 'restoring history must not redeliver sessions')
  assert.equal(f2.task(fourth.id).deliveries.length, 1)
  assert.equal(f2.task(third.id).runs.length, 1)
  assert.equal(f2.task(fourth.id).runs.length, 1)
  const thirdRecord = f2.records().find((record) => record.scheduleId === third.id)!
  assert.equal(thirdRecord.sessionId, 'session-1')
  assert.equal(thirdRecord.status, 'launched')
  assert.equal(thirdRecord.messageId, f2.task(third.id).deliveries[0]!.messageId)
})

test('reconcile backfills session timer run summaries stored on task.runs', async (context) => {
  const initial = {
    revision: 1,
    tasks: [
      {
        projectId: 'project',
        target: { kind: 'session' as const, sessionId: 'session-1' },
        record: { id: 'session-legacy', title: 'Legacy session', prompt: 'Prompt', kind: 'every' as const, everySeconds: 60, scheduledAt: '2026-01-01T01:00:00.000Z' },
        completedRuns: 0,
        status: 'active' as const,
        deliveries: [{ scheduledAt: '2026-01-01T00:00:00.000Z', deliveredAt: '2026-01-01T00:00:01.000Z', messageId: 'message-1', prompt: 'Prompt' }],
        earlierRecordsPruned: false,
        runs: [
          {
            runId: 'session-run',
            source: 'timer' as const,
            occurrenceAt: '2026-01-01T00:00:00.000Z',
            startedAt: '2026-01-01T00:00:01.000Z',
            status: 'launched' as const,
            sessionId: 'session-1',
            messageId: 'message-1',
          },
        ],
      },
    ],
    eventTriggers: [],
  }
  const f = await openScheduleServiceFixture(context, { history: true, initial })
  f.schedules.requestDrive()
  await settle(() => f.records().length === 1)
  const record = f.records()[0]!
  assert.equal(record.runId, 'session-run')
  assert.equal(record.scheduleId, 'session-legacy')
  assert.equal(record.sessionId, 'session-1')
  assert.equal(record.messageId, 'message-1')
})

test('history byte budget prunes oversized records below the DurableStore limit while retaining newest data', async (context) => {
  const base = Date.parse('2025-01-01T00:00:00.000Z')
  const hugePath = `/${'a'.repeat(20_000)}`
  const records = Array.from({ length: 650 }, (_, index): ScheduleHistoryRecord => {
    const instant = new Date(base + index * 1000).toISOString()
    const finished = new Date(base + index * 1000 + 500).toISOString()
    return {
      runId: `big-${index}`,
      projectId: 'project',
      scheduleId: 'schedule-1',
      originKind: 'schedule',
      title: 'Large',
      source: 'timer',
      occurrenceAt: instant,
      startedAt: instant,
      finishedAt: finished,
      status: 'launched',
      worktree: { path: hugePath, branch: 'branch' },
    }
  })
  const f = await openScheduleServiceFixture(context, { history: true, historyInitial: { revision: 1, records } })
  const archived = await f.schedules.updateRun({ projectId: 'project', runId: 'big-649', action: 'archive' })
  assert.ok(archived.archivedAt)
  const state = f.historyStore!.read()
  assert.ok(state.records.length < 650, 'oversized history must be pruned by byte budget')
  assert.ok(state.records.some((record) => record.runId === 'big-649'))
  assert.equal(
    state.records.some((record) => record.runId === 'big-0'),
    false,
  )
  const bytes = Buffer.byteLength(JSON.stringify(snapshotEnvelope(1, state)), 'utf8')
  assert.ok(bytes <= 12 * 1024 * 1024 + 1024, `history snapshot stays within safe byte budget (${bytes})`)
})

test('slow session followup does not block list/pause, and runtime dispose resolves without waiting for hanging I/O', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const schedule = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Slow timer', prompt: 'Prompt', every_seconds: 60 })
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  f.deliveryControl.wait = new Promise<void>((resolve) => {
    release = resolve
  })
  f.deliveryControl.waited = waitedResolve
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(waited)
  const listed = await quick(Promise.resolve(f.schedules.list({ projectId: 'project' })))
  assert.equal(listed.tasks.length, 1)
  await quick(f.schedules.pause({ projectId: 'project' }, schedule.id))
  assert.equal(f.task(schedule.id).status, 'inactive')
  release()
  await settle(() => f.task(schedule.id).runs.length === 1)
  assert.equal(f.task(schedule.id).status, 'inactive', 'pause during delivery is not overwritten')
  assert.equal(f.task(schedule.id).runs[0]!.status, 'skipped')
  assert.equal(f.task(schedule.id).runs[0]!.reason, '日程已停用')
  assert.equal(f.task(schedule.id).deliveries.length, 1)
  assert.equal(f.records()[0]!.status, 'skipped')

  const f2 = await openScheduleServiceFixture(context, { history: true })
  const hanging = await f2.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Hanging timer', prompt: 'Prompt', every_seconds: 60 })
  let releaseHanging!: () => void
  let waitedHangingResolve!: () => void
  const waitedHanging = new Promise<void>((resolve) => {
    waitedHangingResolve = resolve
  })
  f2.deliveryControl.wait = new Promise<void>((resolve) => {
    releaseHanging = resolve
  })
  f2.deliveryControl.waited = waitedHangingResolve
  f2.setNow(scheduleBaseNow + 60_000)
  f2.schedules.requestDrive()
  await quick(waitedHanging)
  const disposed = await quick(f2.schedules.dispose().then(() => true))
  assert.equal(disposed, true)
  releaseHanging()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f2.task(hanging.id).deliveries.length, 0, 'cancelled delivery must not commit after dispose')
  assert.equal(f2.task(hanging.id).runs.length, 0)
  assert.equal(f2.records().length, 0)
})

test('slow runNow and session event followup do not block management or dispose', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const manual = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Manual slow', prompt: 'Prompt', every_seconds: 60 })
  let releaseManual!: () => void
  let waitedManualResolve!: () => void
  const waitedManual = new Promise<void>((resolve) => {
    waitedManualResolve = resolve
  })
  f.deliveryControl.wait = new Promise<void>((resolve) => {
    releaseManual = resolve
  })
  f.deliveryControl.waited = waitedManualResolve
  const runPromise = f.schedules.runNow({ projectId: 'project' }, manual.id)
  await quick(waitedManual)
  const listed = await quick(Promise.resolve(f.schedules.list({ projectId: 'project' })))
  assert.equal(listed.tasks.length, 1)
  await quick(f.schedules.pause({ projectId: 'project' }, manual.id))
  const disposed = await quick(f.schedules.dispose().then(() => true))
  assert.equal(disposed, true)
  releaseManual()
  const run = await runPromise
  assert.equal(run.status, 'failed')
  assert.equal(f.task(manual.id).runs.length, 0)
  assert.equal(f.records().length, 0)

  let listener: ((event: { serverName: string; method: string; params: never }) => void) | undefined
  const source = {
    subscribe: (next: (event: { serverName: string; method: string; params: never }) => void) => {
      listener = next
      return () => {
        listener = undefined
      }
    },
  }
  const f2 = await openScheduleServiceFixture(context, { history: true, notifications: source as never })
  f2.schedules.requestDrive()
  const trigger = await f2.schedules.createEventTrigger({
    projectId: 'project',
    target: { kind: 'session', sessionId: 'session-1' },
    title: 'Slow event',
    prompt: 'Prompt',
    serverName: 'mcp-a',
    method: 'notifications/tools/list_changed',
  })
  let releaseEvent!: () => void
  let waitedEventResolve!: () => void
  const waitedEvent = new Promise<void>((resolve) => {
    waitedEventResolve = resolve
  })
  f2.deliveryControl.wait = new Promise<void>((resolve) => {
    releaseEvent = resolve
  })
  f2.deliveryControl.waited = waitedEventResolve
  listener!({ serverName: 'mcp-a', method: 'notifications/tools/list_changed', params: {} as never })
  await quick(waitedEvent)
  const triggers = await quick(Promise.resolve(f2.schedules.listEventTriggers({ projectId: 'project' })))
  assert.equal(triggers.eventTriggers.length, 1)
  const disposed2 = await quick(f2.schedules.dispose().then(() => true))
  assert.equal(disposed2, true)
  releaseEvent()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f2.trigger(trigger.id).runs.length, 0)
  assert.equal(f2.trigger(trigger.id).status, 'active')
  assert.equal(f2.records().length, 0)
})

test('title/prompt edits during timer delivery advance once, keep edited content, and receipt records the sent prompt snapshot', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const schedule = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Original title', prompt: 'Original prompt', every_seconds: 60 })
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  f.deliveryControl.wait = new Promise<void>((resolve) => {
    release = resolve
  })
  f.deliveryControl.waited = waitedResolve
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(waited)
  const current = f.task(schedule.id)
  await quick(f.schedules.update({ projectId: 'project' }, { id: schedule.id, expected: { record: current.record, target: current.target }, title: 'Edited title', prompt: 'Edited prompt' }))
  await assert.rejects(f.schedules.delete({ projectId: 'project' }, schedule.id), /投递中/)
  release()
  await settle(() => f.task(schedule.id).runs.length === 1)
  const task = f.task(schedule.id)
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(task.record.title, 'Edited title')
  assert.equal(task.record.prompt, 'Edited prompt')
  assert.equal(task.deliveries.length, 1)
  assert.equal(task.deliveries[0]!.prompt, 'Original prompt', 'receipt must record the prompt actually sent')
  assert.equal(task.runs[0]!.status, 'launched')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0]!.prompt, 'Original prompt')
  assert.equal(f.records().find((record) => record.scheduleId === schedule.id)?.status, 'launched')
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.delivered.length, 1, 'title/prompt editing must not redeliver the consumed occurrence')
  assert.equal(f.task(schedule.id).deliveries.length, 1)
  assert.equal(f.task(schedule.id).runs.length, 1)
})

test('title/prompt edits during one-shot runNow session delivery consume the schedule without later timer redelivery', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const once = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Once title', prompt: 'Once prompt', after_seconds: 60 })
  let release!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  f.deliveryControl.wait = new Promise<void>((resolve) => {
    release = resolve
  })
  f.deliveryControl.waited = waitedResolve
  const runPromise = f.schedules.runNow({ projectId: 'project' }, once.id)
  await quick(waited)
  const current = f.task(once.id)
  await quick(
    f.schedules.update({ projectId: 'project' }, { id: once.id, expected: { record: current.record, target: current.target }, title: 'Renamed while running', prompt: 'New prompt while running' }),
  )
  release()
  const run = await runPromise
  assert.equal(run.status, 'launched')
  const stored = f.task(once.id)
  assert.equal(stored.status, 'inactive', 'one-shot manual delivery must be consumed despite content editing')
  assert.equal(stored.record.title, 'Renamed while running')
  assert.equal(stored.record.prompt, 'New prompt while running')
  assert.equal(stored.runs.length, 1)
  assert.equal(stored.runs[0]!.status, 'launched')
  assert.equal(f.delivered.length, 1)
  assert.equal(f.delivered[0]!.prompt, 'Once prompt')
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.delivered.length, 1, 'timer must not run the consumed one-shot again')
  assert.equal(f.task(once.id).runs.length, 1)
})

test('flush failure records failed run/history and documents repeat delivery on retry', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const schedule = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Flush fail', prompt: 'Prompt', every_seconds: 60 })
  f.schedules.suspend()
  f.deliveryControl.fail = 'flush'
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await settle(() => f.task(schedule.id).runs.length === 1)
  assert.equal(f.task(schedule.id).status, 'active')
  assert.equal(f.task(schedule.id).record.scheduledAt, '2026-01-01T00:01:00.000Z')
  assert.equal(f.task(schedule.id).deliveries.length, 0)
  assert.equal(f.delivered.length, 1, 'followup was accepted before flush failed')
  assert.equal(f.task(schedule.id).runs[0]!.status, 'failed')
  assert.equal(f.task(schedule.id).runs[0]!.reason, '投递失败')
  assert.equal(f.records().find((record) => record.scheduleId === schedule.id)?.status, 'failed')
  f.deliveryControl.fail = undefined
  f.schedules.requestDrive()
  await settle(() => f.task(schedule.id).deliveries.length === 1)
  assert.equal(f.delivered.length, 2, 'flush/ack failure may repeat followup on retry; failure was still recorded')
  assert.equal(f.task(schedule.id).runs.length, 2)
  assert.equal(f.task(schedule.id).runs[0]!.status, 'launched')
  assert.equal(f.records().filter((record) => record.scheduleId === schedule.id).length, 2)
})

test('new-session preflight cancellation does not block dispose or commit a stale launch', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const record = await f.schedules.create(
    {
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
      },
    },
    { title: 'Preflight hang', prompt: 'Prompt', after_seconds: 5 },
  )
  let releasePreflight!: (ok: boolean) => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let preflightSignal: AbortSignal | undefined
  let launches = 0
  f.doubles.preflight = (request) => {
    preflightSignal = request.signal
    waitedResolve()
    return new Promise((resolve, reject) => {
      releasePreflight = (ok) => (ok ? resolve({ ok: true }) : reject(new Error('aborted preflight')))
    })
  }
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  f.setNow(scheduleBaseNow + 5000)
  f.schedules.requestDrive()
  await quick(waited)
  assert.ok(preflightSignal && !preflightSignal.aborted)
  const disposed = await quick(f.schedules.dispose().then(() => true))
  assert.equal(disposed, true, 'hanging preflight must not block dispose')
  assert.equal(preflightSignal.aborted, true)
  releasePreflight(false)
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(launches, 0)
  assert.equal(f.task(record.id).pendingLaunch, undefined)
  assert.equal(f.task(record.id).runs.length, 0)
  assert.equal(f.task(record.id).status, 'active')
  assert.equal(f.records().length, 0)
})

test('suspend detaches a hanging preflight drive so resume can finish the occurrence and discard the old preflight', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const record = await f.schedules.create(
    {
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
      },
    },
    { title: 'Suspend preflight', prompt: 'Prompt', after_seconds: 5 },
  )
  let calls = 0
  let releaseFirst!: () => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let firstSignal: AbortSignal | undefined
  let launches = 0
  f.doubles.preflight = async (request) => {
    calls++
    if (calls === 1) {
      firstSignal = request.signal
      waitedResolve()
      await new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      return { ok: true }
    }
    return { ok: true }
  }
  f.doubles.launch = async (_request, pending) => {
    launches++
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  f.setNow(scheduleBaseNow + 5000)
  f.schedules.requestDrive()
  await quick(waited)
  f.schedules.suspend()
  assert.equal(firstSignal?.aborted, true)
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  assert.equal(launches, 1)
  assert.equal(f.task(record.id).status, 'inactive')
  assert.equal(f.task(record.id).pendingLaunch, undefined)
  releaseFirst()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(launches, 1, 'old preflight must not launch or commit after resume')
  assert.equal(f.task(record.id).runs.length, 1)
  assert.equal(f.records().length, 1)
})

test('dispose waits for an in-flight new-session launch to settle and leaves pendingLaunch for recovery', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const record = await f.schedules.create(
    {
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
      },
    },
    { title: 'Launch wait', prompt: 'Prompt', after_seconds: 5 },
  )
  let releaseLaunch!: (result: { taskId: string; sessionId: string }) => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let launchSignal: AbortSignal | undefined
  f.doubles.launch = (request, _pending) => {
    launchSignal = request.signal
    waitedResolve()
    return new Promise((resolve) => {
      releaseLaunch = resolve
    })
  }
  f.setNow(scheduleBaseNow + 5000)
  f.schedules.requestDrive()
  await quick(waited)
  const pending = f.task(record.id).pendingLaunch!
  let disposed = false
  const disposePromise = f.schedules.dispose().then(() => {
    disposed = true
  })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(disposed, false, 'dispose must wait for an in-flight create to settle')
  assert.equal(launchSignal?.aborted, true)
  releaseLaunch({ taskId: pending.runId, sessionId: `session-${pending.runId}` })
  await quick(disposePromise)
  assert.equal(disposed, true)
  assert.equal(f.task(record.id).pendingLaunch?.runId, pending.runId, 'cancelled launch leaves pending intent for startup recovery')
  assert.equal(f.task(record.id).runs.length, 0)
  assert.equal(f.records().length, 0)
})

test('suspended in-flight new-session launch is reconciled on resume without treating incomplete tasks as launched', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const record = await f.schedules.create(
    {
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
      },
    },
    { title: 'Suspend launch', prompt: 'Prompt', after_seconds: 5 },
  )
  let releaseLaunch!: (result: { taskId: string; sessionId: string }) => void
  let waitedResolve!: () => void
  const waited = new Promise<void>((resolve) => {
    waitedResolve = resolve
  })
  let launchSignal: AbortSignal | undefined
  f.doubles.launch = (request) => {
    launchSignal = request.signal
    waitedResolve()
    return new Promise((resolve) => {
      releaseLaunch = resolve
    })
  }
  f.setNow(scheduleBaseNow + 5000)
  f.schedules.requestDrive()
  await quick(waited)
  const pending = f.task(record.id).pendingLaunch!
  f.schedules.suspend()
  assert.equal(launchSignal?.aborted, true)
  releaseLaunch({ taskId: pending.runId, sessionId: 'session-late' })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(f.task(record.id).runs.length, 0)
  assert.equal(f.task(record.id).pendingLaunch?.runId, pending.runId)
  f.doubles.inspect = (taskId) => (taskId === pending.runId ? { exists: true, taskId, sessionId: 'session-late', phase: 'running', complete: true } : { exists: false })
  f.schedules.requestDrive()
  await settle(() => f.task(record.id).runs.length === 1)
  assert.equal(f.task(record.id).pendingLaunch, undefined)
  assert.equal(f.task(record.id).runs[0]!.status, 'launched')
  assert.equal(f.task(record.id).runs[0]!.taskId, pending.runId)
  assert.equal(f.task(record.id).runs[0]!.sessionId, 'session-late')
  assert.equal(f.records().find((entry) => entry.runId === pending.runId)?.status, 'launched')

  const incomplete = await f.schedules.create(
    {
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
      },
    },
    { title: 'Incomplete launch', prompt: 'Prompt', every_seconds: 3600 },
  )
  f.schedules.suspend()
  await f.store.commit(
    f.store.revision(),
    () => {},
    (state) => ({
      ...state,
      revision: state.revision + 1,
      tasks: state.tasks.map((task) =>
        task.record.id === incomplete.id
          ? { ...task, pendingLaunch: { runId: 'partial-run', source: 'timer' as const, occurrenceAt: '2026-01-01T00:00:05.000Z', startedAt: '2026-01-01T00:00:05.000Z' } }
          : task,
      ),
    }),
  )
  f.doubles.inspect = (taskId) => (taskId === 'partial-run' ? { exists: true, taskId, phase: 'ready', complete: false } : { exists: false })
  f.setNow(scheduleBaseNow + 10_000)
  f.schedules.requestDrive()
  await settle(() => f.task(incomplete.id).runs.length === 1)
  assert.equal(f.task(incomplete.id).pendingLaunch, undefined)
  assert.equal(f.task(incomplete.id).runs[0]!.status, 'failed')
  assert.equal(f.task(incomplete.id).runs[0]!.reason, '启动中断')
  assert.match(f.task(incomplete.id).runs[0]!.detail ?? '', /未完成/)
})

test('new-session timer preflight race with manual runNow preserves manual pendingLaunch without overwriting or orphan launch', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  let releaseTimerPreflight!: () => void
  let timerPreflightStartedResolve!: () => void
  const timerPreflightStarted = new Promise<void>((resolve) => {
    timerPreflightStartedResolve = resolve
  })
  let preflightCalls = 0
  f.doubles.preflight = async () => {
    preflightCalls++
    if (preflightCalls === 1) {
      timerPreflightStartedResolve()
      await new Promise<void>((resolve) => {
        releaseTimerPreflight = resolve
      })
    }
    return { ok: true }
  }
  let releaseManualLaunch!: () => void
  let manualLaunchStartedResolve!: () => void
  const manualLaunchStarted = new Promise<void>((resolve) => {
    manualLaunchStartedResolve = resolve
  })
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    if (pending.source === 'manual') {
      manualLaunchStartedResolve()
      await new Promise<void>((resolve) => {
        releaseManualLaunch = resolve
      })
    }
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const record = await f.schedules.create(
    {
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
      },
    },
    { title: 'Timer manual race', prompt: 'Prompt', after_seconds: 60 },
  )
  f.schedules.suspend()
  f.setNow(scheduleBaseNow + 60_000)
  f.schedules.requestDrive()
  await quick(timerPreflightStarted)
  const manualPromise = f.schedules.runNow({ projectId: 'project' }, record.id)
  await quick(manualLaunchStarted)
  const manualPending = f.task(record.id).pendingLaunch!
  assert.equal(manualPending.source, 'manual')
  await assert.rejects(f.schedules.runNow({ projectId: 'project' }, record.id), /启动中|稍后/)
  releaseTimerPreflight()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(launches, 1, 'timer must not overwrite or duplicate the manual launch')
  assert.equal(f.task(record.id).pendingLaunch?.runId, manualPending.runId)
  assert.equal(f.task(record.id).runs.length, 0, 'timer aborted without writing a skipped run')
  releaseManualLaunch()
  const manualRun = await manualPromise
  assert.equal(manualRun.status, 'launched')
  await settle(() => f.task(record.id).pendingLaunch === undefined && f.task(record.id).runs.length === 1)
  assert.equal(f.task(record.id).status, 'inactive')
  assert.equal(f.task(record.id).runs[0]!.source, 'manual')
  assert.equal(launches, 1)
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(launches, 1)
  assert.equal(f.task(record.id).runs.length, 1)
})

test('manual runNow preflight race sees timer pendingLaunch and skips without clearing it', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  let releaseManualPreflight!: () => void
  let manualPreflightStartedResolve!: () => void
  const manualPreflightStarted = new Promise<void>((resolve) => {
    manualPreflightStartedResolve = resolve
  })
  let preflightCalls = 0
  f.doubles.preflight = async () => {
    preflightCalls++
    if (preflightCalls === 1) {
      manualPreflightStartedResolve()
      await new Promise<void>((resolve) => {
        releaseManualPreflight = resolve
      })
    }
    return { ok: true }
  }
  let releaseTimerLaunch!: () => void
  let timerLaunchStartedResolve!: () => void
  const timerLaunchStarted = new Promise<void>((resolve) => {
    timerLaunchStartedResolve = resolve
  })
  let launches = 0
  f.doubles.launch = async (_request, pending) => {
    launches++
    if (pending.source === 'timer') {
      timerLaunchStartedResolve()
      await new Promise<void>((resolve) => {
        releaseTimerLaunch = resolve
      })
    }
    return { taskId: pending.runId, sessionId: `session-${pending.runId}` }
  }
  const record = await f.schedules.create(
    {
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
      },
    },
    { title: 'Manual timer race', prompt: 'Prompt', every_seconds: 60 },
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  f.setNow(scheduleBaseNow + 60_000)
  const manualPromise = f.schedules.runNow({ projectId: 'project' }, record.id)
  await quick(manualPreflightStarted)
  f.schedules.requestDrive()
  await quick(timerLaunchStarted)
  const timerPending = f.task(record.id).pendingLaunch!
  assert.equal(timerPending.source, 'timer')
  releaseManualPreflight()
  const manualRun = await manualPromise
  assert.equal(manualRun.status, 'skipped')
  assert.equal(manualRun.reason, '日程重叠')
  assert.equal(f.task(record.id).pendingLaunch?.runId, timerPending.runId, 'manual skip must not clear timer pendingLaunch')
  assert.equal(f.task(record.id).runs.length, 1)
  assert.equal(f.task(record.id).runs[0]!.source, 'manual')
  assert.equal(f.task(record.id).runs[0]!.status, 'skipped')
  releaseTimerLaunch()
  await settle(() => f.task(record.id).pendingLaunch === undefined && f.task(record.id).runs.length === 2)
  const task = f.task(record.id)
  assert.equal(launches, 1)
  assert.equal(
    task.runs.some((run) => run.source === 'timer' && run.status === 'launched'),
    true,
  )
  assert.equal(task.status, 'active')
  assert.equal(task.record.scheduledAt, '2026-01-01T00:02:00.000Z')
  assert.equal(task.completedRuns, 1, 'manual race skip does not count; timer launch counts once')
  f.schedules.requestDrive()
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(launches, 1)
})

test('runNow session reservation releases after delivery failure and suspend, and dispose settles an in-flight run', async (context) => {
  const f = await openScheduleServiceFixture(context, { history: true })
  const schedule = await f.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Reservation failure', prompt: 'Prompt', every_seconds: 3600 })
  f.deliveryControl.fail = 'followup'
  const failed = await f.schedules.runNow({ projectId: 'project' }, schedule.id)
  assert.equal(failed.status, 'failed')
  assert.equal(f.task(schedule.id).runs.length, 1)
  f.deliveryControl.fail = undefined
  const recovered = await f.schedules.runNow({ projectId: 'project' }, schedule.id)
  assert.equal(recovered.status, 'launched', 'reservation must release after a failed run')
  assert.equal(f.delivered.length, 1)

  const second = await openScheduleServiceFixture(context, { history: true })
  const blocked = await second.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Reservation suspend', prompt: 'Prompt', every_seconds: 3600 })
  const waited = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  second.deliveryControl.wait = release.promise
  second.deliveryControl.waited = (): void => waited.resolve()
  const pendingRun = second.schedules.runNow({ projectId: 'project' }, blocked.id)
  await quick(waited.promise)
  second.schedules.suspend()
  release.resolve()
  const canceledRun = await quick(pendingRun)
  assert.equal(canceledRun.status, 'failed')
  assert.equal(canceledRun.reason, '运行时已停止')
  assert.equal(second.task(blocked.id).runs.length, 0)
  assert.equal(second.records().length, 0)
  second.deliveryControl.wait = undefined
  second.deliveryControl.waited = undefined
  second.schedules.requestDrive()
  const resumedRun = await quick(second.schedules.runNow({ projectId: 'project' }, blocked.id))
  assert.equal(resumedRun.status, 'launched', 'suspend must clear run reservations')

  const third = await openScheduleServiceFixture(context, { history: true })
  const disposeSchedule = await third.schedules.createSession({ projectId: 'project', sessionId: 'session-1' }, { title: 'Reservation dispose', prompt: 'Prompt', every_seconds: 3600 })
  const disposeWaited = Promise.withResolvers<void>()
  const disposeRelease = Promise.withResolvers<void>()
  third.deliveryControl.wait = disposeRelease.promise
  third.deliveryControl.waited = (): void => disposeWaited.resolve()
  const disposeRun = third.schedules.runNow({ projectId: 'project' }, disposeSchedule.id)
  await quick(disposeWaited.promise)
  const disposed = await quick(third.schedules.dispose().then(() => true))
  assert.equal(disposed, true)
  disposeRelease.resolve()
  const afterDispose = await quick(disposeRun)
  assert.equal(afterDispose.status, 'failed')
  assert.equal(afterDispose.reason, '运行时已停止')
})

test('missing newSession runtime marks due new-session schedules failed once and does not busy-loop arm a zero-delay timer', async (context) => {
  const scheduledAt = '2026-01-01T00:01:00.000Z'
  const f = await openScheduleServiceFixture(context, {
    history: true,
    newSession: false,
    initial: {
      revision: 1,
      tasks: [
        {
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
            networkAllowlist: [],
          },
          record: { id: 'no-runtime', title: 'No runtime', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt },
          completedRuns: 0,
          status: 'active',
          deliveries: [],
          earlierRecordsPruned: false,
          runs: [],
        },
      ],
      eventTriggers: [],
    },
  })
  f.setNow(Date.parse(scheduledAt))
  f.schedules.requestDrive()
  await settle(() => f.task('no-runtime').runs.length === 1)
  const task = f.task('no-runtime')
  assert.equal(task.status, 'inactive')
  assert.equal(task.retryState, undefined)
  assert.equal(task.runs[0]!.status, 'failed')
  assert.equal(task.runs[0]!.reason, '执行器不可用')
  assert.equal(f.timers.size, 0, 'no active schedules remain to arm a busy timer')
  assert.equal(f.records().find((record) => record.scheduleId === 'no-runtime')?.reason, '执行器不可用')
})
