/// <reference lib="dom" />

import { contextBridge } from 'electron'
import { createDesktopBridge, seedPreloadTheme } from './app/ipc/desktop-preload.ts'

// Preload may run in child frames; only the trusted main frame receives the bridge.
if (process.isMainFrame) {
  if (!process.sandboxed || !process.contextIsolated) throw new Error('Preload requires sandbox and context isolation')
  const bridge = createDesktopBridge()
  seedPreloadTheme(bridge.initialTheme)
  contextBridge.exposeInMainWorld('harness', Object.freeze(bridge))
}
