import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mainWindowWebPreferences, previewWindowWebPreferences } from '../src/platform/electron/window-preferences.ts'

test('main window webPreferences keep the renderer sandboxed and context-isolated with the fixed preload', () => {
  const prefs = mainWindowWebPreferences('/app/preload.cjs', 'dark')
  assert.deepEqual(prefs, {
    preload: '/app/preload.cjs',
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    webviewTag: false,
    plugins: true,
    additionalArguments: ['--twilight-theme=dark'],
  })
  assert.notEqual(mainWindowWebPreferences('/app/preload.cjs', 'dark'), prefs)
})

test('untrusted preview webPreferences stay sandboxed with no preload or Node integration', () => {
  const prefs = previewWindowWebPreferences()
  assert.deepEqual(prefs, {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    plugins: true,
  })
  assert.equal('preload' in prefs, false)
})
