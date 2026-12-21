/// <reference lib="dom" />

import { testHarnessChannels, testHarnessMarker, type DesktopTestHarnessBridge } from '@workspace/shared/shell'
import { taskMethods } from '@workspace/shared/tasks'
import { contextBridge } from 'electron'
import { createDesktopBridge, seedPreloadTheme } from '../../src/app/ipc/desktop-preload.ts'
import { validatedInvoke } from '../../src/platform/ipc/preload-invoke.ts'

if (process.isMainFrame) {
  if (!process.sandboxed || !process.contextIsolated) throw new Error('Preload requires sandbox and context isolation')
  const testHarness: DesktopTestHarnessBridge = {
    marker: testHarnessMarker,
    createFakeTask: validatedInvoke(testHarnessChannels.createFakeTask, taskMethods.createLocalTask.input, taskMethods.createLocalTask.output),
  }
  const bridge = createDesktopBridge({ testHarness })
  seedPreloadTheme(bridge.initialTheme)
  contextBridge.exposeInMainWorld('harness', Object.freeze(bridge))
}
