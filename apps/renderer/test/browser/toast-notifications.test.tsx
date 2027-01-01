import { act, StrictMode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, expect, test } from 'vitest'
import { toast } from 'sonner'
import type { ResourceLayout, ResourceScope } from '@workspace/shared/resources'
import type { SessionEntry } from '@workspace/shared/sessions'
import { defaultPreferences, type DesktopBridge } from '@workspace/shared/shell'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { AppToastSpec } from '../../src/app/app-toast.tsx'
import { AppLayout } from '../../src/app/layout.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { useProfileView } from '../../src/app/profile-state.ts'
import { useQuitState } from '../../src/app/quit-state.ts'
import { useAppToasts } from '../../src/app/use-app-toasts.tsx'
import { PluginOperationStatus } from '../../src/plugins/plugin-manager-parts.tsx'
import { HomePageAlerts } from '../../src/workbench/workbench-page-parts.tsx'
import { useWorkbench } from '../../src/workbench/workbench-state.ts'
import type { HomePageController } from '../../src/workbench/workbench-page-state.ts'
import { workbenchSnapshot, clickButton, localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'toast-scope', generation: 'one' }
const local = localSnapshot(scope)
const entry: SessionEntry = {
  id: 'session-one',
  projectId: 'project',
  rootTaskId: 'task-one',
  taskId: 'task-one',
  taskVersion: 1,
  title: '待处理会话',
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
}

const baseBridge = (overrides: Partial<DesktopBridge> = {}): Partial<DesktopBridge> => ({
  getProfile: async () => ({ id: 'default', hasApiKey: true }),
  onLocalChange: () => () => {},
  onModelCatalogChange: () => () => {},
  getLocalSnapshot: async () => local,
  checkLocalSequence: async () => ({ scopeId: scope.scopeId, generation: scope.generation, version: 1, sequence: 0, resyncRequired: false }),
  loadUiPreferences: async (input) => ({ scopeId: input.scopeId, generation: input.generation, version: 1, revision: 1, preferences: defaultPreferences() }),
  ...overrides,
})

const renderLayout = (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> =>
  settleBrowserTest(() => {
    useLocalView.setState({ snapshot: local })
    fixture.root.render(
      <MemoryRouter>
        <Routes>
          <Route element={<AppLayout />}>
            <Route index element={<div>工作区内容</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
  })

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    })
  }
}

beforeEach(() => {
  toast.dismiss()
})

test('profile read failure appears as a persistent alert toast and retries from its action', async () => {
  let fail = true
  const fixture = mountBrowserTest(
    baseBridge({
      getProfile: async () => {
        if (fail) throw new Error('offline')
        return { id: 'default', hasApiKey: true }
      },
    }),
  )
  try {
    await renderLayout(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, 'Profile 错误 toast 出现')
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(alert?.textContent).toContain('本机 Profile 读取失败。')
    expect(toast.getToasts().find((row) => row.id === 'profile-error')).toMatchObject({ duration: Infinity, dismissible: false })
    fail = false
    await clickButton('重试读取 Profile')
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') === null, 'Profile 恢复后 toast 消失')
    expect(useProfileView.getState().profile?.id).toBe('default')
    expect(useProfileView.getState().error).toBe('')
  } finally {
    await fixture.dispose()
    useProfileView.setState({ profile: null, error: '' })
  }
})

test('pending quit input appears as a status toast with explicit open and close actions', async () => {
  const taskScope = { scopeId: scope.scopeId, generation: scope.generation, projectId: entry.projectId, conversationId: entry.id, taskId: entry.taskId }
  const snapshot = { ...workbenchSnapshot(taskScope, 1), sessions: { revision: 1, sort: 'recent' as const, entries: [entry] } }
  const input = { scopeId: scope.scopeId, generation: scope.generation, projectId: entry.projectId, conversationId: entry.id }
  const fixture = mountBrowserTest(
    baseBridge({
      getWorkbenchSnapshot: async () => snapshot,
      getWorkbenchDetails: async () => ({ ...taskScope, projectId: entry.projectId, taskId: entry.taskId, pi: [] }),
    }),
  )
  try {
    await settleBrowserTest(() => {
      useLocalView.setState({ snapshot: local })
      useWorkbench.setState({ snapshot, projectId: entry.projectId, taskId: entry.taskId })
      useQuitState.setState({ input })
    })
    await renderLayout(fixture)
    await waitFor(() => fixture.container.querySelector('[role="status"].app-toast') !== null, '待处理输入 toast 出现')
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(status?.textContent).toContain('退出前请处理附件或语音输入。')
    expect([...status!.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['打开会话 · 待处理会话', '关闭提示'])
    expect(toast.getToasts().find((row) => row.id === 'pending-input')).toMatchObject({ duration: Infinity, dismissible: false })

    await clickButton('关闭提示')
    await waitFor(() => fixture.container.querySelector('[role="status"].app-toast') === null, '关闭提示后 toast 消失')
    expect(useQuitState.getState().input).toBeUndefined()

    await settleBrowserTest(() => useQuitState.setState({ input }))
    await waitFor(() => fixture.container.querySelector('[role="status"].app-toast') !== null, '待处理输入 toast 再次出现')
    await clickButton('打开会话 · 待处理会话')
    await waitFor(() => useQuitState.getState().input === undefined, '打开会话后清除待处理输入')
    expect(useWorkbench.getState().taskId).toBe(entry.taskId)
    await waitFor(() => fixture.container.querySelector('[role="status"].app-toast') === null, '打开会话后 toast 消失')
  } finally {
    useQuitState.setState({ input: undefined })
    await fixture.dispose()
  }
})

test('pending quit input hides when its scope or generation no longer matches local state', async () => {
  const input = { scopeId: scope.scopeId, generation: scope.generation, projectId: entry.projectId, conversationId: entry.id }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() => useQuitState.setState({ input: { ...input, generation: 'stale' } }))
    await renderLayout(fixture)
    expect(fixture.container.querySelector('[role="status"].app-toast')).toBeNull()
    await settleBrowserTest(() => useQuitState.setState({ input: { ...input, scopeId: 'other-scope' } }))
    expect(fixture.container.querySelector('[role="status"].app-toast')).toBeNull()
    await settleBrowserTest(() => useQuitState.setState({ input }))
    await waitFor(() => fixture.container.querySelector('[role="status"].app-toast') !== null, '匹配 scope 与 generation 后显示待处理输入')
    await settleBrowserTest(() => useLocalView.setState({ snapshot: localSnapshot({ scopeId: scope.scopeId, generation: 'two' }) }))
    await waitFor(() => fixture.container.querySelector('[role="status"].app-toast') === null, 'generation 变化后隐藏待处理输入')
  } finally {
    useQuitState.setState({ input: undefined })
    useLocalView.setState({ snapshot: local })
    await fixture.dispose()
  }
})

test('home page errors sync to persistent toasts with retry and manage actions', async () => {
  const resourceScope = { scopeId: 'home', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
  const sessionKey = 'home:one:project:session'
  const events: string[] = []
  const controller = (overrides: { pageError?: string; resourceError?: string; resourcesReady?: boolean }): HomePageController =>
    ({
      error: overrides.pageError ?? '',
      view: { error: '' },
      sessionError: null,
      resourceError: overrides.resourceError ?? '',
      resourceScope,
      resourcesReady: overrides.resourcesReady ?? false,
      sessionKey,
      loadResourceSession: async (scope: ResourceScope, retry = false) => {
        events.push(`load:${scope.scopeId}:${retry}`)
      },
      changeResourceLayout: (key: string, change: Partial<ResourceLayout>) => {
        events.push(`change:${key}:${change.mode}`)
      },
    }) as unknown as HomePageController
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <HomePageAlerts controller={controller({ pageError: '连接未确认。' })} />
          <AppToaster />
        </>,
      ),
    )
    expect(fixture.container.querySelector('[role="alert"].app-toast')?.textContent).toContain('连接未确认。')

    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <HomePageAlerts controller={controller({ resourceError: '布局读取失败，未覆盖已保存配置。请重试读取。' })} />
          <AppToaster />
        </>,
      ),
    )
    const retry = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(retry?.textContent).toContain('布局读取失败')
    await clickButton('重试读取资源布局')
    expect(events).toEqual(['load:home:true'])

    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <HomePageAlerts controller={controller({ resourceError: '布局保存失败，当前标签与草稿保留。请重试保存。', resourcesReady: true })} />
          <AppToaster />
        </>,
      ),
    )
    await clickButton('管理标签')
    expect(events).toEqual(['load:home:true', `change:${sessionKey}:normal`])

    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <HomePageAlerts controller={controller({})} />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '错误清除后 toast 消失')
  } finally {
    await fixture.dispose()
  }
})

test('active plugin operation appears as a cancellable status toast and clears on unmount', async () => {
  const cancelled: string[] = []
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <PluginOperationStatus operationId="op-1" onCancel={(id) => cancelled.push(id)} />
          <AppToaster />
        </>,
      ),
    )
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(status?.textContent).toContain('正在处理插件操作…')
    expect(fixture.container.querySelector('[role="alert"].app-toast')).toBeNull()
    expect(toast.getToasts().find((row) => row.id === 'plugin-operation')).toMatchObject({ duration: Infinity, dismissible: false })
    await clickButton('取消操作')
    expect(cancelled).toEqual(['op-1'])
    await settleBrowserTest(() => fixture.root.render(<AppToaster />))
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '插件操作结束或卸载后 toast 消失')
  } finally {
    await fixture.dispose()
  }
})

test('persistent toast rebuilt during Sonner exit keeps fresh content and does not trigger a stale dismiss callback', async () => {
  const dismissed: string[] = []
  const Probe = ({ specs }: { specs: readonly AppToastSpec[] }): null => {
    useAppToasts(specs)
    return null
  }
  const neighbor: AppToastSpec = { id: 'neighbor-toast', role: 'status', message: '相邻持久提示' }
  const first: AppToastSpec = { id: 'rebuild-toast', role: 'alert', message: '第一代提示' }
  const second: AppToastSpec = {
    id: 'rebuild-toast',
    role: 'alert',
    message: '第二代提示',
    dismissible: true,
    onDismiss: () => {
      dismissed.push('new')
    },
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <Probe specs={[first, neighbor]} />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => [...fixture.container.querySelectorAll('[role="alert"].app-toast')].some((alert) => alert.textContent?.includes('第一代提示') === true), '第一代提示显示')
    await waitFor(() => [...fixture.container.querySelectorAll('[role="status"].app-toast')].some((status) => status.textContent?.includes('相邻持久提示') === true), '相邻持久提示显示')
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <Probe specs={[neighbor]} />
          <AppToaster />
        </>,
      ),
    )
    expect([...fixture.container.querySelectorAll('.app-toast')].some((node) => node.textContent?.includes('第一代提示') === true)).toBe(true)
    await waitFor(() => [...fixture.container.querySelectorAll('[data-sonner-toast][data-removed="true"]')].some((node) => node.textContent?.includes('第一代提示') === true), '第一代提示进入退出窗口')
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <Probe specs={[second, neighbor]} />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => [...fixture.container.querySelectorAll('[role="alert"].app-toast')].some((alert) => alert.textContent?.includes('第二代提示') === true), '第二代提示显示')
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 700))
    })
    const alerts = [...fixture.container.querySelectorAll<HTMLElement>('[role="alert"].app-toast')]
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.textContent).toContain('第二代提示')
    expect(dismissed).toEqual([])
    expect([...fixture.container.querySelectorAll('[role="status"].app-toast')].some((status) => status.textContent?.includes('相邻持久提示') === true)).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('persistent toast revived within the dismiss delay keeps one stable Sonner id and fresh content', async () => {
  const dismissed: string[] = []
  const Probe = ({ specs }: { specs: readonly AppToastSpec[] }): null => {
    useAppToasts(specs)
    return null
  }
  const neighbor: AppToastSpec = { id: 'rapid-neighbor', role: 'status', message: '相邻提示' }
  const first: AppToastSpec = { id: 'rapid-toast', role: 'alert', message: '快速提示甲' }
  const revived: AppToastSpec = {
    id: 'rapid-toast',
    role: 'alert',
    message: '快速提示乙',
    dismissible: true,
    onDismiss: () => {
      dismissed.push('revived')
    },
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <Probe specs={[first, neighbor]} />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => [...fixture.container.querySelectorAll('[role="alert"].app-toast')].some((alert) => alert.textContent?.includes('快速提示甲') === true), '快速提示首次显示')
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <Probe specs={[neighbor]} />
          <AppToaster />
        </>,
      ),
    )
    expect(fixture.container.querySelector('[data-sonner-toast][data-removed="true"]')).toBeNull()
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <Probe specs={[revived, neighbor]} />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => [...fixture.container.querySelectorAll('[role="alert"].app-toast')].some((alert) => alert.textContent?.includes('快速提示乙') === true), '退出延迟内复用显示新内容')
    expect([...fixture.container.querySelectorAll('[role="alert"].app-toast')]).toHaveLength(1)
    expect(toast.getToasts().filter((row) => row.id === 'rapid-toast')).toHaveLength(1)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 700))
    })
    const alerts = [...fixture.container.querySelectorAll<HTMLElement>('[role="alert"].app-toast')]
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.textContent).toContain('快速提示乙')
    expect(dismissed).toEqual([])
  } finally {
    await fixture.dispose()
  }
})

test('useAppToasts keeps a single toast through StrictMode effect replay and updates in place', async () => {
  const dismissed: string[] = []
  const Probe = ({ specs }: { specs: readonly AppToastSpec[] }): null => {
    useAppToasts(specs)
    return null
  }
  const first: AppToastSpec = {
    id: 'strict-toast',
    role: 'alert',
    message: '严格模式提示',
    onDismiss: () => {
      dismissed.push('old')
    },
  }
  const updated: AppToastSpec = {
    id: 'strict-toast',
    role: 'alert',
    message: '严格模式更新',
    dismissible: true,
    onDismiss: () => {
      dismissed.push('new')
    },
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <StrictMode>
          <Probe specs={[first]} />
          <AppToaster />
        </StrictMode>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent?.includes('严格模式提示') === true, 'StrictMode 提示显示')
    expect([...fixture.container.querySelectorAll('[role="alert"].app-toast')]).toHaveLength(1)
    expect(toast.getToasts().filter((row) => row.id === 'strict-toast')).toHaveLength(1)

    await settleBrowserTest(() =>
      fixture.root.render(
        <StrictMode>
          <Probe specs={[updated]} />
          <AppToaster />
        </StrictMode>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent?.includes('严格模式更新') === true, 'StrictMode 提示原地更新')
    expect([...fixture.container.querySelectorAll('[role="alert"].app-toast')]).toHaveLength(1)
    expect(toast.getToasts().filter((row) => row.id === 'strict-toast')).toHaveLength(1)
    expect(dismissed).toEqual([])

    await settleBrowserTest(() =>
      fixture.root.render(
        <StrictMode>
          <AppToaster />
        </StrictMode>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('.app-toast') === null && toast.getToasts().every((row) => row.id !== 'strict-toast'), 'StrictMode 卸载后清理')
    expect(dismissed).toEqual([])
  } finally {
    await fixture.dispose()
  }
})

test('StrictMode replay keeps the replacement onDismiss wired for an actual Sonner dismiss', async () => {
  const dismissed: string[] = []
  const Probe = ({ specs }: { specs: readonly AppToastSpec[] }): null => {
    useAppToasts(specs)
    return null
  }
  const first: AppToastSpec = { id: 'strict-dismiss-toast', role: 'alert', message: '严格模式初始提示' }
  const updated: AppToastSpec = {
    id: 'strict-dismiss-toast',
    role: 'alert',
    message: '严格模式新提示',
    dismissible: true,
    onDismiss: () => {
      dismissed.push('new')
    },
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <StrictMode>
          <Probe specs={[first]} />
          <AppToaster />
        </StrictMode>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent?.includes('严格模式初始提示') === true, 'StrictMode 初始提示显示')
    await settleBrowserTest(() =>
      fixture.root.render(
        <StrictMode>
          <Probe specs={[updated]} />
          <AppToaster />
        </StrictMode>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent?.includes('严格模式新提示') === true, 'StrictMode 替换提示显示')
    expect(dismissed).toEqual([])

    await act(async () => {
      toast.dismiss('strict-dismiss-toast')
    })
    await waitFor(() => dismissed.length === 1, '实际关闭触发新 onDismiss')
    expect(dismissed).toEqual(['new'])
    await waitFor(() => fixture.container.querySelector('.app-toast') === null && toast.getToasts().every((row) => row.id !== 'strict-dismiss-toast'), '实际关闭后 toast 移除')
  } finally {
    await fixture.dispose()
  }
})

test('persistent toasts beyond the default visible limit all remain rendered', async () => {
  const ManyPersistentToasts = (): null => {
    useAppToasts(
      Array.from({ length: 6 }, (_, index) => ({
        id: `many-${index}`,
        role: 'alert' as const,
        message: `持久提示 ${index}`,
      })),
    )
    return null
  }
  const fixture = mountBrowserTest()
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <ManyPersistentToasts />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => fixture.container.querySelectorAll('[role="alert"].app-toast').length === 6, '全部持久提示显示')
    const visible = [...fixture.container.querySelectorAll<HTMLElement>('[role="alert"].app-toast')].map((alert) => alert.closest<HTMLElement>('[data-sonner-toast]')?.dataset.visible)
    expect(visible).toEqual(Array.from({ length: 6 }, () => 'true'))
  } finally {
    await fixture.dispose()
  }
})

test('persistent alerts stay visible and accessible in an isolated stack when transient toasts fill the default stack', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getProfile: async () => {
        throw new Error('offline')
      },
    }),
  )
  try {
    await renderLayout(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, 'Profile 错误 toast 出现')
    await act(async () => {
      for (let index = 0; index < 6; index++) toast.error(`临时提示 ${index}`)
    })
    await waitFor(() => fixture.container.querySelectorAll('[data-sonner-toast]').length >= 7, '临时提示与持久提示共存')
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')!
    const alertToast = alert.closest<HTMLElement>('[data-sonner-toast]')!
    expect(alertToast.dataset.visible).toBe('true')
    expect(alertToast.tabIndex).toBe(-1)
    expect(alert.closest('[aria-live]')).toBeNull()
    const persistentSection = alert.closest<HTMLElement>('section')!
    expect(persistentSection.getAttribute('aria-live')).toBeNull()
    expect(persistentSection.getAttribute('aria-relevant')).toBeNull()
    expect(persistentSection.getAttribute('aria-atomic')).toBeNull()
    await waitFor(() => {
      const rect = alertToast.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= window.innerHeight && rect.left >= 0 && rect.right <= window.innerWidth
    }, '持久提示稳定显示在视口内')
    const alertRect = alertToast.getBoundingClientRect()
    expect(alertRect.top).toBeGreaterThanOrEqual(0)
    expect(alertRect.bottom).toBeLessThanOrEqual(window.innerHeight)
    expect(alertRect.left).toBeGreaterThanOrEqual(0)
    expect(alertRect.right).toBeLessThanOrEqual(window.innerWidth)

    const hiddenTransient = [...fixture.container.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="false"]')].find((node) => node.textContent?.includes('临时提示'))
    expect(hiddenTransient).toBeDefined()
    expect(hiddenTransient?.getAttribute('aria-hidden')).toBe('true')
    expect(hiddenTransient?.hasAttribute('inert')).toBe(true)
    expect(hiddenTransient?.tabIndex).toBe(-1)
    expect(hiddenTransient?.closest('section')?.getAttribute('aria-live')).toBe('polite')
    const stacks = [...fixture.container.querySelectorAll<HTMLElement>('[data-sonner-toaster]')]
    expect(stacks).toHaveLength(2)
    expect(stacks.map((stack) => [stack.dataset.yPosition, stack.dataset.xPosition]).sort()).toEqual([
      ['bottom', 'right'],
      ['top', 'right'],
    ])
  } finally {
    await fixture.dispose()
    useProfileView.setState({ profile: null, error: '' })
  }
})
