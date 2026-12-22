import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelProviderView } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { hasModelProvider, hasUsableModel, unavailableModelReason } from '../src/settings/model-readiness.ts'
import { modelApiLabel, providerCatalogKey, providerStatusSummary } from '../src/settings/model-status.ts'

const model: ModelProviderView['catalog']['models'][number] = { id: 'gpt', name: 'GPT', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }

const provider = (overrides: Partial<ModelProviderView> = {}): ModelProviderView => ({
  id: 'openai',
  name: 'OpenAI',
  baseURL: 'https://api.openai.com/v1',
  api: 'openai-responses',
  hasKey: true,
  persistence: 'protected',
  models: [],
  catalog: { revision: 1, status: 'ready', updatedAt: 1, error: null, models: [model] },
  ...overrides,
})

const models = (providers: ModelProviderView[], selection: LocalSnapshot['models']['selection']): LocalSnapshot['models'] => ({ providers, selection })

test('model readiness distinguishes a missing key, missing provider and stale selected model', (): void => {
  assert.equal(hasModelProvider(models([], null)), false)
  assert.equal(hasUsableModel(models([provider()], { provider: 'openai', model: 'gpt' })), true)
  assert.equal(hasUsableModel(models([provider({ catalog: { revision: 1, status: 'ready', updatedAt: 1, error: null, models: [] } })], { provider: 'openai', model: 'gpt' })), false)

  assert.equal(unavailableModelReason(models([provider({ hasKey: false, name: 'Anthropic', id: 'anthropic' })], null)), 'Anthropic 缺少 API Key。')
  assert.equal(unavailableModelReason(models([provider()], null)), '尚未选择默认模型，请选择一个可用模型。')
  assert.equal(unavailableModelReason(models([provider()], { provider: 'removed', model: 'gpt' })), '默认模型所属的服务已移除，请重新选择模型。')
  assert.equal(unavailableModelReason(models([provider({ hasKey: false })], { provider: 'openai', model: 'gpt' })), 'OpenAI 缺少 API Key。')
  assert.equal(
    unavailableModelReason(models([provider({ catalog: { revision: 1, status: 'loading', updatedAt: null, error: null, models: [] } })], { provider: 'openai', model: 'gpt' })),
    '模型目录尚未就绪，请刷新后重试。',
  )
  assert.equal(
    unavailableModelReason(models([provider({ catalog: { revision: 1, status: 'error', updatedAt: null, error: '失败', models: [] } })], { provider: 'openai', model: 'gpt' })),
    '模型目录同步失败，请刷新后重试。',
  )
  assert.equal(unavailableModelReason(models([provider()], { provider: 'openai', model: 'missing' })), '所选模型已不可用，请重新选择。')
})

test('model protocol and connection summaries stay specific without decorative statuses', (): void => {
  assert.equal(modelApiLabel('openai-responses'), 'Responses API')
  assert.equal(modelApiLabel('anthropic-messages'), 'Messages API')
  assert.equal(modelApiLabel('openai-completions'), 'OpenAI 兼容')

  assert.deepEqual(providerStatusSummary(provider({ hasKey: false })), { label: '需要 API Key', tone: 'attention' })
  assert.deepEqual(providerStatusSummary(provider({ catalog: { revision: 1, status: 'error', updatedAt: null, error: '失败', models: [] } })), { label: '目录同步失败', tone: 'error' })
  assert.deepEqual(providerStatusSummary(provider({ catalog: { revision: 1, status: 'loading', updatedAt: null, error: null, models: [] } })), { label: '正在同步目录', tone: 'muted' })
  assert.deepEqual(providerStatusSummary(provider()), { label: '已连接 · 1 个模型', tone: 'muted' })
  assert.deepEqual(providerStatusSummary(provider({ catalog: { revision: 1, status: 'disabled', updatedAt: null, error: null, models: [] } })), { label: '已连接', tone: 'muted' })
  assert.equal(providerCatalogKey(provider()), 'openai:1:ready:1')
  assert.notEqual(providerCatalogKey(provider({ catalog: { revision: 2, status: 'ready', updatedAt: 1, error: null, models: [model] } })), providerCatalogKey(provider()))
})
