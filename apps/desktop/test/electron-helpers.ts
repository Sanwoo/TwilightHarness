import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import type { ElectronApplication } from '@playwright/test'

/** Launch production Electron without inheriting Node mode or a development renderer URL. */
export const desktopEnvironment = (): Record<string, string> =>
  Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !['ELECTRON_RUN_AS_NODE', 'TWILIGHT_RENDERER_URL'].includes(entry[0])))

/** Bound cleanup so an application waiting on a dialog cannot strand the test runner. */
export const closeDesktop = async (running: ElectronApplication): Promise<void> => {
  const process = running.process()
  const timer = setTimeout((): void => {
    process.kill('SIGKILL')
  }, 10000)
  try {
    await running.close()
    assert.equal(process.exitCode, 0, 'Electron must drain and exit without forced termination')
  } finally {
    clearTimeout(timer)
  }
}

/** Resolve the workspace's development Electron executable. */
export const desktopExecutable = (): string => createRequire(fileURLToPath(new URL('../package.json', import.meta.url)))('electron') as string
