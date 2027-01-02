import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { ModelDefinitionSchema, type ModelReasoningCapability, type ModelRoute, type PiThinkingLevel } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
import { loadModelListing } from '../src/execution/models/model-listing.ts'
import { sameModelRoute, snapshotTaskModelRoutes } from '../src/execution/models/model-route-snapshot.ts'
import { runtimeModel, runtimeStreamModel } from '../src/execution/models/pi-model.ts'
import { openModelRegistry } from '../src/execution/models/model-registry.ts'
import { buildPiAgentConfiguration } from '../src/execution/runtime/pi-runtime-config.ts'
import { PiCredentialSchema, PiLoadSchema } from '../src/execution/runtime/runtime-protocol.ts'
import type { PiRunState } from '../src/execution/runtime/pi-runtime-types.ts'

const listingSettings = { id: 'custom-openrouter', api: 'openai-completions' as const, baseURL: 'https://openrouter.ai/api/v1', key: '', maxAgeMs: 0 }

const captureModelPayload = async (start: (responseFetch: typeof fetch, signal: AbortSignal) => void): Promise<Record<string, unknown>> => {
  let payload: Record<string, unknown> | undefined
  const controller = new AbortController()
  const responseFetch = (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    payload = JSON.parse(String(init?.body)) as Record<string, unknown>
    controller.abort()
    return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }) as typeof fetch
  start(responseFetch, controller.signal)
  for (let attempt = 0; attempt < 100 && payload === undefined; attempt++) await new Promise((resolve) => setTimeout(resolve, 1))
  assert.ok(payload, 'Pi adapter must issue the request')
  return payload
}

test('model listing resolves provider effort tables and Pi presets into explicit Pi capabilities', async (context): Promise<void> => {
  const originalFetch = globalThis.fetch
  context.after(() => {
    globalThis.fetch = originalFetch
  })
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        data: [
          {
            id: 'mandatory-model',
            reasoning: { mandatory: true, supported_efforts: ['max', 'high'], default_effort: 'max', provider_extension: { kept: true } },
          },
          { id: 'optional-model', reasoning: { mandatory: false, supported_efforts: ['low', 'high'], default_effort: 'low' } },
          { id: 'disable-without-none', reasoning: { supported_efforts: ['none', 'low', 'high'], default_effort: 'low' } },
          { id: 'boolean-reasoner', reasoning: true },
          { id: 'parameter-reasoner', supported_parameters: ['tools', 'reasoning_effort'] },
          { id: 'disabled-builtin', reasoning: false },
          {
            id: 'nested-effort',
            capabilities: { reasoning: { supported: true, effort: ['low', 'high'], toggle: true, default: { type: 'effort', value: 'high' } } },
          },
          { id: 'nested-toggle-only', capabilities: { reasoning: { supported: true, toggle: true, budget: { max: 262144 } } } },
          { id: 'nested-disabled', capabilities: { reasoning: { supported: false } } },
          { id: 'anthropic/claude-fable-5' },
          { id: 'anthropic/claude-opus-4.1', reasoning: false },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  const models = await loadModelListing(listingSettings, new AbortController().signal)
  const byId = new Map(models.map((model) => [model.id, model]))

  assert.deepEqual(byId.get('mandatory-model')?.reasoningCapability, {
    levels: ['high', 'max'],
    map: { off: null, minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: 'max' },
    default: 'max',
  })
  assert.deepEqual(byId.get('mandatory-model')?.reasoning, true)

  const optional = byId.get('optional-model')?.reasoningCapability
  assert.deepEqual(optional?.levels, ['off', 'low', 'high'])
  assert.deepEqual(optional?.map, { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null })
  assert.equal('off' in (optional?.map ?? {}), false, 'enabled off without an explicit provider token keeps Pi protocol defaults')
  assert.equal(optional?.default, 'low')

  assert.deepEqual(byId.get('disable-without-none')?.reasoningCapability, {
    levels: ['off', 'low', 'high'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'low',
  })
  const unavailable = { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null }
  assert.deepEqual(byId.get('boolean-reasoner')?.reasoningCapability, { levels: [], map: unavailable })
  assert.deepEqual(byId.get('parameter-reasoner')?.reasoningCapability, { levels: [], map: unavailable })
  assert.equal(byId.get('disabled-builtin')?.reasoning, false)
  assert.equal(byId.get('disabled-builtin')?.reasoningCapability, undefined)

  const builtin = byId.get('anthropic/claude-fable-5')
  assert.equal(builtin?.reasoning, true)
  assert.deepEqual(builtin?.reasoningCapability?.levels, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.equal(builtin?.reasoningCapability?.map.off, null)
  assert.equal(byId.get('anthropic/claude-opus-4.1')?.reasoning, true, 'coarse false must not hide a known Pi catalog entry')
  assert.ok((byId.get('anthropic/claude-opus-4.1')?.reasoningCapability?.levels.length ?? 0) > 0)

  assert.deepEqual(byId.get('nested-effort')?.reasoningCapability, {
    levels: ['off', 'low', 'high'],
    map: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    default: 'high',
  })
  assert.deepEqual(byId.get('nested-toggle-only')?.reasoningCapability, {
    levels: ['off'],
    map: { minimal: null, low: null, medium: null, high: null, xhigh: null, max: null },
  })
  assert.equal(byId.get('nested-disabled')?.reasoning, false)
  assert.equal(byId.get('nested-disabled')?.reasoningCapability, undefined)
})

test('model resolution validates Pi levels and carries the resolved capability onto routes and snapshots', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-model-reasoning-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const models = await openModelRegistry(directory, () => {})
  try {
    const capability: ModelReasoningCapability = {
      levels: ['off', 'low', 'high'],
      map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
      default: 'high',
    }
    await models.save({
      scopeId: 'scope',
      generation: 'generation',
      provider: {
        id: 'local',
        name: 'Local',
        baseURL: 'https://example.invalid/v1',
        api: 'openai-completions',
        models: [
          { id: 'reasoner', name: 'Reasoner', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: true, reasoningCapability: capability },
          { id: 'plain', name: 'Plain', contextWindow: 4096, maxTokens: 256, input: ['text'], reasoning: false },
        ],
      },
    })
    const selected = models.resolve({ provider: 'local', model: 'reasoner', reasoningEffort: 'high' }).model
    assert.deepEqual(selected.reasoningCapability, capability)
    assert.deepEqual(models.resolve({ provider: 'local', model: 'reasoner' }).model.reasoningCapability, capability)
    assert.equal(models.resolve({ provider: 'local', model: 'reasoner', reasoningEffort: 'off' }).model.reasoningCapability?.levels.includes('off'), true)
    assert.throws(() => models.resolve({ provider: 'local', model: 'reasoner', reasoningEffort: 'max' }), /不支持该推理档位/)
    assert.throws(() => models.planSelection({ provider: 'local', model: 'reasoner', reasoningEffort: 'max' }), /不支持该推理档位/)
    assert.throws(() => models.resolve({ provider: 'local', model: 'plain', reasoningEffort: 'off' }), /未声明推理能力/)
    assert.throws(() => models.planSelection({ provider: 'local', model: 'plain', reasoningEffort: 'low' }), /未声明推理能力/)
  } finally {
    await models.close()
  }
})

test('runtime model maps resolved Pi levels to Pi semantics and defaults resolve separately from explicit off', (): void => {
  const route: ModelRoute = {
    provider: 'local',
    id: 'reasoner',
    name: 'Reasoner',
    contextWindow: 128000,
    maxTokens: 8192,
    input: ['text'],
    reasoning: true,
    reasoningCapability: {
      levels: ['off', 'low', 'high'],
      map: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
      default: 'high',
    },
    baseURL: 'https://example.invalid/v1',
    api: 'openai-completions',
  }
  const piModel = runtimeModel(route)
  assert.deepEqual(piModel.thinkingLevelMap, route.reasoningCapability?.map)
  assert.deepEqual(getSupportedThinkingLevels(piModel), ['off', 'low', 'high'])

  const state = (reasoningEffort: 'off' | 'low' | undefined): PiRunState =>
    ({
      loaded: {
        model: route,
        ...(reasoningEffort ? { reasoningEffort } : {}),
        context: '',
        entryMode: 'prompt',
        prompt: '',
        files: [],
        role: 'main',
        sessionId: 'session',
        turnId: 'turn',
        requestPrefix: 'prefix',
        capabilities: { skills: [], tools: [], enabled: [], pending: [], usedTools: [], usedSkills: [], discoveryCalls: 0, loadCalls: 0, contentBytes: 0 },
      },
      activeTools: [],
      declarations: [],
    }) as unknown as PiRunState
  assert.equal(buildPiAgentConfiguration(state(undefined), []).initialState?.thinkingLevel, 'high')
  assert.equal(buildPiAgentConfiguration(state('off'), []).initialState?.thinkingLevel, 'off')
  assert.equal(buildPiAgentConfiguration(state('low'), []).initialState?.thinkingLevel, 'low')

  const load = parseDto(PiLoadSchema, {
    model: route,
    reasoningEffort: 'off',
    context: '',
    entryMode: 'prompt',
    prompt: '',
    files: [],
    role: 'main',
    sessionId: 'session',
    turnId: 'turn',
    requestPrefix: 'prefix',
    capabilities: { skills: [], tools: [], enabled: [], pending: [], usedTools: [], usedSkills: [], discoveryCalls: 0, loadCalls: 0, contentBytes: 0 },
  })
  assert.equal(load.reasoningEffort, 'off')
  assert.deepEqual(load.model?.reasoningCapability, route.reasoningCapability)
  const credential = parseDto(PiCredentialSchema, { model: route, reasoningEffort: 'off', kind: 'credentials', key: 'sk-test', text: '', stop: false, isError: false })
  assert.equal(credential.reasoningEffort, 'off')

  const task = snapshotTaskModelRoutes({ children: [], agent: { requestModel: route } } as unknown as TaskState)
  const savedRoute = task.agent?.requestModel
  assert.equal(savedRoute && 'baseURL' in savedRoute, false)
  assert.equal(savedRoute?.reasoningCapability?.default, 'high')
  assert.deepEqual(savedRoute?.reasoningCapability?.map, route.reasoningCapability?.map)
  assert.equal(sameModelRoute(route, savedRoute), true)

  const { reasoningCapability: _capability, ...unresolvedRoute } = route
  const unresolvedTask = snapshotTaskModelRoutes({ children: [], agent: { requestModel: unresolvedRoute } } as unknown as TaskState)
  assert.equal(sameModelRoute(route, unresolvedTask.agent?.requestModel), false, 'snapshots without the resolved capability do not match a model with one')
})

test('runtime stream model keeps default selection distinct from explicit off through Pi adapters', async (): Promise<void> => {
  const route: ModelRoute = {
    provider: 'local',
    id: 'router/model',
    name: 'Router Model',
    contextWindow: 128000,
    maxTokens: 4096,
    input: ['text'],
    reasoning: true,
    reasoningCapability: {
      levels: ['off', 'medium'],
      map: { off: 'none', minimal: null, low: null, medium: 'medium', high: null, xhigh: null, max: null },
    },
    baseURL: 'https://openrouter.ai/api/v1',
    api: 'openai-completions',
  }
  const capture = async (effort: PiThinkingLevel | undefined, modelRoute = route): Promise<Record<string, unknown>> => {
    let payload: Record<string, unknown> | undefined
    const controller = new AbortController()
    const stream = openAICompletionsApi().streamSimple(runtimeStreamModel(modelRoute, effort), { messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }], timestamp: 1 }] } as never, {
      apiKey: 'test',
      maxRetries: 0,
      signal: controller.signal,
      ...(effort && effort !== 'off' ? { reasoning: effort } : {}),
      fetch: async (_input, init) => {
        payload = JSON.parse(String(init?.body)) as Record<string, unknown>
        controller.abort()
        return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
    })
    void stream.result().catch((): void => {})
    for (let attempt = 0; attempt < 100 && payload === undefined; attempt++) await new Promise((resolve) => setTimeout(resolve, 1))
    assert.ok(payload, 'Pi adapter must issue the request')
    return payload
  }
  const defaultPayload = await capture(undefined)
  assert.equal('reasoning' in defaultPayload, false, 'provider default must not send an explicit off field')
  assert.equal('reasoning_effort' in defaultPayload, false)
  const offPayload = await capture('off')
  assert.deepEqual(offPayload.reasoning, { effort: 'none' })
  const mediumPayload = await capture('medium')
  assert.deepEqual(mediumPayload.reasoning, { effort: 'medium' })

  const mandatoryRoute: ModelRoute = {
    ...route,
    reasoningCapability: {
      levels: ['medium', 'high'],
      map: { off: null, minimal: null, low: null, medium: 'medium', high: 'high', xhigh: null, max: null },
    },
  }
  assert.equal('reasoning' in (await capture(undefined, mandatoryRoute)), false)
})

test('runtime models apply matching Pi catalog compat to real adapter payloads', async (): Promise<void> => {
  const context = { messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }], timestamp: 1 }] } as never
  const compatOf = (route: ModelRoute) => runtimeModel(route).compat as { forceAdaptiveThinking?: boolean; thinkingFormat?: string; supportsReasoningEffort?: boolean } | undefined
  const captureCompletions = async (route: ModelRoute, effort: PiThinkingLevel | undefined): Promise<Record<string, unknown>> =>
    await captureModelPayload((responseFetch, signal) => {
      const stream = openAICompletionsApi().streamSimple(runtimeStreamModel(route, effort), context, {
        apiKey: 'test',
        maxRetries: 0,
        signal,
        ...(effort && effort !== 'off' ? { reasoning: effort } : {}),
        fetch: responseFetch,
      })
      void stream.result().catch((): void => {})
    })

  const anthropicRoute: ModelRoute = {
    provider: 'anthropic',
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    contextWindow: 200000,
    maxTokens: 8192,
    input: ['text', 'image'],
    reasoning: true,
    reasoningCapability: {
      levels: ['high', 'max'],
      map: { off: null, minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: 'max' },
    },
    baseURL: 'https://api.anthropic.com/v1',
    api: 'anthropic-messages',
  }
  assert.equal(compatOf(anthropicRoute)?.forceAdaptiveThinking, true)
  for (const effort of ['high', 'max'] as const) {
    const payload = await captureModelPayload((responseFetch, signal) => {
      const stream = anthropicMessagesApi().streamSimple(runtimeStreamModel(anthropicRoute, effort), context, {
        apiKey: 'test',
        maxRetries: 0,
        signal,
        reasoning: effort,
        fetch: responseFetch,
      })
      void stream.result().catch((): void => {})
    })
    const thinking = payload.thinking as Record<string, unknown>
    assert.equal(thinking.type, 'adaptive')
    assert.equal('budget_tokens' in thinking, false)
    assert.deepEqual(payload.output_config, { effort })
  }

  const moonshotRoute: ModelRoute = {
    provider: 'moonshotai',
    id: 'kimi-k2.6',
    name: 'Kimi K2.6',
    contextWindow: 262144,
    maxTokens: 8192,
    input: ['text'],
    reasoning: true,
    reasoningCapability: {
      levels: ['off', 'low', 'medium', 'high'],
      map: { minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null },
    },
    baseURL: 'https://api.moonshot.ai/v1',
    api: 'openai-completions',
  }
  assert.equal(compatOf(moonshotRoute)?.thinkingFormat, 'deepseek')
  assert.equal(compatOf(moonshotRoute)?.supportsReasoningEffort, false)
  const moonshotHigh = await captureCompletions(moonshotRoute, 'high')
  assert.deepEqual(moonshotHigh.thinking, { type: 'enabled' })
  assert.equal('reasoning_effort' in moonshotHigh, false)
  const moonshotOff = await captureCompletions(moonshotRoute, 'off')
  assert.deepEqual(moonshotOff.thinking, { type: 'disabled' })

  const zaiRoute: ModelRoute = {
    provider: 'zai-coding-cn',
    id: 'glm-5.3',
    name: 'GLM-5.3',
    contextWindow: 1000000,
    maxTokens: 131072,
    input: ['text'],
    reasoning: true,
    reasoningCapability: {
      levels: ['low', 'high', 'max'],
      map: { off: null, minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' },
    },
    baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4',
    api: 'openai-completions',
  }
  assert.equal(compatOf(zaiRoute)?.thinkingFormat, 'zai')
  assert.equal(compatOf(zaiRoute)?.supportsReasoningEffort, true)
  assert.equal(compatOf({ ...zaiRoute, baseURL: 'https://proxy.invalid/v1' })?.supportsReasoningEffort, true)
  const zaiHigh = await captureCompletions(zaiRoute, 'high')
  assert.deepEqual(zaiHigh.thinking, { type: 'enabled', clear_thinking: false })
  assert.equal(zaiHigh.reasoning_effort, 'high')

  assert.equal(runtimeModel({ ...anthropicRoute, provider: 'custom', baseURL: 'https://relay.example.invalid/v1' }).compat, undefined)
  assert.equal(runtimeModel({ ...anthropicRoute, api: 'openai-completions' }).compat, undefined)
})

test('baseten thinkingFormat suppresses implicit chat_template_args disable for default but keeps off and explicit levels', async (): Promise<void> => {
  const context = { messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }], timestamp: 1 }] } as never
  const route: ModelRoute = {
    provider: 'baseten',
    id: 'zai-org/GLM-5.2',
    name: 'GLM 5.2',
    contextWindow: 1048576,
    maxTokens: 262144,
    input: ['text'],
    reasoning: true,
    reasoningCapability: {
      levels: ['off', 'high', 'max'],
      map: { off: 'none', minimal: null, low: null, medium: null, high: 'high', xhigh: null, max: 'max' },
    },
    baseURL: 'https://inference.baseten.co/v1',
    api: 'openai-completions',
  }
  const compat = runtimeModel(route).compat as { thinkingFormat?: string; chatTemplateArgs?: Record<string, unknown> } | undefined
  assert.equal(compat?.thinkingFormat, 'baseten')
  assert.deepEqual(compat?.chatTemplateArgs, { enable_thinking: { $var: 'thinking.enabled' } })
  const capture = async (effort: PiThinkingLevel | undefined): Promise<Record<string, unknown>> =>
    await captureModelPayload((responseFetch, signal) => {
      const stream = openAICompletionsApi().streamSimple(runtimeStreamModel(route, effort), context, {
        apiKey: 'test',
        maxRetries: 0,
        signal,
        ...(effort && effort !== 'off' ? { reasoning: effort } : {}),
        fetch: responseFetch,
      })
      void stream.result().catch((): void => {})
    })
  const defaultPayload = await capture(undefined)
  assert.equal('chat_template_args' in defaultPayload, false, 'default selection must not send enable_thinking=false')
  assert.equal('reasoning_effort' in defaultPayload, false)
  const offPayload = await capture('off')
  assert.deepEqual(offPayload.chat_template_args, { enable_thinking: false })
  assert.equal(offPayload.reasoning_effort, 'none')
  const highPayload = await capture('high')
  assert.deepEqual(highPayload.chat_template_args, { enable_thinking: true })
  assert.equal(highPayload.reasoning_effort, 'high')
})

test('non-OpenRouter openai-completions explicit off emits a closable mapping when map.off is omitted', async (): Promise<void> => {
  const context = { messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }], timestamp: 1 }] } as never
  const route: ModelRoute = {
    provider: 'custom',
    id: 'custom-reasoner',
    name: 'Custom Reasoner',
    contextWindow: 128000,
    maxTokens: 4096,
    input: ['text'],
    reasoning: true,
    reasoningCapability: {
      levels: ['off', 'low', 'high'],
      map: { minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: null },
    },
    baseURL: 'https://api.example.invalid/v1',
    api: 'openai-completions',
  }
  const capture = async (effort: PiThinkingLevel | undefined): Promise<Record<string, unknown>> =>
    await captureModelPayload((responseFetch, signal) => {
      const stream = openAICompletionsApi().streamSimple(runtimeStreamModel(route, effort), context, {
        apiKey: 'test',
        maxRetries: 0,
        signal,
        ...(effort && effort !== 'off' ? { reasoning: effort } : {}),
        fetch: responseFetch,
      })
      void stream.result().catch((): void => {})
    })
  assert.equal((await capture('off')).reasoning_effort, 'none')
  assert.equal('reasoning_effort' in (await capture(undefined)), false)
  assert.equal((await capture('high')).reasoning_effort, 'high')
})

test('model reasoning capability schema enforces cross-field invariants while unresolved capability remains valid', (): void => {
  const base = { id: 'model-a', name: 'Model A', contextWindow: 4096, maxTokens: 256, input: ['text'] as const, reasoning: true }
  assert.doesNotThrow(() => parseDto(ModelDefinitionSchema, base))
  assert.doesNotThrow(() => parseDto(ModelDefinitionSchema, { ...base, reasoning: false }))
  const capability: ModelReasoningCapability = {
    levels: ['off', 'low'],
    map: { off: 'none', minimal: null, low: 'low', medium: null, high: null, xhigh: null, max: null },
    default: 'low',
  }
  assert.doesNotThrow(() => parseDto(ModelDefinitionSchema, { ...base, reasoningCapability: capability }))
  assert.throws(() => parseDto(ModelDefinitionSchema, { ...base, reasoningCapability: { ...capability, default: 'high' } }), /Invalid request or response/)
  assert.throws(() => parseDto(ModelDefinitionSchema, { ...base, reasoningCapability: { ...capability, map: { ...capability.map, low: null } } }), /Invalid request or response/)
  assert.throws(
    () =>
      parseDto(ModelDefinitionSchema, {
        ...base,
        reasoningCapability: { levels: ['low'], map: { off: null, low: 'low', medium: null, high: null, xhigh: null, max: null } },
      }),
    /Invalid request or response/,
  )
  assert.throws(() => parseDto(ModelDefinitionSchema, { ...base, reasoning: false, reasoningCapability: capability }), /Invalid request or response/)
})
