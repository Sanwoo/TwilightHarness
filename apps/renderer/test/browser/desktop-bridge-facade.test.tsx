import { expect, test } from 'vitest'
import type { DesktopBridge } from '@workspace/shared/shell'
import { getDesktopBridge } from '../../src/app/clients/desktop-bridge.ts'
import { clearStorageRecovery, useStorageRecovery } from '../../src/app/storage-recovery-state.ts'
import { mountBrowserTest } from './fixture.tsx'

test('desktop bridge facade reads a frozen preload bridge, preserves call semantics and reports only storage recovery rejections', async () => {
  const fixture = mountBrowserTest()
  const listener = (): void => {}
  const unsubscribe = (): void => {}
  let registered: (() => void) | undefined
  const storageFailure = new Error("Error invoking remote method 'local:recover': StorageRecoveryError: 本机存储写入未确认，请重新加载本机数据。")
  const plainFailure = new Error("Error invoking remote method 'local:permissions': Error: 本地操作未完成，请检查授权、文件格式、限额或磁盘后重试。")
  const nested = Object.freeze({ enabled: true })
  const bridge = Object.freeze({
    initialTheme: 'dark',
    onLocalChange: (value: () => void): (() => void) => {
      registered = value
      return unsubscribe
    },
    readThis(this: unknown): unknown {
      return this
    },
    combine: (first: string, second: number): string => `${first}:${second}`,
    rejectStorage: async (): Promise<never> => {
      throw storageFailure
    },
    rejectPlain: async (): Promise<never> => {
      throw plainFailure
    },
    config: nested,
  }) as unknown as DesktopBridge
  Object.defineProperty(window, 'harness', { value: bridge, configurable: true, writable: true })
  try {
    const facade = getDesktopBridge()
    expect(facade).toBeDefined()
    const active = facade!
    expect(() => {
      for (const key of ['initialTheme', 'onLocalChange', 'readThis', 'combine', 'rejectStorage', 'rejectPlain', 'config']) Reflect.get(active, key)
    }).not.toThrow()
    expect(active.initialTheme).toBe('dark')
    expect(Reflect.get(active, 'config')).toBe(nested)
    const subscribe = Reflect.get(active, 'onLocalChange') as (listener: () => void) => () => void
    expect(Reflect.get(active, 'onLocalChange')).toBe(subscribe)
    const off = subscribe(listener)
    expect(off).toBe(unsubscribe)
    expect(registered).toBe(listener)
    const call = (name: string, ...args: unknown[]): unknown => (Reflect.get(active, name) as (...values: unknown[]) => unknown)(...args)
    expect(call('readThis')).toBe(bridge)
    expect(call('combine', 'a', 2)).toBe('a:2')

    clearStorageRecovery()
    let rejected: unknown
    try {
      await call('rejectStorage')
    } catch (error: unknown) {
      rejected = error
    }
    expect(rejected).toBe(storageFailure)
    expect(useStorageRecovery.getState().required).toBe(true)

    clearStorageRecovery()
    rejected = undefined
    try {
      await call('rejectPlain')
    } catch (error: unknown) {
      rejected = error
    }
    expect(rejected).toBe(plainFailure)
    expect(useStorageRecovery.getState().required).toBe(false)
  } finally {
    await fixture.dispose()
  }
})
