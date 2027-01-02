import { act, StrictMode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, expect, test } from 'vitest'
import { page } from 'vitest/browser'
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
    expect(alert?.textContent).toContain('读取本机 Profile 失败：offline')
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
  const snapshot = { ...workbenchSnapshot(taskScope, 1), sessions: { revision: 1, sort: 'recent' as const, projectSorts: {}, entries: [entry] } }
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
    expect(status?.textContent).toContain('退出前请先完成附件导入或处理待插入的语音输入。')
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

test('home page suppresses the duplicate local error toast while the loading fallback is visible', async () => {
  const resourceScope = { scopeId: 'home', generation: 'one', projectId: 'project', conversationId: 'session', taskId: 'task' }
  const controller = (overrides: { local: typeof local | null; ready: boolean; error: string }): HomePageController =>
    ({
      local: overrides.local,
      ready: overrides.ready,
      error: overrides.error,
      view: { error: '' },
      sessionError: null,
      resourceError: '',
      resourceScope,
      resourcesReady: false,
      sessionKey: 'home:one:project:session',
      loadResourceSession: async () => {},
      changeResourceLayout: () => {},
    }) as unknown as HomePageController
  const fixture = mountBrowserTest(baseBridge())
  try {
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <HomePageAlerts controller={controller({ local: null, ready: false, error: '工作区读取失败。' })} />
          <AppToaster />
        </>,
      ),
    )
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 30))
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()

    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <HomePageAlerts controller={controller({ local, ready: true, error: '工作区读取失败。' })} />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '内容可用后显示错误 toast')
    expect(fixture.container.querySelector('[role="alert"].app-toast')?.textContent).toContain('工作区读取失败。')
  } finally {
    toast.dismiss()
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

const toastOverlap = (left: DOMRect, right: DOMRect): boolean => {
  const overlapX = Math.min(left.right, right.right) - Math.max(left.left, right.left)
  const overlapY = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top)
  return overlapX > 0.5 && overlapY > 0.5
}

const isUnscaled = (element: HTMLElement): boolean => {
  const transform = getComputedStyle(element).transform
  if (transform === 'none') return true
  const matrix = new DOMMatrixReadOnly(transform)
  return Math.abs(matrix.a - 1) < 0.01 && Math.abs(matrix.d - 1) < 0.01
}

test('persistent alerts and transient toasts share one expanded top-right stack without overlap or scaling', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getProfile: async () => {
        throw new Error('offline')
      },
    }),
  )
  try {
    await page.viewport(1280, 900)
    await renderLayout(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, 'Profile 错误 toast 出现')
    await act(async () => {
      for (let index = 0; index < 6; index++) toast.error(`临时提示 ${index}`, { duration: Infinity })
    })
    await waitFor(() => fixture.container.querySelectorAll('[data-sonner-toast]').length === 7, '临时提示与持久提示共存')
    const allToasts = (): HTMLElement[] => [...fixture.container.querySelectorAll<HTMLElement>('[data-sonner-toast]')]
    await waitFor(() => {
      const nodes = allToasts()
      if (nodes.length !== 7) return false
      if (!nodes.every((node) => node.dataset.mounted === 'true' && node.dataset.expanded === 'true' && node.dataset.visible === 'true')) return false
      if (!nodes.every(isUnscaled)) return false
      const rects = nodes.map((node) => node.getBoundingClientRect())
      return (
        rects.every((rect) => rect.top >= 56 && rect.bottom <= window.innerHeight && rect.left >= 0 && rect.right <= window.innerWidth && rect.width > 100 && rect.height > 20) &&
        rects.every((rect, index) => rects.slice(index + 1).every((other) => !toastOverlap(rect, other)))
      )
    }, '展开的 toast 非重叠并保持在视口内')

    const stack = fixture.container.querySelector<HTMLElement>('[data-sonner-toaster]')!
    expect(stack.dataset.yPosition).toBe('top')
    expect(stack.dataset.xPosition).toBe('right')
    expect(stack.style.getPropertyValue('--offset-top').trim()).toBe('56px')
    expect(stack.style.getPropertyValue('--mobile-offset-top').trim()).toBe('56px')
    expect(parseFloat(getComputedStyle(stack).top)).toBeGreaterThanOrEqual(56)
    expect(stack.scrollHeight).toBeLessThanOrEqual(stack.clientHeight + 1)

    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')!
    const alertToast = alert.closest<HTMLElement>('[data-sonner-toast]')!
    expect(alertToast.dataset.visible).toBe('true')
    expect(alertToast.dataset.expanded).toBe('true')
    expect(alertToast.tabIndex).toBe(-1)
    expect(alertToast.getAttribute('aria-live')).toBe('off')
    expect(alertToast.hasAttribute('inert')).toBe(false)
    expect(alertToast.hasAttribute('aria-hidden')).toBe(false)
    expect(alert.scrollHeight).toBeLessThanOrEqual(alert.clientHeight + 1)
    const section = alert.closest<HTMLElement>('section')!
    expect(section.getAttribute('aria-live')).toBe('polite')
    expect(section.getAttribute('aria-relevant')).toBe('additions text')
    expect(section.getAttribute('aria-atomic')).toBe('false')

    const button = alert.querySelector<HTMLButtonElement>('button')!
    const buttonRect = button.getBoundingClientRect()
    await waitFor(() => {
      const hit = document.elementFromPoint(buttonRect.left + buttonRect.width / 2, buttonRect.top + buttonRect.height / 2)
      return hit === button || (hit !== null && button.contains(hit))
    }, '持久 toast 操作按钮未被遮挡')
    expect(buttonRect.top).toBeGreaterThanOrEqual(alertToast.getBoundingClientRect().top)
    expect(buttonRect.bottom).toBeLessThanOrEqual(alertToast.getBoundingClientRect().bottom + 0.5)

    const nodes = allToasts()
    expect(nodes).toHaveLength(7)
    expect(fixture.container.querySelectorAll('[data-sonner-toast][data-visible="false"]')).toHaveLength(0)
    for (const node of nodes) {
      expect(node.dataset.expanded).toBe('true')
      expect(node.tabIndex).toBe(-1)
      expect(node.hasAttribute('inert')).toBe(false)
      expect(node.hasAttribute('aria-hidden')).toBe(false)
    }
    const transientToasts = nodes.filter((node) => node.textContent?.includes('临时提示'))
    expect(transientToasts).toHaveLength(6)
    expect([...fixture.container.querySelectorAll<HTMLElement>('[data-sonner-toaster]')]).toHaveLength(1)
  } finally {
    toast.dismiss()
    await fixture.dispose()
    useProfileView.setState({ profile: null, error: '' })
  }
})

test('expanded toast stack stays within the viewport and scrolls when many toasts accumulate', async () => {
  let actionCalls = 0
  const Persistent = (): null => {
    useAppToasts([
      {
        id: 'scroll-persistent',
        role: 'status',
        message: '需要操作的持久提示',
        actions: [
          {
            label: '执行操作',
            onClick: () => {
              actionCalls++
            },
          },
        ],
      },
    ])
    return null
  }
  const fixture = mountBrowserTest()
  try {
    await page.viewport(900, 600)
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <Persistent />
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('[role="status"].app-toast') !== null, '持久提示出现')
    await act(async () => {
      for (let index = 0; index < 20; index++) toast.error(`大量提示 ${index}`, { duration: Infinity })
    })
    await waitFor(() => fixture.container.querySelectorAll('[data-sonner-toast]').length === 21, '大量提示共存')
    const stack = fixture.container.querySelector<HTMLElement>('[data-sonner-toaster]')!
    await waitFor(() => {
      const rect = stack.getBoundingClientRect()
      return rect.top >= 56 && rect.bottom <= window.innerHeight && stack.scrollHeight > stack.clientHeight + 1 && getComputedStyle(stack).overflowY === 'auto'
    }, '展开栈限制在视口内并可滚动')
    expect(stack.clientHeight).toBeLessThanOrEqual(window.innerHeight - 56 - 24 + 1)
    const nodes = [...fixture.container.querySelectorAll<HTMLElement>('[data-sonner-toast]')]
    expect(nodes).toHaveLength(21)
    expect(nodes.every((node) => node.dataset.visible === 'true' && node.dataset.expanded === 'true' && !node.hasAttribute('inert') && !node.hasAttribute('aria-hidden'))).toBe(true)
    await act(async () => {
      stack.scrollTop = stack.scrollHeight
    })
    const button = fixture.container.querySelector<HTMLButtonElement>('[role="status"].app-toast button')!
    await waitFor(() => {
      const stackRect = stack.getBoundingClientRect()
      const rect = button.getBoundingClientRect()
      return rect.top >= stackRect.top - 0.5 && rect.bottom <= stackRect.bottom + 0.5
    }, '滚动后持久提示操作按钮可见')
    const rect = button.getBoundingClientRect()
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    expect(hit === button || (hit !== null && button.contains(hit))).toBe(true)
    await act(async () => {
      button.click()
    })
    expect(actionCalls).toBe(1)
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('hidden, collapsed and removed toasts are inert and hidden from assistive technology', async () => {
  const fixture = mountBrowserTest()
  try {
    await act(async () => {
      toast.error('可隐藏提示', { id: 'hidden-toast', duration: Infinity })
    })
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <AppToaster />
        </>,
      ),
    )
    await waitFor(() => fixture.container.querySelector('[data-sonner-toast]') !== null, '提示出现')
    const node = fixture.container.querySelector<HTMLElement>('[data-sonner-toast]')!
    await act(async () => {
      node.dataset.visible = 'false'
    })
    await waitFor(() => node.hasAttribute('inert') && node.getAttribute('aria-hidden') === 'true', 'data-visible=false 时不可聚焦且隐藏')
    await act(async () => {
      node.dataset.visible = 'true'
    })
    await waitFor(() => !node.hasAttribute('inert') && node.getAttribute('aria-hidden') === null, '恢复可见后移除隐藏属性')
    await act(async () => {
      node.dataset.expanded = 'false'
      node.dataset.front = 'false'
    })
    await waitFor(() => node.hasAttribute('inert') && node.getAttribute('aria-hidden') === 'true', '折叠非前景 toast 不可聚焦且隐藏')
    await act(async () => {
      node.dataset.expanded = 'true'
      node.dataset.front = 'true'
    })
    await waitFor(() => !node.hasAttribute('inert') && node.getAttribute('aria-hidden') === null, '展开前景后恢复可访问')
    await act(async () => {
      toast.dismiss('hidden-toast')
    })
    await waitFor(() => {
      const removed = fixture.container.querySelector<HTMLElement>('[data-sonner-toast][data-removed="true"]')
      return removed !== null && removed.hasAttribute('inert') && removed.getAttribute('aria-hidden') === 'true'
    }, '退出中的 toast 不可聚焦且隐藏')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('toast offset clears the workspace toolbar on desktop and mobile viewports', async () => {
  const fixture = mountBrowserTest()
  try {
    await page.viewport(1280, 900)
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <div className="workspace-toolbar" data-testid="toolbar" />
          <AppToaster />
        </>,
      ),
    )
    await act(async () => {
      toast.error('工具栏下方提示', { id: 'offset-toast', duration: Infinity })
    })
    await waitFor(() => fixture.container.querySelector('[data-sonner-toast]') !== null, '提示出现')
    const stack = fixture.container.querySelector<HTMLElement>('[data-sonner-toaster]')!
    const toastNode = fixture.container.querySelector<HTMLElement>('[data-sonner-toast]')!
    const toolbarRect = fixture.container.querySelector<HTMLElement>('[data-testid="toolbar"]')!.getBoundingClientRect()
    expect(toolbarRect.height).toBe(56)
    await waitFor(() => {
      const rect = toastNode.getBoundingClientRect()
      return toastNode.dataset.mounted === 'true' && toastNode.dataset.expanded === 'true' && rect.top >= toolbarRect.bottom
    }, '桌面视口下提示位于工具栏下方')
    expect(parseFloat(getComputedStyle(stack).top)).toBeGreaterThanOrEqual(56)
    await page.viewport(390, 844)
    await waitFor(() => {
      const rect = toastNode.getBoundingClientRect()
      return rect.top >= 56 && rect.left >= 0 && rect.right <= window.innerWidth
    }, '移动视口下 toast 仍位于工具栏下方')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})
