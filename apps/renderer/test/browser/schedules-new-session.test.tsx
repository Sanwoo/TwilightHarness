import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { ScheduleTask } from '@workspace/shared/schedules'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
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
  target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route },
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
      return { revision: 1, tasks: [activeTask, pausedTask, failedTask] }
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
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session, resultSession] } } })
      useLocalView.setState({
        snapshot: localSnapshot(scope, {
          projects: [
            {
              id: scope.projectId,
              name: 'Schedule Project',
              folder: { grantId: 'grant', name: 'Schedule Project', path: '/tmp/schedule-project' },
              permissions: { fileAccess: true, modelSend: true, browserAccess: false },
              files: [],
              grants: [{ id: 'grant', name: 'Schedule Project', active: true }],
              draftId: null,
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
        permissions: { fileAccess: true, modelSend: true, browserAccess: false },
        files: [],
        grants: [{ id: 'grant', name: 'Schedule Project', active: true }],
        draftId: null,
      },
    ],
    models: { selection: { provider: 'local', model: models[0]?.id ?? 'm1' }, providers: [provider] },
  })
}

const setLocalBrowserSnapshot = (models: { id: string; name: string }[]): void =>
  useLocalView.setState({ snapshot: browserLocalSnapshot(models), projectAccess: {}, accessKey: '{}', busy: false, error: null })

test('periodic new-session editor allows worktree cleanup while editing persists model and worktree changes', async () => {
  const periodicFixture = mountBrowserTest({
    getSchedules: async () => ({
      revision: 1,
      tasks: [
        newSessionTask({
          record: { id: 'periodic-worktree', title: 'Periodic', prompt: 'Run periodically', kind: 'every', everySeconds: 60, scheduledAt: '2026-01-01T00:00:00.000Z' },
        }),
      ],
    }),
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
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
    target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route, worktree: { repository: '/tmp/repo', from: 'main' } },
  })
  const editFixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [worktreeTask] }),
    updateSchedule: async (input) => {
      updates.push(input)
      return { ...worktreeTask.record, title: input.request.title ?? worktreeTask.record.title, prompt: input.request.prompt ?? worktreeTask.record.prompt }
    },
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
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

test('session-level schedule entry does not offer the new-session target', async () => {
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, tasks: [] }),
  })
  try {
    await settleBrowserTest(() => {
      useWorkbench.setState({ snapshot: { ...workbenchSnapshot(scope, 1), sessions: { revision: 1, sort: 'recent', entries: [session] } } })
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
