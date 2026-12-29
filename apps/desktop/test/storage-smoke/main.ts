import { app, safeStorage } from 'electron'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createCredentials } from '../../src/storage/credential-storage.ts'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { piStorageSmoke } from './pi-storage-smoke.ts'

const profile = process.argv.find((arg): boolean => arg.startsWith('--profile='))?.slice(10)
if (!profile || !realpathSync.native(profile).startsWith(realpathSync.native(tmpdir()) + sep) || !profile.split(sep).at(-1)?.startsWith('TwilightHarness-'))
  throw new Error('Isolated storage test profile required')
app.setPath('userData', profile)
app.setPath('sessionData', join(profile, 'session'))
app.setPath('crashDumps', join(profile, 'crashes'))
const restart = process.argv.includes('--restart')
const stage = (phase: string): void => console.log(`TWILIGHT_PI_STORAGE_STAGE restart=${restart} phase=${phase}`)
stage('starting')

void app
  .whenReady()
  .then(async (): Promise<void> => {
    stage('app-ready')
    const credentials = await createCredentials(safeStorage, process.platform)
    if (credentials.protectedStorage) {
      const path = join(profile, 'persistent-credential.bin')
      // Async encrypted bytes persist in the profile; the second process must decrypt them.
      if (!restart) await writeFile(path, await safeStorage.encryptStringAsync('persistent-credential-fixture'), { mode: 0o600 })
      assert.equal(await credentials.read('persistence', (await readFile(path)).toString('base64')), 'persistent-credential-fixture')
      assert.equal(await credentials.read('roundtrip', await credentials.encode('async-roundtrip-fixture', 'protected')), 'async-roundtrip-fixture')
    }
    credentials.close()
    stage('credentials-verified')
    await piStorageSmoke(profile, restart, stage)
    app.exit(0)
  })
  .catch((error: unknown): void => {
    console.error(error)
    app.exit(1)
  })
