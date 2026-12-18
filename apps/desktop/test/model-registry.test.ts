import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openModelRegistry } from '../src/execution/models/model-registry.ts'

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
      listing: false,
      models: [{ id: 'model-a', name: 'Model A', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: false }],
    },
    persistence: 'memory',
  })
  try {
    const selection = { provider: 'local', model: 'model-a' }
    const route = { provider: 'local', id: 'model-a', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const }
    assert.deepEqual(models.planSelection(selection), { selection, route })
    assert.throws(() => models.planSelection({ provider: 'local', model: 'missing' }), /不可用/)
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
    await assert.rejects(models.select(selection), /closed|关闭/i)
    await assert.rejects(models.selectPrepared(selection, route), /closed|关闭/i)
    assert.throws(() => models.planSelection(selection), /closed|关闭/i)
  } finally {
    await models.close().catch((): void => {})
  }
})
