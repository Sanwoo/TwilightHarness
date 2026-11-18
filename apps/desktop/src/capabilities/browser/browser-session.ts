/// <reference lib="dom" />
import type { BrowserDownload, BrowserHandoff, BrowserInput, BrowserObservation, BrowserView, ImageAttachmentRef } from '@workspace/shared/capabilities'

import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { chromium, type Browser, type CDPSession, type Download, type ElementHandle, type LaunchOptions, type Page } from 'playwright-core'
import { browserExecutable } from './browser-binary.ts'
import { BrowserError, browserFailure, type BrowserActionPhase } from './browser-error.ts'
import { browserDownloadUrl, browserLimits, browserUrl } from './browser-policy.ts'

export interface BrowserImport {
  bytes: Buffer
  hash: string
  source: string
  name: string
}
export interface BrowserExecution {
  signal: AbortSignal
  guard: () => Promise<void>
  saveImages?: (images: { data: Buffer; mediaType: 'image/png'; name: string }[]) => Promise<ImageAttachmentRef[]>
  upload?: (fileId: string) => { name: string; bytes: Buffer }
}
interface BrowserSessionOptions {
  signal: AbortSignal
  guard: () => Promise<void>
  accept: (input: BrowserImport, signal: AbortSignal) => Promise<BrowserDownload>
  handoff: (state: Omit<BrowserHandoff, 'owner'>) => Promise<void>
  launch?: (options: LaunchOptions) => Promise<Browser>
}
interface ElementRef {
  element: ElementHandle<HTMLElement | SVGElement>
  expires: number
}
interface Tab {
  id: string
  page: Page
  version: number
  title: string
  url: string
  refs: Map<string, ElementRef>
  cdp?: CDPSession
  world?: number
  observed: boolean
  dialogOpen: boolean
}
export interface BrowserSession {
  execute: (input: BrowserInput, execution: BrowserExecution) => Promise<BrowserObservation>
  takeover: () => Promise<void>
  close: () => Promise<void>
  resume: () => Promise<BrowserObservation>
  view: () => BrowserView
  diagnostics: () => { version: string; sandbox: true; paused: boolean; closed: boolean }
}

/** A live Session owns one isolated context. No personal profile, CDP attachment or cold replay is used. */
export const createBrowserSession = async (options: BrowserSessionOptions): Promise<BrowserSession> => {
  await options.guard()
  options.signal.throwIfAborted()
  const staging = await mkdtemp(join(tmpdir(), 'TwilightHarness-browser-'))
  await chmod(staging, 0o700)
  const lifetime = new AbortController()
  const tabs = new Map<string, Tab>()
  const downloads: BrowserDownload[] = []
  const screenshots: ImageAttachmentRef[] = []
  const pendingDownloads = new Map<Download, Tab>()
  const collections = new Set<Promise<void>>()
  let browser: Browser | undefined
  let active: Tab | undefined
  let closed = false
  let closing: Promise<void> | undefined
  let paused = false
  let busy = false
  let returning = false
  let reason: BrowserHandoff['reason'] = 'user_takeover'
  let actionState: BrowserHandoff['actionState'] = 'settled'
  let actionDone = Promise.resolve()
  let currentExecution: BrowserExecution | undefined
  let downloadError = false
  const invalidate = (tab: Tab): void => {
    tab.version++
    tab.observed = false
    tab.refs.forEach((ref) => void ref.element.dispose().catch((): void => {}))
    tab.refs.clear()
  }
  const hold = (why: BrowserHandoff['reason']): void => {
    paused = true
    reason = why
    tabs.forEach(invalidate)
  }
  const notify = async (status: BrowserHandoff['status']): Promise<void> => {
    await options.handoff({ page: active?.id ?? 'closed', operationVersion: active?.version ?? 0, reason, status, actionState })
  }
  const view = (): BrowserView => ({
    available: !closed,
    actionState,
    paused,
    busy: busy || returning,
    reason: closed ? 'session_lost' : paused ? reason : '',
    tabs: [...tabs.values()].map((tab) => ({ page: tab.id, observation: tab.version, title: paused ? '' : tab.title, url: paused ? '' : tab.url, active: tab === active })),
    downloads: [...downloads],
    screenshots: [...screenshots],
  })
  const close = (): Promise<void> => {
    if (closing) return closing
    closed = true
    hold('session_lost')
    if (busy) actionState = 'unknown'
    lifetime.abort()
    options.signal.removeEventListener('abort', abort)
    closing = (async (): Promise<void> => {
      try {
        await Promise.allSettled([...pendingDownloads.keys()].map((download) => download.cancel()))
        await browser?.close()
        await Promise.all([...collections])
      } finally {
        await rm(staging, { recursive: true, force: true })
        await notify('requires_review')
      }
    })().catch((error: unknown): never => {
      // Disk reconciliation can restore handoff persistence after the browser has already exited.
      closing = undefined
      throw error
    })
    return closing
  }
  const abort = (): void => {
    void close().catch((): void => {})
  }
  options.signal.addEventListener('abort', abort, { once: true })
  const guard = async (execution?: BrowserExecution): Promise<void> => {
    if (closed || lifetime.signal.aborted || execution?.signal.aborted) throw new BrowserError('Browser cancelled; delivered actions are not replayable', 'unknown')
    await options.guard()
    await execution?.guard()
    if (closed || lifetime.signal.aborted || execution?.signal.aborted) throw new BrowserError('Browser cancelled; delivered actions are not replayable', 'unknown')
  }
  /** Login and challenge pages are detected before collecting any page text or image. */
  const sensitive = async (tab: Tab): Promise<BrowserHandoff['reason'] | undefined> => {
    if (/\/(?:login|sign-?in)(?:\/|$)/i.test(new URL(tab.page.url()).pathname)) return 'login'
    const states = await Promise.all(
      tab.page.frames().map(async (frame): Promise<BrowserHandoff['reason'] | undefined> => {
        if (await frame.locator('input[type="password"],input[autocomplete="username"],input[autocomplete="current-password"],input[autocomplete="new-password"]').filter({ visible: true }).count())
          return 'login'
        if (
          await frame
            .locator('[data-captcha], [class*="captcha" i], [id*="captcha" i], iframe[title*="captcha" i], iframe[src*="captcha" i], iframe[src*="turnstile" i], input[autocomplete="one-time-code"]')
            .filter({ visible: true })
            .count()
        )
          return 'captcha'
        if (
          await frame
            .getByRole('heading', { name: /^(?:log[ -]?in|sign[ -]?in|登录|登入)(?:\s|$)/i })
            .filter({ visible: true })
            .count()
        )
          return 'login'
        return undefined
      }),
    )
    return states.find((state) => state !== undefined)
  }
  const envelope = (status: BrowserObservation['status'], text = ''): BrowserObservation => ({
    protocol: 1,
    status,
    page: active?.id ?? '',
    observation: active?.version ?? 0,
    untrusted: true,
    text,
    elements: [],
    tabs: view().tabs,
    downloads: [...downloads],
  })
  /** The mutation counter lives in a Chromium isolated world, outside page-authored JavaScript. */
  const revision = async (tab: Tab, reset = false): Promise<boolean> => {
    tab.cdp ??= await tab.page.context().newCDPSession(tab.page)
    if (reset) {
      const { frameTree } = await tab.cdp.send('Page.getFrameTree')
      const { executionContextId } = await tab.cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'twilight-browser' })
      tab.world = executionContextId
    }
    if (!tab.world) return false
    const result = await tab.cdp.send('Runtime.evaluate', {
      contextId: tab.world,
      expression: reset
        ? `(() => {
            globalThis.revision?.observer.disconnect();
            const rootsOf = root => [root, ...[...root.querySelectorAll('*')].flatMap(node => node.shadowRoot ? rootsOf(node.shadowRoot) : [])];
            const state = { count: 0, rootsOf, roots: rootsOf(document), observer: new MutationObserver(() => state.count++) };
            state.roots.forEach(root => state.observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true }));
            globalThis.revision = state;
            return true;
          })()`
        : 'globalThis.revision?.count === 0 && globalThis.revision.observer.takeRecords().length === 0 && globalThis.revision.rootsOf(document).length === globalThis.revision.roots.length',
      returnByValue: true,
    })
    return !result.exceptionDetails && result.result.value === true
  }
  const observe = async (tab: Tab, execution?: BrowserExecution): Promise<BrowserObservation> => {
    await guard(execution)
    active = tab
    if (paused) return envelope('human_required')
    const why = await sensitive(tab)
    if (why) {
      hold(why)
      await notify('waiting_human')
      return envelope('human_required')
    }
    invalidate(tab)
    const version = tab.version
    await revision(tab, true)
    const text = await tab.page.locator('body').ariaSnapshot({ timeout: 3000 })
    const handles = (await tab.page
      .locator('a,button,input:not([type="hidden"]),textarea,select,[contenteditable="true"],[role="button"],[role="link"],[role="checkbox"],[role="tab"]')
      .elementHandles()) as ElementHandle<HTMLElement | SVGElement>[]
    const elements = await Promise.all(
      handles.slice(0, 100).map(async (element): Promise<BrowserObservation['elements'][number] | undefined> => {
        if (!(await element.isVisible())) {
          await element.dispose()
          return undefined
        }
        const detail = await element.evaluate((node): { role: string; name: string } => {
          const label = (node as HTMLInputElement).labels?.[0]?.cloneNode(true) as HTMLElement | undefined
          label?.querySelectorAll('input,select,textarea').forEach((control): void => control.remove())
          const tag = node.tagName.toLowerCase()
          const roles: Record<string, string> = { a: 'link', select: 'combobox', textarea: 'textbox' }
          return {
            role: node.getAttribute('role') ?? roles[tag] ?? tag,
            name: (node.getAttribute('aria-label') ?? label?.textContent ?? node.textContent ?? node.getAttribute('placeholder') ?? '').trim().slice(0, 300),
          }
        })
        const id = randomUUID()
        tab.refs.set(id, { element, expires: Date.now() + browserLimits.refMs })
        return { element_ref: id, ...detail }
      }),
    )
    await Promise.all(handles.slice(100).map((handle) => handle.dispose()))
    await guard(execution)
    if (paused || version !== tab.version || !(await revision(tab)) || (await sensitive(tab))) {
      invalidate(tab)
      throw new BrowserError('Browser changed during observation; observe again')
    }
    tab.title = (await tab.page.title()).slice(0, 300)
    tab.url = tab.page.url().slice(0, 4096)
    tab.observed = true
    return { ...envelope('observed', text.slice(0, 16000)), elements: elements.filter((element): element is NonNullable<typeof element> => element !== undefined) }
  }
  const takeover = async (): Promise<void> => {
    if (closed) throw new BrowserError('Browser unavailable')
    hold('user_takeover')
    await actionDone
    if (closed) throw new BrowserError('Browser unavailable')
    await notify(actionState === 'unknown' ? 'requires_review' : 'waiting_human')
    if (actionState === 'settled') await active?.page.bringToFront()
  }
  /** Downloads become receipts only after EOF, transport success, live authority and durable publication. */
  const collectDownload = async (download: Download, execution: BrowserExecution, tab: Tab): Promise<void> => {
    const signal = AbortSignal.any([lifetime.signal, execution.signal])
    const cancel = (): void => {
      void download.cancel().catch((): void => {})
    }
    signal.addEventListener('abort', cancel, { once: true })
    pendingDownloads.set(download, tab)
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
      await guard(execution)
      if (paused || tab.page.isClosed() || !tabs.has(tab.id)) throw new BrowserError('Browser download interrupted or source closed')
      const bytes = Buffer.concat(chunks)
      const name = basename(download.suggestedFilename().replaceAll('\\', '/'))
        .replace(/\p{Cc}/gu, '')
        .slice(0, 160)
      const saved = await options.accept({ source, bytes, name: name && !/^\.+$/.test(name) ? name : 'download', hash: createHash('sha256').update(bytes).digest('hex') }, signal)
      downloads.push(saved)
    } catch {
      downloadError = true
      await download.cancel().catch((): void => {})
    } finally {
      clearTimeout(timer)
      pendingDownloads.delete(download)
      signal.removeEventListener('abort', cancel)
      await download.delete().catch((): void => {})
    }
  }
  try {
    options.signal.throwIfAborted()
    const executablePath = await browserExecutable()
    await guard()
    browser = await (options.launch ?? chromium.launch.bind(chromium))({
      executablePath,
      headless: false,
      chromiumSandbox: true,
      downloadsPath: staging,
      timeout: 15000,
      args: ['--enable-automation'],
    })
    if (closed) {
      await browser.close()
      throw new BrowserError('Browser cancelled during launch', 'unknown')
    }
    const cdp = await browser.newBrowserCDPSession()
    const command = await cdp.send('Browser.getBrowserCommandLine')
    await cdp.detach()
    if (command.arguments.some((argument) => /^--(?:no-sandbox|disable-.*sandbox|single-process)(?:=|$)/.test(argument)) || !command.arguments.includes('--remote-debugging-pipe'))
      throw new Error('Chromium sandbox verification failed')
    await guard()
    const context = await browser.newContext({ acceptDownloads: true, permissions: [], viewport: { width: 1100, height: 760 } })
    context.setDefaultTimeout(3000)
    context.setDefaultNavigationTimeout(10000)
    await context.route('**/*', async (route): Promise<void> => {
      try {
        browserUrl(route.request().url())
        await guard()
        await route.continue()
      } catch {
        await route.abort().catch((): void => {})
      }
    })
    context.on('page', (page): void => {
      if (closed || tabs.size >= browserLimits.tabs) {
        void page.close()
        return
      }
      const tab: Tab = { id: randomUUID(), page, version: 0, title: '', url: '', refs: new Map(), observed: false, dialogOpen: false }
      tabs.set(tab.id, tab)
      active = tab
      page.on('framenavigated', (): void => {
        invalidate(tab)
      })
      page.on('close', (): void => {
        tab.dialogOpen = false
        pendingDownloads.forEach((source, download): void => {
          if (source === tab) void download.cancel().catch((): void => {})
        })
        invalidate(tab)
        tabs.delete(tab.id)
        if (active === tab) active = [...tabs.values()].at(-1)
      })
      // A listener prevents Playwright's default dismissal; only the user resolves dialogs.
      page.on('dialog', (): void => {
        tab.dialogOpen = true
        if (paused) return
        hold('unknown_action')
        void notify('waiting_human').catch((): void => {})
      })
      page.on('dialogclosed', (): void => {
        tab.dialogOpen = false
      })
      page.on('download', (download): void => {
        const execution = currentExecution
        if (!execution || paused || closed || downloads.length + collections.size >= browserLimits.downloads) {
          void download.cancel().catch((): void => {})
          return
        }
        const collecting = collectDownload(download, execution, tab).finally((): void => {
          collections.delete(collecting)
        })
        collections.add(collecting)
      })
    })
    browser.on('disconnected', (): void => {
      if (closed) return
      hold('session_lost')
      if (busy) actionState = 'unknown'
      void notify('requires_review')
        .finally(abort)
        .catch((): void => {})
    })
    await context.newPage()
    await notify('active')
  } catch (error: unknown) {
    await close()
    throw new Error('Sandboxed Chromium unavailable', { cause: error })
  }
  const activeBrowser = browser
  return {
    close,
    takeover,
    view,
    diagnostics: () => ({ version: activeBrowser.version(), sandbox: true, paused, closed }),
    resume: async (): Promise<BrowserObservation> => {
      if (!paused || busy || returning || closed || actionState !== 'settled' || !active) throw new BrowserError('Browser handoff is not settled; verify the external effect locally', 'human')
      returning = true
      try {
        await guard()
        if ([...tabs.values()].some((tab) => tab.dialogOpen)) throw new BrowserError('请先在浏览器中处理对话框，再交还控制。', 'human')
        const why = await sensitive(active)
        if (why) {
          reason = why
          await notify('waiting_human')
          throw new BrowserError('Login or captcha still requires local human handling', 'human')
        }
        browserUrl(active.page.url())
        paused = false
        const observed = await observe(active)
        if (observed.status !== 'observed') throw new BrowserError('Browser still requires human handling', 'human')
        await notify('active')
        return observed
      } catch (error: unknown) {
        paused = true
        throw error
      } finally {
        returning = false
      }
    },
    execute: async (input, execution): Promise<BrowserObservation> => {
      if (busy || returning) throw new BrowserError('Browser operation busy')
      busy = true
      const { promise, resolve: finish } = Promise.withResolvers<void>()
      actionDone = promise
      currentExecution = execution
      let actionPhase: BrowserActionPhase = 'not_dispatched'
      const cancel = (): void => {
        abort()
      }
      execution.signal.addEventListener('abort', cancel, { once: true })
      try {
        await guard(execution)
        if (input.action === 'takeover') {
          hold('user_takeover')
          return envelope('human_required')
        }
        if (paused) return envelope('human_required')
        if (input.action === 'tabs') return envelope('observed')
        if (input.action === 'new_tab') {
          if (tabs.size >= browserLimits.tabs) throw new BrowserError('Browser tab limit reached')
          const destination = input.url ? browserUrl(input.url) : undefined
          const page = await activeBrowser.contexts()[0]!.newPage()
          const tab = [...tabs.values()].find((tab) => tab.page === page)!
          if (destination) {
            actionPhase = 'dispatched'
            await page.goto(destination, { waitUntil: 'domcontentloaded' })
            actionPhase = 'completed'
          }
          return await observe(tab, execution)
        }
        const tab = 'page' in input && input.page ? tabs.get(input.page) : active
        if (!tab || tab.page.isClosed()) throw new BrowserError('Browser page unavailable; observe again')
        if (input.action === 'observe') return await observe(tab, execution)
        if (!tab.observed || tab.version !== input.observation || !(await revision(tab))) {
          invalidate(tab)
          throw new BrowserError('Browser stale page/ref; observe again')
        }
        active = tab
        const why = await sensitive(tab)
        if (why) {
          hold(why)
          return envelope('human_required')
        }
        if (input.action === 'select_tab') {
          await tab.page.bringToFront()
          return await observe(tab, execution)
        }
        if (input.action === 'close_tab') {
          await tab.page.close()
          return active ? await observe(active, execution) : envelope('observed')
        }
        if (input.action === 'wait') {
          await tab.page.waitForTimeout(input.milliseconds)
          return await observe(tab, execution)
        }
        if (input.action === 'screenshot') {
          if (!execution.saveImages) throw new BrowserError('Browser image storage unavailable')
          const version = tab.version
          const bytes = await tab.page.screenshot({
            type: 'png',
            timeout: 3000,
            animations: 'disabled',
            mask: tab.page.frames().map((frame) => frame.locator('input,textarea,select,[contenteditable],[data-sensitive]')),
          })
          await guard(execution)
          if (paused || version !== tab.version || (await sensitive(tab)) || bytes.length > browserLimits.screenshotBytes) throw new BrowserError('Browser screenshot discarded; observe again')
          // Playwright installs temporary DOM masks. Reobserve after those mutations instead of retaining old refs.
          const observed = await observe(tab, execution)
          const [image] = await execution.saveImages([{ data: bytes, mediaType: 'image/png', name: 'browser.png' }])
          await guard(execution)
          if (paused || observed.status !== 'observed' || observed.observation !== tab.version || (await sensitive(tab))) throw new BrowserError('Browser screenshot discarded')
          if (!image) throw new BrowserError('Browser image storage unavailable')
          screenshots.push(image)
          if (screenshots.length > 20) screenshots.shift()
          return { ...observed, screenshot: image }
        }
        if (input.action === 'navigate') {
          const url = browserUrl(input.url)
          await guard(execution)
          actionPhase = 'dispatched'
          invalidate(tab)
          await tab.page.goto(url, { waitUntil: 'domcontentloaded' })
          actionPhase = 'completed'
          return await observe(tab, execution)
        }
        const ref = tab.refs.get(input.element_ref)
        if (!ref || ref.expires < Date.now() || !(await ref.element.evaluate((node): boolean => node.isConnected))) throw new BrowserError('Browser stale element_ref; observe again')
        const tag = await ref.element.evaluate((node): string => node.tagName.toLowerCase())
        const name = (await ref.element.getAttribute('aria-label')) ?? (await ref.element.textContent()) ?? ''
        if (input.action === 'click' && !name.trim() && tag !== 'input') {
          hold('unknown_action')
          return envelope('human_required')
        }
        const upload = input.action === 'upload' ? execution.upload?.(input.fileId) : undefined
        if (input.action === 'upload' && (!upload || tag !== 'input' || (await ref.element.getAttribute('type')) !== 'file'))
          throw new BrowserError('Browser upload requires an authorized file reference and file input')
        await guard(execution)
        if (paused || tab.version !== input.observation || !(await revision(tab))) throw new BrowserError('Browser stale page/ref; observe again')
        downloadError = false
        actionPhase = 'dispatched'
        if (input.action === 'click') {
          if (input.download) await Promise.all([tab.page.waitForEvent('download', { timeout: 10000 }), ref.element.click()])
          else await ref.element.click()
        } else if (input.action === 'fill') await ref.element.fill(input.value)
        else if (input.action === 'select') await ref.element.selectOption(input.values)
        else if (input.action === 'press') await ref.element.press(input.key)
        else await ref.element.setInputFiles({ name: upload!.name, mimeType: 'application/octet-stream', buffer: upload!.bytes })
        actionPhase = 'completed'
        invalidate(tab)
        await Promise.all([...collections])
        await guard(execution)
        const observed = await observe(active ?? tab, execution)
        return downloadError ? { ...observed, text: 'Download failed or was cancelled; no file delivered.\n' + observed.text.slice(0, 15930) } : observed
      } catch (error: unknown) {
        const failure = browserFailure(error, actionPhase)
        if (failure.recovery !== 'observe') {
          hold('unknown_action')
          if (failure.recovery === 'unknown') actionState = 'unknown'
        }
        throw failure
      } finally {
        execution.signal.removeEventListener('abort', cancel)
        currentExecution = undefined
        busy = false
        finish()
        if (paused && !closed) await notify(actionState === 'unknown' ? 'requires_review' : 'waiting_human')
      }
    },
  }
}
