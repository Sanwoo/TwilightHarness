import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, expect, test } from 'vitest'
import { toast } from 'sonner'
import { page } from 'vitest/browser'
import type { SessionDirectory, SessionEntry } from '@workspace/shared/sessions'
import { defaultPreferences, type DesktopBridge } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import { useWorkspaceShell } from '../../src/workbench/workspace-shell.ts'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { flushPendingSessionDeletes, scheduleSessionDelete, sessionDeleteUndoMs, undoSessionDelete, usePendingSessionDeletes } from '../../src/workbench/sessions/pending-session-deletes.ts'
import { workbenchSnapshot, mountBrowserTest, settleBrowserTest, localSnapshot } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'delete-scope', generation: 'one', projectId: 'project', conversationId: 'session-one', taskId: 'task-one' }
const local = localSnapshot(scope, {
  projects: [
    {
      id: scope.projectId,
      name: '示例项目',
      folder: { grantId: 'grant', name: '示例项目', path: '/workspace/示例项目' },
      permissions: { fileAccess: true },
      networkAllowlist: [],
      files: [],
      grants: [{ id: 'grant', name: '示例项目', active: true }],
    },
  ],
})
const session = (id: string, taskId: string, title: string): SessionEntry => ({
  id,
  projectId: scope.projectId,
  rootTaskId: taskId,
  taskId,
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
  completion: 'task:1:1',
  unread: false,
  needsAttention: false,
})
const entries = [session('session-one', 'task-one', '第一个会话'), session('session-two', 'task-two', '第二个会话')]
const snapshot = (revision = 1, rows: SessionEntry[] = entries) => ({
  ...workbenchSnapshot(scope, revision),
  projects: [{ id: scope.projectId, name: '示例项目' }],
  sessions: { revision, sort: 'recent' as const, projectSorts: {}, entries: rows },
  control: {
    tasks: rows.map((row) => ({
      task: {
        task_id: row.taskId,
        project_id: scope.projectId,
        task_version: 1,
        revision: 1,
        attempt: 1,
        phase: 'completed' as const,
        owner_device_id: 'owner',
        question_id: null,
        project_version: 1,
      },
      current_project_version: 1,
    })),
    commands: [],
  },
})
const searchSessions = async (input: Parameters<DesktopBridge['searchSessions']>[0]) => ({ ...input, results: [], hasMore: false, unavailable: 0 })

const resetPendingDeletes = (): void => {
  usePendingSessionDeletes.setState({ pending: [], offers: [], error: '' })
}

beforeEach(() => {
  toast.dismiss()
})

const renderSidebar = async (fixture: ReturnType<typeof mountBrowserTest>, taskId = scope.taskId): Promise<void> => {
  await settleBrowserTest(() => {
    resetPendingDeletes()
    useLocalView.setState({ snapshot: local })
    useWorkspaceShell.setState({ creating: false, sessionId: undefined, draft: '' })
    useWorkbench.setState({ snapshot: snapshot(), projectId: scope.projectId, taskId })
    fixture.root.render(
      <MemoryRouter>
        <SidebarProvider>
          <WorkspaceSidebar />
        </SidebarProvider>
        <AppToaster />
      </MemoryRouter>,
    )
  })
}

test('deleting a session hides it immediately, offers eight-second undo and only sends the delete second', async (): Promise<void> => {
  const calls: Parameters<DesktopBridge['manageSession']>[0][] = []
  let deleted = false
  const fixture = mountBrowserTest({
    manageSession: async (input) => {
      calls.push(input)
      deleted = true
      return { revision: 2, sort: 'recent', projectSorts: {}, entries: [entries[1]!] }
    },
    searchSessions,
    getWorkbenchSnapshot: async () => (deleted ? snapshot(2, [entries[1]!]) : snapshot()),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await renderSidebar(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '管理会话 第一个会话', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('menuitem', { name: '删除会话', exact: true }).click()
    })
    await expect.element(page.getByRole('heading', { name: '删除会话', exact: true })).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '确认删除', exact: true }).click()
    })
    await settleBrowserTest()
    expect(calls).toEqual([])
    expect(usePendingSessionDeletes.getState().pending.map((row) => row.id)).toEqual([entries[0]!.id])
    expect(usePendingSessionDeletes.getState().offers.map((row) => row.id)).toEqual([entries[0]!.id])
    expect(fixture.container.querySelector('[data-session-id="session-one"]')).toBeNull()
    expect(useWorkbench.getState().taskId).toBe('task-two')
    await expect.element(page.getByText(/8 秒内可撤销/)).toBeVisible()
    await act(async () => {
      await page.getByRole('button', { name: '撤销', exact: true }).click()
    })
    await settleBrowserTest()
    expect(usePendingSessionDeletes.getState().pending).toEqual([])
    expect(fixture.container.querySelector('[data-session-id="session-one"]')).not.toBeNull()
    expect(calls).toEqual([])

    await act(async () => {
      await page.getByRole('button', { name: '管理会话 第一个会话', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('menuitem', { name: '删除会话', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('button', { name: '确认删除', exact: true }).click()
    })
    await act(async () => {
      await flushPendingSessionDeletes()
    })
    await settleBrowserTest()
    expect(calls).toEqual([{ scopeId: scope.scopeId, generation: scope.generation, revision: 1, action: { kind: 'delete', id: entries[0]!.id } }])
    expect(usePendingSessionDeletes.getState().pending).toEqual([])
    expect(sessionDeleteUndoMs).toBe(8000)
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})

test('a rejected session delete restores the row and exposes the failure', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    manageSession: async () => {
      throw new Error('仍有活动后台 Job。请先取消并等待进程清理后再删除会话。')
    },
    searchSessions,
    getWorkbenchSnapshot: async () => snapshot(),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await renderSidebar(fixture, '')
    await act(async () => {
      await page.getByRole('button', { name: '管理会话 第一个会话', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('menuitem', { name: '删除会话', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('button', { name: '确认删除', exact: true }).click()
    })
    await act(async () => {
      await flushPendingSessionDeletes()
    })
    await settleBrowserTest()
    expect(usePendingSessionDeletes.getState().pending).toEqual([])
    expect(usePendingSessionDeletes.getState().error).toMatch(/仍有活动后台 Job/)
    await expect.element(page.getByText(/仍有活动后台 Job/)).toBeVisible()
    expect(fixture.container.querySelector('[data-session-id="session-one"]')).not.toBeNull()
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})

test('session action dialog failures use toast while keeping the dialog and input', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    manageSession: async () => {
      throw new Error('会话名称已存在。')
    },
    searchSessions,
    getWorkbenchSnapshot: async () => snapshot(),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await renderSidebar(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '管理会话 第一个会话', exact: true }).click()
    })
    await act(async () => {
      await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
    })
    await expect.element(page.getByRole('dialog', { name: '重命名会话', exact: true })).toBeVisible()
    const titleInput = page.getByRole('textbox', { name: '会话名称', exact: true })
    await act(async () => {
      await titleInput.fill('新的名称')
    })
    await act(async () => {
      await page.getByRole('button', { name: '保存名称', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('会话名称已存在。')
    await expect.element(page.getByRole('dialog', { name: '重命名会话', exact: true })).toBeVisible()
    expect(document.querySelector<HTMLInputElement>('#rename-session-one')?.value).toBe('新的名称')
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('a pending delete is dropped without IPC after the profile scope changes', async (): Promise<void> => {
  const calls: Parameters<DesktopBridge['manageSession']>[0][] = []
  const fixture = mountBrowserTest({
    manageSession: async (input) => {
      calls.push(input)
      return { revision: 2, sort: 'recent', projectSorts: {}, entries: [entries[1]!] }
    },
    getWorkbenchSnapshot: async () => snapshot(),
  })
  try {
    useWorkbench.setState({ snapshot: snapshot(), projectId: scope.projectId, taskId: scope.taskId })
    scheduleSessionDelete(entries[0]!)
    useWorkbench.setState((saved) => ({
      snapshot: saved.snapshot ? { ...saved.snapshot, scopeId: 'other-scope', generation: 'two' } : null,
    }))
    await flushPendingSessionDeletes()
    expect(calls).toEqual([])
    expect(usePendingSessionDeletes.getState().pending).toEqual([])
    expect(usePendingSessionDeletes.getState().error).toBe('')
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})

test('flushing multiple deletes serializes them with the latest catalog revision', async (): Promise<void> => {
  let revision = 1
  let active = 0
  let peak = 0
  const deleted = new Set<string>()
  const calls: Parameters<DesktopBridge['manageSession']>[0][] = []
  const remaining = (): SessionEntry[] => entries.filter((entry) => !deleted.has(entry.id))
  const fixture = mountBrowserTest({
    manageSession: async (input): Promise<SessionDirectory> => {
      calls.push(input)
      active++
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 0))
      active--
      if (input.revision !== revision) throw new Error(`stale revision ${input.revision}`)
      revision++
      if (input.action.kind === 'delete') deleted.add(input.action.id)
      return { revision, sort: 'recent', projectSorts: {}, entries: remaining() }
    },
    getWorkbenchSnapshot: async () => snapshot(revision, remaining()),
  })
  try {
    useWorkbench.setState({ snapshot: snapshot(), projectId: scope.projectId, taskId: scope.taskId })
    scheduleSessionDelete(entries[0]!)
    scheduleSessionDelete(entries[1]!)
    await flushPendingSessionDeletes()
    expect(calls.map((input) => input.revision)).toEqual([1, 2])
    expect(peak).toBe(1)
    expect(usePendingSessionDeletes.getState().pending).toEqual([])
    expect(usePendingSessionDeletes.getState().error).toBe('')
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})

test('quit flushing also waits for an in-flight session deletion', async (): Promise<void> => {
  const gate = Promise.withResolvers<SessionDirectory>()
  const started = Promise.withResolvers<void>()
  let calls = 0
  const fixture = mountBrowserTest({
    manageSession: async () => {
      calls++
      started.resolve()
      return gate.promise
    },
    getWorkbenchSnapshot: async () => snapshot(2, [entries[1]!]),
  })
  try {
    useWorkbench.setState({ snapshot: snapshot(), projectId: scope.projectId, taskId: scope.taskId })
    scheduleSessionDelete(entries[0]!)
    const first = flushPendingSessionDeletes()
    await started.promise
    let secondSettled = false
    const second = flushPendingSessionDeletes().then(() => {
      secondSettled = true
    })
    await Promise.resolve()
    expect(secondSettled).toBe(false)
    gate.resolve({ revision: 2, sort: 'recent', projectSorts: {}, entries: [entries[1]!] })
    await Promise.all([first, second])
    expect(secondSettled).toBe(true)
    expect(calls).toBe(1)
    expect(usePendingSessionDeletes.getState().pending).toEqual([])
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})

test('dismissing pending delete toasts reconciles store state and cannot resurrect them', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    manageSession: async () => {
      throw new Error('删除未完成，请重试。')
    },
    searchSessions,
    getWorkbenchSnapshot: async () => snapshot(),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await renderSidebar(fixture)
    await settleBrowserTest(() => scheduleSessionDelete(entries[0]!))
    await expect.element(page.getByText(/8 秒内可撤销/)).toBeVisible()
    await act(async () => toast.dismiss(`session-delete-${entries[0]!.id}`))
    await expect.poll(() => usePendingSessionDeletes.getState().pending).toEqual([])
    expect(usePendingSessionDeletes.getState().offers).toEqual([])
    await expect.poll(() => fixture.container.ownerDocument.querySelectorAll('[role="status"].app-toast').length).toBe(0)

    await act(async () => scheduleSessionDelete(entries[1]!))
    expect(usePendingSessionDeletes.getState().pending.map((row) => row.id)).toEqual([entries[1]!.id])
    await act(async () => {
      await flushPendingSessionDeletes()
    })
    await expect.poll(() => usePendingSessionDeletes.getState().error).toContain('删除未完成')
    await expect.element(page.getByText(/删除未完成，请重试/)).toBeVisible()
    expect(usePendingSessionDeletes.getState().error).toContain('删除未完成')
    await act(async () => {
      const close = [...fixture.container.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="alert"].app-toast button')].find((button) => button.textContent === '关闭')
      close!.click()
    })
    await expect.poll(() => usePendingSessionDeletes.getState().error).toBe('')
    await expect.poll(() => fixture.container.ownerDocument.querySelectorAll('[role="alert"].app-toast').length).toBe(0)

    await settleBrowserTest(() => {
      fixture.root.render(
        <MemoryRouter>
          <SidebarProvider>
            <WorkspaceSidebar />
          </SidebarProvider>
          <AppToaster />
        </MemoryRouter>,
      )
    })
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
    })
    expect(fixture.container.ownerDocument.querySelectorAll('.app-toast')).toHaveLength(0)
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})

test('re-adding the same undo toast during its Sonner exit window keeps the new offer', async (): Promise<void> => {
  const fixture = mountBrowserTest({
    searchSessions,
    getWorkbenchSnapshot: async () => snapshot(),
    loadUiPreferences: async () => ({ ...local, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await renderSidebar(fixture)
    await settleBrowserTest(() => scheduleSessionDelete(entries[0]!))
    await expect.element(page.getByText(/8 秒内可撤销/)).toBeVisible()
    await settleBrowserTest(() => undoSessionDelete(entries[0]!.id))
    await expect.poll(() => fixture.container.ownerDocument.querySelector('[data-sonner-toast][data-removed="true"]')?.textContent?.includes('第一个会话') ?? false).toBe(true)
    await settleBrowserTest(() => scheduleSessionDelete(entries[0]!))
    expect(usePendingSessionDeletes.getState().offers.map((row) => row.id)).toEqual([entries[0]!.id])
    await expect.element(page.getByText(/8 秒内可撤销/)).toBeVisible()
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 600))
    })
    expect(usePendingSessionDeletes.getState().offers.map((row) => row.id)).toEqual([entries[0]!.id])
    await expect.element(page.getByText(/8 秒内可撤销/)).toBeVisible()
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})

test('multiple pending deletes keep independent Sonner undo toasts', async (): Promise<void> => {
  const fixture = mountBrowserTest({ searchSessions })
  try {
    await page.viewport(1280, 900)
    await renderSidebar(fixture)
    await settleBrowserTest(() => {
      scheduleSessionDelete(entries[0]!)
      scheduleSessionDelete(entries[1]!)
    })
    await settleBrowserTest()
    expect(usePendingSessionDeletes.getState().offers.map((row) => row.id)).toEqual([entries[0]!.id, entries[1]!.id])
    const cards = [...fixture.container.ownerDocument.querySelectorAll<HTMLElement>('[role="status"].app-toast')]
    expect(cards).toHaveLength(2)
    expect(cards.some((card) => card.textContent?.includes('第一个会话'))).toBe(true)
    expect(cards.some((card) => card.textContent?.includes('第二个会话'))).toBe(true)
    const firstCard = cards.find((card) => card.textContent?.includes('第一个会话'))!
    await act(async () => {
      firstCard.querySelector('button')!.click()
    })
    await settleBrowserTest()
    expect(usePendingSessionDeletes.getState().offers.map((row) => row.id)).toEqual([entries[1]!.id])
    await expect.poll(() => fixture.container.ownerDocument.querySelectorAll<HTMLElement>('[role="status"].app-toast').length).toBe(1)
  } finally {
    resetPendingDeletes()
    await fixture.dispose()
  }
})
