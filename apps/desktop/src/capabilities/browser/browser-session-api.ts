/**
 * Public browser session API surface bound to one initialized session state.
 */
import { browserSessionView } from './browser-session-observation.ts'
import { executeBrowserAction, resumeBrowserSession } from './browser-session-execute.ts'
import { closeBrowserSession, takeoverBrowser } from './browser-session-lifecycle.ts'
import type { BrowserSession, BrowserSessionState } from './browser-session-types.ts'

/** Build the live browser session methods over one initialized state. */
export const createBrowserSessionApi = (state: BrowserSessionState): BrowserSession => {
  const activeBrowser = state.browser!
  return {
    close: () => closeBrowserSession(state),
    takeover: () => takeoverBrowser(state),
    view: () => browserSessionView(state),
    diagnostics: () => ({ version: activeBrowser.version(), sandbox: true, paused: state.paused, closed: state.closed }),
    resume: () => resumeBrowserSession(state),
    execute: (input, execution) => executeBrowserAction(state, input, execution),
  }
}
