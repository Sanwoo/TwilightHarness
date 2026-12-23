import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadMainIpcBundle } from './fixtures/authorization.ts'

test('test user data isolation configures canonical temporary paths', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-test-user-data-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const paths = new Map<string, string>()
  const module = await loadMainIpcBundle('app/test-user-data.ts', {
    app: {
      setPath: (name: string, value: string): void => {
        paths.set(name, value)
      },
    },
  })
  const configure = module.configureTestUserData as (testPath: string | undefined, desktopSmoke: boolean) => void
  const candidate = join(directory, 'TwilightHarness-profile')
  configure(candidate, false)
  const canonical = realpathSync.native(candidate)
  assert.equal(paths.get('userData'), canonical)
  assert.equal(paths.get('sessionData'), join(canonical, 'session'))
  assert.equal(paths.get('crashDumps'), join(canonical, 'crashes'))
  assert.throws(() => configure(join(directory, 'invalid'), false), /TwilightHarness-\*/)
  assert.throws(() => configure(undefined, true), /Smoke tests require isolated userData/)
})
