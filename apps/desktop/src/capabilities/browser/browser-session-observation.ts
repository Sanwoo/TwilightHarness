/**
 * Browser observation guarantees: hidden sensitive screens, isolated-world mutation checks and snapshot envelopes.
 * Page text and element refs are only returned after live authority and stability rechecks.
 */
import type { BrowserHandoff, BrowserObservation, BrowserView } from '@workspace/shared/capabilities'
import { randomUUID } from 'node:crypto'
import type { ElementHandle } from 'playwright-core'
import { BrowserError } from './browser-error.ts'
import { browserLimits } from './browser-policy.ts'
import type { BrowserExecution, BrowserSessionState, Tab } from './browser-session-types.ts'

/** Advance a tab observation version and dispose every cached element ref. */
export const invalidateTab = (tab: Tab): void => {
  tab.version++
  tab.observed = false
  tab.refs.forEach((ref) => void ref.element.dispose().catch((): void => {}))
  tab.refs.clear()
}

/** Pause the session for human takeover and invalidate all cached tab observations. */
export const holdBrowser = (state: BrowserSessionState, why: BrowserHandoff['reason']): void => {
  state.paused = true
  state.reason = why
  state.tabs.forEach((tab) => invalidateTab(tab))
}

/** Publish durable handoff status for the active tab observation. */
export const notifyBrowserHandoff = async (state: BrowserSessionState, status: BrowserHandoff['status']): Promise<void> => {
  await state.options.handoff({
    page: state.active?.id ?? 'closed',
    operationVersion: state.active?.version ?? 0,
    reason: state.reason,
    status,
    actionState: state.actionState,
  })
}

/** Build the public browser view from current tab, download and screenshot state. */
export const browserSessionView = (state: BrowserSessionState): BrowserView => ({
  available: !state.closed,
  actionState: state.actionState,
  paused: state.paused,
  busy: state.busy || state.returning,
  reason: state.closed ? 'session_lost' : state.paused ? state.reason : '',
  tabs: [...state.tabs.values()].map((tab) => ({
    page: tab.id,
    observation: tab.version,
    title: state.paused ? '' : tab.title,
    url: state.paused ? '' : tab.url,
    active: tab === state.active,
  })),
  downloads: [...state.downloads],
  screenshots: [...state.screenshots],
})

/** Verify live browser authority at both sides of an asynchronous guard check. */
export const guardBrowser = async (state: BrowserSessionState, execution?: BrowserExecution): Promise<void> => {
  if (state.closed || state.lifetime.signal.aborted || execution?.signal.aborted) throw new BrowserError('Browser cancelled; delivered actions are not replayable', 'unknown')
  await state.options.guard()
  await execution?.guard()
  if (state.closed || state.lifetime.signal.aborted || execution?.signal.aborted) throw new BrowserError('Browser cancelled; delivered actions are not replayable', 'unknown')
}

/** Detect login and challenge pages before collecting any page text or image. */
export const isBrowserTabSensitive = async (tab: Tab): Promise<BrowserHandoff['reason'] | undefined> => {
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
  return states.find((value) => value !== undefined)
}

/** Build an empty observation envelope for the active tab and current view metadata. */
export const buildBrowserEnvelope = (state: BrowserSessionState, status: BrowserObservation['status'], text = ''): BrowserObservation => ({
  protocol: 1,
  status,
  page: state.active?.id ?? '',
  observation: state.active?.version ?? 0,
  untrusted: true,
  text,
  elements: [],
  tabs: browserSessionView(state).tabs,
  downloads: [...state.downloads],
})

/** The mutation counter lives in a Chromium isolated world, outside page-authored JavaScript. */
export const evaluateTabRevision = async (tab: Tab, reset = false): Promise<boolean> => {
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

/** Observe one tab, collecting bounded aria text and stable element refs after authority checks. */
export const observeTab = async (state: BrowserSessionState, tab: Tab, execution?: BrowserExecution): Promise<BrowserObservation> => {
  await guardBrowser(state, execution)
  state.active = tab
  if (state.paused) return buildBrowserEnvelope(state, 'human_required')
  const why = await isBrowserTabSensitive(tab)
  if (why) {
    holdBrowser(state, why)
    await notifyBrowserHandoff(state, 'waiting_human')
    return buildBrowserEnvelope(state, 'human_required')
  }
  invalidateTab(tab)
  const version = tab.version
  await evaluateTabRevision(tab, true)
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
  await guardBrowser(state, execution)
  if (state.paused || version !== tab.version || !(await evaluateTabRevision(tab)) || (await isBrowserTabSensitive(tab))) {
    invalidateTab(tab)
    throw new BrowserError('Browser changed during observation; observe again')
  }
  tab.title = (await tab.page.title()).slice(0, 300)
  tab.url = tab.page.url().slice(0, 4096)
  tab.observed = true
  return { ...buildBrowserEnvelope(state, 'observed', text.slice(0, 16000)), elements: elements.filter((element): element is NonNullable<typeof element> => element !== undefined) }
}
