import { act } from 'react'
import { MemoryRouter } from 'react-router'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { toast } from 'sonner'
import type { DesktopBridge, LocalProject, LocalSnapshot } from '@workspace/shared/shell'
import { defaultPreferences } from '@workspace/shared/shell'
import { SidebarProvider } from '@workspace/ui/components/sidebar'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { WorkspaceSidebar } from '../../src/workbench/workspace-sidebar.tsx'
import { localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'project-network', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }

const project = (networkAllowlist: string[]): LocalProject => ({
  id: 'project',
  name: '示例项目',
  folder: { grantId: 'grant', name: '示例项目', path: '/workspace/示例项目' },
  permissions: { fileAccess: true },
  networkAllowlist,
  files: [],
  grants: [{ id: 'grant', name: '示例项目', active: true }],
})

const snapshotWith = (networkAllowlist: string[], revision = 3): LocalSnapshot => localSnapshot(scope, { revision, sequence: revision - 1, projects: [project(networkAllowlist)] })

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await settleBrowserTest()
  }
  await settleBrowserTest()
}

test('project settings network allowlist displays guidance, normalizes entries and saves explicit empty lists', async () => {
  let current = snapshotWith(['api.example.com'], 3)
  const calls: Parameters<DesktopBridge['setProjectNetworkAllowlist']>[0][] = []
  let pending: ReturnType<typeof Promise.withResolvers<LocalSnapshot>> | undefined
  let failure: Error | undefined
  const fixture = mountBrowserTest({
    setProjectNetworkAllowlist: async (input) => {
      calls.push(input)
      if (failure) throw failure
      if (pending) {
        const deferred = pending
        current = await deferred.promise
        pending = undefined
        return current
      }
      current = snapshotWith(input.allowlist, current.revision + 1)
      return current
    },
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      toast.dismiss()
      useLocalView.setState({ snapshot: current })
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
      await page.getByRole('button', { name: '示例项目', exact: true }).hover()
      await page.getByRole('button', { name: '项目设置 示例项目', exact: true }).click()
    })
    await settleBrowserTest()
    await waitFor(() => document.querySelector('#project-project-network-allowlist') !== null, '项目设置网络白名单加载')
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('受限模式默认断网')
    expect(dialog.textContent).toContain('白名单仅允许列出的域名')
    expect(dialog.textContent).toContain('项目内文件不能修改')
    expect(dialog.textContent).toContain('扩权保存需原生确认')
    const textarea = (): HTMLTextAreaElement => dialog.querySelector<HTMLTextAreaElement>('#project-project-network-allowlist')!
    expect(textarea().value).toBe('api.example.com')
    expect(page.getByLabelText('网络白名单', { exact: true }).element()).toBe(textarea())
    expect(textarea().getAttribute('aria-describedby')).toBe('project-project-network-allowlist-hint')
    expect(textarea().getAttribute('aria-invalid')).toBeNull()
    expect(dialog.textContent).toContain('每行一个域名，支持 *.example.com 和 host:port')

    await act(async () => {
      await page.getByLabelText('网络白名单', { exact: true }).fill(' API.example.com, cdn.example.com\n127.0.0.1:8080\n')
    })
    pending = Promise.withResolvers<LocalSnapshot>()
    const firstSave = pending
    await act(async () => {
      await page.getByRole('button', { name: '保存网络白名单', exact: true }).click()
    })
    await waitFor(() => calls.length === 1 && textarea().disabled, '保存网络白名单进入忙碌状态')
    expect(calls[0]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 3,
      projectId: 'project',
      allowlist: ['api.example.com', 'cdn.example.com', '127.0.0.1:8080'],
    })
    expect(page.getByRole('button', { name: '保存中…', exact: true }).element().getAttribute('aria-busy')).toBe('true')
    const saved = snapshotWith(['api.example.com', 'cdn.example.com', '127.0.0.1:8080'], 4)
    await settleBrowserTest(() => firstSave.resolve(saved))
    await waitFor(() => !textarea().disabled && useLocalView.getState().snapshot?.revision === 4, '保存完成并刷新快照')
    expect(textarea().value).toBe('api.example.com\ncdn.example.com\n127.0.0.1:8080')
    expect(useLocalView.getState().snapshot?.projects[0]?.networkAllowlist).toEqual(['api.example.com', 'cdn.example.com', '127.0.0.1:8080'])
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')?.textContent).toContain('网络白名单已保存')

    await act(async () => {
      await page.getByLabelText('网络白名单', { exact: true }).fill('https://bad.example.com')
    })
    await act(async () => {
      await page.getByRole('button', { name: '保存网络白名单', exact: true }).click()
    })
    await settleBrowserTest()
    expect(calls).toHaveLength(1)
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('网络白名单格式无效')
    expect(dialog.querySelector('#project-project-network-allowlist-error')?.getAttribute('role')).toBe('alert')
    expect(textarea().getAttribute('aria-invalid')).toBe('true')
    expect(textarea().getAttribute('aria-describedby')).toBe('project-project-network-allowlist-hint project-project-network-allowlist-error')
    expect(dialog.textContent).not.toContain('Invalid network allowlist')

    failure = new Error('操作已取消。')
    await act(async () => {
      await page.getByLabelText('网络白名单', { exact: true }).fill('new.example.com')
    })
    expect(textarea().getAttribute('aria-invalid')).toBeNull()
    expect(textarea().getAttribute('aria-describedby')).toBe('project-project-network-allowlist-hint')
    await act(async () => {
      await page.getByRole('button', { name: '保存网络白名单', exact: true }).click()
    })
    await waitFor(() => calls.length === 2 && dialog.querySelector('[role="alert"]')?.textContent?.includes('操作已取消。') === true, '取消保存后保留错误反馈')
    expect(calls[1]).toMatchObject({ expectedRevision: 4, allowlist: ['new.example.com'] })
    expect(textarea().value).toBe('new.example.com')
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent).toContain('操作已取消。')
    expect(useLocalView.getState().error).toBeNull()

    failure = undefined
    await act(async () => {
      await page.getByLabelText('网络白名单', { exact: true }).fill('')
    })
    await act(async () => {
      await page.getByRole('button', { name: '保存网络白名单', exact: true }).click()
    })
    await waitFor(() => calls.length === 3 && !textarea().disabled, '清空保存完成')
    expect(calls[2]).toMatchObject({ expectedRevision: 4, allowlist: [] })
    expect(useLocalView.getState().snapshot?.revision).toBe(5)
    expect(useLocalView.getState().snapshot?.projects[0]?.networkAllowlist).toEqual([])
  } finally {
    await fixture.dispose()
  }
})

test('project network allowlist keyed draft ignores stale save results after external refresh and clears errors when the snapshot changes', async () => {
  let current = snapshotWith(['api.example.com'], 3)
  const calls: Parameters<DesktopBridge['setProjectNetworkAllowlist']>[0][] = []
  let pending: ReturnType<typeof Promise.withResolvers<LocalSnapshot>> | undefined
  let rejectPending = false
  const fixture = mountBrowserTest({
    setProjectNetworkAllowlist: async (input) => {
      calls.push(input)
      if (pending) {
        const deferred = pending
        pending = undefined
        const result = await deferred.promise
        if (rejectPending) throw new Error('保存期间快照已变化。')
        current = result
        return current
      }
      current = snapshotWith(input.allowlist, current.revision + 1)
      return current
    },
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      toast.dismiss()
      useLocalView.setState({ snapshot: current })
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
      await page.getByRole('button', { name: '示例项目', exact: true }).hover()
      await page.getByRole('button', { name: '项目设置 示例项目', exact: true }).click()
    })
    await settleBrowserTest()
    await waitFor(() => document.querySelector('#project-project-network-allowlist') !== null, '项目设置网络白名单加载')
    const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!
    const textarea = (): HTMLTextAreaElement => dialog().querySelector<HTMLTextAreaElement>('#project-project-network-allowlist')!

    await act(async () => {
      await page.getByLabelText('网络白名单', { exact: true }).fill('stale.example.com')
    })
    pending = Promise.withResolvers<LocalSnapshot>()
    const deferred = pending
    rejectPending = true
    await act(async () => {
      await page.getByRole('button', { name: '保存网络白名单', exact: true }).click()
    })
    await waitFor(() => calls.length === 1 && textarea().disabled, '保存进入忙碌状态')
    const external = snapshotWith(['external.example.com'], 4)
    current = external
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: external })
    })
    await waitFor(() => textarea().value === 'external.example.com', '外部刷新更新项目白名单')
    await settleBrowserTest(() => deferred.resolve(external))
    await waitFor(() => !textarea().disabled, '失败保存结束')
    expect(textarea().value).toBe('external.example.com')
    expect(dialog().querySelector('#project-project-network-allowlist-error')).toBeNull()
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent).toContain('保存期间快照已变化。')

    await act(async () => {
      await page.getByLabelText('网络白名单', { exact: true }).fill('saved.example.com')
    })
    await act(async () => {
      await page.getByRole('button', { name: '保存网络白名单', exact: true }).click()
    })
    await waitFor(() => calls.length === 2 && !textarea().disabled && textarea().value === 'saved.example.com', '保存成功')
    expect(useLocalView.getState().snapshot?.revision).toBe(5)
    const oldValue = snapshotWith(['api.example.com'], 6)
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: oldValue })
    })
    await waitFor(() => textarea().value === 'api.example.com', '外部刷新回旧值显示正确内容')
    expect(dialog().querySelector('#project-project-network-allowlist-error')).toBeNull()
    expect(textarea().getAttribute('aria-invalid')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('project network allowlist draft survives unrelated revision changes and saves with the latest revision', async () => {
  let current = snapshotWith(['api.example.com'], 3)
  const calls: Parameters<DesktopBridge['setProjectNetworkAllowlist']>[0][] = []
  const fixture = mountBrowserTest({
    setProjectNetworkAllowlist: async (input) => {
      calls.push(input)
      current = snapshotWith(input.allowlist, current.revision + 1)
      return current
    },
    setLocalPermissions: async (input) => {
      current = {
        ...current,
        revision: current.revision + 1,
        sequence: current.sequence + 1,
        projects: current.projects.map((row) => (row.id === input.projectId ? { ...row, permissions: input.permissions } : row)),
      }
      return current
    },
    revokeDirectory: async (input) => {
      current = {
        ...current,
        revision: current.revision + 1,
        sequence: current.sequence + 1,
        projects: current.projects.map((row) => (row.id === input.projectId ? { ...row, grants: row.grants.map((grant) => ({ ...grant, active: false })) } : row)),
      }
      return current
    },
    loadUiPreferences: async () => ({ ...current, preferences: defaultPreferences() }),
  })
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() => {
      toast.dismiss()
      useLocalView.setState({ snapshot: current })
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
      await page.getByRole('button', { name: '示例项目', exact: true }).hover()
      await page.getByRole('button', { name: '项目设置 示例项目', exact: true }).click()
    })
    await settleBrowserTest()
    await waitFor(() => document.querySelector('#project-project-network-allowlist') !== null, '项目设置网络白名单加载')
    const textarea = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>('#project-project-network-allowlist')!
    await act(async () => {
      await page.getByLabelText('网络白名单', { exact: true }).fill('draft.example.com')
    })
    expect(textarea().value).toBe('draft.example.com')

    await act(async () => {
      await page.getByRole('switch', { name: '文件访问', exact: true }).click()
    })
    await settleBrowserTest()
    await waitFor(() => useLocalView.getState().snapshot?.revision === 4, '文件权限变更刷新 revision')
    expect(textarea().value).toBe('draft.example.com')

    await act(async () => {
      await page.getByRole('button', { name: '示例项目 操作', exact: true }).click()
    })
    await waitFor(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].some((item) => item.textContent?.trim() === '撤销授权'), '目录授权菜单打开')
    await act(async () => {
      await page.getByRole('menuitem', { name: '撤销授权', exact: true }).click()
    })
    await settleBrowserTest()
    await waitFor(() => useLocalView.getState().snapshot?.revision === 5, '目录授权变更刷新 revision')
    expect(textarea().value).toBe('draft.example.com')

    await act(async () => {
      await page.getByRole('button', { name: '保存网络白名单', exact: true }).click()
    })
    await waitFor(() => calls.length === 1 && !textarea().disabled, '按最新 revision 保存成功')
    expect(calls[0]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 5,
      projectId: 'project',
      allowlist: ['draft.example.com'],
    })

    const external = snapshotWith(['external.example.com'], 6)
    current = external
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: external })
    })
    await waitFor(() => textarea().value === 'external.example.com', '外部白名单变化同步并清除草稿')
  } finally {
    await fixture.dispose()
  }
})
