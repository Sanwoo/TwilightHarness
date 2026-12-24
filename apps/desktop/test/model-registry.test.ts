import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openModelRegistry } from '../src/execution/models/model-registry.ts'
import { snapshotEnvelope } from '../src/storage/envelope.ts'
import { DURABLE_STORE_VERSION } from '../src/storage/storage-format.ts'

const crypto = {
  isAsyncEncryptionAvailable: async (): Promise<boolean> => false,
  getSelectedStorageBackend: (): string => 'basic_text',
  encryptStringAsync: async (): Promise<never> => {
    throw new Error('Not used')
  },
  decryptStringAsync: async (): Promise<never> => {
    throw new Error('Not used')
  },
}

test('model selection runs the commit guard and rejects writes after close', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-registry-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const models = await openModelRegistry(directory, crypto, 'linux', () => {})
  const scope = { scopeId: 'scope', generation: 'generation' }
  await models.save({
    ...scope,
    provider: {
      id: 'local',
      name: 'Local',
      baseURL: 'https://example.invalid/v1',
      api: 'openai-completions',
      models: [{ id: 'model-a', name: 'Model A', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: false }],
    },
    persistence: 'memory',
  })
  try {
    const selection = { provider: 'local', model: 'model-a' }
    const route = { provider: 'local', id: 'model-a', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const }
    assert.deepEqual(models.planSelection(selection), { selection, route })
    assert.throws(() => models.planSelection(), /请选择可用/)
    await assert.rejects(
      models.select(selection, () => {
        throw new Error('Stale profile scope')
      }),
      /Stale profile scope/,
    )
    assert.equal(models.view().selection, null, 'a guard failure must not commit the selection')
    await assert.rejects(models.selectPrepared(selection, { ...route, baseURL: 'https://attacker.invalid/v1' }), /changed during confirmation/)
    assert.equal(models.view().selection, null, 'a prepared route mismatch must not commit the selection')
    await assert.rejects(
      models.selectPrepared(selection, route, () => {
        throw new Error('Stale prepared scope')
      }),
      /Stale prepared scope/,
    )
    assert.equal(models.view().selection, null, 'a prepared guard failure must not commit the selection')
    const selected = await models.select(selection)
    assert.deepEqual(selected.selection, selection)
    const selectedPrepared = await models.selectPrepared(selection, route)
    assert.deepEqual(selectedPrepared.selection, selection)
    assert.deepEqual(models.planSelection(), models.planSelection(selection))
    await models.close()
    await assert.rejects(
      models.discover({ scopeId: 'scope', generation: 'generation', provider: { id: 'local', name: 'Local', baseURL: 'https://example.invalid/v1', api: 'openai-completions' } }),
      /closed|关闭/i,
    )
    await assert.rejects(models.select(selection), /closed|关闭/i)
    await assert.rejects(models.selectPrepared(selection, route), /closed|关闭/i)
    assert.throws(() => models.planSelection(selection), /closed|关闭/i)
  } finally {
    await models.close().catch((): void => {})
  }
})

test('legacy model providers normalize before exact state validation and first confirmed write', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-registry-legacy-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const provider = {
    id: 'local',
    name: 'Local',
    baseURL: 'https://example.invalid/v1',
    api: 'openai-completions',
    listing: false,
    retryPolicy: { mode: 'always' },
    modelsMaxAgeMs: 1500,
    encrypted: null,
    models: [{ id: 'model-a', name: 'Model A', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
  }
  await writeFile(join(directory, 'models.json'), JSON.stringify(snapshotEnvelope(DURABLE_STORE_VERSION, { revision: 1, selection: null, providers: [provider] })))
  const models = await openModelRegistry(directory, crypto, 'linux', () => {})
  try {
    const saved = models.view().providers[0]!
    assert.equal('listing' in saved, false)
    assert.equal('retryPolicy' in saved, false)
    assert.equal('modelsMaxAgeMs' in saved, false)
    assert.equal(saved.catalog.status, 'idle')
    await models.save({
      scopeId: 'scope',
      generation: 'generation',
      provider: { id: 'local', name: 'Local', baseURL: 'https://example.invalid/v1', api: 'openai-completions', models: provider.models },
      persistence: 'memory',
    })
    const raw = JSON.parse(await readFile(join(directory, 'models.json'), 'utf8')) as { snapshot: { state: { revision: number; providers: Record<string, unknown>[] } } }
    assert.equal(raw.snapshot.state.revision, 2)
    assert.equal('listing' in raw.snapshot.state.providers[0]!, false)
    assert.equal('retryPolicy' in raw.snapshot.state.providers[0]!, false)
    assert.equal('modelsMaxAgeMs' in raw.snapshot.state.providers[0]!, false)
  } finally {
    await models.close()
  }
})
