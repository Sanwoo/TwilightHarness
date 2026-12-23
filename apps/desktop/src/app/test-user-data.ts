import { app } from 'electron'
import { mkdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

/** Apply test isolation before ready and before acquiring the single-instance lock. */
export const configureTestUserData = (testPath: string | undefined, desktopSmoke: boolean): void => {
  if (testPath) {
    const candidate = resolve(testPath)
    mkdirSync(candidate, { recursive: true })
    const canonical = realpathSync.native(candidate)
    if (!canonical.startsWith(realpathSync.native(tmpdir()) + sep) || !canonical.split(sep).at(-1)?.startsWith('TwilightHarness-'))
      throw new Error('Test userData must be a TwilightHarness-* temporary directory')
    app.setPath('userData', canonical)
    app.setPath('sessionData', join(canonical, 'session'))
    app.setPath('crashDumps', join(canonical, 'crashes'))
  } else if (desktopSmoke) throw new Error('Smoke tests require isolated userData')
}
