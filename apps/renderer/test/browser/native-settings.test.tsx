import { act } from 'react'
import { expect, test } from 'vitest'
import { toast } from 'sonner'
import { page } from 'vitest/browser'
import { AppToaster } from '../../src/app/app-toaster.tsx'
import type { NativeStatus } from '@workspace/shared/capabilities'
import { NativeSettings } from '../../src/settings/native-settings.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const clickFirst = async (name: string): Promise<void> => {
  await act(async () => {
    await page.getByRole('button', { name, exact: true }).first().click()
  })
  await settleBrowserTest()
}

test('native settings show macOS system permissions and request actions', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: false },
  }
  const firstRead = Promise.withResolvers<NativeStatus>()
  const requested: { permission: 'accessibility' | 'screenRecording'; action: 'request' | 'settings' }[] = []
  let reads = 0
  let current = status
  let changed = (): void => {}
  const fixture = mountBrowserTest({
    getNativeStatus: () => (++reads === 1 ? firstRead.promise : Promise.resolve(current)),
    onNativeChanged: (listener) => {
      changed = listener
      return () => {}
    },
    requestNativeOsPermission: async (input) => {
      requested.push(input)
      if (input.permission === 'accessibility' && input.action === 'request') {
        current = { ...status, os: { ...status.os, accessibility: true } }
        return current
      }
      return current
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    const loading = fixture.container.querySelector<HTMLElement>('[role="status"][aria-label="正在读取系统权限"]')
    expect(loading).not.toBeNull()
    expect(loading!.querySelectorAll('.settings-row-skeleton')).toHaveLength(2)
    expect(loading!.querySelectorAll('.settings-skeleton-copy')).toHaveLength(2)
    expect(loading!.querySelectorAll('.settings-skeleton-action')).toHaveLength(2)
    expect(fixture.container.textContent).not.toContain('读取中')
    expect(fixture.container.textContent).not.toContain('已授权应用')
    await settleBrowserTest(() => firstRead.resolve(status))
    expect(fixture.container.querySelector('[data-slot="skeleton"]')).toBeNull()
    expect(fixture.container.textContent).toContain('系统权限')
    expect(fixture.container.textContent).toContain('未授权')
    expect(fixture.container.textContent).not.toContain('应用权限')
    expect(fixture.container.textContent).not.toContain('权限排查')
    expect(fixture.container.textContent).not.toContain('用于观察与控制本机应用')
    expect(fixture.container.textContent).not.toContain('Ready')
    await clickFirst('请求权限')
    expect(requested[0]).toEqual({ permission: 'accessibility', action: 'request' })
    expect(fixture.container.textContent).toContain('已授权')
    await settleBrowserTest(changed)
    expect(fixture.container.textContent).toContain('已授权')
    await clickFirst('系统设置')
    expect(requested.at(-1)).toEqual({ permission: 'accessibility', action: 'settings' })
  } finally {
    await fixture.dispose()
  }
})

test('native settings show non-ready status messages and disable permission actions', async () => {
  const statuses: NativeStatus[] = [
    {
      phase: 'unsupported',
      platform: 'linux',
      helper: '',
      signing: 'development-adhoc',
      message: '当前平台不支持本机系统权限。',
      os: { accessibility: false, screenRecording: false },
    },
    {
      phase: 'missing',
      platform: 'darwin',
      helper: '',
      signing: 'development-adhoc',
      message: '未找到本机辅助程序。',
      os: { accessibility: false, screenRecording: false },
    },
    {
      phase: 'failed',
      platform: 'darwin',
      helper: '',
      signing: 'development-adhoc',
      message: '本机系统权限读取失败。',
      os: { accessibility: false, screenRecording: false },
    },
  ]
  for (const status of statuses) {
    const fixture = mountBrowserTest({
      getNativeStatus: async () => status,
      onNativeChanged: () => () => {},
      requestNativeOsPermission: async () => status,
    })
    try {
      await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
      expect(fixture.container.textContent).toContain(status.message)
      for (const label of ['请求权限', '系统设置']) {
        const button = [...fixture.container.querySelectorAll('button')].find((node) => node.textContent?.trim() === label)
        expect(button, label).toBeDefined()
        expect(button!.disabled).toBe(true)
      }
    } finally {
      await fixture.dispose()
    }
  }
})

test('native settings strip Electron IPC wrappers from read and permission cancellation errors', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: false },
  }
  let reads = 0
  const fixture = mountBrowserTest({
    getNativeStatus: async () => {
      reads++
      if (reads === 1) throw new Error("Error invoking remote method 'native:status': Error: 原生权限读取失败。")
      return status
    },
    onNativeChanged: () => () => {},
    requestNativeOsPermission: async () => {
      throw new Error("Error invoking remote method 'native:permission': Error: 操作已取消。")
    },
  })
  try {
    toast.dismiss()
    await settleBrowserTest(() =>
      fixture.root.render(
        <>
          <NativeSettings />
          <AppToaster />
        </>,
      ),
    )
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('原生权限读取失败。')
    expect(fixture.container.querySelector('[data-slot="skeleton"]')).toBeNull()
    expect(fixture.container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(fixture.container.querySelector('.settings-item-row')).toBeNull()
    expect(fixture.container.textContent).not.toContain('辅助功能')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    await clickButton('刷新')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    await clickFirst('请求权限')
    await expect.poll(() => fixture.container.querySelector('[data-sonner-toast][data-type="error"]')?.textContent ?? '').toContain('操作已取消。')
    expect(fixture.container.querySelector('.settings-notice [role="alert"]')).toBeNull()
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    expect(fixture.container.textContent).not.toContain('OperationCancelledError')
  } finally {
    toast.dismiss()
    await fixture.dispose()
  }
})

test('native settings show pending refresh feedback after a read failure and clear the error on success', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: false },
  }
  const retry = Promise.withResolvers<NativeStatus>()
  let reads = 0
  const fixture = mountBrowserTest({
    getNativeStatus: () => {
      reads++
      if (reads === 1) return Promise.reject(new Error("Error invoking remote method 'native:status': Error: 原生权限读取失败。"))
      return retry.promise
    },
    onNativeChanged: () => () => {},
    requestNativeOsPermission: async () => status,
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('原生权限读取失败。')
    const refreshButton = (): HTMLButtonElement => [...fixture.container.querySelectorAll('button')].find((button) => button.textContent?.trim() === '刷新')!
    await settleBrowserTest(() => {
      refreshButton().click()
    })
    expect(reads).toBe(2)
    expect(refreshButton().disabled).toBe(true)
    expect(refreshButton().getAttribute('aria-busy')).toBe('true')
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    const loading = fixture.container.querySelector<HTMLElement>('[role="status"][aria-label="正在读取系统权限"]')
    expect(loading).not.toBeNull()
    expect(loading!.getAttribute('aria-busy')).toBe('true')
    await settleBrowserTest(() => retry.resolve(status))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(refreshButton().disabled).toBe(false)
    expect(refreshButton().getAttribute('aria-busy')).toBe('false')
    expect(fixture.container.querySelector('[role="status"][aria-label="正在读取系统权限"]')).toBeNull()
    expect(fixture.container.textContent).toContain('未授权')
  } finally {
    await fixture.dispose()
  }
})

test('native settings keep cached status visible across remounts while refreshing in the background', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: true },
  }
  const refresh = Promise.withResolvers<NativeStatus>()
  let reads = 0
  const fixture = mountBrowserTest({
    getNativeStatus: () => {
      reads++
      return reads === 1 ? Promise.resolve(status) : refresh.promise
    },
    onNativeChanged: () => () => {},
    requestNativeOsPermission: async () => status,
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    await settleBrowserTest()
    expect(fixture.container.textContent).toContain('屏幕录制')
    expect(fixture.container.textContent).toContain('未授权')
    expect(fixture.container.textContent).toContain('已授权')
    await settleBrowserTest(() => fixture.root.render(null))
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    expect(reads).toBe(2)
    expect(fixture.container.querySelector('[data-slot="skeleton"]')).toBeNull()
    expect(fixture.container.textContent).toContain('未授权')
    expect([...fixture.container.querySelectorAll('button')].find((button) => button.textContent?.trim() === '刷新')?.getAttribute('aria-busy')).toBe('true')
    expect(fixture.container.querySelector('[role="status"][aria-busy="true"]')?.textContent).toContain('正在刷新系统权限')
    await settleBrowserTest(() => refresh.resolve(status))
    expect(fixture.container.querySelector('[role="alert"]')).toBeNull()
    expect(fixture.container.querySelector('[role="status"][aria-busy="true"]')).toBeNull()
  } finally {
    await fixture.dispose()
  }
})
