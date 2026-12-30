import { act, type FunctionComponent, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { SidebarProvider, SidebarTrigger } from '@workspace/ui/components/sidebar'
import { lazyContent } from '../../src/app/lazy-content.tsx'
import type { ProjectSettingsContentProps } from '../../src/workbench/project-settings.tsx'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { localSnapshot, mountBrowserTest, settleBrowserTest, workbenchSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'sidebar-loading', generation: 'one', projectId: 'project-a', conversationId: 'session-a', taskId: 'task-a' }
const local = localSnapshot(scope, {
  projects: [
    {
      id: 'project-a',
      name: '项目一',
      folder: { grantId: 'grant-a', name: '项目一', path: '/workspace/项目一' },
      permissions: { fileAccess: true, modelSend: true, browserAccess: true },
      files: [],
      grants: [{ id: 'grant-a', name: '项目一', active: true }],
      draftId: null,
    },
  ],
})

const PendingProjectSettings = lazyContent(() => new Promise<{ default: FunctionComponent<ProjectSettingsContentProps> }>(() => {}), '项目设置')

const View = (): ReactElement => (
  <MemoryRouter>
    <SidebarProvider>
      <SidebarTrigger />
      <WorkspaceSidebar projectSettingsContent={PendingProjectSettings} />
    </SidebarProvider>
    <div id="workspace-main" tabIndex={-1} />
  </MemoryRouter>
)

test('mobile project settings keeps its loading state inside the modal dialog without squeezing the sidebar flex row', async (): Promise<void> => {
  const fixture = mountBrowserTest()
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
      fixture.root.render(<View />)
    })
    await act(async () => {
      await page.getByRole('button', { name: 'Toggle Sidebar', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '项目一', exact: true }).hover()
      await page.getByRole('button', { name: '项目设置 项目一', exact: true }).click()
    })
    const loading = document.querySelector<HTMLElement>('[role="status"][aria-label="正在载入项目设置…"]')
    expect(loading).not.toBeNull()
    expect(loading!.closest('[data-slot="dialog-content"]')).toBe(loading!.closest('[role="dialog"]'))
    expect(loading!.closest('[role="dialog"]')).not.toBeNull()
    expect(fixture.container.querySelector('[role="status"][aria-label="正在载入项目设置…"]')).toBeNull()
    expect(fixture.container.querySelector('[data-slot="sidebar-wrapper"]')!.children).toHaveLength(2)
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
