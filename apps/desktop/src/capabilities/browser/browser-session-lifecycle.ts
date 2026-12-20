/**
 * Browser session initialization, Chromium sandbox launch, page/download events and shutdown.
 * A live session owns one isolated context; close reconciles downloads, browser and staging atomically.
 */
/// <reference lib="dom" />
import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Browser, Download, Page } from 'playwright-core'
import { browserExecutable } from './browser-binary.ts'
import { BrowserError } from './browser-error.ts'
import { browserDownloadUrl, browserLimits, browserUrl } from './browser-policy.ts'
import { guardBrowser, holdBrowser, invalidateTab, notifyBrowserHandoff } from './browser-session-observation.ts'
import type { BrowserExecution, BrowserSessionOptions, BrowserSessionState, Tab } from './browser-session-types.ts'

let chromiumModule: Promise<typeof import('playwright-core').chromium> | undefined

const playwrightChromium = (): Promise<typeof import('playwright-core').chromium> => {
  chromiumModule ??= import('playwright-core').then(
    (module) => module.chromium,
    (error: unknown) => {
      chromiumModule = undefined
      throw error
    },
  )
  return chromiumModule
}

const createBrowserState = (options: BrowserSessionOptions, staging: string): BrowserSessionState => ({
  options,
  staging,
  lifetime: new AbortController(),
  tabs: new Map(),
  downloads: [],
  screenshots: [],
  pendingDownloads: new Map(),
  collections: new Set(),
  browser: undefined,
  active: undefined,
  closed: false,
  closing: undefined,
  paused: false,
  busy: false,
  returning: false,
  reason: 'user_takeover',
  actionState: 'settled',
  actionDone: Promise.resolve(),
  currentExecution: undefined,
  downloadError: false,
  abortListener: () => {},
})

/** Close the browser session once, cancelling downloads and reconciling staging cleanup. */
export const closeBrowserSession = (state: BrowserSessionState): Promise<void> => {
  if (state.closing) return state.closing
  state.closed = true
  holdBrowser(state, 'session_lost')
  if (state.busy) state.actionState = 'unknown'
  state.lifetime.abort()
  state.options.signal.removeEventListener('abort', state.abortListener)
  state.closing = (async (): Promise<void> => {
    try {
      await Promise.allSettled([...state.pendingDownloads.keys()].map((download) => download.cancel()))
      await state.browser?.close()
      await Promise.all([...state.collections])
    } finally {
      await rm(state.staging, { recursive: true, force: true })
      await notifyBrowserHandoff(state, 'requires_review')
    }
  })().catch((error: unknown): never => {
    // Disk reconciliation can restore handoff persistence after the browser has already exited.
    state.closing = undefined
    throw error
  })
  return state.closing
}

/** Pause for user takeover and wait until the current action settles before notifying the handoff. */
export const takeoverBrowser = async (state: BrowserSessionState): Promise<void> => {
  if (state.closed) throw new BrowserError('Browser unavailable')
  holdBrowser(state, 'user_takeover')
  await state.actionDone
  if (state.closed) throw new BrowserError('Browser unavailable')
  await notifyBrowserHandoff(state, state.actionState === 'unknown' ? 'requires_review' : 'waiting_human')
  if (state.actionState === 'settled') await state.active?.page.bringToFront()
}

/** Downloads become receipts only after EOF, transport success, live authority and durable publication. */
const collectDownload = async (state: BrowserSessionState, download: Download, execution: BrowserExecution, tab: Tab): Promise<void> => {
  const signal = AbortSignal.any([state.lifetime.signal, execution.signal])
  const cancel = (): void => {
    void download.cancel().catch((): void => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  state.pendingDownloads.set(download, tab)
  const timer = setTimeout(cancel, 15000)
  try {
    const source = browserDownloadUrl(download.url())
    const stream = await download.createReadStream()
    if (!stream) throw new BrowserError('Browser download failed')
    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of stream) {
      signal.throwIfAborted()
      size += (chunk as Buffer).length
      if (size > browserLimits.download) throw new BrowserError('Browser download exceeds 32 MiB')
      chunks.push(chunk as Buffer)
    }
    if (await download.failure()) throw new BrowserError('Browser download failed')
    signal.throwIfAborted()
    await guardBrowser(state, execution)
    if (state.paused || tab.page.isClosed() || !state.tabs.has(tab.id)) throw new BrowserError('Browser download interrupted or source closed')
    const bytes = Buffer.concat(chunks)
    const name = basename(download.suggestedFilename().replaceAll('\\', '/'))
      .replace(/\p{Cc}/gu, '')
      .slice(0, 160)
    const saved = await state.options.accept({ source, bytes, name: name && !/^\.+$/.test(name) ? name : 'download', hash: createHash('sha256').update(bytes).digest('hex') }, signal)
    state.downloads.push(saved)
  } catch {
    state.downloadError = true
    await download.cancel().catch((): void => {})
  } finally {
    clearTimeout(timer)
    state.pendingDownloads.delete(download)
    signal.removeEventListener('abort', cancel)
    await download.delete().catch((): void => {})
  }
}

const attachTabEvents = (state: BrowserSessionState, tab: Tab): void => {
  tab.page.on('framenavigated', (): void => {
    invalidateTab(tab)
  })
  tab.page.on('close', (): void => {
    tab.dialogOpen = false
    state.pendingDownloads.forEach((source, download): void => {
      if (source === tab) void download.cancel().catch((): void => {})
    })
    invalidateTab(tab)
    state.tabs.delete(tab.id)
    if (state.active === tab) state.active = [...state.tabs.values()].at(-1)
  })
  // A listener prevents Playwright's default dismissal; only the user resolves dialogs.
  tab.page.on('dialog', (): void => {
    tab.dialogOpen = true
    if (state.paused) return
    holdBrowser(state, 'unknown_action')
    void notifyBrowserHandoff(state, 'waiting_human').catch((): void => {})
  })
  tab.page.on('dialogclosed', (): void => {
    tab.dialogOpen = false
  })
  tab.page.on('download', (download): void => {
    const execution = state.currentExecution
    if (!execution || state.paused || state.closed || state.downloads.length + state.collections.size >= browserLimits.downloads) {
      void download.cancel().catch((): void => {})
      return
    }
    const collecting = collectDownload(state, download, execution, tab).finally((): void => {
      state.collections.delete(collecting)
    })
    state.collections.add(collecting)
  })
}

const registerBrowserPage = (state: BrowserSessionState, page: Page): void => {
  if (state.closed || state.tabs.size >= browserLimits.tabs) {
    void page.close()
    return
  }
  const tab: Tab = { id: randomUUID(), page, version: 0, title: '', url: '', refs: new Map(), observed: false, dialogOpen: false }
  state.tabs.set(tab.id, tab)
  state.active = tab
  attachTabEvents(state, tab)
}

const verifyChromiumSandbox = async (browser: Browser): Promise<void> => {
  const cdp = await browser.newBrowserCDPSession()
  const command = await cdp.send('Browser.getBrowserCommandLine')
  await cdp.detach()
  if (command.arguments.some((argument) => /^--(?:no-sandbox|disable-.*sandbox|single-process)(?:=|$)/.test(argument)) || !command.arguments.includes('--remote-debugging-pipe'))
    throw new Error('Chromium sandbox verification failed')
}

const createBrowserContext = async (state: BrowserSessionState) => {
  const context = await state.browser!.newContext({ acceptDownloads: true, permissions: [], viewport: { width: 1100, height: 760 } })
  context.setDefaultTimeout(3000)
  context.setDefaultNavigationTimeout(10000)
  await context.route('**/*', async (route): Promise<void> => {
    try {
      browserUrl(route.request().url())
      await guardBrowser(state)
      await route.continue()
    } catch {
      await route.abort().catch((): void => {})
    }
  })
  context.on('page', (page): void => {
    registerBrowserPage(state, page)
  })
  return context
}

const launchBrowser = async (state: BrowserSessionState): Promise<void> => {
  state.options.signal.throwIfAborted()
  const executablePath = await browserExecutable()
  await guardBrowser(state)
  let launch = state.options.launch
  if (launch === undefined) {
    const chromium = await playwrightChromium()
    launch = chromium.launch.bind(chromium)
  }
  state.browser = await launch({
    executablePath,
    headless: false,
    chromiumSandbox: true,
    downloadsPath: state.staging,
    timeout: 15000,
    args: ['--enable-automation'],
  })
  if (state.closed) {
    await state.browser.close()
    throw new BrowserError('Browser cancelled during launch', 'unknown')
  }
  await verifyChromiumSandbox(state.browser)
  await guardBrowser(state)
  const context = await createBrowserContext(state)
  state.browser.on('disconnected', (): void => {
    if (state.closed) return
    holdBrowser(state, 'session_lost')
    if (state.busy) state.actionState = 'unknown'
    void notifyBrowserHandoff(state, 'requires_review')
      .finally(state.abortListener)
      .catch((): void => {})
  })
  await context.newPage()
  await notifyBrowserHandoff(state, 'active')
}

/** Initialize one isolated browser session and launch the sandboxed Chromium context. */
export const initializeBrowserSession = async (options: BrowserSessionOptions): Promise<BrowserSessionState> => {
  await options.guard()
  options.signal.throwIfAborted()
  const staging = await mkdtemp(join(tmpdir(), 'TwilightHarness-browser-'))
  await chmod(staging, 0o700)
  const state = createBrowserState(options, staging)
  state.abortListener = (): void => {
    void closeBrowserSession(state).catch((): void => {})
  }
  options.signal.addEventListener('abort', state.abortListener, { once: true })
  try {
    await launchBrowser(state)
  } catch (error: unknown) {
    await closeBrowserSession(state)
    throw new Error('Sandboxed Chromium unavailable', { cause: error })
  }
  return state
}
