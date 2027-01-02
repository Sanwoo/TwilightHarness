import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { toast } from 'sonner'
import type { WorkbenchSnapshot } from '@workspace/shared/resources'
import { defaultPreferences, type DesktopBridge, type LocalProject, type LocalSnapshot } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'settings-project-delete', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

const projectRow = (id: string, name: string, path: string): LocalProject => ({
  id,
  name,
  folder: { grantId: `grant-${id}`, name, path },
  permissions: { fileAccess: true },
  networkAllowlist: [],
  grants: [{ id: `grant-${id}`, name, active: true }],
  files: [],
})

const projectA = projectRow('project', '示例项目', '/workspace/示例项目')
const projectTwo = projectRow('project-two', '项目二', '/workspace/项目二')

const snapshotWith = (projects: LocalProject[], revision = 1, sequence = revision - 1): LocalSnapshot => localSnapshot(scope, { revision, sequence, projects })

const workbenchWith = (snapshot: LocalSnapshot): WorkbenchSnapshot => ({
  scopeId: scope.scopeId,
  generation: scope.generation,
  revision: snapshot.revision,
  connected: true,
  sessions: { revision: 1, sort: 'recent', projectSorts: {}, entries: [] },
  projects: snapshot.projects.map((project) => ({ id: project.id, name: project.name })),
  projectAccess: Object.fromEntries(snapshot.projects.map((project) => [project.id, 'a'.repeat(64)])),
  control: null,
  localTasks: [],
})

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  await act(async () => {
    const deadline = Date.now() + 5000
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}

const renderSidebar = async (fixture: ReturnType<typeof mountBrowserTest>, snapshot: LocalSnapshot, projectId: string, taskId: string): Promise<void> => {
  await page.viewport(1280, 900)
  await settleBrowserTest(() => {
    toast.dismiss()
    useLocalView.setState({ snapshot })
    useWorkspaceShell.setState({ creating: false, draft: '未发送草稿', sessionId: 'session-a', sessionError: '' })
    useWorkbench.setState({
      scope: `${scope.scopeId}:${scope.generation}`,
      snapshot: workbenchWith(snapshot),
      projectId,
      taskId,
      details: null,
      error: null,
      busy: false,
    })
    fixture.root.render(
      <MemoryRouter>
        <SidebarProvider>
          <WorkspaceSidebar />
        </SidebarProvider>
        <div id="workspace-main" tabIndex={-1} />
        <AppToaster />
      </MemoryRouter>,
    )
  })
}

const openProjectSettings = async (name: string): Promise<HTMLElement> => {
  await act(async () => {
    await page.getByRole('button', { name, exact: true }).hover()
    await page.getByRole('button', { name: `项目设置 ${name}`, exact: true }).click()
  })
  await expect.element(page.getByRole('dialog', { name: `项目设置 · ${name}`, exact: true })).toBeVisible()
  await expect.element(page.getByRole('button', { name: '删除项目', exact: true })).toBeVisible()
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  expect(dialog).not.toBeNull()
  return dialog!
}

const dialogText = (): string => document.querySelector('[role="dialog"]')?.textContent ?? ''

test('project settings dialog exposes scoped delete, disables while deleting, closes with a toast and falls back workspace selection', async () => {
  let current = snapshotWith([projectA, projectTwo], 1, 0)
  let localSnapshotReads = 0
  const calls: Parameters<DesktopBridge['removeProject']>[0][] = []
  const firstDelete = Promise.withResolvers<LocalSnapshot>()
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => {
      localSnapshotReads++
      return current
    },
    checkLocalSequence: async () => ({
      scopeId: current.scopeId,
      generation: current.generation,
      version: 1,
      sequence: current.sequence,
      resyncRequired: false,
    }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
    getWorkbenchSnapshot: async () => workbenchWith(current),
    getWorkbenchDetails: async (input) => ({
      scopeId: input.scopeId,
      generation: input.generation,
      projectId: input.projectId,
      taskId: input.taskId,
      pi: [],
    }),
    removeProject: async (input) => {
      calls.push(input)
      if (input.projectId === 'project') {
        return firstDelete.promise.then((snapshot) => {
          current = snapshot
          return snapshot
        })
      }
      current = snapshotWith([], 3, 2)
      return current
    },
  })
  try {
    await renderSidebar(fixture, current, projectA.id, 'task-a')
    await openProjectSettings('示例项目')
    const dangerText = dialogText()
    expect(dangerText).toContain('项目设置 · 示例项目')
    expect(dangerText).toContain('/workspace/示例项目')
    expect(dangerText).toContain('删除项目')
    expect(dangerText).not.toContain('将删除本项目的所有会话')
    const deleteButton = (): HTMLButtonElement | undefined =>
      [...(document.querySelector('[role="dialog"]')?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((button) => button.textContent?.trim() === '删除项目')
    expect(deleteButton()?.getAttribute('data-variant')).toBe('destructive')
    expect(deleteButton()?.disabled).toBe(false)
    const dialogRect = document.querySelector('[role="dialog"]')!.getBoundingClientRect()
    expect(deleteButton()!.getBoundingClientRect().left).toBeGreaterThan(dialogRect.left + dialogRect.width / 2)
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect([...document.querySelectorAll('button')].some((button) => /确认删除|确认取消/u.test(button.textContent ?? ''))).toBe(false)

    await act(async () => {
      await page.getByRole('button', { name: '删除项目', exact: true }).click()
    })
    await waitFor(() => calls.length === 1 && deleteButton()?.disabled === true, '删除项目进入忙碌状态')
    expect(calls[0]).toEqual({ scopeId: scope.scopeId, generation: scope.generation, expectedRevision: 1, projectId: projectA.id })
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(dialogText()).toContain('/workspace/示例项目')
    expect(useLocalView.getState().snapshot?.projects.map((project) => project.id)).toEqual(['project', 'project-two'])

    const afterFirst = snapshotWith([projectTwo], 2, 1)
    await settleBrowserTest(() => firstDelete.resolve(afterFirst))
    await waitFor(() => document.querySelector('[role="dialog"]') === null && document.body.textContent?.includes('项目已删除') === true, '删除后关闭项目设置并显示成功提示')
    await waitFor(() => localSnapshotReads >= 1, '刷新本地快照')
    expect(deleteButton()).toBeUndefined()
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(useLocalView.getState().snapshot?.projects.map((project) => project.id)).toEqual(['project-two'])
    expect(useLocalView.getState().snapshot?.revision).toBe(2)
    expect(useWorkbench.getState().projectId).toBe('project-two')
    expect(useWorkbench.getState().taskId).toBe('')
    await waitFor(
      () =>
        useWorkbench
          .getState()
          .snapshot?.projects.map((project) => project.id)
          .join(',') === 'project-two',
      '工作台回退到剩余第一个项目',
    )
    expect(useWorkspaceShell.getState().creating).toBe(true)
    expect(useWorkspaceShell.getState().sessionId).toBeUndefined()
    expect(useWorkspaceShell.getState().draft).toBe('')
    await waitFor(() => document.activeElement === document.getElementById('workspace-main'), '删除后焦点返回工作区主区域')
    expect(fixture.container.textContent).toContain('项目二')
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent?.startsWith('示例项目'))).toBe(false)

    await openProjectSettings('项目二')
    await act(async () => {
      await page.getByRole('button', { name: '删除项目', exact: true }).click()
    })
    await waitFor(() => calls.length === 2 && document.querySelector('[role="dialog"]') === null && useLocalView.getState().snapshot?.projects.length === 0, '删除最后一个项目回退空状态')
    expect(calls[1]).toEqual({ scopeId: scope.scopeId, generation: scope.generation, expectedRevision: 2, projectId: projectTwo.id })
    expect(useLocalView.getState().snapshot?.projects).toEqual([])
    expect(useWorkbench.getState().projectId).toBe('')
    expect(useWorkbench.getState().taskId).toBe('')
    await waitFor(() => useWorkbench.getState().snapshot?.projects.length === 0, '工作台清空项目')
    expect(fixture.container.textContent).not.toContain('暂无项目')
    await expect.element(page.getByRole('button', { name: '打开文件夹', exact: true })).toBeVisible()
    expect(document.body.textContent).toContain('项目已删除')
  } finally {
    await fixture.dispose()
  }
})

test('project deletion failure, native cancellation and unchanged snapshot keep the dialog and current project with readable errors', async () => {
  const current = snapshotWith([projectA, projectTwo], 1, 0)
  let mode: 'running' | 'cancel' | 'unchanged' = 'running'
  const calls: Parameters<DesktopBridge['removeProject']>[0][] = []
  const fixture = mountBrowserTest({
    getLocalSnapshot: async () => current,
    checkLocalSequence: async () => ({
      scopeId: current.scopeId,
      generation: current.generation,
      version: 1,
      sequence: current.sequence,
      resyncRequired: false,
    }),
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
    getWorkbenchSnapshot: async () => workbenchWith(current),
    getWorkbenchDetails: async (input) => ({
      scopeId: input.scopeId,
      generation: input.generation,
      projectId: input.projectId,
      taskId: input.taskId,
      pi: [],
    }),
    removeProject: async (input) => {
      calls.push(input)
      if (mode === 'running') throw new Error('项目仍有运行中的任务，无法删除。')
      if (mode === 'cancel') throw new Error('OperationCancelled: 用户取消确认')
      return current
    },
  })
  try {
    await renderSidebar(fixture, current, projectA.id, 'task-a')
    await openProjectSettings('示例项目')

    const toastError = (): string => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? ''
    await act(async () => {
      await page.getByRole('button', { name: '删除项目', exact: true }).click()
    })
    await waitFor(() => toastError().includes('项目仍有运行中的任务，无法删除。'), '展示运行中错误')
    expect(calls[0]).toEqual({ scopeId: scope.scopeId, generation: scope.generation, expectedRevision: 1, projectId: projectA.id })
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
    expect(useLocalView.getState().snapshot?.projects.map((project) => project.id)).toEqual(['project', 'project-two'])
    expect(useLocalView.getState().error).toBeNull()
    expect(dialogText()).toContain('/workspace/示例项目')
    expect(dialogText()).not.toContain('项目仍有运行中的任务，无法删除。')
    expect(document.body.textContent).not.toContain('项目已删除')
    expect(useWorkbench.getState().projectId).toBe(projectA.id)
    expect(useWorkbench.getState().taskId).toBe('task-a')

    mode = 'cancel'
    await act(async () => {
      await page.getByRole('button', { name: '删除项目', exact: true }).click()
    })
    await waitFor(() => toastError().includes('用户取消确认'), '展示取消错误')
    expect(document.body.textContent).not.toContain('项目已删除')
    expect(useLocalView.getState().snapshot?.projects.map((project) => project.id)).toEqual(['project', 'project-two'])
    expect(dialogText()).toContain('/workspace/示例项目')
    expect(dialogText()).not.toContain('用户取消确认')

    mode = 'unchanged'
    await act(async () => {
      await page.getByRole('button', { name: '删除项目', exact: true }).click()
    })
    await waitFor(() => toastError().includes('项目删除未生效，项目仍存在；请刷新后重试。'), '未变化快照不算成功')
    expect(document.body.textContent).not.toContain('项目已删除')
    expect(useLocalView.getState().snapshot?.projects.map((project) => project.id)).toEqual(['project', 'project-two'])
    expect(dialogText()).toContain('/workspace/示例项目')
    expect(dialogText()).not.toContain('项目删除未生效')
    expect(useWorkbench.getState().projectId).toBe(projectA.id)
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
