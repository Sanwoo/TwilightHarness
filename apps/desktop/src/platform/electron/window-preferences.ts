/**
 * Module: platform/electron/window-preferences
 * Responsibility: explicit security webPreferences builders for the trusted main window and untrusted previews.
 * Boundary: pure Electron option builders; no runtime Electron imports and no policy decisions.
 */
import type { WebPreferences } from 'electron'

/** Trusted main window preferences: sandboxed, context-isolated renderer with the fixed preload bridge. */
export const mainWindowWebPreferences = (preloadPath: string, theme: string): WebPreferences => ({
  preload: preloadPath,
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  webviewTag: false,
  plugins: true,
  additionalArguments: [`--twilight-theme=${theme}`],
})

/** Untrusted preview preferences: sandboxed window with no preload, Node integration or bridge. */
export const previewWindowWebPreferences = (): WebPreferences => ({
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webviewTag: false,
  plugins: true,
})
