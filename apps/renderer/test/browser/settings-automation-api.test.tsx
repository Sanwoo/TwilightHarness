import { act } from 'react'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page, userEvent } from 'vitest/browser'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { AutomationApiSaveRequest, AutomationApiSaveResult, AutomationApiView } from '@workspace/shared/shell'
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
  ...overrides,
})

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

const portTrigger = (fixture: ReturnType<typeof mountBrowserTest>): HTMLButtonElement => fixture.container.querySelector<HTMLButtonElement>('#automation-api-port')!
const setPort = async (value: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('combobox', { name: /^端口/u }).click()
  })
  await settleBrowserTest()
  const input = page.getByRole('combobox', { name: '搜索端口', exact: true })
  expect((await input.element()).getAttribute('type') ?? 'text').not.toBe('number')
  await act(async () => {
    await input.fill(value)
  })
  await act(async () => {
    await userEvent.keyboard('{Escape}')
  })
  await settleBrowserTest()
  expect(document.querySelector('[data-slot="popover-content"]')).toBeNull()
}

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
      fixture.root.render(<ExecutionRuntimeSettings snapshot={snapshot} busy={false} />)
    })
    expect(fixture.container.textContent).toContain('本机触发接口')
    expect(fixture.container.textContent).toContain('仅本机 127.0.0.1 · Bearer token')
    await act(async () => {
      await page.getByRole('button', { name: /^本机触发接口/u }).click()
    })
    await settleBrowserTest()
    expect(reads[0]).toEqual({ scopeId: scope.scopeId, generation: scope.generation })
    expect(fixture.container.querySelector('[role="status"][aria-label="正在读取本机触发接口设置…"] [data-slot="skeleton"]')).not.toBeNull()
    expect(fixture.container.textContent).not.toContain('正在读取本机触发接口设置…')
    const breadcrumb = fixture.container.querySelector('[data-slot="breadcrumb"]')
    expect(breadcrumb?.textContent).toMatch(/本机设置.*执行与运行.*本机触发接口/u)
    expect(breadcrumb?.querySelector('[data-slot="breadcrumb-link"]')?.textContent).toBe('执行与运行')

    await act(async () => {
      load.resolve(view())
    })
    await settleBrowserTest()
    const text = fixture.container.textContent ?? ''
    expect(text).toContain('已停用')
    expect(text).toContain('未配置')
    expect(text).not.toContain('运行中 ·')
    expect(portTrigger(fixture).textContent).toBe('4789')
    expect(portTrigger(fixture).getAttribute('aria-label')).toBe('端口 4789')
    expect(portTrigger(fixture).getAttribute('aria-invalid')).toBe('false')
    expect(text).not.toContain('启用状态')
    expect(text).not.toContain('配置端口')
    expect(text).not.toContain('能力范围')
    expect(text).not.toContain('权限范围')
    expect(text).not.toContain('仅触发日程')
    expect(text).not.toContain('管理提示词日程')
    expect(fixture.container.querySelector('section[aria-label="本机触发接口设置"]')).not.toBeNull()
    expect(fixture.container.querySelector('section[aria-label="权限范围"]')).toBeNull()
    expect(fixture.container.querySelector('#automation-api-manage-schedules')).toBeNull()
    expect(text).not.toContain('仅监听 127.0.0.1，请求必须携带 Bearer token。')
    expect(text).not.toContain('仅 127.0.0.1；需 Bearer token')
    expect(text).not.toContain('仅本机 127.0.0.1 触发已启用日程')
    expect(text).not.toContain('轮换令牌会使旧令牌立即失效')
    expect(text).not.toContain('刷新状态')
    expect(text).not.toContain('使用说明')
    expect(fixture.container.querySelector('[data-automation-api-example]')).toBeNull()
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)
    expect(buttonByText(fixture.container, '保存')?.disabled).toBe(true)
  } finally {
    await fixture.dispose()
  }
})

test('automation API enable save returns one-time token, copies with fallback, rotates and disables with expected payloads', async () => {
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
      fixture.root.render(
        <>
          <AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />
          <AppToaster />
        </>,
      )
    })
    await waitFor(() => fixture.container.textContent?.includes('已停用') === true && buttonByText(fixture.container, '保存') !== undefined, '初始状态加载')
    expect(reads).toBe(1)
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)

    await act(async () => {
      await page.getByRole('switch', { name: '启用', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('checked')
    await act(async () => {
      await page.getByRole('button', { name: '保存', exact: true }).click()
    })
    await waitFor(() => fixture.container.querySelector('#automation-api-token') !== null, '首次令牌一次性显示')
    expect(saves[0]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 1,
      settings: { enabled: true, port: 4789 },
    })
    expect(saves[0]).not.toHaveProperty('rotateToken')
    const tokenInput = fixture.container.querySelector<HTMLInputElement>('#automation-api-token')!
    expect(tokenInput.value).toBe(firstToken)
    expect(tokenInput.readOnly).toBe(true)
    expect(tokenInput.getAttribute('aria-label')).toBe('新令牌')
    const textAfterEnable = fixture.container.textContent ?? ''
    expect(textAfterEnable).toContain('仅显示一次，请立即复制保存。')
    expect(textAfterEnable).toContain('已启用并生成新令牌。')
    expect(textAfterEnable).toContain('运行中 · http://127.0.0.1:4789')
    expect(textAfterEnable).toContain('first…cdef')
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)
    const tokenSection = fixture.container.querySelector('section[aria-label="一次性新令牌"]')!
    const statusSection = fixture.container.querySelector('section[aria-label="本机触发接口设置"]')!
    expect(tokenSection.compareDocumentPosition(statusSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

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
    expect(fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent).toContain('复制失败，请手动选择令牌并复制。')

    await act(async () => {
      await page.getByRole('button', { name: '轮换令牌', exact: true }).click()
    })
    await waitFor(() => saves.length === 2 && (fixture.container.textContent ?? '').includes('正在等待确认…'), '等待轮换确认')
    expect(saves[1]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 2,
      settings: { enabled: true, port: 4789 },
      rotateToken: true,
    })
    expect(buttonByText(fixture.container, '保存')?.disabled).toBe(true)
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
    const panelAfterRotate = fixture.container.querySelector('section[aria-label="本机触发接口"]')?.textContent ?? ''
    expect(panelAfterRotate).not.toContain('令牌已轮换，旧令牌已失效。')
    await waitFor(() => (document.body.textContent ?? '').includes('令牌已轮换，旧令牌已失效。'), '轮换成功 toast')
    expect(panelAfterRotate).toContain('rotated…7890')
    expect(panelAfterRotate).not.toContain('first…cdef')
    expect(panelAfterRotate).not.toContain('正在等待确认…')

    await act(async () => {
      await page.getByRole('switch', { name: '启用', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    await setPort('65535')
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('端口必须为 1024-65535 的整数。')
    await act(async () => {
      await page.getByRole('button', { name: '保存', exact: true }).click()
    })
    await waitFor(() => saves.length === 3 && (fixture.container.textContent ?? '').includes('本机触发接口已停用并保存。'), '禁用保存完成')
    expect(saves[2]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 3,
      settings: { enabled: false, port: 65535 },
    })
    expect(saves[2]).not.toHaveProperty('rotateToken')
    const textAfterDisable = fixture.container.textContent ?? ''
    expect(textAfterDisable).not.toContain('仅显示一次，请立即复制保存。')
    expect(fixture.container.querySelector('#automation-api-token')).toBeNull()
    expect(textAfterDisable).toContain('已停用')
    expect(portTrigger(fixture).textContent).toBe('65535')
    expect(portTrigger(fixture).getAttribute('aria-label')).toBe('端口 65535')
    expect(textAfterDisable).toContain('未配置')
    expect(textAfterDisable).not.toContain('rotated…7890')
    expect(textAfterDisable).not.toContain('运行中 · http://127.0.0.1:65535')
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)
  } finally {
    toast.dismiss()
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
      fixture.root.render(
        <>
          <AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />
          <AppToaster />
        </>,
      )
    })
    await waitFor(() => portTrigger(fixture).textContent === '6000' && buttonByText(fixture.container, '保存') !== undefined, '初始启用状态加载')
    expect(fixture.container.textContent).toContain('运行中 · http://127.0.0.1:6000')
    expect(fixture.container.textContent).toContain('old…hint')
    const portText = (): string | null | undefined => portTrigger(fixture).textContent
    expect(portTrigger(fixture).getAttribute('aria-label')).toBe('端口 6000')
    await act(async () => {
      await page.getByRole('combobox', { name: '端口 6000', exact: true }).click()
    })
    await settleBrowserTest()
    await expect.element(page.getByRole('option', { name: /8080/u })).toBeVisible()
    await act(async () => {
      await page.getByRole('option', { name: /8080/u }).click()
    })
    await settleBrowserTest()
    expect(portText()).toBe('8080')
    for (const invalid of ['1023', '65536', '1024.5', '']) {
      await setPort(invalid)
      expect(fixture.container.textContent).toContain('端口必须为 1024-65535 的整数。')
      expect(buttonByText(fixture.container, '保存')?.disabled).toBe(true)
      expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(true)
      expect(portTrigger(fixture).getAttribute('aria-label')).toBe(`端口 ${invalid.trim() || '未填写'}`)
      expect(portTrigger(fixture).getAttribute('aria-invalid')).toBe('true')
      expect(portTrigger(fixture).getAttribute('aria-describedby')).toBe('automation-api-port-error')
    }
    for (const boundary of ['1024', '65535']) {
      await setPort(boundary)
      expect(fixture.container.textContent).not.toContain('端口必须为 1024-65535 的整数。')
      expect(buttonByText(fixture.container, '保存')?.disabled).toBe(false)
      expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)
    }
    await setPort('5000')
    await settleBrowserTest()
    expect(fixture.container.textContent).not.toContain('端口必须为 1024-65535 的整数。')
    expect(buttonByText(fixture.container, '保存')?.disabled).toBe(false)
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)

    await act(async () => {
      await page.getByRole('switch', { name: '启用', exact: true }).click()
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    await act(async () => {
      await page.getByRole('button', { name: '保存', exact: true }).click()
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('用户取消确认'), '取消错误可读显示')
    expect(saves[0]).toEqual({
      scopeId: scope.scopeId,
      generation: scope.generation,
      expectedRevision: 5,
      settings: { enabled: false, port: 5000 },
    })
    expect(portText()).toBe('5000')
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    expect(fixture.container.textContent).toContain('已配置')
    expect(fixture.container.textContent).toContain('运行中 · http://127.0.0.1:6000')
    expect(fixture.container.textContent).toContain('old…hint')
    expect(fixture.container.textContent).not.toContain('已停用。')

    saveError = new Error('配置版本已漂移，请刷新后重试。')
    await act(async () => {
      await page.getByRole('button', { name: '保存', exact: true }).click()
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('配置版本已漂移，请刷新后重试。'), '漂移错误可读显示')
    expect(saves).toHaveLength(2)
    expect(portText()).toBe('5000')
    expect(fixture.container.querySelector('#automation-api-enabled')?.getAttribute('data-state')).toBe('unchecked')
    expect(fixture.container.textContent).toContain('运行中 · http://127.0.0.1:6000')
    expect(fixture.container.textContent).toContain('old…hint')

    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId="other-scope" generation="two" />)
    })
    await waitFor(() => reads.some((input) => input.scopeId === 'other-scope' && input.generation === 'two') && portTrigger(fixture).textContent === '5002', '切换 scope 重新读取')
    const textAfterScope = fixture.container.textContent ?? ''
    expect(textAfterScope).toContain('已停用')
    expect(textAfterScope).toContain('未配置')
    expect(textAfterScope).not.toContain('运行中 ·')
    expect(textAfterScope).not.toContain('配置版本已漂移，请刷新后重试。')
    expect(textAfterScope).not.toContain('old…hint')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('automation API load failure shows alert and retry loads saved state', async () => {
  let attempts = 0
  const fixture = mountBrowserTest({
    getAutomationApi: async () => {
      attempts++
      if (attempts === 1) throw new Error('后端本机触发接口尚未就绪')
      return view({ enabled: true, tokenConfigured: true, tokenHint: 'ready…hint' })
    },
  })
  try {
    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />)
    })
    await waitFor(() => (fixture.container.textContent ?? '').includes('后端本机触发接口尚未就绪'), '初始加载错误显示')
    const loadAlert = [...fixture.container.querySelectorAll<HTMLElement>('[role="alert"]')].find((node) => node.textContent?.includes('后端本机触发接口尚未就绪'))
    expect(loadAlert).toBeDefined()
    expect(loadAlert!.getClientRects().length).toBeGreaterThan(0)
    expect(fixture.container.querySelector('#automation-api-port')).toBeNull()
    expect(buttonByText(fixture.container, '重试')?.disabled).toBe(false)
    await act(async () => {
      await page.getByRole('button', { name: '重试', exact: true }).click()
    })
    await waitFor(() => attempts === 2 && fixture.container.querySelector<HTMLInputElement>('#automation-api-port') !== null, '重试后加载')
    expect(fixture.container.textContent).not.toContain('后端本机触发接口尚未就绪')
    expect(fixture.container.textContent).toContain('已配置')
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
      fixture.root.render(
        <>
          <AutomationApiSettingsPanel scopeId={scope.scopeId} generation={scope.generation} />
          <AppToaster />
        </>,
      )
    })
    await waitFor(() => fixture.container.textContent?.includes(oldHint) === true && buttonByText(fixture.container, '轮换令牌') !== undefined, '停用但有令牌状态加载')
    expect(fixture.container.textContent).toContain('已停用')
    expect(fixture.container.textContent).toContain('已配置')
    expect(buttonByText(fixture.container, '轮换令牌')?.disabled).toBe(false)
    await setPort('1024')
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
        settings: { enabled: false, port: 1024 },
        rotateToken: true,
      },
    ])
    const textAfterRotate = fixture.container.querySelector('section[aria-label="本机触发接口"]')?.textContent ?? ''
    expect(textAfterRotate).not.toContain('令牌已轮换，本机触发接口已停用。旧令牌已失效。')
    await waitFor(() => (document.body.textContent ?? '').includes('令牌已轮换，本机触发接口已停用。旧令牌已失效。'), '停用态轮换成功 toast')
    expect(document.body.textContent ?? '').not.toContain('令牌已轮换，旧令牌已失效。')
    expect(textAfterRotate).toContain('仅显示一次，请立即复制保存。')
    expect(textAfterRotate).toContain(newHint)
    expect(textAfterRotate).not.toContain(oldHint)
    expect(textAfterRotate).toContain('已停用')
    expect(textAfterRotate).not.toContain('运行中 ·')
  } finally {
    toast.dismiss()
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
    await waitFor(() => buttonByText(fixture.container, '保存') !== undefined, '初始禁用状态加载')
    await act(async () => {
      await page.getByRole('switch', { name: '启用', exact: true }).click()
    })
    await settleBrowserTest()
    await act(async () => {
      await page.getByRole('button', { name: '保存', exact: true }).click()
    })
    await waitFor(() => fixture.container.querySelector<HTMLInputElement>('#automation-api-token')?.value === token, '一次性令牌显示')
    expect(storageContains(localStorage)).toBe(false)
    expect(storageContains(sessionStorage)).toBe(false)
    expect(window.location.href).not.toContain(token)
    expect(window.location.hash).not.toContain(token)

    await settleBrowserTest(() => {
      fixture.root.render(<AutomationApiSettingsPanel scopeId="other-scope" generation="two" />)
    })
    await waitFor(() => reads.some((input) => input.scopeId === 'other-scope' && input.generation === 'two') && portTrigger(fixture).textContent === '5002', '切换 scope 清除令牌并重新加载')
    const afterSwitch = fixture.container.textContent ?? ''
    expect(fixture.container.querySelector('#automation-api-token')).toBeNull()
    expect(afterSwitch).not.toContain(token)
    expect(afterSwitch).not.toContain('仅显示一次，请立即复制保存。')
    expect(afterSwitch).toContain('已停用')
    expect(afterSwitch).toContain('未配置')
    expect(storageContains(localStorage)).toBe(false)
    expect(storageContains(sessionStorage)).toBe(false)
    expect(window.location.href).not.toContain(token)
  } finally {
    await fixture.dispose()
  }
})
