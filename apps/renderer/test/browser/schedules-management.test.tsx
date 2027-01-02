import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { ScheduleTask } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { SidebarMenu, SidebarProvider } from '@workspace/ui/components/sidebar'
import { ScheduledNavItem } from '../../src/automation/scheduled-nav.tsx'
import { ScheduledPage } from '../../src/automation/scheduled-page.tsx'
import { SchedulesContent } from '../../src/automation/schedules-dialog.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { clearWorkbench, useWorkbench } from '../../src/workbench/workbench-state.ts'
import { clickButton, localSnapshot, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'schedule-management', generation: 'one', projectId: 'project-a', conversationId: 'session-a', taskId: 'task-a' }
const route = {
  provider: 'local',
  model: 'm1',
  baseURL: 'https://local.invalid/v1',
  api: 'openai-completions' as const,
  summary: { provider: 'local', model: 'm1', baseURL: 'https://local.invalid/v1', api: 'openai-completions' as const },
}
const projectRow = (id: string, name: string) => ({
  id,
  name,
  folder: { grantId: `grant-${id}`, name, path: `/tmp/${id}` },
  permissions: { fileAccess: true },
  networkAllowlist: [],
  files: [],
  grants: [{ id: `grant-${id}`, name, active: true }],
})
const models = {
  selection: { provider: 'local', model: 'm1' },
  providers: [
    {
      id: 'local',
      name: 'Local',
      baseURL: 'https://local.invalid/v1',
      api: 'openai-completions' as const,
      models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
      hasKey: true,
      catalog: {
        revision: 0,
        status: 'ready' as const,
        updatedAt: 1,
        error: null,
        models: [{ id: 'm1', name: 'M1', contextWindow: 100000, maxTokens: 1024, input: ['text' as const], reasoning: false }],
      },
    },
  ],
}
const session: SessionEntry = {
  id: scope.conversationId,
  projectId: scope.projectId,
  rootTaskId: scope.taskId,
  taskId: scope.taskId,
  taskVersion: 1,
  title: 'Current Session',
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
const task = (id: string, title: string, status: 'active' | 'inactive', projectId = scope.projectId): ScheduleTask => ({
  projectId,
  target: { kind: 'new-session', model: { provider: 'local', model: 'm1' }, route, networkAllowlist: [] },
  record: { id, title, prompt: 'Hidden prompt', kind: 'every', everySeconds: 3600, scheduledAt: '2026-02-01T00:00:00.000Z' },
  completedRuns: 0,
  status,
  deliveries: [],
  earlierRecordsPruned: false,
  runs: [],
})
const setLocal = (projects = [projectRow('project-a', '项目一'), projectRow('project-b', '项目二')]): void => {
  useLocalView.setState({ snapshot: localSnapshot(scope, { projects, models }), projectAccess: {}, accessKey: '{}', busy: false, error: null })
}
const setWorkbench = (sessions: SessionEntry[] = [session], projectId = scope.projectId): void => {
  useWorkbench.setState({
    snapshot: {
      ...workbenchSnapshot(scope, 1),
      projects: [
        { id: 'project-a', name: '项目一' },
        { id: 'project-b', name: '项目二' },
      ],
      sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: sessions },
    },
    projectId,
  })
}

test('schedule editor offers presets, three future occurrences, collapsed policy fields and correct target defaults', async () => {
  const fixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [], unreadCount: 0 }) })
  try {
    await settleBrowserTest(() => {
      setLocal()
      setWorkbench([session])
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} projectId={scope.projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    expect(page.getByRole('combobox', { name: '日程目标' }).element().textContent).toContain('新建会话')
    for (const label of ['1 小时后', '每小时', '每天 09:00', '工作日 09:00']) {
      await expect.element(page.getByRole('button', { name: label, exact: true })).toBeVisible()
    }
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('随机延迟秒数')
    await clickButton('1 小时后')
    expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toContain('保存后 3600 秒')
    await clickButton('每天 09:00')
    await settleBrowserTest()
    const preview = document.querySelector('[role="dialog"] [role="status"]')?.textContent ?? ''
    expect(preview).toContain('预计下次')
    expect(preview).toContain('未来 3 次')
    expect(document.querySelectorAll('[role="dialog"] [role="status"] time')).toHaveLength(3)
    await clickButton('调度策略（可选）')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('随机延迟秒数')
    await clickButton('取消')
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }

  const sessionFixture = mountBrowserTest({ getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [], unreadCount: 0 }) })
  try {
    await settleBrowserTest(() => {
      setLocal()
      setWorkbench([session])
      sessionFixture.root.render(
        <MemoryRouter>
          <SchedulesContent scope={scope} sessionId={scope.conversationId} close={() => {}} />
        </MemoryRouter>,
      )
    })
    await clickButton('新建日程')
    expect(page.getByRole('combobox', { name: '日程目标' }).element().textContent).toContain('已有会话')
    expect(page.getByRole('combobox', { name: '投递到会话' }).element().textContent).toContain('Current Session')
  } finally {
    await sessionFixture.dispose()
    clearWorkbench()
  }
})

test('scheduled management page selects projects and separates active, paused, event trigger and inbox sections', async () => {
  const calls: (string | undefined)[] = []
  const fixture = mountBrowserTest({
    getSchedules: async (input) => {
      calls.push(input.projectId)
      return {
        revision: 1,
        eventTriggers: [],
        unreadCount: 3,
        tasks:
          input.projectId === 'project-b'
            ? [task('b-active', 'Project B Active', 'active', 'project-b')]
            : [task('a-active', 'Project A Active', 'active'), task('a-paused', 'Project A Paused', 'inactive')],
      }
    },
    getScheduleEventTriggers: async () => ({ revision: 1, eventTriggers: [] }),
    listScheduleRuns: async () => ({ revision: 1, records: [], unreadCount: 3 }),
  })
  try {
    await settleBrowserTest(() => {
      setLocal()
      setWorkbench([], 'project-a')
      fixture.root.render(
        <MemoryRouter initialEntries={['/scheduled']}>
          <SidebarProvider>
            <ScheduledPage />
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    expect(calls).toContain('project-a')
    expect(document.body.textContent).toContain('日程管理台')
    for (const label of ['活跃日程', '已暂停', '事件触发器', '收件箱']) {
      await expect.element(page.getByRole('tab', { name: label, exact: true })).toBeVisible()
    }
    expect(document.body.textContent).toContain('Project A Active')
    expect(document.body.textContent).not.toContain('Project A Paused')
    expect(document.body.textContent).toContain('未读 3')
    await act(async () => {
      await page.getByRole('tab', { name: '已暂停', exact: true }).click()
    })
    await settleBrowserTest()
    expect(document.body.textContent).toContain('Project A Paused')
    await act(async () => {
      await page.getByRole('combobox', { name: '项目' }).click()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    await act(async () => {
      await page.getByRole('option', { name: '项目二', exact: true }).click()
    })
    await settleBrowserTest()
    expect(calls).toContain('project-b')
    expect(document.body.textContent).toContain('Project B Active')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('new schedule drafts are isolated by selected project when the management page remounts', async () => {
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [], unreadCount: 0 }),
  })
  const renderProject = (projectId: string): Promise<void> =>
    settleBrowserTest(() => {
      fixture.root.render(
        <MemoryRouter>
          <SchedulesContent key={projectId} scope={scope} projectId={projectId} close={() => {}} />
        </MemoryRouter>,
      )
    })
  try {
    await settleBrowserTest(() => {
      setLocal()
      setWorkbench([session], 'project-a')
    })
    await renderProject('project-a')
    await clickButton('新建日程')
    await page.getByLabelText('日程名称').fill('Draft for project A')
    await settleBrowserTest()
    await renderProject('project-b')
    await clickButton('新建日程')
    expect(document.querySelector<HTMLInputElement>('#schedule-title')?.value ?? '').toBe('')
    expect(document.querySelector<HTMLInputElement>('#schedule-project-project-b')?.getAttribute('data-state')).toBe('checked')
    expect(document.querySelector<HTMLInputElement>('#schedule-project-project-a')?.getAttribute('data-state')).toBe('unchecked')
    await clickButton('取消')
  } finally {
    await fixture.dispose()
    clearWorkbench()
  }
})

test('sidebar schedule entry links to the management page and displays unread counts', async () => {
  const fixture = mountBrowserTest({
    getSchedules: async () => ({ revision: 1, eventTriggers: [], tasks: [], unreadCount: 12 }),
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(
        <MemoryRouter initialEntries={['/']}>
          <SidebarProvider>
            <SidebarMenu>
              <ScheduledNavItem scope={{ scopeId: scope.scopeId, generation: scope.generation }} />
            </SidebarMenu>
          </SidebarProvider>
        </MemoryRouter>,
      )
    })
    const link = page.getByRole('link', { name: /定时任务/ })
    await expect.element(link).toHaveAttribute('href', '/scheduled')
    expect(link.element().textContent).toContain('12')
  } finally {
    await fixture.dispose()
  }
})
