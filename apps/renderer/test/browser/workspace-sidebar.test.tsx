import { act, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import type { DesktopBridge } from '@workspace/shared/shell'
import type { SessionEntry } from '@workspace/shared/sessions'
import { SidebarProvider, SidebarTrigger } from '@workspace/ui/components/sidebar'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { mountBrowserTest, settleBrowserTest, workbenchSnapshot, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'sidebar-commands', generation: 'one', projectId: 'project-a', conversationId: 'session-a', taskId: 'task-a' }
const projectA = {
  id: 'project-a',
  name: '项目一',
  folder: { grantId: 'grant-a', name: '项目一', path: '/workspace/项目一' },
  permissions: { fileAccess: true },
  networkAllowlist: [],
  files: [],
  grants: [{ id: 'grant-a', name: '项目一', active: true }],
}
const projectB = {
  ...projectA,
  id: 'project-b',
  name: '项目二',
  folder: { ...projectA.folder, grantId: 'grant-b', name: '项目二', path: '/workspace/项目二' },
  grants: [{ id: 'grant-b', name: '项目二', active: true }],
}
const local = localSnapshot(scope, { projects: [projectA, projectB] })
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

const View = ({ initialEntries = ['/'] }: { initialEntries?: string[] } = {}): ReactElement => (
  <MemoryRouter initialEntries={initialEntries}>
    <SidebarProvider>
      <WorkspaceSidebar />
    </SidebarProvider>
    <div id="workspace-main" tabIndex={-1} />
  </MemoryRouter>
)

test('sidebar commands open the search palette and move session range into more', async (): Promise<void> => {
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
    await expect.element(page.getByRole('link', { name: '插件', exact: true })).toHaveAttribute('href', '/plugins')

    await act(async () => {
      await page.getByRole('button', { name: '搜索', exact: true }).click()
    })
    const search = page.getByRole('combobox', { name: '搜索会话', exact: true })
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
    expect(document.querySelector('[aria-label="搜索会话"]')).toBeNull()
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
      await page.getByRole('combobox', { name: '搜索会话', exact: true }).fill('已完成')
      await userEvent.keyboard('{Escape}')
      await page.getByRole('link', { name: '插件', exact: true }).click()
    })
    await settleBrowserTest()
    expect(document.querySelector('[aria-label="搜索会话"]')).toBeNull()
    await expect.element(page.getByRole('link', { name: '插件', exact: true })).toHaveAttribute('aria-current', 'page')
  } finally {
    await fixture.dispose()
  }
})

test('sidebar does not offer open folder before the local snapshot is ready', async (): Promise<void> => {
  let requests = 0
  const emptyLocal = localSnapshot(scope, { projects: [] })
  const fixture = mountBrowserTest({
    openProjectFolder: async () => {
      requests++
      return { outcome: 'cancelled', snapshot: emptyLocal }
    },
    searchSessions: async (input) => ({ ...input, results: [], hasMore: false, unavailable: 0 }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: null, busy: false, error: null })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    expect([...fixture.container.querySelectorAll('.sidebar-commands > *')].map((node) => node.textContent?.trim())).toEqual(['新会话', '搜索', '插件', '更多'])
    const loadingPrimary = fixture.container.querySelector<HTMLButtonElement>('.sidebar-commands > button')!
    expect(loadingPrimary.disabled).toBe(true)
    expect(loadingPrimary.getAttribute('aria-busy')).toBe('true')
    expect(fixture.container.querySelector('.sidebar-commands')?.textContent).not.toContain('打开文件夹')
    await settleBrowserTest(() => useLocalView.setState({ snapshot: emptyLocal }))
    const primary = fixture.container.querySelector<HTMLButtonElement>('.sidebar-commands > button')!
    expect(primary.disabled).toBe(false)
    expect(primary.textContent?.trim()).toBe('打开文件夹')
    await act(async () => {
      await page.getByRole('button', { name: '打开文件夹', exact: true }).click()
    })
    await settleBrowserTest()
    expect(requests).toBe(1)
  } finally {
    await fixture.dispose()
  }
})

test('sidebar no-project state uses open folder as the primary command and disables it while busy', async (): Promise<void> => {
  const pending = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['openProjectFolder']>>>()
  let requests = 0
  const emptyLocal = localSnapshot(scope, { projects: [] })
  const fixture = mountBrowserTest({
    openProjectFolder: async () => {
      requests++
      return pending.promise
    },
    searchSessions: async (input) => ({ ...input, results: [], hasMore: false, unavailable: 0 }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: emptyLocal })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    expect([...fixture.container.querySelectorAll('.sidebar-commands > *')].map((node) => node.textContent?.trim())).toEqual(['打开文件夹', '搜索', '插件', '更多'])
    expect(fixture.container.textContent).not.toContain('暂无项目')
    expect(fixture.container.querySelector('.sidebar-empty-projects')).toBeNull()
    const primary = fixture.container.querySelector<HTMLButtonElement>('.sidebar-commands > button')!
    expect(primary.querySelector('.lucide-folder-open')).not.toBeNull()
    expect(primary.disabled).toBe(false)
    await act(async () => {
      await page.getByRole('button', { name: '打开文件夹', exact: true }).click()
    })
    await settleBrowserTest()
    expect(requests).toBe(1)
    expect(primary.disabled).toBe(true)
    expect(primary.getAttribute('aria-busy')).toBe('true')
    await act(async () => {
      pending.resolve({ outcome: 'cancelled', snapshot: emptyLocal })
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector<HTMLButtonElement>('.sidebar-commands > button')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('sidebar keeps the plugin entry active for matched plugin route variants', async (): Promise<void> => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(1280, 900)
    for (const path of ['/plugins', '/plugins/', '/plugins//', '/PLUGINS']) {
      await settleBrowserTest(() => {
        useLocalView.setState({ snapshot: local })
        useWorkbench.setState({
          snapshot: { ...workbenchSnapshot(scope, 1), projects: [{ id: 'project-a', name: '项目一' }], sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [] } },
        })
        fixture.root.render(<View key={path} initialEntries={[path]} />)
      })
      const pluginLink = page.getByRole('link', { name: '插件', exact: true })
      await expect.element(pluginLink).toHaveAttribute('href', '/plugins')
      await expect.element(pluginLink).toHaveAttribute('aria-current', 'page')
    }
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
    listSessions: async () => ({ revision: 1, sort: 'recent', projectSorts: {}, entries: [] }),
    manageSession: async (input) => {
      calls.push(input)
      if (input.action.kind === 'sort')
        return {
          ...useWorkbench.getState().snapshot!.sessions,
          revision: 2,
          projectSorts: { ...useWorkbench.getState().snapshot!.sessions.projectSorts, [input.action.projectId]: input.action.value },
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
    expect([...actions().querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual(['排序 项目一 的会话', '在 项目一 中新建会话', '项目设置 项目一'])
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

test('project sort failures use toast feedback without an inline sidebar hint', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    listSessions: async () => ({ revision: 1, sort: 'recent', projectSorts: {}, entries: [] }),
    manageSession: async () => {
      throw new Error('排序未保存')
    },
    getWorkbenchSnapshot: async () => useWorkbench.getState().snapshot!,
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      toast.dismiss()
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [{ id: 'project-a', name: '项目一' }],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries: [] },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(
        <>
          <View />
          <AppToaster />
        </>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: '项目一', exact: true }).hover()
      await page.getByRole('button', { name: '排序 项目一 的会话', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('menuitemradio', { name: '手动排序', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('排序未保存')
    expect(fixture.container.querySelector('.sidebar-hint')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('project settings button opens an accessible dialog and returns focus when closed', async (): Promise<void> => {
  const fixture = mountBrowserTest({})
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [
            { id: 'project-a', name: '项目一' },
            { id: 'project-b', name: '项目二' },
          ],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries: [] },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    const settingsButton = page.getByRole('button', { name: '项目设置 项目一', exact: true })
    const project = page.getByRole('button', { name: '项目一', exact: true })
    expect(settingsButton.element().querySelector('svg')?.classList.contains('lucide-settings')).toBe(true)
    const settingsControl = fixture.container.querySelector<HTMLButtonElement>('button[aria-label="项目设置 项目一"]')!
    await act(async () => {
      await project.hover()
      settingsControl.focus()
      settingsControl.click()
    })
    expect(fixture.container.querySelector('[role="dialog"]')).toBeNull()
    expect(fixture.container.querySelector('[data-slot="sidebar-wrapper"]')!.children).toHaveLength(1)
    expect(document.querySelector('[data-slot="dialog-overlay"]')).not.toBeNull()
    await expect.element(page.getByRole('button', { name: '删除项目', exact: true })).toBeVisible()
    const dialog = page.getByRole('dialog', { name: '项目设置 · 项目一', exact: true })
    await expect.element(dialog).toBeVisible()
    expect(dialog.element().getAttribute('data-slot')).toBe('dialog-content')
    expect(dialog.element().textContent).toContain('/workspace/项目一')
    expect(dialog.element().textContent).not.toContain('/workspace/项目一 · 已授权')
    expect(dialog.element().querySelector('[data-slot="breadcrumb"]')).toBeNull()
    expect(dialog.element().textContent).toContain('删除项目')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull()
    await expect.poll(() => document.activeElement === settingsButton.element()).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('project settings closes and clears its selection when the project leaves the snapshot', async (): Promise<void> => {
  const fixture = mountBrowserTest({})
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [{ id: 'project-a', name: '项目一' }],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries: [] },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    await act(async () => {
      await page.getByRole('button', { name: '项目一', exact: true }).hover()
      await page.getByRole('button', { name: '项目设置 项目一', exact: true }).click()
    })
    await expect.element(page.getByRole('dialog', { name: '项目设置 · 项目一', exact: true })).toBeVisible()
    await settleBrowserTest(() => useLocalView.setState({ snapshot: { ...local, projects: [] } }))
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull()
    await settleBrowserTest(() => useLocalView.setState({ snapshot: local }))
    await settleBrowserTest()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('mobile drawer closes when opening project settings while the dialog stays mounted and escapes to workspace main', async (): Promise<void> => {
  const fixture = mountBrowserTest({})
  try {
    await page.viewport(390, 844)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [{ id: 'project-a', name: '项目一' }],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries: [] },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <SidebarTrigger />
            <WorkspaceSidebar />
          </SidebarProvider>
          <div id="workspace-main" tabIndex={-1} />
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await page.getByRole('button', { name: 'Toggle Sidebar', exact: true }).click()
    })
    await settleBrowserTest()
    const project = page.getByRole('button', { name: '项目一', exact: true })
    const settingsButton = page.getByRole('button', { name: '项目设置 项目一', exact: true })
    await act(async () => {
      await project.hover()
      await settingsButton.click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('dialog', { name: '项目设置 · 项目一', exact: true })).toBeVisible()
    await expect.poll(() => document.querySelector('[data-slot="sidebar"][data-mobile="true"]')?.getAttribute('data-state') ?? 'closed').toBe('closed')
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(document.getElementById('workspace-main'))
  } finally {
    await fixture.dispose()
  }
})

test('search palette filters grouped sessions and projects, supports scopes and keyboard activation, and returns focus', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    searchSessions: async (input) => ({ ...input, results: [], hasMore: false, unavailable: 0 }),
  })
  const optionTexts = (): string[] => [...document.querySelectorAll<HTMLElement>('.search-palette-results [role="option"]')].map((node) => node.textContent ?? '')
  const activeOption = (): Element | null => document.querySelector('.search-palette-results [aria-selected="true"]')
  try {
    await page.viewport(1280, 900)
    const entries = [session('session-a', 'project-a', '设计搜索面板'), session('session-b', 'project-b', '响应式布局')]
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [
            { id: 'project-a', name: '项目一' },
            { id: 'project-b', name: '项目二' },
          ],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    await act(async () => {
      await page.getByRole('button', { name: '搜索', exact: true }).click()
    })
    const search = page.getByRole('combobox', { name: '搜索会话', exact: true })
    await expect.element(search).toBeVisible()
    expect(document.activeElement).toBe(document.querySelector('[aria-label="搜索会话"]'))
    const dialogRect = document.querySelector<HTMLElement>('.session-search-dialog')!.getBoundingClientRect()
    expect(dialogRect.width).toBeCloseTo(640, 0)
    expect(dialogRect.left).toBeCloseTo(320, 0)
    expect(dialogRect.top).toBeCloseTo(99, 0)
    expect([...document.querySelectorAll('.search-palette-group-label')].map((node) => node.textContent)).toEqual(['最近会话', '项目'])
    expect(optionTexts()).toHaveLength(4)
    expect(document.querySelector('.search-palette-results mark')).toBeNull()
    await act(async () => {
      page.getByRole('button', { name: '项目', exact: true }).element().focus()
      await userEvent.keyboard('{Enter}')
    })
    await settleBrowserTest()
    expect(document.querySelector('.search-palette-scope[aria-pressed="true"]')?.textContent).toBe('项目')
    expect(document.activeElement).toBe(document.querySelector('[aria-label="搜索会话"]'))
    await act(async () => {
      await page.getByRole('button', { name: '全部', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await search.fill('设计')
    })
    await settleBrowserTest()
    expect(optionTexts().every((text) => !text.includes('项目二'))).toBe(true)
    expect(optionTexts()).toHaveLength(2)
    expect([...document.querySelectorAll('.search-palette-results mark')].map((node) => node.textContent)).toContain('设计')
    await act(async () => {
      await page.getByRole('button', { name: '项目', exact: true }).click()
      await page.getByRole('button', { name: '会话', exact: true }).click()
    })
    await settleBrowserTest()
    expect(optionTexts()).toHaveLength(1)
    expect(optionTexts()[0]).toContain('设计搜索面板')
    expect(document.activeElement).toBe(document.querySelector('[aria-label="搜索会话"]'))
    await act(async () => {
      await page.getByRole('button', { name: '清空搜索', exact: true }).click()
      await page.getByRole('button', { name: '全部', exact: true }).click()
    })
    await settleBrowserTest()
    expect(optionTexts()).toHaveLength(4)
    expect(document.activeElement).toBe(document.querySelector('[aria-label="搜索会话"]'))
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.querySelector('[aria-label="搜索会话"]')).toBeNull()
    const trigger = fixture.container.querySelector<HTMLButtonElement>('[data-sidebar-search-trigger]')!
    expect(document.activeElement).toBe(trigger)
    await act(async () => {
      await userEvent.keyboard('{Control>}k{/Control}')
    })
    await expect.element(page.getByRole('combobox', { name: '搜索会话', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('combobox', { name: '搜索会话', exact: true }).fill('响应式')
      await userEvent.keyboard('{ArrowDown}')
    })
    await settleBrowserTest()
    expect(activeOption()?.textContent).toContain('项目二')
    expect(activeOption()?.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('[role="combobox"]')?.getAttribute('aria-activedescendant')).toBe(activeOption()?.id)
    await act(async () => {
      await userEvent.keyboard('{ArrowDown}{Enter}')
    })
    await settleBrowserTest()
    await expect.poll(() => document.querySelector('[aria-label="搜索会话"]')).toBeNull()
    expect(useWorkbench.getState().projectId).toBe('project-b')
    expect(useWorkbench.getState().taskId).toBe('task-session-b')
    expect(document.activeElement).toBe(trigger)
    await act(async () => {
      trigger.blur()
      await userEvent.keyboard('{Control>}k{/Control}')
    })
    await expect.element(page.getByRole('combobox', { name: '搜索会话', exact: true })).toBeVisible()
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(document.activeElement).toBe(fixture.container.querySelector('#workspace-main'))
  } finally {
    await fixture.dispose()
  }
})

test('search palette project results expand the project and close the palette', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    searchSessions: async (input) => ({ ...input, results: [], hasMore: false, unavailable: 0 }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [
            { id: 'project-a', name: '项目一' },
            { id: 'project-b', name: '项目二' },
          ],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries: [] },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    const projectToggle = fixture.container.querySelector<HTMLButtonElement>('[data-project-id="project-b"] .project-nav-button')!
    expect(projectToggle.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      await page.getByRole('button', { name: '搜索', exact: true }).click()
      await page.getByRole('button', { name: '项目', exact: true }).click()
      await page.getByRole('option', { name: /项目二/u }).click()
    })
    await settleBrowserTest()
    expect(document.querySelector('[aria-label="搜索会话"]')).toBeNull()
    expect(fixture.container.querySelector('[data-project-id="project-b"] .project-nav-button')?.getAttribute('aria-expanded')).toBe('true')
  } finally {
    await fixture.dispose()
  }
})

test('search palette ignores Enter and arrows while IME composition is active', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    searchSessions: async (input) => ({ ...input, results: [], hasMore: false, unavailable: 0 }),
  })
  try {
    await page.viewport(1280, 900)
    const entries = [session('session-a', 'project-a', '设计搜索面板')]
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [{ id: 'project-a', name: '项目一' }],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    const taskIdBefore = useWorkbench.getState().taskId
    await act(async () => {
      await page.getByRole('button', { name: '搜索', exact: true }).click()
      const input = page.getByRole('combobox', { name: '搜索会话', exact: true })
      await input.fill('设计')
      const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })
      input.element().dispatchEvent(composing)
      expect(composing.defaultPrevented).toBe(false)
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('combobox', { name: '搜索会话', exact: true })).toBeVisible()
    expect(useWorkbench.getState().taskId).toBe(taskIdBefore)
  } finally {
    await fixture.dispose()
  }
})

test('search palette shows body-search progress, snippets, limited and unavailable status, and errors', async (): Promise<void> => {
  const reply = Promise.withResolvers<Awaited<ReturnType<DesktopBridge['searchSessions']>>>()
  const fixture = mountBrowserTest({
    searchSessions: async (input) => {
      if (input.query === '正文') return reply.promise
      if (input.query === '失败') throw new Error('search failed')
      return { ...input, results: [], hasMore: false, unavailable: 0 }
    },
  })
  try {
    await page.viewport(1280, 900)
    const entries = [session('session-a', 'project-a', '设计搜索面板'), session('session-b', 'project-b', '普通会话')]
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({
        snapshot: {
          ...workbenchSnapshot(scope, 1),
          projects: [
            { id: 'project-a', name: '项目一' },
            { id: 'project-b', name: '项目二' },
          ],
          sessions: { revision: 1, sort: 'recent', projectSorts: { 'project-a': 'recent' }, entries },
        },
      })
      useWorkspaceShell.setState({ creating: false, sessionId: undefined })
      fixture.root.render(<View />)
    })
    await act(async () => {
      await page.getByRole('button', { name: '搜索', exact: true }).click()
      await page.getByRole('combobox', { name: '搜索会话', exact: true }).fill('正文')
    })
    await settleBrowserTest()
    expect(document.body.textContent).toContain('正在检索正文…')
    expect(document.body.textContent).not.toContain('没有找到匹配结果')
    expect(document.querySelector('[role="combobox"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="combobox"]')?.hasAttribute('aria-controls')).toBe(false)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 300))
    })
    await act(async () => {
      reply.resolve({
        ...scope,
        query: '正文',
        results: [{ id: 'session-b', projectId: 'project-b', taskId: 'task-session-b', snippet: '这里有正文匹配的片段' }],
        hasMore: true,
        unavailable: 1,
      })
    })
    await settleBrowserTest()
    await expect.element(page.getByText('这里有正文匹配的片段', { exact: true })).toBeVisible()
    expect(document.querySelector('[role="combobox"]')?.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[role="combobox"]')?.getAttribute('aria-controls')).toBe(document.querySelector('.search-palette-results')?.id)
    expect([...document.querySelectorAll('.search-palette-results [role="option"] mark')].map((node) => node.textContent)).toContain('正文')
    expect(document.querySelector('.search-palette-status')?.textContent).toBe('2 个结果 · 正文匹配 1 项 · 1 项正文不可访问 · 请缩小查询')
    await act(async () => {
      await page.getByRole('combobox', { name: '搜索会话', exact: true }).fill('失败')
    })
    await expect.element(page.getByRole('alert')).toHaveTextContent('正文搜索失败，请修改查询后重试。')
    await expect.element(page.getByText('没有找到匹配结果', { exact: true })).toBeVisible()
  } finally {
    await fixture.dispose()
  }
})
