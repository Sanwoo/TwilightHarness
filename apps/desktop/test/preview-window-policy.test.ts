import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installPreviewWindowPolicy } from '../src/platform/electron/window-policy.ts'

const createFakeWindow = () => {
  const listeners = new Map<string, ((event: { url: string; isMainFrame: boolean; preventDefault: () => void }) => void)[]>()
  const downloadListeners = new Set<(event: { preventDefault: () => void }, item: unknown, webContents: unknown) => void>()
  let openHandler: ((details: { url: string }) => unknown) | undefined
  const webContents = {
    session: {
      on: (name: string, listener: (event: { preventDefault: () => void }, item: unknown, webContents: unknown) => void): void => {
        if (name === 'will-download') downloadListeners.add(listener)
      },
      removeListener: (name: string, listener: (event: { preventDefault: () => void }, item: unknown, webContents: unknown) => void): void => {
        if (name === 'will-download') downloadListeners.delete(listener)
      },
    },
    setWindowOpenHandler: (handler: (details: { url: string }) => unknown): void => {
      openHandler = handler
    },
    on: (name: string, listener: (event: { url: string; isMainFrame: boolean; preventDefault: () => void }) => void): void => {
      listeners.set(name, [...(listeners.get(name) ?? []), listener])
    },
  }
  const emit = (name: string, url: string, isMainFrame: boolean): boolean => {
    let prevented = false
    for (const listener of listeners.get(name) ?? [])
      listener({
        url,
        isMainFrame,
        preventDefault: (): void => {
          prevented = true
        },
      })
    return prevented
  }
  const emitDownload = (source: unknown): boolean => {
    let prevented = false
    for (const listener of downloadListeners)
      listener(
        {
          preventDefault: (): void => {
            prevented = true
          },
        },
        {},
        source,
      )
    return prevented
  }
  return {
    window: { webContents } as never,
    webContents,
    denyWindowOpen: (url: string): unknown => openHandler?.({ url }),
    emit,
    emitDownload,
    downloadListenerCount: (): number => downloadListeners.size,
  }
}

test('preview windows deny popups, webviews, downloads and navigation away from the issued document URL', (): void => {
  const fake = createFakeWindow()
  const previewUrl = 'twilight-preview://00000000-0000-4000-8000-000000000001/document.html'
  const cleanup = installPreviewWindowPolicy(fake.window, previewUrl)
  assert.deepEqual(fake.denyWindowOpen('https://attacker.invalid/'), { action: 'deny' })
  assert.equal(fake.emit('will-navigate', previewUrl, true), false)
  assert.equal(fake.emit('will-navigate', 'https://attacker.invalid/', true), true)
  assert.equal(fake.emit('will-redirect', previewUrl, true), false)
  assert.equal(fake.emit('will-redirect', 'https://attacker.invalid/', true), true)
  assert.equal(fake.emit('will-redirect', 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', false), false)
  assert.equal(fake.emit('will-redirect', 'https://attacker.invalid/', false), true)
  assert.equal(fake.emit('will-frame-navigate', 'https://attacker.invalid/', true), false)
  assert.equal(fake.emit('will-frame-navigate', 'about:blank', false), false)
  assert.equal(fake.emit('will-frame-navigate', 'https://attacker.invalid/', false), true)
  assert.equal(fake.emit('will-attach-webview', 'https://attacker.invalid/', true), true)
  assert.equal(fake.emitDownload({}), false, 'downloads from other sessions/windows are not intercepted')
  assert.equal(fake.emitDownload(fake.webContents), true, 'preview window downloads are cancelled')
  assert.equal(fake.emitDownload({ hostWebContents: fake.webContents }), true, 'downloads from guests hosted by the preview window are cancelled')
  assert.equal(fake.emitDownload({ hostWebContents: {} }), false, 'downloads from unrelated guests are not intercepted')
  cleanup()
  assert.equal(fake.downloadListenerCount(), 0)
})
