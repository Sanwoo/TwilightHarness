import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openModelRegistry } from '../src/execution/models/model-registry.ts'
import { collectBackup } from '../src/storage/local-backup-collect.ts'
import { snapshotEnvelope } from '../src/storage/envelope.ts'
import { DURABLE_STORE_VERSION } from '../src/storage/storage-format.ts'

test('model selection runs the commit guard and rejects writes after close', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-registry-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const models = await openModelRegistry(directory, () => {})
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

test('model provider keys persist as plaintext JSON, survive reopen, retain on blank update and clear on remove', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-registry-plaintext-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const scope = { scopeId: 'scope', generation: 'generation' }
  const provider = {
    id: 'local',
    name: 'Local',
    baseURL: 'https://example.invalid/v1',
    api: 'openai-completions' as const,
    models: [{ id: 'model-a', name: 'Model A', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
  }
  const models = await openModelRegistry(directory, () => {})
  try {
    const saved = await models.save({ ...scope, provider, key: 'sk-plaintext-model-key' })
    const view = saved.providers[0]!
    assert.equal(view.hasKey, true)
    assert.equal('persistence' in view, false)
    assert.equal('key' in view, false)
    const raw = JSON.parse(await readFile(join(directory, 'models.json'), 'utf8')) as { snapshot: { state: { providers: Record<string, unknown>[] } } }
    assert.equal(raw.snapshot.state.providers[0]?.key, 'sk-plaintext-model-key')
    assert.equal('encrypted' in raw.snapshot.state.providers[0]!, false)
    if (process.platform !== 'win32') assert.equal((await stat(join(directory, 'models.json'))).mode & 0o777, 0o600)
    assert.equal(collectBackup(realpathSync.native(directory)).has('models.json'), false, 'plaintext model keys must never enter local backups')
    assert.equal(await models.readKey({ provider: 'local', model: 'model-a' }), 'sk-plaintext-model-key')
  } finally {
    await models.close()
  }

  const reopened = await openModelRegistry(directory, () => {})
  try {
    assert.equal(reopened.view().providers[0]?.hasKey, true)
    assert.equal(await reopened.readKey({ provider: 'local', model: 'model-a' }), 'sk-plaintext-model-key')
    const retained = await reopened.save({ ...scope, provider: { ...provider, name: 'Renamed' } })
    assert.equal(retained.providers[0]?.hasKey, true)
    assert.equal(await reopened.readKey({ provider: 'local', model: 'model-a' }), 'sk-plaintext-model-key')
    await reopened.remove('local')
    const raw = JSON.parse(await readFile(join(directory, 'models.json'), 'utf8')) as { snapshot: { state: { providers: Record<string, unknown>[] } } }
    assert.deepEqual(raw.snapshot.state.providers, [])
    assert.equal(JSON.stringify(raw).includes('sk-plaintext-model-key'), false)
  } finally {
    await reopened.close()
  }
})

test('model registry trims provider keys and treats blank keys as absent for save and discovery', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-registry-trim-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const requests: { url: string; authorization: string | null }[] = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    requests.push({ url: String(input), authorization: new Headers(init?.headers).get('authorization') })
    return new Response(JSON.stringify({ data: [{ id: 'model-a' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  context.after(() => {
    globalThis.fetch = originalFetch
  })
  const scope = { scopeId: 'scope', generation: 'generation' }
  const provider = {
    id: 'local',
    name: 'Local',
    baseURL: 'https://local.invalid/v1',
    api: 'openai-completions' as const,
    models: [{ id: 'model-a', name: 'Model A', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
  }
  const readStoredKey = async (): Promise<unknown> => {
    const raw = JSON.parse(await readFile(join(directory, 'models.json'), 'utf8')) as { snapshot: { state: { providers: Record<string, unknown>[] } } }
    return raw.snapshot.state.providers[0]?.key
  }
  const models = await openModelRegistry(directory, () => {})
  try {
    const savedBlank = await models.save({ ...scope, provider, key: '   ' })
    assert.equal(savedBlank.providers[0]?.hasKey, false)
    assert.equal(await readStoredKey(), null)

    const savedTrimmed = await models.save({ ...scope, provider, key: '  sk-trimmed  ' })
    assert.equal(savedTrimmed.providers[0]?.hasKey, true)
    assert.equal(await readStoredKey(), 'sk-trimmed')
    assert.equal(await models.readKey({ provider: 'local', model: 'model-a' }), 'sk-trimmed')

    await models.save({ ...scope, provider, key: '   ' })
    assert.equal(await models.readKey({ provider: 'local', model: 'model-a' }), 'sk-trimmed')

    await models.discover({ ...scope, provider: { id: 'probe', name: 'Probe', baseURL: 'https://probe.invalid/v1', api: 'openai-completions' }, key: '   ' })
    assert.deepEqual(requests.at(-1), { url: 'https://probe.invalid/v1/models', authorization: null })

    await models.discover({ ...scope, provider: { id: 'local', name: 'Local', baseURL: provider.baseURL, api: provider.api }, key: '   ' })
    assert.deepEqual(requests.at(-1), { url: 'https://local.invalid/v1/models', authorization: 'Bearer sk-trimmed' })

    await models.discover({ ...scope, provider: { id: 'probe', name: 'Probe', baseURL: 'https://probe.invalid/v1', api: 'openai-completions' }, key: '  probe-key  ' })
    assert.equal(requests.at(-1)?.authorization, 'Bearer probe-key')
  } finally {
    globalThis.fetch = originalFetch
    await models.close()
  }
})

test('legacy model providers normalize before exact state validation and discard undecryptable encrypted keys on first write', async (context): Promise<void> => {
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
    encrypted: 'legacy-os-encrypted-key',
    models: [{ id: 'model-a', name: 'Model A', contextWindow: 4096, maxTokens: 256, input: ['text' as const], reasoning: false }],
  }
  await writeFile(join(directory, 'models.json'), JSON.stringify(snapshotEnvelope(DURABLE_STORE_VERSION, { revision: 1, selection: null, providers: [provider] })))
  const models = await openModelRegistry(directory, () => {})
  try {
    const saved = models.view().providers[0]!
    assert.equal('listing' in saved, false)
    assert.equal('retryPolicy' in saved, false)
    assert.equal('modelsMaxAgeMs' in saved, false)
    assert.equal('encrypted' in saved, false)
    assert.equal(saved.hasKey, false)
    assert.equal(saved.catalog.status, 'idle')
    await models.save({
      scopeId: 'scope',
      generation: 'generation',
      provider: { id: 'local', name: 'Local', baseURL: 'https://example.invalid/v1', api: 'openai-completions', models: provider.models },
    })
    const raw = JSON.parse(await readFile(join(directory, 'models.json'), 'utf8')) as { snapshot: { state: { revision: number; providers: Record<string, unknown>[] } } }
    assert.equal(raw.snapshot.state.revision, 2)
    assert.equal(raw.snapshot.state.providers[0]?.key, null)
    assert.equal('encrypted' in raw.snapshot.state.providers[0]!, false)
    assert.equal('listing' in raw.snapshot.state.providers[0]!, false)
    assert.equal('retryPolicy' in raw.snapshot.state.providers[0]!, false)
    assert.equal('modelsMaxAgeMs' in raw.snapshot.state.providers[0]!, false)
  } finally {
    await models.close()
  }
})
