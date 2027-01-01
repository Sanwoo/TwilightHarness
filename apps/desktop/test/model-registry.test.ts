import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ModelCatalogSchema, ModelProviderViewSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { ModelPublicError, loadModelListing } from '../src/execution/models/model-listing.ts'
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

test('model listing distinguishes timeouts from caller aborts and wraps response body failures', async (context): Promise<void> => {
  const originalFetch = globalThis.fetch
  context.after(() => {
    globalThis.fetch = originalFetch
  })
  const settings = { api: 'openai-completions' as const, baseURL: 'https://listing.invalid/v1', key: '', maxAgeMs: 0 }
  const pendingFetch = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    await new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (!signal) {
        reject(new Error('missing abort signal'))
        return
      }
      if (signal.aborted) {
        reject(signal.reason)
        return
      }
      signal.addEventListener('abort', (): void => reject(signal.reason), { once: true })
    })

  globalThis.fetch = pendingFetch
  await assert.rejects(loadModelListing(settings, AbortSignal.timeout(10)), (error: unknown) => {
    assert.ok(error instanceof ModelPublicError)
    assert.equal(error.message, '获取模型列表超时，请重试。')
    return true
  })

  const controller = new AbortController()
  const aborted = loadModelListing(settings, controller.signal)
  controller.abort()
  await assert.rejects(aborted, (error: unknown) => {
    assert.ok(error instanceof ModelPublicError)
    assert.equal(error.message, '获取模型列表已取消。')
    return true
  })

  globalThis.fetch = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(stream): void {
          stream.enqueue(new TextEncoder().encode('{"data": ['))
          stream.error(new Error('socket reset mid-body'))
        },
      }),
      { status: 200 },
    )
  await assert.rejects(loadModelListing(settings, new AbortController().signal), (error: unknown) => {
    assert.ok(error instanceof ModelPublicError)
    assert.equal(error.message, '读取模型列表响应失败，请检查网络后重试。')
    assert.match(String((error as Error & { cause?: unknown }).cause), /socket reset mid-body/)
    return true
  })
})

test('model listing fills missing reasoning capability from provider metadata and built-in catalogs', async (context): Promise<void> => {
  const originalFetch = globalThis.fetch
  context.after(() => {
    globalThis.fetch = originalFetch
  })
  const response = (data: object[]): Response => new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } })
  globalThis.fetch = async () => response([{ id: 'gpt-5' }, { id: 'gpt-4o' }, { id: 'gpt-4o-mini', reasoning: false }, { id: 'unknown-model' }])
  const openai = await loadModelListing({ id: 'openai', api: 'openai-responses', baseURL: 'https://api.openai.com/v1', key: '', maxAgeMs: 0 }, new AbortController().signal)
  assert.deepEqual(
    openai.map((model) => [model.id, model.reasoning]),
    [
      ['gpt-5', true],
      ['gpt-4o', false],
      ['gpt-4o-mini', false],
      ['unknown-model', false],
    ],
  )
  globalThis.fetch = async () => response([{ id: 'anthropic/claude-fable-5' }, { id: 'unknown-reasoner', supported_parameters: ['tools', 'reasoning'] }, { id: 'unknown-plain' }])
  const custom = await loadModelListing({ id: 'custom', api: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1', key: '', maxAgeMs: 0 }, new AbortController().signal)
  assert.deepEqual(
    custom.map((model) => [model.id, model.reasoning]),
    [
      ['anthropic/claude-fable-5', true],
      ['unknown-reasoner', true],
      ['unknown-plain', false],
    ],
  )
})

test('removing a provider cancels its pending model discovery as a caller abort', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-registry-abort-'))
  const originalFetch = globalThis.fetch
  context.after(async () => {
    globalThis.fetch = originalFetch
    await rm(directory, { recursive: true, force: true })
  })
  const fetchStarted = Promise.withResolvers<void>()
  globalThis.fetch = async (_input, init) =>
    await new Promise<Response>((_resolve, reject) => {
      fetchStarted.resolve()
      const signal = init?.signal
      if (!signal) {
        reject(new Error('missing abort signal'))
        return
      }
      if (signal.aborted) {
        reject(signal.reason)
        return
      }
      signal.addEventListener('abort', (): void => reject(signal.reason), { once: true })
    })
  const models = await openModelRegistry(directory, () => {})
  try {
    const pending = models.discover({
      scopeId: 'scope',
      generation: 'generation',
      provider: { id: 'local', name: 'Local', baseURL: 'https://listing.invalid/v1', api: 'openai-completions' },
    })
    const cancelled = assert.rejects(pending, { message: '获取模型列表已取消。' })
    await fetchStarted.promise
    await models.remove('local')
    await cancelled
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

test('model listing rejects empty envelopes and tolerates malformed optional row fields with safe id fallback', async (context): Promise<void> => {
  const originalFetch = globalThis.fetch
  context.after(() => {
    globalThis.fetch = originalFetch
  })
  const settings = { api: 'openai-completions' as const, baseURL: 'https://listing.invalid/v1', key: '', maxAgeMs: 0 }
  const respond = (payload: unknown): void => {
    globalThis.fetch = async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  for (const payload of [{}, { data: [] }, { models: [] }, { data: null }]) {
    respond(payload)
    await assert.rejects(loadModelListing(settings, new AbortController().signal), (error: unknown) => {
      assert.ok(error instanceof ModelPublicError)
      assert.equal(error.message, '模型接口返回的数据格式无效。')
      return true
    })
  }
  const longId = 'i'.repeat(200)
  respond({
    data: [
      { id: 'good', name: 'Good' },
      { id: 'bad-reasoning', name: 'Bad', reasoning: 'strong' },
      { id: 'bad-capabilities', name: 'Bad', capabilities: { reasoning: { supported_efforts: 'invalid' } } },
      { id: 'thinking-string', name: 'Thinking', thinking: 'enabled' },
      { id: longId },
      { id: 'j'.repeat(200), name: 'Long Name' },
      { id: 'long-name', name: 'N'.repeat(200) },
      { id: null, name: 'models/null-id' },
      { id: '   ', name: 'name-fallback' },
      { id: 42, name: 'numeric-id' },
      { id: 'reasoning-high', reasoning: 'high' },
      { id: 'weird-capabilities', capabilities: 'unexpected' },
      { id: 'options-overflow', reasoning_options: Array.from({ length: 25 }, () => ({ type: 'mystery' })) },
      { name: 'missing-id' },
      { id: null },
      { name: '   ' },
      { id: 42 },
    ],
  })
  const models = await loadModelListing(settings, new AbortController().signal)
  assert.deepEqual(
    models.map((model) => model.id),
    [
      'good',
      'bad-reasoning',
      'bad-capabilities',
      'thinking-string',
      longId.slice(0, 160),
      'Long Name',
      'long-name',
      'null-id',
      'name-fallback',
      'numeric-id',
      'reasoning-high',
      'weird-capabilities',
      'options-overflow',
      'missing-id',
    ],
  )
  assert.equal(models.find((model) => model.id === 'long-name')?.name.length, 160)
  assert.equal(models.find((model) => model.id === 'thinking-string')?.reasoning, true)
  assert.equal(models.find((model) => model.id === 'reasoning-high')?.reasoning, false)
  assert.equal(models.find((model) => model.id === 'bad-capabilities')?.reasoning, false)
  assert.equal(models.find((model) => model.id === 'bad-capabilities')?.reasoningCapability, undefined)
  assert.doesNotThrow(() => parseDto(ModelCatalogSchema, { revision: 0, status: 'ready', updatedAt: null, error: null, models }))
  respond({ data: Array.from({ length: 5001 }, (_, index) => ({ id: `data-${index}` })), models: Array.from({ length: 5001 }, (_, index) => ({ id: `models-${index}` })) })
  await assert.rejects(loadModelListing(settings, new AbortController().signal), /数据格式无效/)
})

test('model registry rejects inconsistent reasoning capabilities and keeps legacy models readable', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-reasoning-schema-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const scope = { scopeId: 'scope', generation: 'generation' }
  const baseProvider = { id: 'local', name: 'Local', baseURL: 'https://example.invalid/v1', api: 'openai-completions' as const }
  const capability = {
    levels: ['off', 'low'] as ('off' | 'low')[],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: null, xhigh: null, max: null },
    default: 'low' as const,
  }
  const models = await openModelRegistry(directory, () => {})
  try {
    await models.save({
      ...scope,
      provider: {
        ...baseProvider,
        models: [
          { id: 'legacy-reasoner', name: 'Legacy', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true },
          { id: 'capable', name: 'Capable', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true, reasoningCapability: capability },
          { id: 'plain', name: 'Plain', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: false },
        ],
      },
    })
    assert.equal(models.resolve({ provider: 'local', model: 'legacy-reasoner' }).model.reasoningCapability, undefined)
    assert.equal(models.resolve({ provider: 'local', model: 'capable' }).model.reasoningCapability?.default, 'low')
    const invalidModels = [
      { id: 'bad-default', name: 'Bad Default', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true, reasoningCapability: { ...capability, default: 'high' } },
      { id: 'bad-map', name: 'Bad Map', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true, reasoningCapability: { ...capability, map: { ...capability.map, low: null } } },
      { id: 'bad-plain', name: 'Bad Plain', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: false, reasoningCapability: capability },
    ]
    for (const model of invalidModels) {
      await assert.rejects(models.save({ ...scope, provider: { ...baseProvider, models: [model as never] } }), /推理能力配置无效/)
    }
  } finally {
    await models.close()
  }
})

test('provider catalog manual models override, clear or retain listed reasoning capability for the same id', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-catalog-merge-'))
  const originalFetch = globalThis.fetch
  context.after(async () => {
    globalThis.fetch = originalFetch
    await rm(directory, { recursive: true, force: true })
  })
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        data: [
          { id: 'shared', name: 'Listed Shared', context_window: 8192, max_tokens: 1024, reasoning: { supported: true, effort: ['low', 'high'] } },
          { id: 'listed-only', name: 'Listed Only', context_window: 8192, max_tokens: 1024, reasoning: true },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  const scope = { scopeId: 'scope', generation: 'generation' }
  const baseProvider = { id: 'local', name: 'Local', baseURL: 'https://listing.invalid/v1', api: 'openai-completions' as const }
  const models = await openModelRegistry(directory, () => {})
  try {
    await models.save({
      ...scope,
      provider: {
        ...baseProvider,
        models: [
          { id: 'shared', name: 'Manual Shared', contextWindow: 4096, maxTokens: 512, input: ['text'], reasoning: false },
          { id: 'manual-only', name: 'Manual Only', contextWindow: 4096, maxTokens: 512, input: ['text'], reasoning: false },
        ],
      },
    })
    const change = await models.catalog('local', true)
    assert.ok(change.provider)
    const view = parseDto(ModelProviderViewSchema, change.provider)
    const shared = view.catalog.models.find((model) => model.id === 'shared')
    assert.equal(shared?.reasoning, false)
    assert.equal(shared && 'reasoningCapability' in shared, false)
    assert.equal(shared?.name, 'Manual Shared')
    assert.equal(shared?.contextWindow, 4096)
    const listedOnly = view.catalog.models.find((model) => model.id === 'listed-only')
    assert.equal(listedOnly?.reasoning, true)
    assert.ok(listedOnly?.reasoningCapability)

    await models.save({
      ...scope,
      provider: {
        ...baseProvider,
        models: [
          { id: 'shared', name: 'Manual Shared', contextWindow: 4096, maxTokens: 512, input: ['text'], reasoning: true },
          { id: 'manual-only', name: 'Manual Only', contextWindow: 4096, maxTokens: 512, input: ['text'], reasoning: false },
        ],
      },
    })
    const retainedChange = await models.catalog('local')
    assert.ok(retainedChange.provider)
    const retainedView = parseDto(ModelProviderViewSchema, retainedChange.provider)
    const retained = retainedView.catalog.models.find((model) => model.id === 'shared')
    assert.equal(retained?.reasoning, true)
    assert.deepEqual(retained?.reasoningCapability, {
      levels: ['low', 'high'],
      map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    })

    const manualCapability = {
      levels: ['off', 'high'] as ('off' | 'high')[],
      map: { minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: null },
    }
    await models.save({
      ...scope,
      provider: {
        ...baseProvider,
        models: [
          { id: 'shared', name: 'Manual Shared', contextWindow: 4096, maxTokens: 512, input: ['text'], reasoning: true, reasoningCapability: manualCapability },
          { id: 'manual-only', name: 'Manual Only', contextWindow: 4096, maxTokens: 512, input: ['text'], reasoning: false },
        ],
      },
    })
    const updated = await models.catalog('local')
    assert.ok(updated.provider)
    const merged = parseDto(ModelProviderViewSchema, updated.provider).catalog.models.find((model) => model.id === 'shared')
    assert.deepEqual(merged?.reasoningCapability, manualCapability)
  } finally {
    await models.close()
  }
})

test('provider catalog merges manual and listed models within the shared catalog limit', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-catalog-limit-'))
  const originalFetch = globalThis.fetch
  context.after(async () => {
    globalThis.fetch = originalFetch
    await rm(directory, { recursive: true, force: true })
  })
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: Array.from({ length: 10000 }, (_, index) => ({ id: `listed-${index}` })) }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  const models = await openModelRegistry(directory, () => {})
  try {
    await models.save({
      scopeId: 'scope',
      generation: 'generation',
      provider: {
        id: 'local',
        name: 'Local',
        baseURL: 'https://listing.invalid/v1',
        api: 'openai-completions',
        models: Array.from({ length: 1000 }, (_, index) => ({
          id: `manual-${index}`,
          name: `Manual ${index}`,
          contextWindow: 4096,
          maxTokens: 256,
          input: ['text' as const],
          reasoning: false,
        })),
      },
    })
    const change = await models.catalog('local', true)
    assert.ok(change.provider)
    assert.equal(change.provider.catalog.models.length, 11000)
    assert.equal(parseDto(ModelCatalogSchema, change.provider.catalog).models.length, 11000)
    assert.equal(parseDto(ModelProviderViewSchema, change.provider).catalog.models.length, 11000)
  } finally {
    await models.close()
  }
})
