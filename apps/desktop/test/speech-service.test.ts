import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ProcessHost } from '../src/platform/process/process-host.ts'
import { speechAssets } from '../src/capabilities/speech/speech-assets.ts'
import { speechNativeSupport } from '../src/capabilities/speech/speech-runtime.ts'
import { openSpeechService } from '../src/capabilities/speech/speech-service.ts'
import { speechCacheDirectory } from '../src/capabilities/speech/speech-service-operations.ts'

const unusedProcessHost = (): ProcessHost => ({
  start: async () => {
    throw new Error('unused process host start')
  },
  startNode: async () => {
    throw new Error('unused process host startNode')
  },
  support: async () => ({
    platform: process.platform,
    arch: process.arch,
    runner: 'unrestricted',
    enforcement: 'none',
    available: true,
    missing: [],
    shells: { bash: true, pwsh: true, pty: false },
    boundary: '',
  }),
  close: async () => {},
})

test('speech model cache is shared across profiles while settings stay profile-local', async (context): Promise<void> => {
  const userData = await mkdtemp(join(tmpdir(), 'TwilightHarness-speech-cache-'))
  const profileA = join(userData, 'profiles', 'profile-a')
  const profileB = join(userData, 'profiles', 'profile-b')
  const serviceA = await openSpeechService({ directory: profileA, userData, processes: unusedProcessHost(), publish: (): void => {} })
  const serviceB = await openSpeechService({ directory: profileB, userData, processes: unusedProcessHost(), publish: (): void => {} })
  context.after(async () => {
    await serviceA.close()
    await serviceB.close()
    await rm(userData, { recursive: true, force: true })
  })
  const cache = speechCacheDirectory(userData)
  assert.equal(cache, join(userData, 'speech-models', 'sensevoice-int8'))
  const statusA = await serviceA.status()
  const statusB = await serviceB.status()
  assert.equal(statusA.cacheDirectory, cache)
  assert.equal(statusB.cacheDirectory, cache)
  await serviceA.configure({ expectedRevision: 0, config: { source: 'huggingface', offlineDirectory: '', language: 'en' } })
  assert.equal((await serviceA.status()).config.language, 'en')
  assert.equal((await serviceB.status()).config.language, 'auto')
  assert.equal(existsSync(join(profileA, 'speech.json')), true)
  assert.equal(existsSync(join(profileB, 'speech.json')), false)
})

test('speech model cache prepared for one profile is reused by another service sharing userData', async (context): Promise<void> => {
  const unsupported = speechNativeSupport()
  if (unsupported) {
    context.skip(unsupported)
    return
  }
  const userData = await mkdtemp(join(tmpdir(), 'TwilightHarness-speech-reuse-'))
  const profileA = join(userData, 'profiles', 'profile-a')
  const profileB = join(userData, 'profiles', 'profile-b')
  const cache = speechCacheDirectory(userData)
  const mutableAssets = speechAssets as unknown as { name: string; bytes: number; sha256: string }[]
  const originalAssets = mutableAssets.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }))
  const originalFetch = globalThis.fetch
  const serviceA = await openSpeechService({ directory: profileA, userData, processes: unusedProcessHost(), publish: (): void => {} })
  const serviceB = await openSpeechService({ directory: profileB, userData, processes: unusedProcessHost(), publish: (): void => {} })
  context.after(async () => {
    await serviceA.close()
    await serviceB.close()
    globalThis.fetch = originalFetch
    for (const [index, asset] of originalAssets.entries()) {
      mutableAssets[index]!.bytes = asset.bytes
      mutableAssets[index]!.sha256 = asset.sha256
    }
    await rm(userData, { recursive: true, force: true })
  })
  await mkdir(cache, { recursive: true })
  for (const [index, asset] of originalAssets.entries()) {
    const content = Buffer.from(`shared-cache-fixture-${asset.name}`)
    await writeFile(join(cache, asset.name), content)
    mutableAssets[index]!.bytes = content.byteLength
    mutableAssets[index]!.sha256 = createHash('sha256').update(content).digest('hex')
  }
  globalThis.fetch = async () => {
    throw new Error('shared cache must be reused without downloading')
  }
  const prepared = await serviceA.prepare()
  assert.equal(prepared.phase, 'standby')
  assert.equal(prepared.directory, cache)
  const reused = await serviceB.inspect()
  assert.equal(reused.phase, 'standby')
  assert.equal(reused.directory, cache)
  assert.equal(existsSync(join(profileA, 'speech-models')), false)
  assert.equal(existsSync(join(profileB, 'speech-models')), false)
})
