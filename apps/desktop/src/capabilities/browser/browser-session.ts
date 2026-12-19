/// <reference lib="dom" />
/**
 * Browser session facade preserving public contracts and creation entry point.
 */
import type { BrowserSession, BrowserSessionOptions } from './browser-session-types.ts'
import { createBrowserSessionApi } from './browser-session-api.ts'
import { initializeBrowserSession } from './browser-session-lifecycle.ts'

export type { BrowserImport, BrowserExecution, BrowserSession } from './browser-session-types.ts'

/** Create one live Session owning an isolated Chromium context. No personal profile or cold replay is used. */
export const createBrowserSession = async (options: BrowserSessionOptions): Promise<BrowserSession> => {
  const state = await initializeBrowserSession(options)
  return createBrowserSessionApi(state)
}
