import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { ModelReasoningCapability } from '@workspace/shared/capabilities'
import type { ScheduleEventTrigger, ScheduleTask } from '@workspace/shared/schedules'
import { ScheduleEventTriggerEditor } from '../../src/automation/schedule-event-trigger-editor.tsx'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import type { DesktopBridge } from '@workspace/shared/shell'
import type { SessionEntry } from '@workspace/shared/sessions'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, localSnapshot, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'schedule-new', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
const route = {
  provider: 'local',
  model: 'm1',
  baseURL: 'https://local.invalid/v1',
  api: 'openai-completions' as const,
  summary: { provider: 'local', model: 'm1', baseURL: 'https://local.invalid/v1', api: 'openai-completions' as const },
}
const session: SessionEntry = {
  id: scope.conversationId,
  projectId: scope.projectId,
  rootTaskId: scope.taskId,
  taskId: scope.taskId,
  taskVersion: 1,
  title: 'Session',
  titleSource: 'manual',
  pinned: false,
  archived: false,
  order: 1,
  updatedAt: 1,
  observed: '',
  seen: '',
  local: true,
  draft: false,
  blank: false,
  status: '',
  completion: '',
  unread: false,
  needsAttention: false,
}
const resultSession: SessionEntry = { ...session, id: 'result-session', rootTaskId: 'result-task', taskId: 'result-task', title: 'Result Session', order: 2 }
const newSessionTask = (overrides: Partial<ScheduleTask> & Pick<ScheduleTask, 'record'>): ScheduleTask => ({
  projectId: scope.projectId,
  target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route, networkAllowlist: [] },
  completedRuns: 0,
  status: 'active',
  deliveries: [],
  earlierRecordsPruned: false,
  runs: [],
  ...overrides,
})

test('project-level schedule view lists new-session schedules, exposes run recovery actions and creates a one-shot worktree schedule', async () => {
  const listed: unknown[] = []
  const creates: unknown[] = []
  const paused: unknown[] = []
  const reconfirmed: unknown[] = []
  const activeTask = newSessionTask({
    record: { id: 'active-new', title: 'Active New', prompt: 'Run periodically', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    runs: [
      {
        runId: 'r1',
        source: 'timer',
        occurrenceAt: '2025-12-31T23:59:00.000Z',
        startedAt: '2025-12-31T23:59:01.000Z',
        status: 'launched',
        taskId: 'result-task',
        sessionId: 'result-session',
        detail: '最新运行详情',
      },
      {
        runId: 'r0',
        source: 'timer',
        occurrenceAt: '2025-12-31T23:58:00.000Z',
        startedAt: '2025-12-31T23:58:01.000Z',
        status: 'failed',
        reason: '旧失败原因',
        detail: '旧失败详情',
        taskId: 'missing-task',
        sessionId: 'missing-session',
      },
    ],
  })
  const pausedTask = newSessionTask({
    record: { id: 'paused-new', title: 'Paused New', prompt: 'Run periodically', kind: 'every', everySeconds: 60, scheduledAt: '2025-12-31T23:59:00.000Z' },
    status: 'inactive',
    runs: [],
  })
  const failedTask = newSessionTask({
    record: { id: 'failed-new', title: 'Failed New', prompt: 'Run once', kind: 'at', scheduledAt: '2025-12-31T23:59:00.000Z' },
    status: 'inactive',
    runs: [
      {
        runId: 'r2',
        source: 'timer',
        occurrenceAt: '2025-12-31T23:59:00.000Z',
        startedAt: '2025-12-31T23:59:01.000Z',
        status: 'failed',
        reason: '模型路由已变化',
        detail: '端点变化',
        taskId: 'missing-task',
        sessionId: 'missing-session',
      },
    ],
  })
  const fixture = mountBrowserTest({
    getSchedules: async (input) => {
      listed.push(input)
      return { revision: 1, eventTriggers: [], tasks: [activeTask, pausedTask, failedTask] }
    },
    createSchedule: async (input) => {
      creates.push(input)
      return {
        id: 'created',
        title: input.request.title,
        prompt: input.request.prompt,
        kind: 'after',
        afterSeconds: input.request.after_seconds ?? 60,
        scheduledAt: '2026-01-01T00:01:00.000Z',
      } as never
    },
    pauseSchedule: async (input) => {
      paused.push(input)
      return activeTask.record
    },
    reconfirmSchedule: async (input) => {
      reconfirmed.push(input)
      return failedTask.record
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session, resultSession] } } })
      useLocalView.setState({
        snapshot: localSnapshot(scope, {
          projects: [
            {
              id: scope.projectId,
              name: 'Schedule Project',
              folder: { grantId: 'grant', name: 'Schedule Project', path: '/tmp/schedule-project' },
              permissions: { fileAccess: true },
              networkAllowlist: [],
              files: [],
              grants: [{ id: 'grant', name: 'Schedule Project', active: true }],
            },
          ],
          models: {
            selection: { provider: 'local', model: 'm1' },
            providers: [
              {
                id: 'local',
                name: 'Local',
                baseURL: 'https://local.invalid/v1',
                api: 'openai-completions',
                models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text'], reasoning: false }],
                hasKey: true,
                catalog: { revision: 0, status: 'ready', updatedAt: 1, error: null, models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text'], reasoning: false }] },
              },
            ],
          },
        }),
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    expect((listed.at(-1) as { projectId?: string }).projectId).toBe(scope.projectId)
    expect(document.body.textContent).toContain('目标：新建会话')
    expect(document.body.textContent).toContain('Schedule Project')
    expect(document.body.textContent).toContain('模型 local/m1')
    expect(document.body.textContent).toContain('模型路由已变化')
    expect(document.body.textContent).toContain('端点变化')
    expect(document.body.textContent).toContain('更早运行记录 · 1')
    const disclosure = [...document.querySelectorAll<HTMLElement>('[data-disclosure]')].find((node) => node.textContent?.includes('更早运行记录'))!
    await act(async () => {
      disclosure.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')!.click()
    })
    await settleBrowserTest()
    expect((document.body.textContent?.match(/最新运行详情/g) ?? []).length).toBe(1)
    expect(document.body.textContent).toContain('旧失败详情')
    await expect.element(page.getByRole('button', { name: '结果会话不可用', exact: true }).first()).toBeDisabled()
    await expect.element(page.getByRole('button', { name: /打开结果会话 · Result Session/ })).toBeEnabled()

    await clickButton(/^暂停日程 /)
    expect(paused).toHaveLength(1)
    expect(paused[0]).toMatchObject({ projectId: scope.projectId, id: activeTask.record.id })
    await clickButton(/^重新确认并启用 /)
    expect(reconfirmed).toHaveLength(1)
    expect(reconfirmed[0]).toMatchObject({
      projectId: scope.projectId,
      request: { id: pausedTask.record.id, expected: { record: pausedTask.record, target: pausedTask.target } },
    })

    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '日程目标' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '新建会话', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByLabelText('日程名称', { exact: true }).fill('One shot')
    })
    await act(async () => {
      await page.getByLabelText('投递内容', { exact: true }).fill('Prompt')
    })
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-worktree-enabled')!.click()
    })
    await settleBrowserTest()
    expect(document.querySelector<HTMLInputElement>('#schedule-worktree-repository')?.value).toBe('/tmp/schedule-project')
    await act(async () => {
      await page.getByLabelText('Worktree 起点（ref）', { exact: true }).fill('main')
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({
      projectId: scope.projectId,
      target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, worktree: { repository: '/tmp/schedule-project', from: 'main' } },
      request: { title: 'One shot', prompt: 'Prompt', after_seconds: 60 },
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

const browserLocalSnapshot = (models: { id: string; name: string }[]) => {
  const provider = {
    id: 'local',
    name: 'Local',
    baseURL: 'https://local.invalid/v1',
    api: 'openai-completions' as const,
    models: models.map((entry) => ({ id: entry.id, name: entry.name, contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false })),
    hasKey: true,
    catalog: {
      revision: 0,
      status: 'ready' as const,
      updatedAt: 1,
      error: null,
      models: models.map((entry) => ({ id: entry.id, name: entry.name, contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false })),
    },
  }
  return localSnapshot(scope, {
    projects: [
      {
        id: scope.projectId,
        name: 'Schedule Project',
        folder: { grantId: 'grant', name: 'Schedule Project', path: '/tmp/schedule-project' },
        permissions: { fileAccess: true },
        networkAllowlist: [],
        files: [],
        grants: [{ id: 'grant', name: 'Schedule Project', active: true }],
      },
    ],
    models: { selection: { provider: 'local', model: models[0]?.id ?? 'm1' }, providers: [provider] },
  })
}

const setLocalBrowserSnapshot = (models: { id: string; name: string }[]): void =>
  useLocalView.setState({ snapshot: browserLocalSnapshot(models), projectAccess: {}, accessKey: '{}', busy: false, error: null })

const reasoningCapability = (levels: ModelReasoningCapability['levels']): ModelReasoningCapability => ({
  levels,
  map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: levels.includes('max') ? 'max' : null },
  default: 'high',
})

const browserReasoningSnapshot = (levels: ModelReasoningCapability['levels']) => {
  const base = browserLocalSnapshot([{ id: 'm1', name: 'M1' }])
  const provider = base.models.providers[0]!
  const model = { ...provider.catalog.models[0]!, reasoning: true, reasoningCapability: reasoningCapability(levels) }
  return {
    ...base,
    models: { ...base.models, providers: [{ ...provider, models: [model], catalog: { ...provider.catalog, models: [model] } }] },
  }
}

const setBrowserReasoningSnapshot = (levels: ModelReasoningCapability['levels']): void =>
  useLocalView.setState({ snapshot: browserReasoningSnapshot(levels), projectAccess: {}, accessKey: '{}', busy: false, error: null })

test('periodic new-session editor allows worktree cleanup while editing persists model and worktree changes', async () => {
  const periodicFixture = mountBrowserTest({
    getSchedules: async () => ({
      revision: 1,
      eventTriggers: [],
      tasks: [
        newSessionTask({
          record: { id: 'periodic-worktree', title: 'Periodic', prompt: 'Run periodically', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
        }),
      ],
    }),
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      setLocalBrowserSnapshot([{ id: 'm1', name: 'M1' }])
      periodicFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton(/^编辑日程 /)
    expect(document.querySelector('#schedule-worktree-enabled')).not.toBeNull()
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('不能使用 Worktree')
    await act(async () => {
      document.querySelector<HTMLElement>('#schedule-worktree-enabled')!.click()
    })
    await settleBrowserTest()
    expect(document.querySelector<HTMLInputElement>('#schedule-worktree-repository')?.value).toBe('/tmp/schedule-project')
    await expect.element(page.getByLabelText('Worktree 清理天数（1-90，可留空）', { exact: true })).toBeVisible()
    await clickButton('取消')
  } finally {
    await periodicFixture.dispose()
    clearWorkbench()
  }

  const updates: unknown[] = []
  const worktreeTask = newSessionTask({
    record: { id: 'worktree-task', title: 'Worktree', prompt: 'Prompt', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' },
    target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route, worktree: { repository: '/tmp/repo', from: 'main' }, networkAllowlist: [] },
  })
  const editFixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [worktreeTask] }),
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...worktreeTask.record, title: input.request.title ?? worktreeTask.record.title, prompt: input.request.prompt ?? worktreeTask.record.prompt }
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      setLocalBrowserSnapshot([
        { id: 'm1', name: 'M1' },
        { id: 'm2', name: 'M2' },
      ])
      editFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton(/^编辑日程 /)
    await act(async () => {
      await page.getByRole('combobox', { name: '模型' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: 'Local / M2', exact: true }).click()
    })
    await act(async () => {
      await page.getByLabelText('Worktree 起点（ref）', { exact: true }).fill('dev')
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({
      projectId: scope.projectId,
      request: {
        id: 'worktree-task',
        expected: { record: worktreeTask.record, target: worktreeTask.target },
        target: { kind: 'new-session', model: { provider: 'local', model: 'm2' }, worktree: { repository: '/tmp/repo', from: 'dev' } },
      },
    })
  } finally {
    await editFixture.dispose()
    clearWorkbench()
  }
})

test('new-session schedule uses the profile selection only as optional prefill and explains missing models', async () => {
  const project = browserLocalSnapshot([{ id: 'm1', name: 'M1' }]).projects
  const chooseNewSessionTarget = async (): Promise<void> => {
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '日程目标' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '新建会话', exact: true }).click()
    })
    await settleBrowserTest()
  }

  const emptyFixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }) })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      useLocalView.setState({ snapshot: localSnapshot(scope, { projects: project, models: { selection: null, providers: [] } }), projectAccess: {}, accessKey: '{}', busy: false, error: null })
      emptyFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await chooseNewSessionTarget()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
    expect(document.body.textContent).toContain('暂无可选模型，请先在“本机设置 → 模型”连接服务并同步模型目录。')
    expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.disabled).toBe(true)
  } finally {
    await emptyFixture.dispose()
    clearWorkbench()
  }

  const readyFixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }) })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      const ready = browserLocalSnapshot([{ id: 'm1', name: 'M1' }])
      useLocalView.setState({
        snapshot: { ...ready, models: { ...ready.models, selection: null } },
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
      readyFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await chooseNewSessionTarget()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeEnabled()
    await act(async () => {
      await page.getByRole('combobox', { name: '模型' }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: 'Local / M1', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M1')
  } finally {
    await readyFixture.dispose()
    clearWorkbench()
  }
})

test('new-session schedule model options exclude non-ready catalogs even when stale models remain', async () => {
  const chooseNewSessionTarget = async (): Promise<void> => {
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '日程目标' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '新建会话', exact: true }).click()
    })
    await settleBrowserTest()
  }

  for (const status of ['error', 'loading'] as const) {
    const fixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }) })
    try {
      await settleBrowserTest(() => {
        useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
        const ready = browserLocalSnapshot([{ id: 'm1', name: 'M1' }])
        const provider = ready.models.providers[0]!
        useLocalView.setState({
          snapshot: {
            ...ready,
            models: {
              selection: { provider: 'local', model: 'm1' },
              providers: [
                {
                  ...provider,
                  catalog: { ...provider.catalog, status, error: status === 'error' ? '目录失败' : null },
                },
              ],
            },
          },
          projectAccess: {},
          accessKey: '{}',
          busy: false,
          error: null,
        })
        fixture.root.render(
          <MemoryRouter>
            <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
          </MemoryRouter>,
        )
      })
      await chooseNewSessionTarget()
      await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
      expect(document.body.textContent).toContain('暂无可选模型，请先在“本机设置 → 模型”连接服务并同步模型目录。')
      expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.disabled).toBe(true)
    } finally {
      await fixture.dispose()
      clearWorkbench()
    }
  }
})

test('stale profile selection never becomes a saved new-session schedule model', async () => {
  const project = browserLocalSnapshot([{ id: 'm1', name: 'M1' }]).projects
  const chooseNewSessionTarget = async (): Promise<void> => {
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '日程目标' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '新建会话', exact: true }).click()
    })
    await settleBrowserTest()
  }

  const removedFixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }) })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      useLocalView.setState({
        snapshot: localSnapshot(scope, { projects: project, models: { selection: { provider: 'removed', model: 'gone' }, providers: [] } }),
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
      removedFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await chooseNewSessionTarget()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
    expect(document.body.textContent).not.toContain('（已保存）')
    expect(document.body.textContent).toContain('暂无可选模型，请先在“本机设置 → 模型”连接服务并同步模型目录。')
    expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.disabled).toBe(true)
  } finally {
    await removedFixture.dispose()
    clearWorkbench()
  }

  const creates: unknown[] = []
  const readyFixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    createSchedule: async (input) => {
      creates.push(input)
      return {
        id: 'created',
        title: input.request.title,
        prompt: input.request.prompt,
        kind: 'after',
        afterSeconds: input.request.after_seconds ?? 60,
        scheduledAt: '2026-01-01T00:01:00.000Z',
      } as never
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      const ready = browserLocalSnapshot([{ id: 'm1', name: 'M1' }])
      useLocalView.setState({
        snapshot: { ...ready, models: { ...ready.models, selection: { provider: 'removed', model: 'gone' } } },
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
      readyFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await chooseNewSessionTarget()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeEnabled()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('请选择模型')
    expect(document.body.textContent).not.toContain('（已保存）')
    expect(document.body.textContent).toContain('请选择可用模型后再保存。')
    expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.disabled).toBe(true)

    await act(async () => {
      await page.getByRole('combobox', { name: '模型' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    const options = [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent?.trim())
    expect(options).toEqual(['Local / M1'])
    expect(options.some((option) => option?.includes('已保存'))).toBe(false)
    await act(async () => {
      await page.getByRole('option', { name: 'Local / M1', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M1')
    await act(async () => {
      await page.getByLabelText('日程名称', { exact: true }).fill('Explicit Model')
    })
    await act(async () => {
      await page.getByLabelText('投递内容', { exact: true }).fill('Prompt')
    })
    await settleBrowserTest()
    expect(document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.disabled).toBe(false)
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({ projectId: scope.projectId, target: { kind: 'new-session', model: { provider: 'local', model: 'm1' } } })
  } finally {
    await readyFixture.dispose()
    clearWorkbench()
  }
})

test('new-session schedule exposes the selected model Pi levels and saves explicit off distinctly from default', async () => {
  const creates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
    createSchedule: async (input) => {
      creates.push(input)
      return {
        id: 'created-reasoning',
        title: input.request.title,
        prompt: input.request.prompt,
        kind: 'after',
        afterSeconds: input.request.after_seconds ?? 60,
        scheduledAt: '2026-01-01T00:01:00.000Z',
      } as never
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      const ready = browserLocalSnapshot([{ id: 'm1', name: 'M1' }])
      const provider = ready.models.providers[0]!
      const capability = {
        levels: ['off', 'low', 'high'] as ('off' | 'low' | 'high')[],
        map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
        default: 'high' as const,
      }
      const model = { ...provider.catalog.models[0]!, reasoning: true, reasoningCapability: capability }
      useLocalView.setState({
        snapshot: {
          ...ready,
          models: {
            selection: { provider: 'local', model: 'm1', reasoningEffort: 'low' },
            providers: [{ ...provider, catalog: { ...provider.catalog, models: [model] } }],
          },
        },
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '日程目标' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '新建会话', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('低')
    await act(async () => {
      await page.getByRole('combobox', { name: '推理强度' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect([...document.querySelectorAll('[role="option"]')].map((node) => node.textContent?.trim())).toEqual(['默认（高）', '关闭', '低', '高'])
    await act(async () => {
      await page.getByRole('option', { name: '关闭', exact: true }).click()
    })
    await expect.poll(() => document.querySelectorAll('[data-slot="select-content"]').length, { timeout: 2000 }).toBe(0)
    await settleBrowserTest()
    await act(async () => {
      await page.getByLabelText('日程名称', { exact: true }).fill('Reasoning Schedule')
      await page.getByLabelText('投递内容', { exact: true }).fill('Prompt')
    })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(creates).toHaveLength(1)
    expect(creates[0]).toMatchObject({ projectId: scope.projectId, target: { kind: 'new-session', model: { provider: 'local', model: 'm1', reasoningEffort: 'off' } } })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('new-session schedule draft drops stale reasoning effort and does not revive it after capability returns', async () => {
  const updates: unknown[] = []
  const staleTask = newSessionTask({
    record: { id: 'stale-reasoning', title: 'Stale Reasoning', prompt: 'Prompt', kind: 'at', scheduledAt: '2026-01-01T00:00:00.000Z' },
    target: { kind: 'new-session', model: { provider: 'local', model: 'm1', reasoningEffort: 'max' }, route, networkAllowlist: [] },
  })
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [staleTask] }),
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...staleTask.record, title: input.request.title ?? staleTask.record.title, prompt: input.request.prompt ?? staleTask.record.prompt }
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      setBrowserReasoningSnapshot(['off', 'low', 'high', 'max'])
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton(/^编辑日程 /)
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('最高')
    await settleBrowserTest(() => {
      setBrowserReasoningSnapshot(['off', 'low', 'high'])
    })
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('默认（高）')
    await settleBrowserTest(() => {
      setBrowserReasoningSnapshot(['off', 'low', 'high', 'max'])
    })
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('默认（高）')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ request: { target: { kind: 'new-session', model: { provider: 'local', model: 'm1' } } } })
    const update = updates[0] as { request: { target: { model: Record<string, unknown> } } }
    expect('reasoningEffort' in update.request.target.model).toBe(false)
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('new-session event trigger draft drops stale reasoning effort and does not revive it after capability returns', async () => {
  const updates: unknown[] = []
  const trigger: ScheduleEventTrigger = {
    id: 'trigger-stale-reasoning',
    title: 'Stale Trigger',
    prompt: 'Prompt',
    projectId: scope.projectId,
    target: { kind: 'new-session', model: { provider: 'local', model: 'm1', reasoningEffort: 'max' }, route, networkAllowlist: [] },
    serverName: 'mcp-one',
    method: 'notifications/message',
    completedRuns: 0,
    status: 'active',
    runs: [],
  }
  const fixture = mountBrowserTest({
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      return trigger
    },
  })
  try {
    await settleBrowserTest(() => {
      setBrowserReasoningSnapshot(['off', 'low', 'high', 'max'])
      fixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor
            scope={scope}
            projectId={scope.projectId}
            sessions={[session]}
            trigger={trigger}
            enabledServers={['mcp-one']}
            serverCatalogReady
            done={() => {}}
            close={() => {}}
          />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('最高')
    await settleBrowserTest(() => {
      setBrowserReasoningSnapshot(['off', 'low', 'high'])
    })
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('默认（高）')
    await settleBrowserTest(() => {
      setBrowserReasoningSnapshot(['off', 'low', 'high', 'max'])
    })
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('默认（高）')
    await act(async () => {
      await page.getByRole('button', { name: '保存触发器', exact: true }).click()
    })
    await settleBrowserTest()
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ id: trigger.id, target: { kind: 'new-session', model: { provider: 'local', model: 'm1' } } })
    const update = updates[0] as { target: { model: Record<string, unknown> } }
    expect('reasoningEffort' in update.target.model).toBe(false)
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('schedule editor backfills saved and default models once the catalog becomes ready without overwriting a user choice', async () => {
  const base = browserLocalSnapshot([
    { id: 'm1', name: 'M1' },
    { id: 'm2', name: 'M2' },
  ])
  const provider = base.models.providers[0]!
  const loading = {
    ...base,
    models: {
      ...base.models,
      selection: { provider: 'local', model: 'm2' },
      providers: [{ ...provider, catalog: { ...provider.catalog, status: 'loading' as const } }],
    },
  }
  const ready = { ...base, models: { ...base.models, selection: { provider: 'local', model: 'm2' } } }
  const task = newSessionTask({
    record: { id: 'catalog-backfill', title: 'Catalog Backfill', prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
    target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route, networkAllowlist: [] },
  })
  const updates: unknown[] = []
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [task] }),
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...task.record, title: input.request.title ?? task.record.title, prompt: input.request.prompt ?? task.record.prompt }
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      useLocalView.setState({ snapshot: loading, projectAccess: {}, accessKey: '{}', busy: false, error: null })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton(/^编辑日程 /)
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: ready, projectAccess: {}, accessKey: '{}', busy: false, error: null })
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeEnabled()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M1')
    await act(async () => {
      await page.getByRole('combobox', { name: '模型' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: 'Local / M2', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M2')
    await settleBrowserTest(() => {
      useLocalView.setState({
        snapshot: {
          ...ready,
          models: { ...ready.models, providers: [{ ...provider, catalog: { ...provider.catalog, revision: 2 } }] },
        },
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M2')
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(updates).toHaveLength(1)
    expect(updates[0]).toMatchObject({ projectId: scope.projectId, request: { target: { kind: 'new-session', model: { provider: 'local', model: 'm2' } } } })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }

  const defaultFixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }) })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      useLocalView.setState({ snapshot: loading, projectAccess: {}, accessKey: '{}', busy: false, error: null })
      defaultFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '日程目标' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '新建会话', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: ready, projectAccess: {}, accessKey: '{}', busy: false, error: null })
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeEnabled()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M2')
  } finally {
    await defaultFixture.dispose()
    clearWorkbench()
  }
})

test('event trigger editor backfills saved and default models once the catalog becomes ready without overwriting a user choice', async () => {
  const base = browserLocalSnapshot([
    { id: 'm1', name: 'M1' },
    { id: 'm2', name: 'M2' },
  ])
  const provider = base.models.providers[0]!
  const loading = {
    ...base,
    models: {
      ...base.models,
      selection: { provider: 'local', model: 'm2' },
      providers: [{ ...provider, catalog: { ...provider.catalog, status: 'loading' as const } }],
    },
  }
  const ready = { ...base, models: { ...base.models, selection: { provider: 'local', model: 'm2' } } }
  const trigger: ScheduleEventTrigger = {
    id: 'trigger-catalog-backfill',
    title: 'Trigger Catalog Backfill',
    prompt: 'Prompt',
    projectId: scope.projectId,
    target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route, networkAllowlist: [] },
    serverName: 'mcp-one',
    method: 'notifications/message',
    completedRuns: 0,
    status: 'active',
    runs: [],
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: loading, projectAccess: {}, accessKey: '{}', busy: false, error: null })
      fixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor
            scope={scope}
            projectId={scope.projectId}
            sessions={[session]}
            trigger={trigger}
            enabledServers={['mcp-one']}
            serverCatalogReady
            done={() => {}}
            close={() => {}}
          />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: ready, projectAccess: {}, accessKey: '{}', busy: false, error: null })
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeEnabled()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M1')
    await act(async () => {
      await page.getByRole('combobox', { name: '模型' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: 'Local / M2', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M2')
    await settleBrowserTest(() => {
      useLocalView.setState({
        snapshot: {
          ...ready,
          models: { ...ready.models, providers: [{ ...provider, catalog: { ...provider.catalog, revision: 2 } }] },
        },
        projectAccess: {},
        accessKey: '{}',
        busy: false,
        error: null,
      })
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M2')
  } finally {
    await fixture.dispose()
  }

  const defaultFixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: loading, projectAccess: {}, accessKey: '{}', busy: false, error: null })
      defaultFixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor scope={scope} projectId={scope.projectId} sessions={[]} enabledServers={['mcp-one']} serverCatalogReady done={() => {}} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeDisabled()
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: ready, projectAccess: {}, accessKey: '{}', busy: false, error: null })
    })
    await expect.element(page.getByRole('combobox', { name: '模型' })).toBeEnabled()
    await expect.element(page.getByRole('combobox', { name: '模型' })).toHaveTextContent('Local / M2')
  } finally {
    await defaultFixture.dispose()
  }
})

test('event trigger editor saves default and explicit off reasoning effort with retained DTO semantics', async () => {
  const snapshot = browserReasoningSnapshot(['off', 'low', 'high'])
  const creates: Parameters<DesktopBridge['createScheduleEventTrigger']>[0][] = []
  const updates: Parameters<DesktopBridge['updateScheduleEventTrigger']>[0][] = []
  const makeTrigger = (id: string, model: { provider: string; model: string; reasoningEffort?: 'off' }): ScheduleEventTrigger => ({
    id,
    title: `Trigger ${id}`,
    prompt: 'Prompt',
    projectId: scope.projectId,
    target: { kind: 'new-session', model, route, networkAllowlist: [] },
    serverName: 'mcp-one',
    method: 'notifications/message',
    completedRuns: 0,
    status: 'active',
    runs: [],
  })
  const fixture = mountBrowserTest({
    createScheduleEventTrigger: async (input) => {
      creates.push(input)
      return undefined as never
    },
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      return undefined as never
    },
  })
  const fillTrigger = async (title: string): Promise<void> => {
    await act(async () => {
      await page.getByLabelText('触发器标题', { exact: true }).fill(title)
      await page.getByLabelText('提示词', { exact: true }).fill('Prompt')
      await page.getByLabelText('MCP 服务器名称', { exact: true }).fill('mcp-one')
    })
    await settleBrowserTest()
  }
  const submitTrigger = async (): Promise<void> => {
    await act(async () => {
      document.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click()
    })
    await settleBrowserTest()
  }
  const renderEditor = async (key: string, trigger?: ScheduleEventTrigger): Promise<void> => {
    await settleBrowserTest(() => {
      fixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor
            key={key}
            scope={scope}
            projectId={scope.projectId}
            sessions={[]}
            trigger={trigger}
            enabledServers={['mcp-one']}
            serverCatalogReady
            done={() => {}}
            close={() => {}}
          />
        </MemoryRouter>,
      )
    })
  }
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot, projectAccess: {}, accessKey: '{}', busy: false, error: null })
    })
    await renderEditor('create')
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('默认（高）')
    await fillTrigger('Default Trigger')
    await submitTrigger()
    expect(creates).toHaveLength(1)
    expect(creates[0]!.target).toEqual({ kind: 'new-session', model: { provider: 'local', model: 'm1' } })
    await act(async () => {
      await page.getByRole('combobox', { name: '推理强度' }).click()
    })
    await act(async () => {
      await page.getByRole('option', { name: '关闭', exact: true }).click()
    })
    await expect.poll(() => document.querySelectorAll('[data-slot="select-content"]').length, { timeout: 2000 }).toBe(0)
    await settleBrowserTest()
    await fillTrigger('Off Trigger')
    await submitTrigger()
    expect(creates).toHaveLength(2)
    expect(creates[1]!.target).toEqual({ kind: 'new-session', model: { provider: 'local', model: 'm1', reasoningEffort: 'off' } })

    await renderEditor('edit-default', makeTrigger('edit-default', { provider: 'local', model: 'm1' }))
    await submitTrigger()
    expect(updates).toHaveLength(1)
    expect(updates[0]!.target).toEqual({ kind: 'new-session', model: { provider: 'local', model: 'm1' }, networkAllowlist: [] })

    await renderEditor('edit-off', makeTrigger('edit-off', { provider: 'local', model: 'm1', reasoningEffort: 'off' }))
    await expect.element(page.getByRole('combobox', { name: '推理强度' })).toHaveTextContent('关闭')
    await submitTrigger()
    expect(updates).toHaveLength(2)
    expect(updates[1]!.target).toEqual({ kind: 'new-session', model: { provider: 'local', model: 'm1', reasoningEffort: 'off' }, networkAllowlist: [] })
  } finally {
    await fixture.dispose()
  }
})

test('event trigger editor drops unsupported reasoning effort when the model has no resolved capability', async () => {
  const base = browserLocalSnapshot([{ id: 'm1', name: 'M1' }])
  const provider = base.models.providers[0]!
  const unresolvedModel = { ...provider.catalog.models[0]!, reasoning: true }
  const snapshot = {
    ...base,
    models: {
      selection: { provider: 'local', model: 'm1', reasoningEffort: 'max' as const },
      providers: [{ ...provider, models: [unresolvedModel], catalog: { ...provider.catalog, models: [unresolvedModel] } }],
    },
  }
  const trigger: ScheduleEventTrigger = {
    id: 'trigger-unresolved-reasoning',
    title: 'Unresolved Trigger',
    prompt: 'Prompt',
    projectId: scope.projectId,
    target: { kind: 'new-session', model: { provider: 'local', model: 'm1', reasoningEffort: 'max' }, route, networkAllowlist: [] },
    serverName: 'mcp-one',
    method: 'notifications/message',
    completedRuns: 0,
    status: 'active',
    runs: [],
  }
  const updates: Parameters<DesktopBridge['updateScheduleEventTrigger']>[0][] = []
  const fixture = mountBrowserTest({
    updateScheduleEventTrigger: async (input) => {
      updates.push(input)
      return trigger
    },
  })
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot, projectAccess: {}, accessKey: '{}', busy: false, error: null })
      fixture.root.render(
        <MemoryRouter>
          <ScheduleEventTriggerEditor
            scope={scope}
            projectId={scope.projectId}
            sessions={[session]}
            trigger={trigger}
            enabledServers={['mcp-one']}
            serverCatalogReady
            done={() => {}}
            close={() => {}}
          />
        </MemoryRouter>,
      )
    })
    const reasoning = page.getByRole('combobox', { name: '推理强度' })
    await expect.element(reasoning).toHaveTextContent('默认')
    await act(async () => {
      await reasoning.click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })
    expect([...document.querySelectorAll('[role="option"]')].map((node) => node.textContent?.trim())).toEqual(['默认'])
    await act(async () => {
      await page.getByRole('option', { name: '默认', exact: true }).click()
    })
    await expect.poll(() => document.querySelectorAll('[data-slot="select-content"]').length, { timeout: 2000 }).toBe(0)
    await settleBrowserTest()
    await act(async () => {
      document.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click()
    })
    await settleBrowserTest()
    expect(updates).toHaveLength(1)
    expect(updates[0]!.target).toEqual({ kind: 'new-session', model: { provider: 'local', model: 'm1' }, networkAllowlist: [] })
  } finally {
    await fixture.dispose()
  }
})

test('schedule and event trigger lists normalize stale reasoning labels with the current catalog', async () => {
  const capability = reasoningCapability(['low', 'high'])
  const provider = (id: string, name: string, reasoning: boolean) => ({
    id,
    name,
    baseURL: `https://${id}.invalid/v1`,
    api: 'openai-completions' as const,
    hasKey: true,
    models: [],
    catalog: {
      revision: 1,
      status: 'ready' as const,
      updatedAt: 1,
      error: null,
      models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning, reasoningCapability: capability }],
    },
  })
  const base = browserLocalSnapshot([{ id: 'm1', name: 'M1' }])
  const models = {
    selection: { provider: 'local', model: 'm1' },
    providers: [provider('local', 'Local', true), provider('plain', 'Plain', false)],
  }
  const snapshot = { ...base, models }
  const routeFor = (providerId: string) => ({
    provider: providerId,
    model: 'm1',
    baseURL: `https://${providerId}.invalid/v1`,
    api: 'openai-completions' as const,
    summary: { provider: providerId, model: 'm1', baseURL: `https://${providerId}.invalid/v1`, api: 'openai-completions' as const },
  })
  const task = (id: string, title: string, providerId: string, reasoningEffort: 'max' | 'low' | 'high') =>
    newSessionTask({
      record: { id, title, prompt: 'Prompt', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
      target: { kind: 'new-session', model: { provider: providerId, model: 'm1', reasoningEffort }, route: routeFor(providerId), networkAllowlist: [] },
    })
  const staleTask = task('stale-label', 'Stale Label', 'local', 'max')
  const validTask = task('valid-label', 'Valid Label', 'local', 'low')
  const flatTask = task('flat-label', 'Flat Label', 'plain', 'high')
  const trigger = (id: string, title: string, providerId: string, reasoningEffort: 'max' | 'high'): ScheduleEventTrigger => ({
    id,
    title,
    prompt: 'Prompt',
    projectId: scope.projectId,
    target: { kind: 'new-session', model: { provider: providerId, model: 'm1', reasoningEffort }, route: routeFor(providerId), networkAllowlist: [] },
    serverName: 'mcp-one',
    method: 'notifications/message',
    status: 'active',
    completedRuns: 0,
    runs: [],
  })
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [staleTask, validTask, flatTask] }),
    getScheduleEventTriggers: async () => ({
      revision: 1,
      eventTriggers: [trigger('trigger-stale-label', 'Trigger Stale', 'local', 'max'), trigger('trigger-flat-label', 'Trigger Flat', 'plain', 'high')],
    }),
    getMcpSettings: async () => ({ revision: 1, servers: [], secretRefs: [], protectedStorage: false, connections: [] }),
    listScheduleRuns: async () => ({ revision: 1, records: [], unreadCount: 0 }),
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      useLocalView.setState({ snapshot, projectAccess: {}, accessKey: '{}', busy: false, error: null })
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await expect.poll(() => document.querySelector('[data-schedule-id="stale-label"]') !== null, { timeout: 2000 }).toBe(true)
    const staleCard = document.querySelector('[data-schedule-id="stale-label"]')!
    expect(staleCard.textContent).toContain('模型 local/m1 · 执行策略')
    expect(staleCard.textContent).not.toContain('local/m1 · max')
    expect(document.querySelector('[data-schedule-id="valid-label"]')!.textContent).toContain('模型 local/m1 · low')
    const flatCard = document.querySelector('[data-schedule-id="flat-label"]')!
    expect(flatCard.textContent).toContain('模型 plain/m1 · 执行策略')
    expect(flatCard.textContent).not.toContain('plain/m1 · high')
    await act(async () => {
      await page.getByRole('tab', { name: '事件触发器' }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[data-event-trigger-id="trigger-stale-label"]') !== null, { timeout: 2000 }).toBe(true)
    const staleTrigger = document.querySelector('[data-event-trigger-id="trigger-stale-label"]')!
    expect(staleTrigger.textContent).toContain('模型 local/m1 · 执行策略')
    expect(staleTrigger.textContent).not.toContain('local/m1 · max')
    const flatTrigger = document.querySelector('[data-event-trigger-id="trigger-flat-label"]')!
    expect(flatTrigger.textContent).toContain('模型 plain/m1 · 执行策略')
    expect(flatTrigger.textContent).not.toContain('plain/m1 · high')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('session-level schedule entry does not offer the new-session target', async () => {
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [] }),
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [session] } } })
      setLocalBrowserSnapshot([{ id: 'm1', name: 'M1' }])
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} sessionId={scope.conversationId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    await act(async () => {
      await page.getByRole('combobox', { name: '日程目标' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    const options = [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent?.trim())
    expect(options).toContain('已有会话')
    expect(options).not.toContain('新建会话')
    expect(options).not.toContain('固定命令（Shell）')
    expect(options).not.toContain('定时脚本（JS）')
    await act(async () => {
      await page.getByRole('option', { name: '已有会话', exact: true }).click()
    })
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})
