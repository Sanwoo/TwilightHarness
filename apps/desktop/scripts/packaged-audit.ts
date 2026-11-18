import assert from 'node:assert/strict'
import { join } from 'node:path'
import { execa } from 'execa'

/** Run an audit in the shipped Electron with only the caller's declared environment. */
export const runPackagedAudit = async (resources: string, script: string, marker: RegExp, env: NodeJS.ProcessEnv): Promise<void> => {
  const executable = process.platform === 'darwin' ? join(resources, '../MacOS/Twilight Harness') : join(resources, '..', process.platform === 'win32' ? 'Twilight Harness.exe' : 'twilight-harness')
  const { stdout, stderr } = await execa(executable, ['-e', script], {
    extendEnv: false,
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 60000,
  })
  assert.match(stdout, marker)
  if (stderr.trim()) console.error(stderr.trim())
  console.log(stdout.trim())
}
