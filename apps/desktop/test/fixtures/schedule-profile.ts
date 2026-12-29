import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { modelRouteState } from '../../src/kernel/policy/index.ts'
import { createSchedules } from '../../src/automation/schedules/schedule-host.ts'
import type { ProcessHost } from '../../src/platform/process/process-host.ts'
import type { ProfileResources } from '../../src/app/profile-resources.ts'
import type { ScheduleNotificationSource } from '../../src/automation/schedules/schedule-runtime.ts'
import { openInboxProfile } from './inbox.ts'
import { createTestProject } from './projects.ts'

export const openScheduleProfileFixture = async (context: TestContext, options: { allowFakeModel?: boolean; notifications?: ScheduleNotificationSource; processHost?: ProcessHost } = {}) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-schedule-profile-'))
  const opened = await openInboxProfile(directory)
  context.after(async () => {
    await opened.close()
    await rm(directory, { recursive: true, force: true })
  })
  const { resources, controller } = opened
  const { project, folder } = await createTestProject(resources, directory, 'ScheduleProfile')
  await resources.permissions({
    ...resources.scope,
    projectId: project.id,
    expectedRevision: resources.revision(),
    permissions: { fileAccess: true, modelSend: true, browserAccess: false },
  })
  const model = { provider: 'local', model: 'm1' }
  const provider = (baseURL = 'https://local.invalid/v1') => ({
    id: 'local',
    name: 'Local',
    baseURL,
    api: 'openai-completions' as const,
    models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
  })
  await resources.models.save({ ...resources.scope, provider: provider(), key: 'local-key' })
  await resources.models.select(model)
  resources.models.prepare = async (selection) => resources.models.resolve(selection)
  let now = Date.parse('2026-01-01T00:00:00.000Z')
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const clock = {
    now: () => now,
    setTimer: (callback: () => void, delay: number) => {
      const timer = { callback, delay } as unknown as ReturnType<typeof setTimeout>
      timers.add(timer)
      return timer
    },
    clearTimer: (timer: ReturnType<typeof setTimeout>) => {
      timers.delete(timer)
    },
  }
  if (options.processHost) resources.processHost = options.processHost
  const schedules = createSchedules(resources, {
    clock,
    allowFakeModel: options.allowFakeModel ?? true,
    maintenance: { disabled: true },
    ...(options.notifications ? { notifications: options.notifications } : {}),
    ...(options.processHost ? { processHost: options.processHost } : {}),
  })
  resources.schedules = schedules
  context.after(async () => {
    await schedules.dispose()
  })
  const route = () => modelRouteState(resources.models.view().providers, resources.models.planSelection(model).route)
  const setProvider = async (baseURL: string): Promise<void> => {
    await resources.models.save({ ...resources.scope, provider: provider(baseURL), key: 'local-key' })
  }
  return { directory, resources, controller, project, folder, model, route, provider, setProvider, schedules, clock, setNow: (value: number) => (now = value), now: () => now }
}

export const installWorktreeStub = (resources: ProfileResources) => {
  const calls: string[] = []
  resources.worktrees = {
    prepare: async () => {
      throw new Error('stub worktrees prepare should not be called unless overridden')
    },
    inspect: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    leave: async () => ({ cwd: null, worktree: null, status: 'none', message: '' }),
    remove: async (taskId) => {
      calls.push(taskId)
      return { removed: true }
    },
  }
  return calls
}
