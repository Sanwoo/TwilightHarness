import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { AutomationApiSaveRequest, AutomationApiSaveResult, AutomationApiView, RuntimeStatus } from '@workspace/shared/shell'
import { AutomationApiSettingsPanel } from '../../src/settings/automation-api-settings.tsx'
import { ExecutionRuntimeSettings } from '../../src/settings/execution-runtime-settings.tsx'
import { localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const scope = { scopeId: 'automation-api-scope', generation: 'one' }

const view = (overrides: Partial<AutomationApiView> = {}): AutomationApiView => ({
  revision: 1,
  enabled: false,
  port: 4789,
  running: false,
  boundPort: null,
  tokenConfigured: false,
  tokenHint: null,
  manageSchedules: false,
  ...overrides,
})

const runtimeStatus: RuntimeStatus = {
  phase: 'ready',
  pid: 42,
  completedProbes: 2,
  probeRunning: false,
  error: null,
  versions: { electron: '33', node: '24', abi: '1', pi: '0.8' },
}

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  await act(async () => {
    const deadline = Date.now() + 5000
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
      await new Promise<void>((resolve) => setTimeout(resolve, 10))
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  })
}

const buttonByText = (container: HTMLElement, text: string): HTMLButtonElement | undefined =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)

test('execution settings hub discovers automation API page with loading state and disabled status', async () => {
  const load = Promise.withResolvers<AutomationApiView>()
  const reads: { scopeId: string; generation: string }[] = []
  const fixture = mountBrowserTest({
    getAutomationApi: async (input) => {
      reads.push(input)
      return load.promise
    },
  })
  const snapshot = localSnapshot(scope)
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<ExecutionRuntimeSettings snapshot={snapshot} busy={false} status={runtimeStatus} readError={null} />)
    })
    expect(fixture.container.textContent).toContain('自动化 API')
    expect(fixture.container.textContent).toContain('本机回环 HTTP · Bearer token · 触发日程与可选日程管理')
    await act(async () => {
      await page.getByRole('button', { name: /^自动化 API/u }).click()
    })
    await settleBrowserTest()
    expect(reads[0]).toEqual({ scopeId: scope.scopeId, generation: scope.generation })
    expect(fixture.container.querySelector('[role="status"][aria-label="正在读取自动化 API 设置…"] [data-slot="skeleton"]')).not.toBeNull()
    expect(fixture.container.textContent).not.toContain('正在读取自动化 API 设置…')
    const breadcrumb = fixture.container.querySelector('[data-slot="breadcrumb"]')
    expect(breadcrumb?.textContent).toMatch(/本机设置.*执行与运行.*自动化 API/u)
    expect(breadcrumb?.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('执行与运行')

    await act(async () => {
      load.resolve(view())
    })
    await settleBrowserTest()
    const text = fixture.container.textContent ?? ''
    expect(text).toContain('已停用')
    expect(text).toContain('4789')
    expect(text).toContain('未配置')
    expect(text).not.toContain('运行中 ·')
    expect(text).toContain('仅绑定 127.0.0.1 回环地址')
    expect(text).toContain('Bearer token')
    expect(text).not.toContain('使用说明')
    expect(fixture.container.querySelector('[data-automation-api-example]')).toBeNull()
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)
    expect(buttonByText(fixture.container, '启用/保存设置')?.disabled).toBe(false)
  } finally {
    await fixture.dispose()
  }
})

test('automation API enable save returns one-time token, copies with fallback, refreshes, rotates and disables with expected payloads', async () => {
  const firstToken = 'first-automation-token-1234567890abcdef'
  const rotatedToken = 'rotated-automation-token-abcdef1234567890'
  let currentView = view()
  const saves: AutomationApiSaveRequest[] = []
  let reads = 0
  const rotatePending = Promise.withResolvers<AutomationApiSaveResult>()
  const fixture = mountBrowserTest({
    getAutomationApi: async () => {
      reads++
      return currentView
    },
    saveAutomationApi: async (input) => {
      saves.push(input)
      if (input.rotateToken) {
        return rotatePending.promise.then((result) => {
          currentView = result.view
          return result
        })
      }
      if (input.settings.enabled) {
        const nextView = view({
          revision: input.expectedRevision + 1,
          enabled: true,
          port: input.settings.port,
          manageSchedules: input.settings.manageSchedules,
          running: true,
          boundPort: input.settings.port,
          tokenConfigured: true,
          tokenHint: 'first…cdef',
        })
        currentView = nextView
        return { view: nextView, token: firstToken }
      }
      const nextView = view({
        revision: input.expectedRevision + 1,
        enabled: false,
        port: input.settings.port,
        manageSchedules: input.settings.manageSchedules,
        running: false,
        boundPort: null,
        tokenConfigured: false,
        tokenHint: null,
      })
      currentView = nextView
      return { view: nextView }
    },
  })
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  let clipboardFail = false
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text: string): Promise<void> => {
        if (clipboardFail) throw new Error('clipboard denied')
        copied.push(text)
      },
    },
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />)
    })
    await waitFor(() => fixture.container.textContent?.includes('已停用') === true && buttonByText(fixture.container, '启用/保存设置') !== undefined, '初始状态加载')
    expect(reads).toBe(1)
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)

    await act(async () => {
      await page.getByRole('switch', { name: '启用自动化 API', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('checked')
    await act(async () => {
      await page.getByRole('button', { name: '启用/保存设置', exact: true }).click()
    })
    await waitFor(() => fixture.container.querySelector('#automation-api-token') !== null, '首次令牌一次性显示')
    expect(saves[0]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 1,
      settings: { enabled: true, port: 4789, manageSchedules: false },
    })
    expect(saves[0]).not.toHaveProperty('rotateToken')
    const tokenInput = fixture.container.querySelector<HTMLInputElement>('#automation-api-token')!
    expect(tokenInput.value).toBe(firstToken)
    expect(tokenInput.readOnly).toBe(true)
    expect(tokenInput.getAttribute('aria-describedby')).toBe('automation-api-token-description')
    expect(fixture.container.querySelector('#automation-api-token-description')?.textContent).toContain('令牌仅保留在当前设置页面内存中')
    const textAfterEnable = fixture.container.textContent ?? ''
    expect(textAfterEnable).toContain('请立即复制保存，之后不再显示。')
    expect(textAfterEnable).toContain('自动化 API 已启用并生成新令牌。')
    expect(textAfterEnable).toContain('运行中 · http://127.0.0.1:4789')
    expect(textAfterEnable).toContain('first…cdef')
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)

    await act(async () => {
      await page.getByRole('button', { name: '复制', exact: true }).click()
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('已复制到剪贴板。'), '复制成功反馈')
    expect(copied).toEqual([firstToken])
    clipboardFail = true
    await act(async () => {
      await page.getByRole('button', { name: '复制', exact: true }).click()
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('复制失败，请手动选择令牌并复制。'), '复制失败反馈')
    expect([...fixture.container.querySelectorAll('[role="alert"]')].map((node) => node.textContent?.trim())).toContain('复制失败，请手动选择令牌并复制。')

    await act(async () => {
      await page.getByRole('button', { name: '刷新状态', exact: true }).click()
    })
    await settleBrowserTest()
    await waitFor(() => reads === 2 && fixture.container.querySelector('#automation-api-token') === null, '刷新后清除令牌并重新读取')
    expect(fixture.container.textContent).toContain('运行中 · http://127.0.0.1:4789')
    expect(fixture.container.textContent).not.toContain(firstToken)

    await act(async () => {
      await page.getByRole('button', { name: '轮换令牌', exact: true }).click()
    })
    await waitFor(() => saves.length === 2 && (fixture.container.textContent ?? '').includes('正在等待主进程确认与保存…'), '等待轮换确认')
    expect(saves[1]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 2,
      settings: { enabled: true, port: 4789, manageSchedules: false },
      rotateToken: true,
    })
    expect(buttonByText(fixture.container, '启用/保存设置')?.disabled).toBe(true)
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)
    const rotatedView = view({
      revision: 3,
      enabled: true,
      port: 4789,
      running: true,
      boundPort: 4789,
      tokenConfigured: true,
      tokenHint: 'rotated…7890',
    })
    await settleBrowserTest(() => rotatePending.resolve({ view: rotatedView, token: rotatedToken }))
    await waitFor(() => fixture.container.querySelector<HTMLInputElement>('#automation-api-token')?.value === rotatedToken, '轮换后显示新令牌')
    const textAfterRotate = fixture.container.textContent ?? ''
    expect(textAfterRotate).toContain('令牌已轮换，旧令牌已失效。')
    expect(textAfterRotate).toContain('rotated…7890')
    expect(textAfterRotate).not.toContain('first…cdef')
    expect(textAfterRotate).not.toContain('正在等待主进程确认与保存…')

    await act(async () => {
      await page.getByRole('switch', { name: '启用自动化 API', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    await act(async () => {
      await page.getByLabelText('监听端口', { exact: true }).fill('65535')
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('端口必须为 1024-65535 的整数。')
    await act(async () => {
      await page.getByRole('button', { name: '启用/保存设置', exact: true }).click()
    })
    await waitFor(() => saves.length === 3 && (fixture.container.textContent ?? '').includes('自动化 API 已停用。'), '禁用保存完成')
    expect(saves[2]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 3,
      settings: { enabled: false, port: 65535, manageSchedules: false },
    })
    expect(saves[2]).not.toHaveProperty('rotateToken')
    const textAfterDisable = fixture.container.textContent ?? ''
    expect(textAfterDisable).not.toContain('请立即复制保存，之后不再显示。')
    expect(fixture.container.querySelector('#automation-api-token')).toBeNull()
    expect(textAfterDisable).toContain('已停用')
    expect(textAfterDisable).toContain('65535')
    expect(textAfterDisable).toContain('未配置')
    expect(textAfterDisable).not.toContain('rotated…7890')
    expect(textAfterDisable).not.toContain('运行中 · http://127.0.0.1:65535')
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)
  } finally {
    if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
    await fixture.dispose()
  }
})

test('automation API validates port, preserves form and current view after cancellation or error, and reloads on scope changes', async () => {
  const initialView = view({
    revision: 5,
    enabled: true,
    port: 6000,
    running: true,
    boundPort: 6000,
    tokenConfigured: true,
    tokenHint: 'old…hint',
  })
  const otherScopeView = view({
    revision: 1,
    enabled: false,
    port: 5002,
    running: false,
    boundPort: null,
    tokenConfigured: false,
    tokenHint: null,
  })
  let saveError: Error | null = new Error('OperationCancelled: 用户取消确认')
  const saves: AutomationApiSaveRequest[] = []
  const reads: { scopeId: string; generation: string }[] = []
  const fixture = mountBrowserTest({
    getAutomationApi: async (input) => {
      reads.push(input)
      return input.scopeId === scope.scopeId ? initialView : otherScopeView
    },
    saveAutomationApi: async (input) => {
      saves.push(input)
      if (saveError) throw saveError
      return { view: view({ ...input.settings, revision: input.expectedRevision + 1 }) }
    },
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />)
    })
    await waitFor(
      () => fixture.container.querySelector<HTMLInputElement>('#automation-api-port')?.value === '6000' && buttonByText(fixture.container, '启用/保存设置') !== undefined,
      '初始启用状态加载',
    )
    expect(fixture.container.textContent).toContain('运行中 · http://127.0.0.1:6000')
    expect(fixture.container.textContent).toContain('old…hint')
    const portInput = (): HTMLInputElement => fixture.container.querySelector<HTMLInputElement>('#automation-api-port')!
    for (const invalid of ['1023', '65536', '1024.5', '']) {
      await act(async () => {
        await page.getByLabelText('监听端口', { exact: true }).fill(invalid)
      })
      await settleBrowserTest()
      expect(fixture.container.textContent).toContain('端口必须为 1024-65535 的整数。')
      expect(buttonByText(fixture.container, '启用/保存设置')?.disabled).toBe(true)
      expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)
    }
    for (const boundary of ['1024', '65535']) {
      await act(async () => {
        await page.getByLabelText('监听端口', { exact: true }).fill(boundary)
      })
      await settleBrowserTest()
      expect(fixture.container.textContent).not.toContain('端口必须为 1024-65535 的整数。')
      expect(buttonByText(fixture.container, '启用/保存设置')?.disabled).toBe(false)
      expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)
    }
    await act(async () => {
      await page.getByLabelText('监听端口', { exact: true }).fill('5000')
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('端口必须为 1024-65535 的整数。')
    expect(buttonByText(fixture.container, '启用/保存设置')?.disabled).toBe(false)
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)

    await act(async () => {
      await page.getByRole('switch', { name: '启用自动化 API', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    await act(async () => {
      await page.getByRole('button', { name: '启用/保存设置', exact: true }).click()
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('用户取消确认'), '取消错误可读显示')
    expect(saves[0]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 5,
      settings: { enabled: false, port: 5000, manageSchedules: false },
    })
    expect(portInput().value).toBe('5000')
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    expect(fixture.container.textContent).toContain('已启用')
    expect(fixture.container.textContent).toContain('运行中 · http://127.0.0.1:6000')
    expect(fixture.container.textContent).toContain('old…hint')
    expect(fixture.container.textContent).not.toContain('自动化 API 已停用。')

    saveError = new Error('配置版本已漂移，请刷新后重试。')
    await act(async () => {
      await page.getByRole('button', { name: '启用/保存设置', exact: true }).click()
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('配置版本已漂移，请刷新后重试。'), '漂移错误可读显示')
    expect(saves).toHaveLength(2)
    expect(portInput().value).toBe('5000')
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    expect(fixture.container.textContent).toContain('运行中 · http://127.0.0.1:6000')
    expect(fixture.container.textContent).toContain('old…hint')

    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId="other-scope" generation="two" />)
    })
    await waitFor(
      () => reads.some((input) => input.scopeId === 'other-scope' && input.generation === 'two') && fixture.container.querySelector<HTMLInputElement>('#automation-api-port')?.value === '5002',
      '切换 scope 重新读取',
    )
    const textAfterScope = fixture.container.textContent ?? ''
    expect(textAfterScope).toContain('已停用')
    expect(textAfterScope).toContain('未配置')
    expect(textAfterScope).not.toContain('运行中 ·')
    expect(textAfterScope).not.toContain('配置版本已漂移，请刷新后重试。')
    expect(textAfterScope).not.toContain('old…hint')
  } finally {
    await fixture.dispose()
  }
})

test('automation API load failure shows alert and retry loads saved state', async () => {
  let attempts = 0
  const fixture = mountBrowserTest({
    getAutomationApi: async () => {
      attempts++
      if (attempts === 1) throw new Error('后端自动化 API 尚未就绪')
      return view({ enabled: true, tokenConfigured: true, tokenHint: 'ready…hint' })
    },
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />)
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('后端自动化 API 尚未就绪'), '初始加载错误显示')
    const loadAlert = [...fixture.container.querySelectorAll<HTMLElement>('[role="alert"]')].find((node) => node.textContent?.includes('后端自动化 API 尚未就绪'))
    expect(loadAlert).toBeDefined()
    expect(loadAlert!.getClientRects().length).toBeGreaterThan(0)
    expect(fixture.container.querySelector('#automation-api-port')).toBeNull()
    expect(buttonByText(fixture.container, '刷新状态')?.disabled).toBe(false)
    await act(async () => {
      await page.getByRole('button', { name: '刷新状态', exact: true }).click()
    })
    await waitFor(() => attempts === 2 && fixture.container.querySelector<HTMLInputElement>('#automation-api-port') !== null, '重试后加载')
    expect(fixture.container.textContent).not.toContain('后端自动化 API 尚未就绪')
    expect(fixture.container.textContent).toContain('已启用')
    expect(fixture.container.textContent).toContain('未运行')
    expect(fixture.container.textContent).not.toContain('运行中 ·')
  } finally {
    await fixture.dispose()
  }
})

test('automation API rotates token while disabled at boundary port 1024 and keeps service stopped', async () => {
  const oldHint = 'old…rotate'
  const newHint = 'new…rotate'
  const newToken = 'disabled-rotation-token-abcdef1234567890'
  let currentView = view({
    revision: 4,
    enabled: false,
    port: 4789,
    running: false,
    boundPort: null,
    tokenConfigured: true,
    tokenHint: oldHint,
  })
  const saves: AutomationApiSaveRequest[] = []
  const fixture = mountBrowserTest({
    getAutomationApi: async () => currentView,
    saveAutomationApi: async (input) => {
      saves.push(input)
      const nextView = view({
        revision: input.expectedRevision + 1,
        enabled: false,
        port: input.settings.port,
        manageSchedules: input.settings.manageSchedules,
        running: false,
        boundPort: null,
        tokenConfigured: true,
        tokenHint: newHint,
      })
      currentView = nextView
      return { view: nextView, token: newToken }
    },
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />)
    })
    await waitFor(() => fixture.container.textContent?.includes(oldHint) === true && buttonByText(fixture.container, '轮换令牌') !== undefined, '停用但有令牌状态加载')
    expect(fixture.container.textContent).toContain('已停用')
    expect(fixture.container.textContent).toContain('已配置')
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)
    await act(async () => {
      await page.getByLabelText('监听端口', { exact: true }).fill('1024')
    })
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('端口必须为 1024-65535 的整数。')
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)
    await act(async () => {
      await page.getByRole('button', { name: '轮换令牌', exact: true }).click()
    })
    await waitFor(() => fixture.container.querySelector<HTMLInputElement>('#automation-api-token')?.value === newToken, '停用态轮换显示新令牌')
    expect(saves).toEqual([
      {
        scopeId: scope.scopeId,
        generation: scope.generation,
        expectedRevision: 4,
        settings: { enabled: false, port: 1024, manageSchedules: false },
        rotateToken: true,
      },
    ])
    const textAfterRotate = fixture.container.textContent ?? ''
    expect(textAfterRotate).toContain('令牌已轮换，自动化 API 已停用。旧令牌已失效。')
    expect(textAfterRotate).toContain('请立即复制保存，之后不再显示。')
    expect(textAfterRotate).toContain(newHint)
    expect(textAfterRotate).not.toContain(oldHint)
    expect(textAfterRotate).toContain('已停用')
    expect(textAfterRotate).not.toContain('运行中 ·')
    expect(fixture.container.querySelector('#automation-api-token-description')).not.toBeNull()
  } finally {
    await fixture.dispose()
  }
})

test('automation API clears one-time token on scope change and never stores it in web storage or URL', async () => {
  const token = 'scope-one-session-token-abcdef1234567890'
  const viewByScope = (scopeId: string): AutomationApiView =>
    scopeId === scope.scopeId ? view() : view({ revision: 2, enabled: false, port: 5002, running: false, boundPort: null, tokenConfigured: false, tokenHint: null })
  const reads: { scopeId: string; generation: string }[] = []
  const fixture = mountBrowserTest({
    getAutomationApi: async (input) => {
      reads.push(input)
      return viewByScope(input.scopeId)
    },
    saveAutomationApi: async (input) => ({
      view: view({
        revision: input.expectedRevision + 1,
        enabled: true,
        port: input.settings.port,
        running: true,
        boundPort: input.settings.port,
        tokenConfigured: true,
        tokenHint: 'scope…hint',
      }),
      token,
    }),
  })
  const storageContains = (storage: Storage): boolean =>
    Array.from({ length: storage.length }, (_, index) => storage.key(index)).some((key) => key !== null && (key.includes(token) || (storage.getItem(key) ?? '').includes(token)))
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />)
    })
    await waitFor(() => buttonByText(fixture.container, '启用/保存设置') !== undefined, '初始禁用状态加载')
    await act(async () => {
      await page.getByRole('switch', { name: '启用自动化 API', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '启用/保存设置', exact: true }).click()
    })
    await waitFor(() => fixture.container.querySelector<HTMLInputElement>('#automation-api-token')?.value === token, '一次性令牌显示')
    expect(storageContains(localStorage)).toBe(false)
    expect(storageContains(sessionStorage)).toBe(false)
    expect(window.location.href).not.toContain(token)
    expect(window.location.hash).not.toContain(token)

    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId="other-scope" generation="two" />)
    })
    await waitFor(
      () => reads.some((input) => input.scopeId === 'other-scope' && input.generation === 'two') && fixture.container.querySelector<HTMLInputElement>('#automation-api-port')?.value === '5002',
      '切换 scope 清除令牌并重新加载',
    )
    const afterSwitch = fixture.container.textContent ?? ''
    expect(fixture.container.querySelector('#automation-api-token')).toBeNull()
    expect(afterSwitch).not.toContain(token)
    expect(afterSwitch).not.toContain('请立即复制保存，之后不再显示。')
    expect(afterSwitch).toContain('已停用')
    expect(afterSwitch).toContain('未配置')
    expect(storageContains(localStorage)).toBe(false)
    expect(storageContains(sessionStorage)).toBe(false)
    expect(window.location.href).not.toContain(token)
  } finally {
    await fixture.dispose()
  }
})

test('automation API settings can opt into scoped schedule management and explain immediate revocation', async () => {
  let currentView = view({ revision: 1, enabled: true, port: 4789, manageSchedules: false, running: true, boundPort: 4789, tokenConfigured: true, tokenHint: '••••1234' })
  const saves: AutomationApiSaveRequest[] = []
  const fixture = mountBrowserTest({
    getAutomationApi: async () => currentView,
    saveAutomationApi: async (input) => {
      saves.push(input)
      currentView = view({
        revision: input.expectedRevision + 1,
        enabled: input.settings.enabled,
        port: input.settings.port,
        manageSchedules: input.settings.manageSchedules,
        running: input.settings.enabled,
        boundPort: input.settings.enabled ? input.settings.port : null,
        tokenConfigured: true,
        tokenHint: '••••1234',
      })
      return { view: currentView }
    },
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />)
    })
    await waitFor(() => buttonByText(fixture.container, '启用/保存设置') !== undefined && fixture.container.querySelector('#automation-api-manage-schedules') !== null, '初始设置加载')
    expect(fixture.container.textContent).toContain('日程管理')
    expect(fixture.container.textContent).toContain('已关闭')
    expect(fixture.container.textContent).not.toContain('使用说明')
    expect(fixture.container.querySelector('[data-automation-api-manage-example]')).toBeNull()
    await act(async () => {
      await page.getByRole('switch', { name: '允许通过 API 管理日程', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#automation-api-manage-schedules')?.getAttribute('data-state')).toBe('checked')
    await act(async () => {
      await page.getByRole('button', { name: '启用/保存设置', exact: true }).click()
    })
    await waitFor(() => saves.length === 1 && (fixture.container.textContent ?? '').includes('日程管理已启用'), '日程管理启用保存')
    expect(saves[0]).toMatchObject({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 1,
      settings: { enabled: true, port: 4789, manageSchedules: true },
    })
    const text = fixture.container.textContent ?? ''
    expect(text).toContain('列出、创建、修改、暂停、恢复或删除仅会话/新会话提示词日程')
    expect(text).toContain('关闭后立即撤销管理能力')
    expect(fixture.container.querySelector('[data-automation-api-manage-example]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})
