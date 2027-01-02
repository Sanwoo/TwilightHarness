import { act } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, expect, test } from 'vitest'
import { toast } from 'sonner'
import type { RuntimeResources } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge } from '@workspace/shared/shell'
import { AppLayout } from '../../src/app/layout.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { RuntimeResourcesToast } from '../../src/workbench/resources/runtime-resources.tsx'
import { clickButton, localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'runtime-toast', generation: 'one' }
const snapshot = localSnapshot(scope)

const resources = (overrides: Partial<RuntimeResources> = {}): RuntimeResources => ({
  phase: 'ready',
  platform: 'darwin',
  arch: 'arm64',
  versions: { node: '24', pnpm: '10', python: '3.12', office: '1' },
  pythonPackages: { openpyxl: '3.1' },
  officeEngine: 'wasm',
  progress: '',
  diagnostic: null,
  ...overrides,
})

const failed = (message = 'node 资源已损坏。', retryable = true, code: NonNullable<RuntimeResources['diagnostic']>['code'] = 'integrity'): RuntimeResources =>
  resources({ phase: 'failed', diagnostic: { code, message, retryable } })

const silentStatuses = [
  resources({ phase: 'unprepared', diagnostic: { code: 'not_prepared', message: '尚未准备', retryable: true } }),
  resources({ phase: 'unsupported', diagnostic: { code: 'incompatible', message: '平台不支持', retryable: false } }),
  resources({ phase: 'cancelled', diagnostic: { code: 'cancelled', message: '准备已取消', retryable: true } }),
  resources(),
]

const baseBridge = (overrides: Partial<DesktopBridge>): Partial<DesktopBridge> => ({
  getProfile: async () => ({ id: 'default', hasApiKey: true }),
  onLocalChange: () => () => {},
  onModelCatalogChange: () => () => {},
  getLocalSnapshot: async () => snapshot,
  checkLocalSequence: async () => ({ scopeId: scope.scopeId, generation: scope.generation, version: 1, sequence: 0, resyncRequired: false }),
  loadUiPreferences: async (input) => ({ scopeId: input.scopeId, generation: input.generation, version: 1, revision: 1, preferences: defaultPreferences() }),
  ...overrides,
})

const renderLayout = (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> =>
  settleBrowserTest(() => {
    useLocalView.setState({ snapshot })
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

const renderToast = (fixture: ReturnType<typeof mountBrowserTest>, duration?: number): Promise<void> =>
  settleBrowserTest(() =>
    fixture.root.render(
      <>
        <RuntimeResourcesToast />
        <AppToaster {...(duration === undefined ? {} : { duration })} />
      </>,
    ),
  )

beforeEach(() => {
  toast.dismiss()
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

test('app layout starts the runtime self-check asynchronously and stays silent when healthy', async () => {
  let reads = 0
  const pending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: () => {
        reads++
        return pending.promise
      },
      onRuntimeResourcesChanged: () => () => {},
    }),
  )
  try {
    await renderLayout(fixture)
    expect(fixture.container.textContent).toContain('工作区内容')
    await waitFor(() => reads === 1, '读取运行环境状态')
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('[role="status"]')).toBeNull()
    await settleBrowserTest(() => pending.resolve(resources()))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 700))
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    expect(fixture.container.querySelector('[role="status"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('startup check that settles immediately leaves no toast', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources(),
      onRuntimeResourcesChanged: () => () => {},
    }),
  )
  try {
    await renderLayout(fixture)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('[role="status"]')).toBeNull()
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 700))
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('startup check shows a persistent failure alert with a single fix action without a detecting status toast', async () => {
  const pending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: () => pending.promise,
      onRuntimeResourcesChanged: () => () => {},
    }),
  )
  try {
    await renderToast(fixture)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    expect(fixture.container.querySelector('[role="status"]')).toBeNull()
    await settleBrowserTest(() => pending.resolve(failed()))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent?.includes('node 资源已损坏') === true, '检测失败显示错误 toast')
    expect(fixture.container.querySelector('[role="status"]')).toBeNull()
    const buttons = [...fixture.container.querySelectorAll('button')].map((button) => button.textContent)
    expect(buttons).toEqual(['修复'])
  } finally {
    await fixture.dispose()
  }
})

test('unprepared, unsupported, cancelled and immediate-ready startup results show no toast at all', async () => {
  for (const status of silentStatuses) {
    const fixture = mountBrowserTest(
      baseBridge({
        getRuntimeResources: async () => status,
        onRuntimeResourcesChanged: () => () => {},
      }),
    )
    try {
      await renderToast(fixture)
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 50))
      })
      expect(fixture.container.querySelector('.app-toast')).toBeNull()
      expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
      expect(fixture.container.querySelector('[role="status"]')).toBeNull()
      expect(fixture.container.querySelectorAll('button')).toHaveLength(0)
    } finally {
      await fixture.dispose()
    }
  }
})

test('runtime read failure shows no toast at all', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => {
        throw new Error('offline')
      },
      onRuntimeResourcesChanged: () => () => {},
    }),
  )
  try {
    await renderToast(fixture)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('[role="status"]')).toBeNull()
    expect(fixture.container.querySelectorAll('button')).toHaveLength(0)
  } finally {
    await fixture.dispose()
  }
})

test('pushes to silent runtime states dismiss the persistent failure without showing anything else', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
    }),
  )
  try {
    await renderToast(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '初始失败显示错误 toast')
    for (const status of silentStatuses) {
      await act(async () => emit!(status))
      await waitFor(() => fixture.container.querySelector('.app-toast') === null, '静默推送后 toast 消失')
      expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
      expect(fixture.container.querySelector('[role="status"]')).toBeNull()
      expect(fixture.container.querySelectorAll('button')).toHaveLength(0)
    }
  } finally {
    await fixture.dispose()
  }
})

test('pushed state is not overwritten by a late initial runtime read', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const pending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: () => pending.promise,
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
    }),
  )
  try {
    await renderToast(fixture)
    await act(async () => emit!(failed()))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '推送失败显示错误 toast')
    await settleBrowserTest(() => pending.resolve(resources()))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    expect(fixture.container.querySelector('[role="alert"].app-toast')?.textContent).toContain('node 资源已损坏')
  } finally {
    await fixture.dispose()
  }
})

test('failed runtime shows the reason, repairs with progress, and allows cancellation without an error', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const prepareCalls: number[] = []
  const cancelCalls: number[] = []
  const pending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: () => {
        prepareCalls.push(prepareCalls.length + 1)
        return pending.promise
      },
      cancelRuntimeResources: async () => {
        cancelCalls.push(cancelCalls.length + 1)
        return resources({ phase: 'cancelled', diagnostic: { code: 'cancelled', message: '准备已取消。', retryable: true } })
      },
    }),
  )
  try {
    await renderToast(fixture)
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(alert?.textContent).toContain('node 资源已损坏')
    expect(alert?.textContent).not.toContain('应用 Runtime')
    expect(alert?.textContent).not.toContain('进程沙箱')
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent === '修复')).toBe(true)

    await clickButton('修复')
    expect(prepareCalls).toHaveLength(1)
    const busyRepair = fixture.container.querySelector<HTMLButtonElement>('[role="alert"].app-toast button')
    expect(busyRepair?.textContent).toBe('修复')
    expect(busyRepair?.disabled).toBe(true)
    expect(busyRepair?.getAttribute('aria-busy')).toBe('true')
    expect(fixture.container.querySelector('[role="status"].app-toast')).toBeNull()
    await act(async () => emit!(resources({ phase: 'preparing', progress: '正在复制运行资源…' })))
    const copying = fixture.container.querySelector('[role="status"].app-toast')?.textContent
    expect(copying).toContain('正在复制运行资源…')
    expect(copying).not.toContain('正在准备运行环境')
    await clickButton('取消准备')
    expect(cancelCalls).toHaveLength(1)
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '取消后 toast 消失')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    const cancelled = resources({ phase: 'cancelled', diagnostic: { code: 'cancelled', message: '准备已取消', retryable: true } })
    await act(async () => emit!(cancelled))
    await settleBrowserTest(() => pending.resolve(cancelled))
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '取消完成保持静默')
  } finally {
    await fixture.dispose()
  }
})

test('pushed failure during a repair request is not overwritten by the late repair response', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const pending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: () => pending.promise,
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderToast(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '初始失败显示错误 toast')
    await clickButton('修复')
    expect(fixture.container.querySelector('[role="status"].app-toast')).toBeNull()
    expect(fixture.container.querySelector<HTMLButtonElement>('[role="alert"].app-toast button')?.disabled).toBe(true)

    await act(async () => emit!(failed('缺少运行资源根目录。请重装应用。', false, 'missing')))
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(alert?.querySelector('.app-toast-message')?.textContent).toBe('缺少运行资源根目录。请重装应用。')
    expect(fixture.container.querySelector('[role="status"].app-toast')).toBeNull()
    expect([...fixture.container.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['稍后处理'])

    await act(async () => emit!(failed('后续故障。', true)))
    await waitFor(() => fixture.container.querySelector('.app-toast-message')?.textContent === '后续故障。', '推送故障显示')
    const retryButton = fixture.container.querySelector<HTMLButtonElement>('[role="alert"].app-toast button')
    expect(retryButton?.textContent).toBe('修复')
    expect(retryButton?.disabled).toBe(false)

    await settleBrowserTest(() => pending.resolve(failed('旧修复结果。')))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    expect(fixture.container.querySelector('.app-toast-message')?.textContent).toBe('后续故障。')
    expect(fixture.container.querySelector<HTMLButtonElement>('[role="alert"].app-toast button')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('a late cancel response does not overwrite a pushed failure', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const cancelPending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在准备运行环境…' }),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: () => cancelPending.promise,
    }),
  )
  try {
    await renderToast(fixture)
    await clickButton('取消准备')
    expect(fixture.container.querySelector<HTMLButtonElement>('[role="status"].app-toast button')?.textContent).toBe('正在取消…')

    await act(async () => emit!(failed('推送的新故障。')))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '取消期间推送故障显示')
    expect(fixture.container.querySelector('.app-toast-message')?.textContent).toBe('推送的新故障。')

    await settleBrowserTest(() => cancelPending.resolve(resources({ phase: 'cancelled' })))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    expect(fixture.container.querySelector('[role="alert"].app-toast .app-toast-message')?.textContent).toBe('推送的新故障。')
    expect(fixture.container.querySelector('[role="status"].app-toast')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('a late prepare response does not overwrite a newer preparing push', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const pending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: () => pending.promise,
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderToast(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '初始失败显示错误 toast')
    await clickButton('修复')
    await act(async () => emit!(resources({ phase: 'preparing', progress: '正在复制运行资源…' })))
    expect(fixture.container.querySelector('[role="status"].app-toast')?.textContent).toContain('正在复制运行资源…')

    await settleBrowserTest(() => pending.resolve(failed('迟到的旧修复结果。')))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(status?.textContent).toContain('正在复制运行资源…')
    expect(status?.textContent).not.toContain('迟到的旧修复结果')
    expect(fixture.container.querySelector('[role="alert"].app-toast')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('a late cancel response does not overwrite a newer preparing push', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const cancelPending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在准备运行环境…' }),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: () => cancelPending.promise,
    }),
  )
  try {
    await renderToast(fixture)
    await clickButton('取消准备')
    expect(fixture.container.querySelector<HTMLButtonElement>('[role="status"].app-toast button')?.textContent).toBe('正在取消…')
    await act(async () => emit!(resources({ phase: 'preparing', progress: '正在复制运行资源…' })))
    expect(fixture.container.querySelector('[role="status"].app-toast')?.textContent).toContain('正在复制运行资源…')

    await settleBrowserTest(() => cancelPending.resolve(resources({ phase: 'cancelled', diagnostic: { code: 'cancelled', message: '准备已取消。', retryable: true } })))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(status?.textContent).toContain('正在复制运行资源…')
    expect(fixture.container.querySelector('[role="alert"].app-toast')).toBeNull()
    expect(fixture.container.querySelector<HTMLButtonElement>('[role="status"].app-toast button')?.textContent).toBe('取消准备')
  } finally {
    await fixture.dispose()
  }
})

test('stale rejected prepare and cancel responses do not write action errors', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const preparePending = Promise.withResolvers<RuntimeResources>()
  const cancelPending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: () => preparePending.promise,
      cancelRuntimeResources: () => cancelPending.promise,
    }),
  )
  try {
    await renderToast(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '初始失败显示错误 toast')
    await clickButton('修复')
    await act(async () => emit!(resources({ phase: 'preparing', progress: '正在复制运行资源…' })))
    await settleBrowserTest(() => preparePending.reject(new Error('offline')))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    const preparing = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(preparing?.textContent).toContain('正在复制运行资源…')
    expect(preparing?.textContent).not.toContain('运行环境修复未能启动')

    await clickButton('取消准备')
    await act(async () => emit!(resources({ phase: 'preparing', progress: '正在核对复制内容…' })))
    await settleBrowserTest(() => cancelPending.reject(new Error('offline')))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    const next = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(next?.textContent).toContain('正在核对复制内容…')
    expect(next?.textContent).not.toContain('取消运行环境准备失败')
    expect(next?.querySelector<HTMLButtonElement>('button')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('a pushed failure clears cancelling state before a later preparing push', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const cancelPending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在准备运行环境…' }),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: () => cancelPending.promise,
    }),
  )
  try {
    await renderToast(fixture)
    await clickButton('取消准备')
    const cancelling = fixture.container.querySelector<HTMLButtonElement>('[role="status"].app-toast button')
    expect(cancelling?.textContent).toBe('正在取消…')
    expect(cancelling?.disabled).toBe(true)

    await act(async () => emit!(failed('推送失败。')))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent?.includes('推送失败。') === true, '推送失败显示')
    await act(async () => emit!(resources({ phase: 'preparing', progress: '重新准备中…' })))
    const cancel = fixture.container.querySelector<HTMLButtonElement>('[role="status"].app-toast button')
    expect(cancel?.textContent).toBe('取消准备')
    expect(cancel?.disabled).toBe(false)

    await settleBrowserTest(() => cancelPending.resolve(resources({ phase: 'cancelled' })))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    })
    expect(fixture.container.querySelector('[role="status"].app-toast')?.textContent).toContain('重新准备中…')
  } finally {
    await fixture.dispose()
  }
})

test('runtime toast rebuilt during the Sonner exit window shows fresh content without waiting for stale removal', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('第一次故障。'),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
    }),
  )
  try {
    await renderToast(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast')?.textContent?.includes('第一次故障。') === true, '初始故障显示')
    await act(async () => emit!(resources()))
    expect(fixture.container.querySelector('.app-toast-message')?.textContent).toBe('第一次故障。')
    await waitFor(() => fixture.container.querySelector('[data-sonner-toast][data-removed="true"] .app-toast-message')?.textContent === '第一次故障。', '退出动画保留内容')
    await act(async () => emit!(failed('第二次故障。')))
    await waitFor(() => [...fixture.container.querySelectorAll('[role="alert"].app-toast')].some((alert) => alert.textContent?.includes('第二次故障。') === true), '退出窗口内重建显示新故障')
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 700))
    })
    const alerts = [...fixture.container.querySelectorAll<HTMLElement>('[role="alert"].app-toast')]
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.textContent).toContain('第二次故障。')
  } finally {
    await fixture.dispose()
  }
})

test('successful runtime repair silently clears the toast and dismissed non-retryable failures are not repeated', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const pending = Promise.withResolvers<RuntimeResources>()
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: () => {
        emit?.(resources({ phase: 'preparing', progress: '正在校验安装资源…' }))
        return pending.promise
      },
      cancelRuntimeResources: async () => failed(),
    }),
  )
  try {
    await renderToast(fixture)
    expect(fixture.container.querySelector('[role="alert"].app-toast')).not.toBeNull()
    await clickButton('修复')
    const validating = fixture.container.querySelector('[role="status"].app-toast')?.textContent
    expect(validating).toContain('正在校验安装资源…')
    expect(validating).not.toContain('正在准备运行环境')
    await settleBrowserTest(() => pending.resolve(resources({ phase: 'ready', progress: '运行环境已准备并校验' })))
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '修复成功 toast 消失')
    expect(fixture.container.textContent).not.toContain('修复成功')
    expect(fixture.container.querySelector('[role="status"]')).toBeNull()

    const nonRetryable = failed('缺少运行资源根目录。请重装应用。', false, 'missing')
    await act(async () => emit!(nonRetryable))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '再次失败 toast 出现')
    await clickButton('稍后处理')
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '稍后处理后 toast 消失')
    await act(async () => emit!(nonRetryable))
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
    await act(async () => emit!(resources()))
    await act(async () => emit!(nonRetryable))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '离开失败后再失败重新提示')
  } finally {
    await fixture.dispose()
  }
})

test('non-retryable runtime failures show installation guidance without a retry action', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('缺少运行资源根目录。请重装应用。', false, 'missing'),
      onRuntimeResourcesChanged: () => () => {},
      prepareRuntimeResources: async () => failed(),
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderToast(fixture)
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(alert?.querySelector('.app-toast-message')?.textContent).toBe('缺少运行资源根目录。请重装应用。')
    const buttons = [...fixture.container.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.some((button) => button.textContent === '修复')).toBe(false)
    expect(buttons.some((button) => button.textContent === '稍后处理')).toBe(true)
    await clickButton('稍后处理')
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '稍后处理后 toast 消失')
  } finally {
    await fixture.dispose()
  }
})

test('preparing runtime status shows quiet progress and cancellation', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  let cancels = 0
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在准备运行环境…' }),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => {
        cancels++
        return resources({ phase: 'cancelled' })
      },
    }),
  )
  try {
    await renderToast(fixture)
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(status?.textContent).toContain('正在准备运行环境…')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await clickButton('取消准备')
    expect(cancels).toBe(1)
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '取消准备后 toast 消失')
    await act(async () => emit!(resources({ phase: 'ready' })))
    expect(fixture.container.querySelector('.app-toast')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('cancel preparation failure stays visible inside the preparing status', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在准备运行环境…' }),
      onRuntimeResourcesChanged: () => () => {},
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => {
        throw new Error('offline')
      },
    }),
  )
  try {
    await renderToast(fixture)
    await clickButton('取消准备')
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(status?.textContent).toContain('正在准备运行环境…')
    expect(status?.textContent).toContain('取消运行环境准备失败：offline')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect([...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '取消准备')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('previous action errors do not stick to a new failure or after dismissal', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('故障甲', true),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => {
        throw new Error('offline')
      },
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderToast(fixture)
    await clickButton('修复')
    expect(fixture.container.querySelector('[role="alert"].app-toast')?.textContent).toContain('运行环境修复未能启动：offline')

    await act(async () => emit!(failed('故障乙', true)))
    const nextAlert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(nextAlert?.textContent).toContain('故障乙')
    expect(nextAlert?.textContent).not.toContain('运行环境修复未能启动')

    await clickButton('修复')
    expect(fixture.container.querySelector('[role="alert"].app-toast')?.textContent).toContain('运行环境修复未能启动：offline')
    const nonRetryable = failed('故障丙。请重装应用。', false, 'missing')
    await act(async () => emit!(nonRetryable))
    const dismissedAlert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(dismissedAlert?.textContent).toContain('故障丙')
    expect(dismissedAlert?.textContent).not.toContain('运行环境修复未能启动')
    await clickButton('稍后处理')
    await waitFor(() => fixture.container.querySelector('.app-toast') === null, '稍后处理后 toast 消失')
    await act(async () => emit!(nonRetryable))
    expect(fixture.container.querySelector('.app-toast')).toBeNull()

    await act(async () => emit!(resources()))
    await act(async () => emit!(nonRetryable))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '新故障 toast 出现')
    const reopened = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(reopened?.textContent).toContain('故障丙')
    expect(reopened?.textContent).not.toContain('运行环境修复未能启动')
  } finally {
    await fixture.dispose()
  }
})

test('retryable missing failures show what is missing and only the fix action', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('缺少运行资源清单。', true, 'missing'),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderToast(fixture)
    for (const message of ['缺少运行资源清单。', '缺少 node 资源。']) {
      await act(async () => emit!(failed(message, true, 'missing')))
      const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
      expect(alert?.querySelector('.app-toast-message')?.textContent).toBe(message)
      expect(alert?.textContent).not.toContain('重装应用')
      expect([...fixture.container.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['修复'])
    }
  } finally {
    await fixture.dispose()
  }
})

test('prepare execution failures keep the retry action and disk guidance without reinstall copy', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('运行环境准备失败。请检查磁盘空间或权限后重试。', true, 'execution'),
      onRuntimeResourcesChanged: () => () => {},
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderToast(fixture)
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')
    expect(alert?.querySelector('.app-toast-message')?.textContent).toBe('运行环境准备失败。请检查磁盘空间或权限后重试。')
    expect(alert?.textContent).not.toContain('重装应用')
    expect([...fixture.container.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['修复'])
  } finally {
    await fixture.dispose()
  }
})

test('runtime toast keeps leading icons, secondary/ghost actions, and concise copy', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在校验安装资源…' }),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderToast(fixture)
    const singleLine = fixture.container.querySelector<HTMLElement>('[role="status"].app-toast')
    expect(singleLine).not.toBeNull()
    const singleLineHeight = singleLine!.getBoundingClientRect().height
    expect(singleLine?.dataset.tone).toBe('loading')
    expect(singleLine?.querySelector('.app-toast-icon svg')?.classList.contains('motion-safe:animate-spin')).toBe(true)
    const singleLineIcon = singleLine!.querySelector<HTMLElement>('.app-toast-icon')!.getBoundingClientRect()
    const singleLineMessage = singleLine!.querySelector<HTMLElement>('.app-toast-message')!.getBoundingClientRect()
    expect(Math.abs((singleLineIcon.top + singleLineIcon.bottom) / 2 - (singleLineMessage.top + singleLineMessage.bottom) / 2)).toBeLessThanOrEqual(1)
    const cancel = fixture.container.querySelector<HTMLButtonElement>('button')
    expect(cancel?.dataset.variant).toBe('ghost')
    expect(cancel?.dataset.size).toBe('sm')
    expect(cancel?.className).not.toContain('hover:underline')
    expect(cancel?.title).toBe('取消准备')

    await act(async () => emit!(failed('node 资源已损坏。')))
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '失败提示显示')
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')!
    const alertMessage = alert.querySelector<HTMLElement>('.app-toast-message')!
    expect(alert.getBoundingClientRect().height).toBeLessThanOrEqual(singleLineHeight + 1)
    expect(alertMessage.scrollWidth).toBeLessThanOrEqual(alertMessage.clientWidth + 1)
    expect(alertMessage.title).toBe('node 资源已损坏。')
    expect(alert.dataset.tone).toBe('error')
    expect(alert.querySelector('.app-toast-icon svg')).not.toBeNull()
    const buttons = [...fixture.container.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.map((button) => [button.textContent, button.dataset.variant, button.dataset.size, button.title])).toEqual([['修复', 'secondary', 'sm', '修复']])
  } finally {
    await fixture.dispose()
  }
})

test('persistent runtime toast updates in place and grows when wrapped copy changes', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('短提示。'),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
    }),
  )
  try {
    await renderToast(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '短提示显示')
    const shortHeight = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')!.getBoundingClientRect().height
    const longMessage = '运行环境准备失败。副本校验未通过，请检查磁盘空间或权限后重试；如果问题仍然存在，请重新安装应用以恢复完整的运行资源。'
    await act(async () => emit!(failed(longMessage)))
    await waitFor(() => fixture.container.querySelector('.app-toast-message')?.textContent === longMessage, '长提示原地更新')
    expect(fixture.container.querySelectorAll('[role="alert"].app-toast')).toHaveLength(1)
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].app-toast')!
    const message = alert.querySelector<HTMLElement>('.app-toast-message')!
    expect(alert.getBoundingClientRect().height).toBeGreaterThan(shortHeight + 1)
    expect(getComputedStyle(message).whiteSpace).toBe('pre-line')
    expect(getComputedStyle(message).textOverflow).not.toBe('ellipsis')
    expect(message.scrollWidth).toBeLessThanOrEqual(message.clientWidth + 1)
    expect(message.title).toBe(longMessage)
  } finally {
    await fixture.dispose()
  }
})

test('unmounting runtime toast removes its Sonner record instead of leaving a stale persistent alert', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: () => () => {},
    }),
  )
  try {
    await renderToast(fixture)
    await waitFor(() => fixture.container.querySelector('[role="alert"].app-toast') !== null, '失败 toast 出现')
    await settleBrowserTest(() => fixture.root.render(<AppToaster />))
    await waitFor(() => fixture.container.querySelector('.app-toast') === null && toast.getToasts().every((row) => row.id !== 'runtime-resources'), '卸载后 toast 清理')
  } finally {
    await fixture.dispose()
  }
})

test('action-required runtime toast persists past the Toaster default duration', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed(),
      onRuntimeResourcesChanged: () => () => {},
    }),
  )
  try {
    await renderToast(fixture, 100)
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 250))
    })
    expect(fixture.container.querySelector('[role="alert"].app-toast')?.textContent).toContain('node 资源已损坏')
  } finally {
    await fixture.dispose()
  }
})
