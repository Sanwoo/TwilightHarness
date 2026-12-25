/**
 * Module: platform/electron/window-policy
 * Responsibility: trusted document matching, dev URL validation, renderer/preview session policies.
 * Boundary: Electron adapter; not imported by app or domains.
 */
import type { BrowserWindow, Event } from 'electron'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

/** Decide whether closing can safely hide a window without losing recovery. */
export const shouldHideOnClose = (quitting: boolean, hasTray: boolean, hasDock: boolean): boolean => !quitting && (hasTray || hasDock)

/** Match only the selected document (hash routing is allowed), never an origin prefix. */
export const isTrustedDocument = (candidate: string, expected: string): boolean => {
  try {
    const actual = new URL(candidate)
    const allowed = new URL(expected)
    actual.hash = ''
    allowed.hash = ''
    return actual.href === allowed.href
  } catch {
    return false
  }
}

/** Permit the configured local Vite server only; packaged apps ignore it. */
export const parseDevUrl = (value: string | undefined, packaged: boolean): string | undefined => {
  if (packaged || !value) return undefined
  const url = new URL(value)
  if (url.origin !== 'http://127.0.0.1:5173' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Error('Invalid local renderer URL')
  return url.href
}

/** Install the existing renderer request, media and navigation policies on its own session. */
export const installWindowPolicy = (window: BrowserWindow, { documentUrl, rendererPath, devUrl }: { documentUrl: string; rendererPath: string; devUrl?: string }): void => {
  const session = window.webContents.session
  const rendererRoot = resolve(rendererPath, '..') + sep
  const devOrigin = devUrl ? new URL(devUrl).origin : undefined
  /** Keep preload failures visible in local diagnostics rather than leaving a silent bridge failure. */
  window.webContents.on('preload-error', (_event: Event, path: string, error: Error): void => {
    console.error('Preload failure:', path, error)
  })
  /** Only the trusted main document can request microphone audio; camera stays denied. */
  session.setPermissionRequestHandler((contents, permission, callback, details): void => {
    callback(
      contents === window?.webContents &&
        permission === 'media' &&
        details.isMainFrame &&
        'mediaTypes' in details &&
        details.mediaTypes?.length === 1 &&
        details.mediaTypes[0] === 'audio' &&
        isTrustedDocument(details.requestingUrl, documentUrl) &&
        isTrustedDocument(contents.getURL(), documentUrl),
    )
  })
  session.setPermissionCheckHandler(
    (contents, permission, _origin, details): boolean =>
      contents === window?.webContents &&
      permission === 'media' &&
      details.isMainFrame &&
      details.mediaType === 'audio' &&
      isTrustedDocument(details.requestingUrl ?? '', documentUrl) &&
      isTrustedDocument(contents.getURL(), documentUrl),
  )
  /** Restrict renderer requests to its own files or the explicit local dev server. */
  session.webRequest.onBeforeRequest((details, callback): void => {
    const url = new URL(details.url)
    const fileAllowed = url.protocol === 'file:' && fileURLToPath(url).startsWith(rendererRoot)
    const devAllowed = devOrigin !== undefined && (url.origin === devOrigin || url.origin === 'ws://127.0.0.1:5173')
    const previewAllowed = url.protocol === 'twilight-preview:' || (url.protocol === 'chrome-extension:' && url.hostname === 'mhjfbmdgcfjbbpaeojofohoefgiehjai')
    const nativePdf = details.frame?.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/') || details.referrer.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')
    const pdfResource = nativePdf && url.protocol === 'chrome:' && url.hostname === 'resources'
    callback({ cancel: !(fileAllowed || devAllowed || previewAllowed || pdfResource || url.protocol === 'devtools:') })
  })
  /** Prevent window.open and all document navigation away from the app. */
  window.webContents.setWindowOpenHandler((): { action: 'deny' } => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event): void => {
    if (!isTrustedDocument(event.url, documentUrl)) event.preventDefault()
  })
  window.webContents.on('will-frame-navigate', (event): void => {
    // Child frames in the trusted document never need navigation; untrusted previews live in a separate no-bridge window.
    if (!event.isMainFrame) event.preventDefault()
  })
  window.webContents.on('will-attach-webview', (event: Event): void => {
    event.preventDefault()
  })
}

const isPdfViewerUrl = (url: string): boolean => url === 'about:blank' || url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')

/** Untrusted HTML/PDF previews live in a separate sandboxed window with no preload or bridge. */
export const installPreviewWindowPolicy = (window: BrowserWindow, previewUrl: string): (() => void) => {
  const previewSession = window.webContents.session
  const cancelDownload = (event: Electron.Event, _item: Electron.DownloadItem, webContents: Electron.WebContents): void => {
    if (webContents === window.webContents || webContents.hostWebContents === window.webContents) event.preventDefault()
  }
  previewSession.on('will-download', cancelDownload)
  window.webContents.setWindowOpenHandler((): { action: 'deny' } => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event): void => {
    if (!isTrustedDocument(event.url, previewUrl)) event.preventDefault()
  })
  window.webContents.on('will-redirect', (event): void => {
    if (event.isMainFrame ? !isTrustedDocument(event.url, previewUrl) : !isPdfViewerUrl(event.url)) event.preventDefault()
  })
  window.webContents.on('will-frame-navigate', (event): void => {
    if (!event.isMainFrame && !isPdfViewerUrl(event.url)) event.preventDefault()
  })
  window.webContents.on('will-attach-webview', (event: Event): void => {
    event.preventDefault()
  })
  return (): void => {
    previewSession.removeListener('will-download', cancelDownload)
  }
}
