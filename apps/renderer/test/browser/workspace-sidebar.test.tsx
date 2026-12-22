import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { DesktopBridge, LocalSnapshot } from '@workspace/shared/shell'
import type { SessionEntry } from '@workspace/shared/sessions'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'sidebar-commands', generation: 'one', projectId: 'project-a', conversationId: 'session-a', taskId: 'task-a' }
const projectA = {
  id: 'project-a',
  name: '项目一',
  folder: { grantId: 'grant-a', name: '项目一', path: '/workspace/项目一' },
  permissions: { fileAccess: true, modelSend: true, browserAccess: true },
  files: [],
  grants: [{ id: 'grant-a', name: '项目一', active: true }],
  draftId: null,
}
const projectB = {
  ...projectA,
  id: 'project-b',
  name: '项目二',
  folder: { ...projectA.folder, grantId: 'grant-b', name: '项目二', path: '/workspace/项目二' },
  grants: [{ id: 'grant-b', name: '项目二', active: true }],
}
const local: LocalSnapshot = {
  ...scope,
  version: 1,
  revision: 1,
  sequence: 0,
  protectedStorage: false,
  projects: [projectA, projectB],
  models: { providers: [], selection: null },
  executionSettings: { revision: 1, settings: { maxActiveSubagents: 8, maxDepth: 1 } },
}
const session = (id: string, projectId: string, title: string): SessionEntry => ({
  id,
  projectId,
  rootTaskId: `root-${id}`,
  taskId: `task-${id}`,
  taskVersion: 1,
  title,
  titleSource: 'default',
  pinned: false,
  archived: false,
  order: 1,
  updatedAt: 1,
  observed: '',
  seen: '',
  local: true,
  draft: false,
  blank: false,
  status: 'completed',
  completion: `completion-${id}`,
  unread: false,
  needsAttention: false,
})

const View = (): ReactElement => (
  <MemoryRouter>
    <SidebarProvider>
      <WorkspaceSidebar />
    </SidebarProvider>
  </MemoryRouter>
)

test('sidebar commands expand search in place and move session range into more', async (): Promise<void> => {
  const ranges: (string | undefined)[] = []
  const fixture = mountBrowserTest({
    searchSessions: async (input) => {
      ranges.push(input.range)
      return { ...input, results: [], hasMore: false, unavailable: 0 }
    },
  })
  try {
    await page.viewport(1280, 900)
    const entries = [session('session-a', 'project-a', '已完成的会话')]
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: { ...workbenchSnapshot(scope, 1), projects: [{ id: 'project-a', name: '项目一' }], sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries } },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    expect(fixture.container.querySelector('[aria-label="Twilight Harness 首页"]')).toBeNull()
    const commands = [...fixture.container.querySelectorAll('.sidebar-commands > *')].map((node) => node.textContent?.trim())
    expect(commands).toEqual(['新会话', '搜索', '插件', '更多'])
    await expect.element(page.getByRole('link', { name: '插件', exact: true })).toHaveAttribute('href', '/settings?tab=plugins')

    await act(async () => {
      await page.getByRole('button', { name: '搜索', exact: true }).click()
    })
    const search = page.getByRole('textbox', { name: '搜索会话', exact: true })
    await expect.element(search).toBeVisible()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('搜索会话')
    await act(async () => {
      await search.fill('已完成')
    })
    await expect
      .poll(async () => {
        await settleBrowserTest()
        return ranges.at(-1)
      })
      .toBe('active')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[aria-label="搜索会话"]')).toBeNull()
    const searchTrigger = page.getByRole('button', { name: '搜索', exact: true })
    await expect.element(searchTrigger).toBeVisible()
    expect(document.activeElement).toBe(fixture.container.querySelector('.sidebar-commands button:nth-child(2)'))

    await act(async () => {
      await page.getByRole('button', { name: '更多', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitemradio', { name: '未归档', exact: true })).toBeChecked()
    await act(async () => {
      await page.getByRole('menuitemradio', { name: '全部', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('.sidebar-command-meta')?.textContent).toBe('全部')
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
    })

    await act(async () => {
      await page.getByRole('button', { name: '搜索', exact: true }).click()
      await page.getByRole('textbox', { name: '搜索会话', exact: true }).fill('已完成')
      await page.getByRole('link', { name: '插件', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[aria-label="搜索会话"]')).toBeNull()
    await expect.element(page.getByRole('link', { name: '插件', exact: true })).toHaveAttribute('aria-current', 'page')
  } finally {
    await fixture.dispose()
  }
})

test('project rows expose hover actions and sort only the selected project', async (): Promise<void> => {
  const calls: Parameters<DesktopBridge['manageSession']>[0][] = []
  let created = 0
  const fixture = mountBrowserTest({
    createSession: async (input) => {
      created++
      return session('created', input.projectId, '新会话')
    },
    listSessions: async () => ({ revision: 1, sort: 'recent', entries: [] }),
    manageSession: async (input) => {
      calls.push(input)
      if (input.action.kind === 'sort')
        return {
          ...useWorkbench.getState().snapshot!.sessions,
          revision: 2,
          projectSorts: { ...(useWorkbench.getState().snapshot!.sessions.projectSorts ?? {}), [input.action.projectId]: input.action.value },
        }
      return useWorkbench.getState().snapshot!.sessions
    },
    getWorkbenchSnapshot: async () => useWorkbench.getState().snapshot!,
  })
  try {
    await page.viewport(1280, 900)
    const entries = [session('session-a', 'project-a', '会话一'), session('session-b', 'project-b', '会话二')]
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [
            { id: 'project-a', name: '项目一' },
            { id: 'project-b', name: '项目二' },
          ],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent', 'project-b': 'recent' }, entries },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    const firstProject = page.getByRole('button', { name: '项目一', exact: true })
    const actions = () => fixture.container.querySelector('[data-project-id="project-a"] .project-row-actions') as HTMLElement
    expect(getComputedStyle(actions()).opacity).toBe('0')
    const plus = fixture.container.querySelector<HTMLButtonElement>('[aria-label="在 项目一 中新建会话"]')!
    await act(async () => {
      plus.focus()
    })
    await settleBrowserTest()
    expect(getComputedStyle(actions()).opacity).toBe('1')
    await act(async () => {
      plus.blur()
      await firstProject.hover()
    })
    expect(getComputedStyle(actions()).opacity).toBe('1')
    await act(async () => {
      await page.getByRole('button', { name: '在 项目一 中新建会话', exact: true }).click()
    })
    await settleBrowserTest()
    expect(created).toBe(1)

    await act(async () => {
      await firstProject.hover()
      await page.getByRole('button', { name: '排序 项目一 的会话', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitemradio', { name: '最近更新', exact: true })).toBeChecked()
    await act(async () => {
      await page.getByRole('menuitemradio', { name: '手动排序', exact: true }).click()
    })
    await settleBrowserTest()
    expect(calls.at(-1)).toMatchObject({ action: { kind: 'sort', projectId: 'project-a', value: 'manual' } })
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
    })

    await act(async () => {
      await page.getByRole('button', { name: '项目二', exact: true }).hover()
      await page.getByRole('button', { name: '排序 项目二 的会话', exact: true }).click()
    })
    await expect.element(page.getByRole('menuitemradio', { name: '最近更新', exact: true })).toBeChecked()
  } finally {
    await fixture.dispose()
  }
})
