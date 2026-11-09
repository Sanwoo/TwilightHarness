import { app } from 'electron'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { piStorageSmoke } from './pi-storage-smoke.ts'
import { localLifecycleSmoke } from './local-lifecycle-smoke.ts'

const profile = process.argv.find((arg): boolean => arg.startsWith('--profile='))?.slice(10)
if (!profile || !realpathSync(profile).startsWith(realpathSync(tmpdir()) + sep) || !profile.split(sep).at(-1)?.startsWith('TwilightHarness-')) throw new Error('Isolated storage test profile required')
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
    if (!restart) {
      stage('local-lifecycle')
      await localLifecycleSmoke(profile)
      stage('local-lifecycle-verified')
    }
    await piStorageSmoke(profile, restart, stage)
    app.exit(0)
  })
  .catch((error: unknown): void => {
    console.error(error)
    app.exit(1)
  })
