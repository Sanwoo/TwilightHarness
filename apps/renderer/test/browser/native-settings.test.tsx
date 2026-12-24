import { act } from 'react'
import { expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { NativeSelection, NativeStatus } from '@workspace/shared/capabilities'
import { NativeSettings } from '../../src/settings/native-settings.tsx'
import { clickButton, mountBrowserTest, settleBrowserTest } from './fixture.tsx'
import '../../src/styles/globals.css'

const fill = async (name: string, value: string): Promise<void> => {
  await act(async () => {
    await page.getByLabelText(name, { exact: true }).fill(value)
  })
}

test('native identity inspection locks selectors and background reads preserve operation errors', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: false, details: null },
    applications: [],
  }
  const firstRead = Promise.withResolvers<NativeStatus>()
  const inspected = Promise.withResolvers<NativeSelection>()
  let reads = 0
  let changed = (): void => {}
  const fixture = mountBrowserTest({
    getNativeStatus: () => (++reads === 1 ? firstRead.promise : Promise.resolve(status)),
    onNativeChanged: (listener) => {
      changed = listener
      return () => {}
    },
    discoverNativeApps: async () => [{ id: 'sample', displayName: 'Sample', isRunning: false }],
    inspectNativeApp: () => inspected.promise,
    requestNativeConsent: async () => {
      throw new Error('授权保存失败')
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    expect(fixture.container.textContent).toContain('读取中')
    expect(fixture.container.textContent).not.toContain('未授予')
    await settleBrowserTest(() => firstRead.resolve(status))
    await fill('应用名称、Bundle ID 或绝对路径', 'sample')
    await clickButton('搜索已安装应用')
    await clickButton('核对身份')
    await expect.element(page.getByRole('textbox')).toBeDisabled()
    await expect.element(page.getByRole('button', { name: 'Sample · 已安装' })).toBeDisabled()
    await settleBrowserTest(() => inspected.resolve({ selectionId: 'selection', identity: { id: 'a'.repeat(64), name: 'Sample', persistable: true }, pid: null }))
    expect(fixture.container.textContent).toContain('授权范围')
    await clickButton('始终允许此应用')
    await settleBrowserTest(changed)
    await expect.element(page.getByRole('alert')).toHaveTextContent('授权保存失败')
    await clickButton('应用权限')
    await clickButton('刷新')
    await expect.element(page.getByRole('alert')).toHaveTextContent('授权保存失败')
  } finally {
    await fixture.dispose()
  }
})

test('native settings strip Electron IPC wrappers from read and consent cancellation errors', async () => {
  const status: NativeStatus = {
    phase: 'ready',
    platform: 'darwin',
    helper: '',
    signing: 'development-adhoc',
    message: 'Ready',
    os: { accessibility: false, screenRecording: false, details: null },
    applications: [],
  }
  const selection: NativeSelection = {
    selectionId: 'selection',
    identity: { id: 'b'.repeat(64), name: 'Sample', persistable: true },
    pid: null,
  }
  let reads = 0
  const fixture = mountBrowserTest({
    getNativeStatus: async () => {
      reads++
      if (reads === 1) throw new Error("Error invoking remote method 'native:status': Error: 原生权限读取失败。")
      return status
    },
    onNativeChanged: () => () => {},
    discoverNativeApps: async () => [],
    inspectNativeApp: async () => selection,
    requestNativeConsent: async () => {
      throw new Error("Error invoking remote method 'native:consent': Error: 操作已取消。")
    },
  })
  try {
    await settleBrowserTest(() => fixture.root.render(<NativeSettings />))
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('原生权限读取失败。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    await clickButton('刷新')
    await fill('应用名称、Bundle ID 或绝对路径', 'sample')
    await clickButton('核对身份')
    await clickButton('始终允许此应用')
    expect(fixture.container.querySelector('[role="alert"]')?.textContent).toBe('操作已取消。')
    expect(fixture.container.textContent).not.toContain('Error invoking remote method')
    expect(fixture.container.textContent).not.toContain('OperationCancelledError')
  } finally {
    await fixture.dispose()
  }
})
