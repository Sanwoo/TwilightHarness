import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listingProvider } from '../src/execution/models/model-listing-catalogs.ts'
import { loadModelListing, type ListingSettings } from '../src/execution/models/model-listing.ts'
import { normalizeListedReasoning } from '../src/execution/models/model-listing-schema.ts'

const load = async (settings: ListingSettings, payload: unknown) => {
  const previous = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  try {
    return await loadModelListing(settings, new AbortController().signal)
  } finally {
    globalThis.fetch = previous
  }
}

const byId = <T extends { id: string }>(rows: T[]): Map<string, T> => new Map(rows.map((row) => [row.id, row]))

const unavailable = { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null }

test('model listing parses Anthropic, xAI, Copilot, Vercel and Google native capability schemas', async (): Promise<void> => {
  const anthropic = byId(
    await load(
      { id: 'anthropic', api: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          {
            id: 'claude-haiku-5-5',
            display_name: 'Claude Haiku 5.5',
            max_input_tokens: 1_000_000,
            max_tokens: 128_000,
            capabilities: {
              effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: true } },
              thinking: { supported: true, types: { disabled: { supported: true }, adaptive: { supported: true } } },
            },
          },
          {
            id: 'claude-fable-5-2',
            capabilities: {
              effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: true } },
              thinking: { supported: true, types: { disabled: { supported: false } } },
            },
          },
          { id: 'claude-no-thinking', capabilities: { thinking: { supported: false }, effort: { supported: false } } },
        ],
      },
    ),
  )
  assert.deepEqual(anthropic.get('claude-haiku-5-5')?.reasoningCapability?.levels, ['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(anthropic.get('claude-haiku-5-5')?.reasoningCapability?.map.off, undefined)
  assert.equal(anthropic.get('claude-haiku-5-5')?.reasoningCapability?.map.minimal, null)
  assert.equal(anthropic.get('claude-haiku-5-5')?.contextWindow, 1_000_000)
  assert.deepEqual(anthropic.get('claude-fable-5-2')?.reasoningCapability?.levels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(anthropic.get('claude-fable-5-2')?.reasoningCapability?.map.off, null)
  assert.equal(anthropic.get('claude-no-thinking')?.reasoning, false)
  assert.equal(anthropic.get('claude-no-thinking')?.reasoningCapability, undefined)

  const xai = byId(
    await load(
      { id: 'xai', api: 'openai-responses', baseURL: 'https://api.x.ai/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'grok-4.7', capabilities: { reasoning_effort: ['low', 'medium', 'high', 'xhigh'], default_reasoning_effort: 'high' } },
          { id: 'grok-4.3', capabilities: { reasoning_effort: ['none', 'low', 'medium', 'high', 'xhigh'], default_reasoning_effort: 'low' } },
          { id: 'grok-imagine-image' },
        ],
      },
    ),
  )
  assert.deepEqual(xai.get('grok-4.7')?.reasoningCapability, {
    levels: ['low', 'medium', 'high', 'xhigh'],
    map: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: null },
    default: 'high',
  })
  assert.deepEqual(xai.get('grok-4.3')?.reasoningCapability?.levels, ['off', 'low', 'medium', 'high', 'xhigh'])
  assert.equal(xai.get('grok-4.3')?.reasoningCapability?.map.off, 'none')
  assert.equal(xai.get('grok-4.3')?.reasoningCapability?.default, 'low')
  assert.equal(xai.get('grok-imagine-image')?.reasoning, false)

  const copilot = byId(
    await load(
      { id: 'copilot', api: 'openai-completions', baseURL: 'https://api.githubcopilot.com', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'copilot-reasoner', capabilities: { supports: { reasoning_effort: ['low', 'medium', 'high', 'xhigh'], adaptive_thinking: true } } },
          { id: 'copilot-plain', capabilities: { supports: { tool_calls: true } } },
        ],
      },
    ),
  )
  assert.deepEqual(copilot.get('copilot-reasoner')?.reasoningCapability?.levels, ['low', 'medium', 'high', 'xhigh'])
  assert.equal(copilot.get('copilot-plain')?.reasoning, false)

  const vercel = byId(
    await load(
      { id: 'custom', api: 'openai-completions', baseURL: 'https://ai-gateway.vercel.sh/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          {
            id: 'alibaba/qwen-3-32b',
            tags: ['reasoning'],
            reasoning_options: [{ type: 'toggle' }, { type: 'effort', values: ['none', 'low', 'medium', 'high'] }],
          },
          { id: 'provider/toggle-only', tags: ['reasoning'], reasoning_options: [{ type: 'toggle' }] },
          { id: 'provider/tagged-only', tags: ['reasoning'] },
          { id: 'provider/plain', tags: ['tool-use'] },
        ],
      },
    ),
  )
  assert.deepEqual(vercel.get('alibaba/qwen-3-32b')?.reasoningCapability?.levels, ['off', 'low', 'medium', 'high'])
  assert.equal(vercel.get('alibaba/qwen-3-32b')?.reasoningCapability?.map.off, 'none')
  assert.deepEqual(vercel.get('provider/toggle-only')?.reasoningCapability?.levels, ['off'])
  assert.deepEqual(vercel.get('provider/tagged-only')?.reasoningCapability, { levels: [], map: unavailable })
  assert.equal(vercel.get('provider/plain')?.reasoning, false)

  const google = byId(
    await load(
      { id: 'custom', api: 'openai-completions', baseURL: 'https://generativelanguage.googleapis.com/v1beta', key: '', maxAgeMs: 0 },
      {
        models: [
          { name: 'models/gemini-3.5-flash', displayName: 'Gemini 3.5 Flash', inputTokenLimit: 1_048_576, outputTokenLimit: 65_536, thinking: true },
          { name: 'models/gemini-embedding-001', displayName: 'Embedding', inputTokenLimit: 2048, outputTokenLimit: 1, thinking: false },
        ],
      },
    ),
  )
  assert.deepEqual(google.get('gemini-3.5-flash')?.reasoningCapability?.levels, ['minimal', 'low', 'medium', 'high'])
  assert.equal(google.get('gemini-3.5-flash')?.reasoning, true)
  assert.equal(google.get('gemini-3.5-flash')?.name, 'Gemini 3.5 Flash')
  assert.equal(google.get('gemini-3.5-flash')?.contextWindow, 1_048_576)
  assert.equal(google.get('gemini-3.5-flash')?.maxTokens, 65_536)
  assert.equal(google.get('gemini-embedding-001')?.reasoning, false)
})

test('model listing covers sparse provider catalogs, global model fallback and API-specific overrides', async (): Promise<void> => {
  const groq = byId(
    await load(
      { id: 'groq', api: 'openai-completions', baseURL: 'https://api.groq.com/openai/v1', key: '', maxAgeMs: 0 },
      { data: [{ id: 'openai/gpt-oss-120b', context_window: 131072 }, { id: 'unknown-model' }, { id: 'object-parameters', supported_parameters: { reasoning: true } }] },
    ),
  )
  assert.deepEqual(groq.get('openai/gpt-oss-120b')?.reasoningCapability?.levels, ['low', 'medium', 'high'])
  assert.equal(groq.get('openai/gpt-oss-120b')?.contextWindow, 131072)
  assert.equal(groq.get('unknown-model')?.reasoning, false)
  assert.equal(groq.get('object-parameters')?.reasoning, true)

  const mistral = byId(
    await load(
      { id: 'mistral', api: 'openai-completions', baseURL: 'https://api.mistral.ai/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'mistral-large-latest', capabilities: { reasoning: true }, max_context_length: 128000 },
          { id: 'mistral-medium-3-5', capabilities: { reasoning: true } },
          { id: 'codestral-latest', capabilities: { reasoning: false } },
        ],
      },
    ),
  )
  assert.equal(mistral.get('mistral-large-latest')?.reasoning, true)
  assert.ok((mistral.get('mistral-large-latest')?.reasoningCapability?.levels.length ?? 0) > 0)
  assert.equal(mistral.get('mistral-large-latest')?.contextWindow, 128000)
  assert.equal(mistral.get('mistral-medium-3-5')?.reasoning, true)
  assert.deepEqual(mistral.get('mistral-medium-3-5')?.reasoningCapability, { levels: [], map: unavailable })
  assert.equal(mistral.get('codestral-latest')?.reasoning, false)

  const relay = byId(
    await load(
      { id: 'custom-relay', api: 'openai-completions', baseURL: 'https://relay.example.invalid/v1', key: '', maxAgeMs: 0 },
      { data: [{ id: 'claude-haiku-5-5' }, { id: 'gpt-5' }, { id: 'openai/gpt-oss-120b' }] },
    ),
  )
  assert.equal(relay.get('claude-haiku-5-5')?.reasoning, true)
  assert.ok((relay.get('claude-haiku-5-5')?.reasoningCapability?.levels.length ?? 0) > 0)
  assert.equal(relay.get('gpt-5')?.reasoning, true)
  assert.ok((relay.get('gpt-5')?.reasoningCapability?.levels.length ?? 0) > 0)
  assert.equal(relay.get('openai/gpt-oss-120b')?.reasoning, true)

  const basePayload = {
    data: [
      {
        id: 'gpt-6.3-astra',
        capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high', 'xhigh', 'max'] } },
        api: {
          responses: {
            capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high', 'xhigh', 'max', 'disabled'] } },
          },
        },
      },
    ],
  }
  const responses = byId(await load({ id: 'custom', api: 'openai-responses', baseURL: 'https://opencode.ai/zen/v1', key: '', maxAgeMs: 0 }, basePayload))
  const completions = byId(await load({ id: 'custom', api: 'openai-completions', baseURL: 'https://opencode.ai/zen/v1', key: '', maxAgeMs: 0 }, basePayload))
  assert.deepEqual(responses.get('gpt-6.3-astra')?.reasoningCapability?.levels, ['off', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(responses.get('gpt-6.3-astra')?.reasoningCapability?.map.off, 'disabled')
  assert.deepEqual(completions.get('gpt-6.3-astra')?.reasoningCapability?.levels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(completions.get('gpt-6.3-astra')?.reasoningCapability?.map.off, null)
})

test('OpenRouter null effort allowlists and default effort semantics remain distinct', async (): Promise<void> => {
  const models = byId(
    await load(
      { id: 'openrouter', api: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'router/all-efforts', reasoning: { mandatory: false, supported_efforts: null } },
          { id: 'router/always-reason', reasoning: { mandatory: true, supported_efforts: null } },
          { id: 'router/off-default', reasoning: { mandatory: false, default_enabled: false, default_effort: 'none' } },
          { id: 'router/on-default-none', reasoning: { mandatory: false, default_enabled: true, default_effort: 'none' } },
          { id: 'router/off-by-default-high', reasoning: { mandatory: false, default_enabled: false, default_effort: 'high' } },
          { id: 'router/default-on-high', reasoning: { default_enabled: true, supported_efforts: null, default_effort: 'high' } },
          { id: 'router/mandatory-default', reasoning: { mandatory: true, supported_efforts: null, default_effort: 'high' } },
          { id: 'router/default-off-null', reasoning: { default_enabled: false, supported_efforts: null } },
        ],
      },
    ),
  )
  assert.deepEqual(models.get('router/all-efforts')?.reasoningCapability?.levels, ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(models.get('router/all-efforts')?.reasoningCapability?.map.off, 'none')
  assert.deepEqual(models.get('router/always-reason')?.reasoningCapability?.levels, ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(models.get('router/always-reason')?.reasoningCapability?.map.off, null)
  assert.equal(models.get('router/off-default')?.reasoningCapability?.default, 'off')
  assert.equal(models.get('router/on-default-none')?.reasoningCapability?.default, undefined)
  assert.equal(models.get('router/off-by-default-high')?.reasoningCapability?.default, 'off')
  assert.equal(models.get('router/default-on-high')?.reasoningCapability?.default, 'high')
  assert.equal(models.get('router/mandatory-default')?.reasoningCapability?.default, 'high')
  assert.equal(models.get('router/mandatory-default')?.reasoningCapability?.map.off, null)
  assert.equal(models.get('router/default-off-null')?.reasoningCapability?.default, 'off')
})

test('model listing prefers explicit effort tables over coarse booleans and matches object and boolean fallback', async (): Promise<void> => {
  const openaiSettings = { id: 'openai', api: 'openai-responses' as const, baseURL: 'https://api.openai.com/v1', key: '', maxAgeMs: 0 }
  const fetchGpt5 = async (row: object) => byId(await load(openaiSettings, { data: [row] })).get('gpt-5')
  const booleanCapability = (await fetchGpt5({ id: 'gpt-5', reasoning: true }))?.reasoningCapability
  const objectCapability = (await fetchGpt5({ id: 'gpt-5', reasoning: { supported: true } }))?.reasoningCapability
  assert.ok((booleanCapability?.levels.length ?? 0) > 0)
  assert.deepEqual(objectCapability, booleanCapability)
  const expected = {
    levels: ['low', 'high'],
    map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
  }
  assert.deepEqual((await fetchGpt5({ id: 'gpt-5', reasoning: true, capabilities: { reasoning_effort: ['low', 'high'] } }))?.reasoningCapability, expected)
  assert.deepEqual((await fetchGpt5({ id: 'gpt-5', reasoning: { supported: true }, capabilities: { reasoning_effort: ['low', 'high'] } }))?.reasoningCapability, expected)

  const override = byId(
    await load(
      { id: 'custom', api: 'openai-responses', baseURL: 'https://opencode.ai/zen/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          {
            id: 'custom-model',
            reasoning: { supported_efforts: ['low', 'high'] },
            api: { responses: { capabilities: { reasoning: { supported: true } } } },
          },
        ],
      },
    ),
  ).get('custom-model')
  assert.deepEqual(override?.reasoningCapability?.levels, ['low', 'high'])
})

test('Anthropic capability without an effort table writes explicit nulls for undeclared levels', async (): Promise<void> => {
  const models = byId(
    await load(
      { id: 'anthropic', api: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'claude-disable-only', capabilities: { effort: { supported: true }, thinking: { supported: true, types: { disabled: { supported: true } } } } },
          { id: 'claude-mandatory-only', capabilities: { effort: { supported: true }, thinking: { supported: true, types: { disabled: { supported: false } } } } },
        ],
      },
    ),
  )
  assert.deepEqual(models.get('claude-disable-only')?.reasoningCapability, {
    levels: ['off'],
    map: { minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
  })
  assert.deepEqual(models.get('claude-mandatory-only')?.reasoningCapability, { levels: [], map: unavailable })
})

test('reasoning_options requires real signals and budget options never fabricate Pi levels', async (): Promise<void> => {
  const models = byId(
    await load(
      { id: 'custom', api: 'openai-completions', baseURL: 'https://ai-gateway.vercel.sh/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'provider/empty-options', reasoning_options: [] },
          { id: 'provider/empty-effort-values', reasoning_options: [{ type: 'effort', values: [] }] },
          { id: 'provider/budget', reasoning_options: [{ type: 'budget' }] },
          { id: 'provider/budget-tokens', reasoning_options: [{ type: 'budget_tokens', min: 1024, max: 8192 }] },
          { id: 'provider/budget-field', reasoning_options: [{ budget_tokens: { min: 1024 } }] },
          { id: 'provider/tagged-empty', tags: ['reasoning'], reasoning_options: [] },
          { id: 'provider/unknown-option', reasoning_options: [{ type: 'mystery' }] },
        ],
      },
    ),
  )
  for (const id of ['provider/empty-options', 'provider/empty-effort-values', 'provider/unknown-option']) {
    assert.equal(models.get(id)?.reasoning, false)
    assert.equal(models.get(id)?.reasoningCapability, undefined)
  }
  for (const id of ['provider/budget', 'provider/budget-tokens', 'provider/budget-field', 'provider/tagged-empty']) {
    assert.equal(models.get(id)?.reasoning, true)
    assert.deepEqual(models.get(id)?.reasoningCapability, { levels: [], map: unavailable })
  }
})

test('reasoning_efforts null does not mean an open-ended effort allowlist', async (): Promise<void> => {
  const models = byId(
    await load(
      { id: 'custom', api: 'openai-completions', baseURL: 'https://example.invalid/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'null-efforts', reasoning_efforts: null },
          { id: 'null-efforts-capabilities', capabilities: { reasoning_effort: null, supports: { reasoning_effort: null } } },
          { id: 'null-efforts-coarse', reasoning_efforts: null, reasoning: true },
        ],
      },
    ),
  )
  assert.equal(models.get('null-efforts')?.reasoning, false)
  assert.equal(models.get('null-efforts')?.reasoningCapability, undefined)
  assert.equal(models.get('null-efforts-capabilities')?.reasoning, false)
  assert.equal(models.get('null-efforts-capabilities')?.reasoningCapability, undefined)
  assert.equal(models.get('null-efforts-coarse')?.reasoning, true)
  assert.deepEqual(models.get('null-efforts-coarse')?.reasoningCapability, { levels: [], map: unavailable })
})

test('known builtin providers do not borrow another provider model through global id fallback', async (): Promise<void> => {
  const groq = byId(
    await load({ id: 'groq', api: 'openai-completions', baseURL: 'https://api.groq.com/openai/v1', key: '', maxAgeMs: 0 }, { data: [{ id: 'claude-haiku-5-5' }, { id: 'openai/gpt-oss-120b' }] }),
  )
  assert.equal(groq.get('claude-haiku-5-5')?.reasoning, false)
  assert.equal(groq.get('claude-haiku-5-5')?.reasoningCapability, undefined)
  assert.equal(groq.get('openai/gpt-oss-120b')?.reasoning, true)

  const anthropic = byId(
    await load({ id: 'anthropic', api: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1', key: '', maxAgeMs: 0 }, { data: [{ id: 'gpt-5' }, { id: 'claude-haiku-5-5' }] }),
  )
  assert.equal(anthropic.get('gpt-5')?.reasoning, false)
  assert.equal(anthropic.get('claude-haiku-5-5')?.reasoning, true)

  const relay = byId(await load({ id: 'custom-relay', api: 'openai-completions', baseURL: 'https://relay.example.invalid/v1', key: '', maxAgeMs: 0 }, { data: [{ id: 'claude-haiku-5-5' }] }))
  assert.equal(relay.get('claude-haiku-5-5')?.reasoning, true)
})

test('negative coarse values and control-only objects do not short-circuit explicit tables or Pi fallback', async (): Promise<void> => {
  const relay = byId(
    await load(
      { id: 'custom-relay', api: 'openai-completions', baseURL: 'https://relay.example.invalid/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'false-with-table', reasoning: false, capabilities: { reasoning_effort: ['low', 'high'] } },
          { id: 'control-with-table', reasoning: { mandatory: true }, capabilities: { reasoning_effort: ['none', 'low', 'high'] } },
          { id: 'false-only', reasoning: false },
          { id: 'control-only-unknown', reasoning: { mandatory: true } },
        ],
      },
    ),
  )
  assert.deepEqual(relay.get('false-with-table')?.reasoningCapability, {
    levels: ['low', 'high'],
    map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
  })
  assert.deepEqual(relay.get('control-with-table')?.reasoningCapability, {
    levels: ['low', 'high'],
    map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
  })
  assert.equal(relay.get('false-only')?.reasoning, false)
  assert.equal(relay.get('false-only')?.reasoningCapability, undefined)
  assert.deepEqual(relay.get('control-only-unknown')?.reasoningCapability, { levels: [], map: unavailable })

  const openai = byId(
    await load(
      { id: 'openai', api: 'openai-responses', baseURL: 'https://api.openai.com/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'gpt-5.1', reasoning: { mandatory: true } },
          { id: 'gpt-5', reasoning: { toggle: true } },
          { id: 'gpt-4o', reasoning: false },
        ],
      },
    ),
  )
  assert.deepEqual(openai.get('gpt-5.1')?.reasoningCapability?.levels, ['low', 'medium', 'high'])
  assert.equal(openai.get('gpt-5.1')?.reasoningCapability?.map.off, null)
  assert.ok(openai.get('gpt-5')?.reasoningCapability?.levels.includes('off'))
  assert.equal(openai.get('gpt-5')?.reasoningCapability?.map.off, undefined)
  assert.equal(openai.get('gpt-4o')?.reasoning, false)
})

test('listing provider resolution uses own catalog ids and prefers the endpoint host on conflicts', (): void => {
  assert.equal(listingProvider({ id: 'constructor', baseURL: 'https://example.invalid/v1' }), undefined)
  assert.equal(listingProvider({ id: '__proto__', baseURL: 'https://example.invalid/v1' }), undefined)
  assert.equal(listingProvider({ id: 'openai', baseURL: 'https://openrouter.ai/api/v1' }), 'openrouter')
  assert.equal(listingProvider({ id: 'custom', baseURL: 'https://api.openai.com/v1' }), 'openai')
  assert.equal(listingProvider({ id: 'openai', baseURL: 'https://proxy.invalid/v1' }), 'openai')
  assert.equal(listingProvider({ id: 'custom', baseURL: 'https://opencode.ai/zen/go/v1' }), 'opencode-go')
  assert.equal(listingProvider({ id: 'custom', baseURL: 'https://inference.baseten.co/v1' }), 'baseten')
})

test('OpenRouter architecture input modalities are parsed for catalog input support', async (): Promise<void> => {
  const models = byId(
    await load(
      { id: 'openrouter', api: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'router/text-image', architecture: { input_modalities: ['text', 'image'], modality: 'text+image->text' } },
          { id: 'router/image-modality', architecture: { modality: 'text+image->text' } },
          { id: 'router/text-modality', architecture: { modality: 'text->text' } },
          { id: 'router/top-modality', modality: 'text+image->text' },
          { id: 'router/upper-array', input_modalities: ['Text', 'IMAGE'] },
          { id: 'router/upper-text', input_modalities: ['TEXT'] },
          { id: 'router/trimmed-array', input_modalities: [' Image/PNG ', ' Text '] },
          { id: 'router/empty-array-modality', input_modalities: [], architecture: { modality: 'text+image->text' } },
          { id: 'router/empty-array-top-modality', input_modalities: [], modality: 'text+image->text' },
        ],
      },
    ),
  )
  assert.deepEqual(models.get('router/text-image')?.input, ['text', 'image'])
  assert.deepEqual(models.get('router/image-modality')?.input, ['text', 'image'])
  assert.deepEqual(models.get('router/text-modality')?.input, ['text'])
  assert.deepEqual(models.get('router/top-modality')?.input, ['text', 'image'])
  assert.deepEqual(models.get('router/upper-array')?.input, ['text', 'image'])
  assert.deepEqual(models.get('router/upper-text')?.input, ['text'])
  assert.deepEqual(models.get('router/trimmed-array')?.input, ['text', 'image'])
  assert.deepEqual(models.get('router/empty-array-modality')?.input, ['text', 'image'])
  assert.deepEqual(models.get('router/empty-array-top-modality')?.input, ['text', 'image'])
})

test('malformed reasoning objects are ignored while explicit supported false overrides null effort allowlists', async (): Promise<void> => {
  assert.equal(normalizeListedReasoning({}), undefined)
  assert.equal(normalizeListedReasoning({ supported_efforts: 'invalid', effort: 42 }), undefined)
  assert.equal(normalizeListedReasoning({ default: {} }), undefined)
  assert.equal(normalizeListedReasoning({ default_effort: null, control: null }), undefined)

  const openai = byId(
    await load(
      { id: 'openai', api: 'openai-responses', baseURL: 'https://api.openai.com/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'gpt-4o', reasoning: {} },
          { id: 'gpt-4o-mini', reasoning: { supported_efforts: 'invalid', unknown: true } },
          { id: 'gpt-5', reasoning: { supported_efforts: 'invalid' } },
        ],
      },
    ),
  )
  assert.equal(openai.get('gpt-4o')?.reasoning, false)
  assert.equal(openai.get('gpt-4o')?.reasoningCapability, undefined)
  assert.equal(openai.get('gpt-4o-mini')?.reasoning, false)
  assert.equal(openai.get('gpt-4o-mini')?.reasoningCapability, undefined)
  assert.equal(openai.get('gpt-5')?.reasoning, true)
  assert.ok((openai.get('gpt-5')?.reasoningCapability?.levels.length ?? 0) > 0)

  const router = byId(
    await load(
      { id: 'openrouter', api: 'openai-completions', baseURL: 'https://openrouter.ai/api/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'router/false-null', reasoning: { supported: false, supported_efforts: null } },
          { id: 'router/false-table', reasoning: { supported: false, supported_efforts: null }, capabilities: { reasoning_effort: ['low', 'high'] } },
        ],
      },
    ),
  )
  assert.equal(router.get('router/false-null')?.reasoning, false)
  assert.equal(router.get('router/false-null')?.reasoningCapability, undefined)
  assert.deepEqual(router.get('router/false-table')?.reasoningCapability, {
    levels: ['low', 'high'],
    map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
  })
})

test('reasoning_options toggle and budget signals merge with known Pi fallback while explicit effort values stay authoritative', async (): Promise<void> => {
  const models = byId(
    await load(
      { id: 'custom', api: 'openai-completions', baseURL: 'https://ai-gateway.vercel.sh/v1', key: '', maxAgeMs: 0 },
      {
        data: [
          { id: 'gpt-5', reasoning_options: [{ type: 'toggle' }] },
          { id: 'gpt-5.1', reasoning_options: [{ type: 'budget_tokens', min: 1024, max: 8192 }] },
          { id: 'gpt-5.2', reasoning_options: [{ type: 'effort', values: ['low', 'high'] }] },
        ],
      },
    ),
  )
  assert.deepEqual(models.get('gpt-5')?.reasoningCapability?.levels, ['off', 'minimal', 'low', 'medium', 'high'])
  assert.equal(models.get('gpt-5')?.reasoningCapability?.map.off, undefined)
  assert.deepEqual(models.get('gpt-5.1')?.reasoningCapability?.levels, ['off', 'low', 'medium', 'high'])
  assert.equal(models.get('gpt-5.1')?.reasoningCapability?.map.off, 'none')
  assert.deepEqual(models.get('gpt-5.2')?.reasoningCapability?.levels, ['low', 'high'])
})
