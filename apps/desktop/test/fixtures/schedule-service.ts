import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { InboxSource } from '@workspace/shared/sessions'
import type { ScheduleEventTrigger, ScheduleHistoryState, ScheduleState, ScheduleTask } from '@workspace/shared/schedules'
import { validateSchedules } from '../../src/automation/schedules/schedule-storage.ts'
import { openScheduleHistoryStorage } from '../../src/automation/schedules/schedule-history-storage.ts'
import { createScheduleService, type Schedules } from '../../src/automation/schedules/schedule-service.ts'
import type {
  ScheduleCommandRuntime,
  ScheduleDeliveryRequest,
  ScheduleNewSessionRequest,
  ScheduleNotificationSource,
  SchedulePreflightResult,
  ScheduleRunInspection,
  ScheduleScriptRuntime,
} from '../../src/automation/schedules/schedule-runtime.ts'
import { openDurableStore } from '../../src/storage/durable-store.ts'
import { snapshotEnvelope } from '../../src/storage/envelope.ts'

export const scheduleBaseNow = Date.parse('2026-01-01T00:00:00.000Z')
export const scheduleModel = { provider: 'p', model: 'm' }
export const scheduleRoute = {
  provider: 'p',
  model: 'm',
  baseURL: 'https://example.invalid/v1',
  api: 'openai-completions' as const,
  summary: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const },
}
export const scheduleNewSessionTarget = { kind: 'new-session' as const, model: scheduleModel, route: scheduleRoute, networkAllowlist: [] }
export const scheduleSessionTarget = { kind: 'session' as const, sessionId: 'session-1' }

export interface ScheduleRuntimeDoubles {
  preflight: (request: ScheduleNewSessionRequest) => Promise<SchedulePreflightResult>
  launch: (request: ScheduleNewSessionRequest, pending: { runId: string; occurrenceAt: string; startedAt: string; source?: string }) => Promise<{ taskId: string; sessionId: string }>
  inspect: (taskId: string) => ScheduleRunInspection
}

export interface DeliveredSessionMessage {
  projectId: string
  sessionId: string
  source: InboxSource
  prompt: string
  text: string
}

export const openScheduleServiceFixture = async (
  context: TestContext,
  options: {
    initial?: ScheduleState
    history?: boolean
    historyInitial?: ScheduleHistoryState
    doubles?: Partial<ScheduleRuntimeDoubles>
    command?: ScheduleCommandRuntime
    script?: ScheduleScriptRuntime
    newSession?: boolean
    notifications?: ScheduleNotificationSource
    eventServerExists?: (serverName: string) => boolean
    projectExists?: (projectId: string) => boolean
    report?: (error: unknown) => void
  } = {},
) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-service-'))
  const store = await openDurableStore({
    directory,
    name: 'schedules',
    limit: 2 * 1024 * 1024,
    initial: options.initial ?? { revision: 0, tasks: [], eventTriggers: [] },
    validate: validateSchedules,
  })
  if (options.historyInitial) await writeFile(join(directory, 'schedule-history.json'), Buffer.from(JSON.stringify(snapshotEnvelope(1, options.historyInitial))))
  const historyStore = options.history === false ? undefined : await openScheduleHistoryStorage(directory, () => {})
  let now = scheduleBaseNow
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const delivered: DeliveredSessionMessage[] = []
  const reports: unknown[] = []
  const deliveryControl: { fail?: 'resolve' | 'followup' | 'flush' | undefined; wait?: Promise<void> | undefined; waited?: (() => void) | undefined } = {}
  const doubles: ScheduleRuntimeDoubles = {
    preflight: async () => ({ ok: true }),
    launch: async (_request, pending) => ({ taskId: pending.runId, sessionId: `session-${pending.runId}` }),
    inspect: () => ({ exists: false }),
    ...options.doubles,
  }
  const newSession = {
    preflight: (request: ScheduleNewSessionRequest) => doubles.preflight(request),
    launch: (request: ScheduleNewSessionRequest, pending: { runId: string; occurrenceAt: string; startedAt: string; source?: string }) => doubles.launch(request, pending),
    inspect: (taskId: string) => doubles.inspect(taskId),
  }
  const schedules: Schedules = createScheduleService(store, {
    guard: () => {},
    assertProject: () => {},
    assertTarget: () => {},
    clock: {
      now: () => now,
      setTimer: (callback, delay) => {
        const timer = { callback, delay } as unknown as ReturnType<typeof setTimeout>
        timers.add(timer)
        return timer
      },
      clearTimer: (timer) => {
        timers.delete(timer)
      },
    },
    resolve: async (request: ScheduleDeliveryRequest) => {
      if (deliveryControl.fail === 'resolve') throw new Error('delivery resolve failed')
      return {
        followup: async (_messageId, text) => {
          if (deliveryControl.wait) {
            deliveryControl.waited?.()
            await deliveryControl.wait
          }
          if (deliveryControl.fail === 'followup') throw new Error('delivery followup failed')
          delivered.push({ projectId: request.projectId, sessionId: request.target.sessionId, source: request.source, prompt: request.prompt, text })
          return { requestId: 'request', messageId: `message-${delivered.length}`, acceptedAt: now, revision: 1 }
        },
        flush: async () => {
          if (deliveryControl.fail === 'flush') throw new Error('delivery flush failed')
        },
      }
    },
    ...(options.newSession === false ? {} : { newSession }),
    ...(options.command ? { command: options.command } : {}),
    ...(options.script ? { script: options.script } : {}),
    ...(options.notifications ? { notifications: options.notifications } : {}),
    ...(options.eventServerExists ? { eventServerExists: options.eventServerExists } : {}),
    ...(options.projectExists ? { projectExists: options.projectExists } : {}),
    ...(historyStore
      ? {
          historyStore,
          worktreeSnapshot: (taskId, cleanupAfterDays) =>
            taskId ? { path: `/worktrees/${taskId}`, branch: `tw-${taskId}`, ...(cleanupAfterDays !== undefined ? { cleanupAfterDays } : {}) } : undefined,
        }
      : {}),
    report: (error) => {
      reports.push(error)
      options.report?.(error)
    },
  })
  context.after(async () => {
    await schedules.dispose()
    await store.close()
    await historyStore?.close().catch(() => {})
    await rm(directory, { recursive: true, force: true })
  })
  return {
    store,
    historyStore,
    schedules,
    doubles,
    delivered,
    reports,
    deliveryControl,
    directory,
    timers,
    setNow: (value: number): void => {
      now = value
    },
    task: (id?: string): ScheduleTask => {
      const row: ScheduleTask | undefined = store.read().tasks.find((entry) => (id ? entry.record.id === id : true)) ?? store.read().tasks[0]
      if (!row) throw new Error('Missing schedule task')
      return row
    },
    trigger: (id?: string): ScheduleEventTrigger => {
      const row: ScheduleEventTrigger | undefined = store.read().eventTriggers.find((entry) => (id ? entry.id === id : true)) ?? store.read().eventTriggers[0]
      if (!row) throw new Error('Missing event trigger')
      return row
    },
    records: (projectId?: string) => (historyStore?.read().records ?? []).filter((record) => !projectId || record.projectId === projectId),
  }
}
