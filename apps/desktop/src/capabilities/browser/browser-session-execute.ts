/**
 * Browser action execution, tab dispatch, element interaction, screenshots and handoff resume.
 * Authority and stability are rechecked around every delivered mutation; failures classify recovery semantics.
 */
/// <reference lib="dom" />
import type { BrowserInput, BrowserObservation } from '@workspace/shared/capabilities'
import { BrowserError, browserFailure, type BrowserActionPhase } from './browser-error.ts'
import { browserLimits, browserUrl } from './browser-policy.ts'
import { buildBrowserEnvelope, evaluateTabRevision, guardBrowser, holdBrowser, invalidateTab, isBrowserTabSensitive, notifyBrowserHandoff, observeTab } from './browser-session-observation.ts'
import type { BrowserExecution, BrowserSessionState, ElementRef, Tab } from './browser-session-types.ts'

type BrowserElementInput = Extract<BrowserInput, { action: 'click' | 'fill' | 'select' | 'press' | 'upload' }>
type BrowserNewTabInput = Extract<BrowserInput, { action: 'new_tab' }>
type BrowserNavigateInput = Extract<BrowserInput, { action: 'navigate' }>
type BrowserDispatchedInput = Exclude<BrowserInput, { action: 'takeover' | 'tabs' | 'new_tab' | 'observe' }>

interface ElementTarget {
  ref: ElementRef
  tag: string
  name: string
}

const resolveActiveTab = async (state: BrowserSessionState, input: BrowserInput): Promise<Tab> => {
  const tab = 'page' in input && input.page ? state.tabs.get(input.page) : state.active
  if (!tab || tab.page.isClosed()) throw new BrowserError('Browser page unavailable; observe again')
  return tab
}

const openNewTab = async (state: BrowserSessionState, input: BrowserNewTabInput, execution: BrowserExecution, phase: { value: BrowserActionPhase }): Promise<BrowserObservation> => {
  if (state.tabs.size >= browserLimits.tabs) throw new BrowserError('Browser tab limit reached')
  const destination = input.url ? browserUrl(input.url) : undefined
  const page = await state.browser!.contexts()[0]!.newPage()
  const tab = [...state.tabs.values()].find((candidate) => candidate.page === page)!
  if (destination) {
    phase.value = 'dispatched'
    await page.goto(destination, { waitUntil: 'domcontentloaded' })
    phase.value = 'completed'
  }
  return await observeTab(state, tab, execution)
}

const navigateBrowserTab = async (
  state: BrowserSessionState,
  tab: Tab,
  input: BrowserNavigateInput,
  execution: BrowserExecution,
  phase: { value: BrowserActionPhase },
): Promise<BrowserObservation> => {
  const url = browserUrl(input.url)
  await guardBrowser(state, execution)
  phase.value = 'dispatched'
  invalidateTab(tab)
  await tab.page.goto(url, { waitUntil: 'domcontentloaded' })
  phase.value = 'completed'
  return await observeTab(state, tab, execution)
}

const captureScreenshot = async (state: BrowserSessionState, tab: Tab, execution: BrowserExecution): Promise<BrowserObservation> => {
  if (!execution.saveImages) throw new BrowserError('Browser image storage unavailable')
  const version = tab.version
  const bytes = await tab.page.screenshot({
    type: 'png',
    timeout: 3000,
    animations: 'disabled',
    mask: tab.page.frames().map((frame) => frame.locator('input,textarea,select,[contenteditable],[data-sensitive]')),
  })
  await guardBrowser(state, execution)
  if (state.paused || version !== tab.version || (await isBrowserTabSensitive(tab)) || bytes.length > browserLimits.screenshotBytes)
    throw new BrowserError('Browser screenshot discarded; observe again')
  // Playwright installs temporary DOM masks. Reobserve after those mutations instead of retaining old refs.
  const observed = await observeTab(state, tab, execution)
  const [image] = await execution.saveImages([{ data: bytes, mediaType: 'image/png', name: 'browser.png' }])
  await guardBrowser(state, execution)
  if (state.paused || observed.status !== 'observed' || observed.observation !== tab.version || (await isBrowserTabSensitive(tab))) throw new BrowserError('Browser screenshot discarded')
  if (!image) throw new BrowserError('Browser image storage unavailable')
  state.screenshots.push(image)
  if (state.screenshots.length > 20) state.screenshots.shift()
  return { ...observed, screenshot: image }
}

const resolveElementTarget = async (tab: Tab, input: BrowserElementInput): Promise<ElementTarget> => {
  const ref = tab.refs.get(input.element_ref)
  if (!ref || ref.expires < Date.now() || !(await ref.element.evaluate((node): boolean => node.isConnected))) throw new BrowserError('Browser stale element_ref; observe again')
  const tag = await ref.element.evaluate((node): string => node.tagName.toLowerCase())
  const name = (await ref.element.getAttribute('aria-label')) ?? (await ref.element.textContent()) ?? ''
  return { ref, tag, name }
}

const resolveUpload = async (execution: BrowserExecution, input: BrowserElementInput, tag: string, ref: ElementRef): Promise<{ name: string; bytes: Buffer } | undefined> => {
  const upload = input.action === 'upload' ? execution.upload?.(input.fileId) : undefined
  if (input.action === 'upload' && (!upload || tag !== 'input' || (await ref.element.getAttribute('type')) !== 'file'))
    throw new BrowserError('Browser upload requires an authorized file reference and file input')
  return upload
}

const dispatchElementInput = async (tab: Tab, element: ElementRef['element'], input: BrowserElementInput, upload: { name: string; bytes: Buffer } | undefined): Promise<void> => {
  if (input.action === 'click') {
    if (input.download) await Promise.all([tab.page.waitForEvent('download', { timeout: 10000 }), element.click()])
    else await element.click()
  } else if (input.action === 'fill') await element.fill(input.value)
  else if (input.action === 'select') await element.selectOption(input.values)
  else if (input.action === 'press') await element.press(input.key)
  else await element.setInputFiles({ name: upload!.name, mimeType: 'application/octet-stream', buffer: upload!.bytes })
}

const withDownloadFailure = (observed: BrowserObservation): BrowserObservation => ({
  ...observed,
  text: 'Download failed or was cancelled; no file delivered.\n' + observed.text.slice(0, 15930),
})

const performElementAction = async (
  state: BrowserSessionState,
  tab: Tab,
  input: BrowserElementInput,
  execution: BrowserExecution,
  phase: { value: BrowserActionPhase },
): Promise<BrowserObservation> => {
  const { ref, tag, name } = await resolveElementTarget(tab, input)
  if (input.action === 'click' && !name.trim() && tag !== 'input') {
    holdBrowser(state, 'unknown_action')
    return buildBrowserEnvelope(state, 'human_required')
  }
  const upload = await resolveUpload(execution, input, tag, ref)
  await guardBrowser(state, execution)
  if (state.paused || tab.version !== input.observation || !(await evaluateTabRevision(tab))) throw new BrowserError('Browser stale page/ref; observe again')
  state.downloadError = false
  phase.value = 'dispatched'
  await dispatchElementInput(tab, ref.element, input, upload)
  phase.value = 'completed'
  invalidateTab(tab)
  await Promise.all([...state.collections])
  await guardBrowser(state, execution)
  const observed = await observeTab(state, state.active ?? tab, execution)
  return state.downloadError ? withDownloadFailure(observed) : observed
}

const dispatchTabAction = async (
  state: BrowserSessionState,
  tab: Tab,
  input: BrowserDispatchedInput,
  execution: BrowserExecution,
  phase: { value: BrowserActionPhase },
): Promise<BrowserObservation> => {
  if (input.action === 'select_tab') {
    await tab.page.bringToFront()
    return await observeTab(state, tab, execution)
  }
  if (input.action === 'close_tab') {
    await tab.page.close()
    return state.active ? await observeTab(state, state.active, execution) : buildBrowserEnvelope(state, 'observed')
  }
  if (input.action === 'wait') {
    await tab.page.waitForTimeout(input.milliseconds)
    return await observeTab(state, tab, execution)
  }
  if (input.action === 'screenshot') return await captureScreenshot(state, tab, execution)
  if (input.action === 'navigate') return await navigateBrowserTab(state, tab, input, execution, phase)
  return await performElementAction(state, tab, input, execution, phase)
}

const runBrowserAction = async (state: BrowserSessionState, input: BrowserInput, execution: BrowserExecution, phase: { value: BrowserActionPhase }): Promise<BrowserObservation> => {
  await guardBrowser(state, execution)
  if (input.action === 'takeover') {
    holdBrowser(state, 'user_takeover')
    return buildBrowserEnvelope(state, 'human_required')
  }
  if (state.paused) return buildBrowserEnvelope(state, 'human_required')
  if (input.action === 'tabs') return buildBrowserEnvelope(state, 'observed')
  if (input.action === 'new_tab') return await openNewTab(state, input, execution, phase)
  const tab = await resolveActiveTab(state, input)
  if (input.action === 'observe') return await observeTab(state, tab, execution)
  if (!tab.observed || tab.version !== input.observation || !(await evaluateTabRevision(tab))) {
    invalidateTab(tab)
    throw new BrowserError('Browser stale page/ref; observe again')
  }
  state.active = tab
  const why = await isBrowserTabSensitive(tab)
  if (why) {
    holdBrowser(state, why)
    return buildBrowserEnvelope(state, 'human_required')
  }
  return await dispatchTabAction(state, tab, input, execution, phase)
}

/** Execute one browser action with busy/actionDone serialization and failure recovery classification. */
export const executeBrowserAction = async (state: BrowserSessionState, input: BrowserInput, execution: BrowserExecution): Promise<BrowserObservation> => {
  if (state.busy || state.returning) throw new BrowserError('Browser operation busy')
  state.busy = true
  const { promise, resolve: finish } = Promise.withResolvers<void>()
  state.actionDone = promise
  state.currentExecution = execution
  const phase: { value: BrowserActionPhase } = { value: 'not_dispatched' }
  const cancel = (): void => {
    state.abortListener()
  }
  execution.signal.addEventListener('abort', cancel, { once: true })
  try {
    return await runBrowserAction(state, input, execution, phase)
  } catch (error: unknown) {
    const failure = browserFailure(error, phase.value)
    if (failure.recovery !== 'observe') {
      holdBrowser(state, 'unknown_action')
      if (failure.recovery === 'unknown') state.actionState = 'unknown'
    }
    throw failure
  } finally {
    execution.signal.removeEventListener('abort', cancel)
    state.currentExecution = undefined
    state.busy = false
    finish()
    if (state.paused && !state.closed) await notifyBrowserHandoff(state, state.actionState === 'unknown' ? 'requires_review' : 'waiting_human')
  }
}

/** Resume from human takeover after verifying settled handoff and absence of sensitive challenges. */
export const resumeBrowserSession = async (state: BrowserSessionState): Promise<BrowserObservation> => {
  if (!state.paused || state.busy || state.returning || state.closed || state.actionState !== 'settled' || !state.active)
    throw new BrowserError('Browser handoff is not settled; verify the external effect locally', 'human')
  state.returning = true
  try {
    await guardBrowser(state)
    if ([...state.tabs.values()].some((tab) => tab.dialogOpen)) throw new BrowserError('请先在浏览器中处理对话框，再交还控制。', 'human')
    const why = await isBrowserTabSensitive(state.active!)
    if (why) {
      state.reason = why
      await notifyBrowserHandoff(state, 'waiting_human')
      throw new BrowserError('Login or captcha still requires local human handling', 'human')
    }
    browserUrl(state.active!.page.url())
    state.paused = false
    const observed = await observeTab(state, state.active!)
    if (observed.status !== 'observed') throw new BrowserError('Browser still requires human handling', 'human')
    await notifyBrowserHandoff(state, 'active')
    return observed
  } catch (error: unknown) {
    state.paused = true
    throw error
  } finally {
    state.returning = false
  }
}
