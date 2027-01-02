import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { toast } from 'sonner'
import type { WindowsSandboxSetupStatus } from '@workspace/shared/capabilities'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import { useLocalView } from '../../src/app/local-state.ts'
import { ExecutionSettings } from '../../src/settings/execution-settings.tsx'
import { clearBrowserToasts, clickButton, localSnapshot, mountBrowserTest, settleBrowserTest } from './fixture.tsx'

const base = localSnapshot({ scopeId: 'windows-sandbox', generation: 'one' })
const windowsUserAgent = (): ReturnType<typeof vi.spyOn> => vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
const installed: WindowsSandboxSetupStatus = { required: true, installed: true, versionMatches: true, message: 'Windows 沙箱组件已安装' }
const missing: WindowsSandboxSetupStatus = { required: true, installed: false, versionMatches: false, message: 'Windows 沙箱组件尚未安装' }
type WindowsSandboxStatusWithResult = WindowsSandboxSetupStatus & { operationResult?: 'success' | 'cancelled' | 'failed' }

const renderSettings = async (fixture: ReturnType<typeof mountBrowserTest>): Promise<void> => {
  await settleBrowserTest(() => {
    toast.dismiss()
    useLocalView.setState({ snapshot: base })
    fixture.root.render(
      <>
        <ExecutionSettings snapshot={base} busy={false} />
        <AppToaster />
      </>,
    )
  })
}

const waitUntil = async (predicate: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await settleBrowserTest()
  }
  await settleBrowserTest()
}

const findButton = (fixture: ReturnType<typeof mountBrowserTest>, text: string): HTMLButtonElement | undefined =>
  [...fixture.container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim() === text)

test('execution settings hides Windows sandbox setup on non-Windows clients', async () => {
  const userAgent = vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')
  let reads = 0
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => {
      reads++
      return missing
    },
  })
  try {
    await renderSettings(fixture)
    expect(fixture.container.querySelector('[role="group"][aria-label="Windows 沙箱组件"]')).toBeNull()
    expect(fixture.container.textContent).not.toContain('Windows 沙箱组件')
    expect(reads).toBe(0)
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox setup does not render when not required', async () => {
  const userAgent = windowsUserAgent()
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => ({ required: false, installed: true, versionMatches: true, message: '当前平台不需要 Windows 沙箱安装' }),
  })
  try {
    await renderSettings(fixture)
    expect(fixture.container.querySelector('[role="group"][aria-label="Windows 沙箱组件"]')).toBeNull()
    expect(fixture.container.textContent).not.toContain('Windows 沙箱组件')
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox probe failure shows an alert, keeps retry mounted and restores focus while loading stays single-flight', async () => {
  const userAgent = windowsUserAgent()
  const first = Promise.withResolvers<WindowsSandboxSetupStatus>()
  const second = Promise.withResolvers<WindowsSandboxSetupStatus>()
  let reads = 0
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => {
      reads++
      return reads === 1 ? first.promise : second.promise
    },
  })
  try {
    await renderSettings(fixture)
    expect(reads).toBe(1)
    const group = (): HTMLElement => fixture.container.querySelector<HTMLElement>('[role="group"][aria-label="Windows 沙箱组件"]')!
    expect(group().getAttribute('aria-busy')).toBe('true')
    const initialRetry = findButton(fixture, '重新读取')!
    expect(initialRetry).toBeDefined()
    expect(initialRetry.disabled).toBe(true)

    await settleBrowserTest(() => first.reject(new Error('状态探测失败：已脱敏')))
    await waitUntil(() => group().querySelector('[role="alert"]')?.textContent?.includes('状态探测失败：已脱敏') === true, '探测失败显示 alert')
    expect(group().getAttribute('aria-busy')).toBe('false')
    expect(findButton(fixture, '重新读取')!.disabled).toBe(false)

    await act(async () => {
      await page.getByRole('button', { name: '重新读取', exact: true }).click()
    })
    await settleBrowserTest()
    expect(reads).toBe(2)
    const retry = findButton(fixture, '重新读取')!
    expect(retry).toBeDefined()
    expect(retry.disabled).toBe(true)
    expect(group().getAttribute('aria-busy')).toBe('true')
    retry.click()
    await settleBrowserTest()
    expect(reads).toBe(2)

    await settleBrowserTest(() => second.resolve(missing))
    await waitUntil(() => group().textContent?.includes('Windows 沙箱组件尚未安装') === true && group().getAttribute('aria-busy') === 'false', '重试读取完成')
    expect(group().querySelector('[role="alert"]')).toBeNull()
    const refresh = findButton(fixture, '刷新状态')!
    expect(refresh).toBeDefined()
    expect(refresh.disabled).toBe(false)
    expect(document.activeElement).toBe(refresh)
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox setup requires confirmation before uninstalling and reports install/uninstall status', async () => {
  const userAgent = windowsUserAgent()
  const pendingInstall = Promise.withResolvers<WindowsSandboxSetupStatus>()
  const pendingUninstall = Promise.withResolvers<WindowsSandboxSetupStatus>()
  let reads = 0
  let uninstalls = 0
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => {
      reads++
      return missing
    },
    installWindowsSandbox: () => pendingInstall.promise,
    uninstallWindowsSandbox: () => {
      uninstalls++
      return pendingUninstall.promise
    },
  })
  try {
    await renderSettings(fixture)
    expect(reads).toBe(1)
    expect(fixture.container.textContent).toContain('Windows 沙箱组件尚未安装')
    await act(async () => {
      await page.getByRole('button', { name: '安装 Windows 沙箱组件', exact: true }).click()
    })
    expect(findButton(fixture, '安装 Windows 沙箱组件')!.disabled).toBe(true)
    expect(findButton(fixture, '安装 Windows 沙箱组件')!.getAttribute('aria-busy')).toBe('true')
    await settleBrowserTest(() => pendingInstall.resolve(installed))
    await waitUntil(() => fixture.container.textContent?.includes('Windows 沙箱组件已安装') === true, '安装完成')
    expect(document.body.textContent).toContain('Windows 沙箱组件已安装。')
    expect(fixture.container.textContent).not.toContain('Windows 沙箱组件尚未安装')

    await clickButton('卸载 Windows 沙箱组件')
    expect(uninstalls).toBe(0)
    const confirmation = fixture.container.querySelector<HTMLElement>('[role="alertdialog"]')!
    expect(confirmation).not.toBeNull()
    expect(confirmation.textContent).toContain('机器级沙箱账户')
    expect(confirmation.textContent).toContain('WFP 网络规则')
    expect(confirmation.textContent).toContain('目录 ACL 授权')
    expect(confirmation.textContent).toContain('UAC')
    expect(document.activeElement).toBe(findButton(fixture, '取消卸载'))
    await act(async () => {
      await userEvent.keyboard('{Escape}')
    })
    await settleBrowserTest()
    expect(fixture.container.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.activeElement).toBe(findButton(fixture, '卸载 Windows 沙箱组件'))
    expect(uninstalls).toBe(0)

    await clickButton('卸载 Windows 沙箱组件')
    expect(document.activeElement).toBe(findButton(fixture, '取消卸载'))
    await clickButton('取消卸载')
    expect(fixture.container.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.activeElement).toBe(findButton(fixture, '卸载 Windows 沙箱组件'))
    expect(uninstalls).toBe(0)

    await clickButton('卸载 Windows 沙箱组件')
    await clickButton('确认卸载')
    expect(uninstalls).toBe(1)
    expect(findButton(fixture, '卸载 Windows 沙箱组件')?.disabled).toBe(true)
    expect(fixture.container.querySelector('[role="group"][aria-label="Windows 沙箱组件"]')?.getAttribute('aria-busy')).toBe('true')
    await settleBrowserTest(() => pendingUninstall.resolve(missing))
    await waitUntil(() => fixture.container.textContent?.includes('Windows 沙箱组件尚未安装') === true, '卸载完成')
    expect(document.body.textContent).toContain('Windows 沙箱组件已卸载。')
    expect(findButton(fixture, '安装 Windows 沙箱组件')?.disabled).toBe(false)
    await settleBrowserTest()
    expect(document.activeElement).toBe(findButton(fixture, '刷新状态'))
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox install cancellation relies on operationResult while a mismatched install reports an error toast', async () => {
  const userAgent = windowsUserAgent()
  let installs = 0
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => missing,
    installWindowsSandbox: async () => {
      installs++
      if (installs === 1) return { required: true, installed: false, versionMatches: false, operationResult: 'cancelled', message: '已取消 Windows 沙箱安装' }
      if (installs === 2) return { required: true, installed: false, versionMatches: false, message: '消息包含取消但状态未标记为 cancelled' }
      return { required: true, installed: true, versionMatches: false, message: 'Windows 沙箱组件版本不匹配，需要重新运行安装' }
    },
  })
  try {
    await renderSettings(fixture)
    await clickButton('安装 Windows 沙箱组件')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="info"]')?.textContent?.includes('已取消 Windows 沙箱安装') === true, '安装取消提示')
    expect(fixture.container.textContent).toContain('已取消 Windows 沙箱安装')
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull()
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
    await clearBrowserToasts()

    await clickButton('安装 Windows 沙箱组件')
    await waitUntil(
      () => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent?.includes('消息包含取消但状态未标记为 cancelled') === true,
      '未标记 cancelled 的消息不应推断为取消',
    )
    expect(document.querySelector('[data-sonner-toast][data-type="info"]')).toBeNull()
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
    await clearBrowserToasts()

    await clickButton('安装 Windows 沙箱组件')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent?.includes('Windows 沙箱组件版本不匹配，需要重新运行安装') === true, '安装版本不匹配错误提示')
    expect(fixture.container.textContent).toContain('Windows 沙箱组件版本不匹配，需要重新运行安装')
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox uninstall that leaves the component installed reports the returned message as an error', async () => {
  const userAgent = windowsUserAgent()
  const stillInstalled: WindowsSandboxSetupStatus = { required: true, installed: true, versionMatches: true, message: '卸载未完成：Windows 网络隔离规则仍存在' }
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => installed,
    uninstallWindowsSandbox: async () => stillInstalled,
  })
  try {
    await renderSettings(fixture)
    await clickButton('卸载 Windows 沙箱组件')
    await clickButton('确认卸载')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent?.includes('卸载未完成：Windows 网络隔离规则仍存在') === true, '卸载仍安装错误提示')
    expect(fixture.container.textContent).toContain('卸载未完成：Windows 网络隔离规则仍存在')
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox operationResult drives install success, cancellation and failure outcomes', async () => {
  const userAgent = windowsUserAgent()
  const results: WindowsSandboxStatusWithResult[] = [
    { ...missing, operationResult: 'failed', message: '安装失败：Windows 沙箱服务未响应' },
    { required: true, installed: true, versionMatches: false, operationResult: 'success', message: 'Windows 沙箱组件版本不匹配，需要重新运行安装' },
    { ...missing, operationResult: 'cancelled', message: '安装已中止' },
    { ...installed, operationResult: 'success' },
  ]
  let installs = 0
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => missing,
    installWindowsSandbox: async () => results[installs++]!,
  })
  try {
    await renderSettings(fixture)
    await clickButton('安装 Windows 沙箱组件')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent?.includes('Windows 沙箱服务未响应') === true, 'operationResult failed 提示错误')
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
    await clearBrowserToasts()

    await clickButton('安装 Windows 沙箱组件')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent?.includes('版本不匹配') === true, '版本不匹配不报成功')
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
    await clearBrowserToasts()

    await clickButton('安装 Windows 沙箱组件')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="info"]')?.textContent?.includes('安装已中止') === true, 'operationResult cancelled 提示 info')
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull()
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
    await clearBrowserToasts()

    await clickButton('安装 Windows 沙箱组件')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="success"]')?.textContent?.includes('Windows 沙箱组件已安装') === true, 'operationResult success 提示成功')
    expect(fixture.container.textContent).toContain('Windows 沙箱组件已安装')
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox uninstall failure is not reported as success even when the status is uninstalled', async () => {
  const userAgent = windowsUserAgent()
  const failedUninstall: WindowsSandboxStatusWithResult = {
    required: true,
    installed: false,
    versionMatches: false,
    operationResult: 'failed',
    message: '卸载失败：Windows 网络隔离规则仍存在',
  }
  let uninstalls = 0
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => installed,
    uninstallWindowsSandbox: async () => {
      uninstalls++
      if (uninstalls === 1) return failedUninstall
      return { required: true, installed: false, versionMatches: false, operationResult: 'success', message: 'Windows 沙箱组件已卸载' }
    },
  })
  try {
    await renderSettings(fixture)
    await clickButton('卸载 Windows 沙箱组件')
    await clickButton('确认卸载')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="error"]')?.textContent?.includes('网络隔离规则仍存在') === true, '卸载 failed 不报成功')
    expect(document.querySelector('[data-sonner-toast][data-type="success"]')).toBeNull()
    await clearBrowserToasts()

    await clickButton('刷新状态')
    await waitUntil(() => findButton(fixture, '卸载 Windows 沙箱组件') !== undefined, '刷新后恢复已安装状态')
    await clickButton('卸载 Windows 沙箱组件')
    await clickButton('确认卸载')
    await waitUntil(() => document.querySelector('[data-sonner-toast][data-type="success"]')?.textContent?.includes('Windows 沙箱组件已卸载') === true, '卸载 success 提示成功')
    expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull()
  } finally {
    await fixture.dispose()
    userAgent.mockRestore()
  }
})

test('Windows sandbox ignores async completion after unmount', async () => {
  const userAgent = windowsUserAgent()
  const pendingInstall = Promise.withResolvers<WindowsSandboxSetupStatus>()
  const fixture = mountBrowserTest({
    getWindowsSandboxSetup: async () => missing,
    installWindowsSandbox: () => pendingInstall.promise,
  })
  let disposed = false
  try {
    await renderSettings(fixture)
    await act(async () => {
      await page.getByRole('button', { name: '安装 Windows 沙箱组件', exact: true }).click()
    })
    await fixture.dispose()
    disposed = true
    await settleBrowserTest(() => pendingInstall.resolve(installed))
    expect(toast.getToasts().some((row) => row.id === 'windows-sandbox-setup')).toBe(false)
    expect(document.body.textContent).not.toContain('Windows 沙箱组件已安装。')
  } finally {
    if (!disposed) await fixture.dispose()
    userAgent.mockRestore()
  }
})
