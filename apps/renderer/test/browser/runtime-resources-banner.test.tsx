import { act } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { expect, test } from 'vitest'
import type { RuntimeResources } from '@workspace/shared/capabilities'
import { defaultPreferences, type DesktopBridge } from '@workspace/shared/shell'
import { AppLayout } from '../../src/app/layout.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { RuntimeResourcesBanner } from '../../src/workbench/resources/runtime-resources.tsx'
import { clickButton, localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'runtime-banner', generation: 'one' }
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

const failed = (message = '运行资源内容损坏：dependencies/node/bin/node', retryable = true, code: NonNullable<RuntimeResources['diagnostic']>['code'] = 'integrity'): RuntimeResources =>
  resources({ phase: 'failed', diagnostic: { code, message, retryable } })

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

const renderBanner = (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> => settleBrowserTest(() => fixture.root.render(<RuntimeResourcesBanner />))

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  await act(async () => {
    const deadline = Date.now() + 5000
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
  })
}

test('app layout starts the runtime self-check asynchronously and stays quiet when healthy', async () => {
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
    expect(reads).toBe(1)
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
    await settleBrowserTest(() => pending.resolve(resources()))
    await waitFor(() => fixture.container.querySelector('.workspace-alert') === null, '就绪状态保持静默')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('[role="status"].workspace-alert')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('unprepared, unsupported, cancelled and read-failure states never show an error banner', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const statuses: RuntimeResources[] = [
    resources({ phase: 'unprepared', diagnostic: { code: 'not_prepared', message: '尚未准备', retryable: true } }),
    resources({ phase: 'unsupported', diagnostic: { code: 'incompatible', message: '平台不支持', retryable: false } }),
    resources({ phase: 'cancelled', diagnostic: { code: 'cancelled', message: '准备已取消', retryable: true } }),
    resources(),
  ]
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => statuses[0]!,
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
    }),
  )
  try {
    await renderBanner(fixture)
    for (const status of statuses) {
      await act(async () => emit!(status))
      expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
      expect(fixture.container.querySelector('[role="status"]')).toBeNull()
      expect([...fixture.container.querySelectorAll('button')]).toHaveLength(0)
    }
  } finally {
    await fixture.dispose()
  }
  const failing = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => {
        throw new Error('offline')
      },
      onRuntimeResourcesChanged: () => () => {},
    }),
  )
  try {
    await renderBanner(failing)
    expect(failing.container.querySelector('.workspace-alert')).toBeNull()
  } finally {
    await failing.dispose()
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
        return resources({ phase: 'cancelled', diagnostic: { code: 'cancelled', message: '准备已取消，未发布新的运行环境。可重新准备。', retryable: true } })
      },
    }),
  )
  try {
    await renderBanner(fixture)
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].workspace-alert')
    expect(alert?.textContent).toContain('运行资源内容损坏')
    expect(alert?.textContent).not.toContain('应用 Runtime')
    expect(alert?.textContent).not.toContain('进程沙箱')
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent === '修复运行环境')).toBe(true)

    await clickButton('修复运行环境')
    expect(prepareCalls).toHaveLength(1)
    expect(fixture.container.querySelector('[role="status"].workspace-alert')?.textContent).toContain('正在准备内置运行环境')
    await act(async () => emit!(resources({ phase: 'preparing', progress: '正在复制内置运行资源…' })))
    expect(fixture.container.querySelector('[role="status"].workspace-alert')?.textContent).toContain('正在复制内置运行资源…')
    await clickButton('取消准备')
    expect(cancelCalls).toHaveLength(1)
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    const cancelled = resources({ phase: 'cancelled', diagnostic: { code: 'cancelled', message: '准备已取消', retryable: true } })
    await act(async () => emit!(cancelled))
    await settleBrowserTest(() => pending.resolve(cancelled))
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('successful runtime repair silently clears the banner and the same failure is not repeated after dismissal', async () => {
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
    await renderBanner(fixture)
    expect(fixture.container.querySelector('[role="alert"].workspace-alert')).not.toBeNull()
    await clickButton('修复运行环境')
    expect(fixture.container.querySelector('[role="status"].workspace-alert')?.textContent).toContain('正在校验安装资源…')
    await settleBrowserTest(() => pending.resolve(resources({ phase: 'ready', progress: '运行环境已准备并校验' })))
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
    expect(fixture.container.textContent).not.toContain('修复成功')

    await act(async () => emit!(failed()))
    expect(fixture.container.querySelector('[role="alert"].workspace-alert')).not.toBeNull()
    await clickButton('稍后处理')
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
    await act(async () => emit!(failed()))
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
    await act(async () => emit!(resources()))
    await act(async () => emit!(failed()))
    expect(fixture.container.querySelector('[role="alert"].workspace-alert')).not.toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('non-retryable runtime failures show installation guidance without a repair action', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('运行资源根目录缺失。 请重新安装应用，或检查安装资源是否完整。', false, 'missing'),
      onRuntimeResourcesChanged: () => () => {},
      prepareRuntimeResources: async () => failed(),
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderBanner(fixture)
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].workspace-alert')
    expect(alert?.textContent).toContain('运行资源根目录缺失。 请重新安装应用，或检查安装资源是否完整。')
    expect(alert?.textContent?.match(/请重新安装应用/gu)).toHaveLength(1)
    const buttons = [...fixture.container.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.some((button) => button.textContent === '修复运行环境')).toBe(false)
    expect(buttons.some((button) => button.textContent === '稍后处理')).toBe(true)
    await clickButton('稍后处理')
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('preparing runtime status shows quiet progress and cancellation', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  let cancels = 0
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在准备内置运行资源…' }),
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
    await renderBanner(fixture)
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].workspace-alert')
    expect(status?.textContent).toContain('正在准备内置运行资源…')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await clickButton('取消准备')
    expect(cancels).toBe(1)
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
    await act(async () => emit!(resources({ phase: 'ready' })))
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('cancel preparation failure stays visible inside the preparing status', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => resources({ phase: 'preparing', progress: '正在准备内置运行资源…' }),
      onRuntimeResourcesChanged: () => () => {},
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => {
        throw new Error('offline')
      },
    }),
  )
  try {
    await renderBanner(fixture)
    await clickButton('取消准备')
    const status = fixture.container.querySelector<HTMLElement>('[role="status"].workspace-alert')
    expect(status?.textContent).toContain('正在准备内置运行资源…')
    expect(status?.textContent).toContain('取消结果未确认，请稍后重试。')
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
    await renderBanner(fixture)
    await clickButton('修复运行环境')
    expect(fixture.container.querySelector('[role="alert"].workspace-alert')?.textContent).toContain('无法启动运行环境准备，请稍后重试。')

    await act(async () => emit!(failed('故障乙', true)))
    const nextAlert = fixture.container.querySelector<HTMLElement>('[role="alert"].workspace-alert')
    expect(nextAlert?.textContent).toContain('故障乙')
    expect(nextAlert?.textContent).not.toContain('无法启动运行环境准备')

    await clickButton('修复运行环境')
    expect(fixture.container.querySelector('[role="alert"].workspace-alert')?.textContent).toContain('无法启动运行环境准备，请稍后重试。')
    await clickButton('稍后处理')
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()

    await act(async () => emit!(resources()))
    await act(async () => emit!(failed('故障乙', true)))
    const reopened = fixture.container.querySelector<HTMLElement>('[role="alert"].workspace-alert')
    expect(reopened?.textContent).toContain('故障乙')
    expect(reopened?.textContent).not.toContain('无法启动运行环境准备')
  } finally {
    await fixture.dispose()
  }
})

test('retryable installed payload missing failures keep detail and show the repair action instead of reinstall guidance', async () => {
  let emit: ((status: RuntimeResources) => void) | undefined
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('运行资源清单缺失。 可通过修复运行环境重新准备。', true, 'missing'),
      onRuntimeResourcesChanged: (listener) => {
        emit = listener
        return () => {}
      },
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderBanner(fixture)
    for (const message of ['运行资源清单缺失。 可通过修复运行环境重新准备。', '运行资源文件或入口缺失。 可通过修复运行环境重新准备。']) {
      await act(async () => emit!(failed(message, true, 'missing')))
      const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].workspace-alert')
      expect(alert?.textContent).toContain(message)
      expect(alert?.textContent).not.toContain('请重新安装应用')
      expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent === '修复运行环境')).toBe(true)
    }
    await clickButton('稍后处理')
    expect(fixture.container.querySelector('.workspace-alert')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('prepare execution failures keep the repair action and disk guidance without reinstall copy', async () => {
  const fixture = mountBrowserTest(
    baseBridge({
      getRuntimeResources: async () => failed('运行环境准备失败。请检查磁盘空间或权限后重试。', true, 'execution'),
      onRuntimeResourcesChanged: () => () => {},
      prepareRuntimeResources: async () => resources(),
      cancelRuntimeResources: async () => resources(),
    }),
  )
  try {
    await renderBanner(fixture)
    const alert = fixture.container.querySelector<HTMLElement>('[role="alert"].workspace-alert')
    expect(alert?.textContent).toContain('运行环境准备失败')
    expect(alert?.textContent).toContain('请检查磁盘空间或权限后重试')
    expect(alert?.textContent).not.toContain('请重新安装应用')
    expect([...fixture.container.querySelectorAll('button')].some((button) => button.textContent === '修复运行环境')).toBe(true)
  } finally {
    await fixture.dispose()
  }
})
