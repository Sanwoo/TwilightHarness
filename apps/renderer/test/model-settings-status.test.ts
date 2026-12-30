import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ModelProviderView } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { hasAvailableModel, hasModelProvider, hasUsableModel, unavailableModelReason } from '../src/settings/model-readiness.ts'
import { modelApiLabel, providerCatalogKey, providerStatusSummary } from '../src/settings/model-status.ts'
import { availableModelSelection, scheduleModelOptions } from '../src/automation/schedule-utils.ts'

const model: ModelProviderView['catalog']['models'][number] = { id: 'gpt', name: 'GPT', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }

const provider = (overrides: Partial<ModelProviderView> = {}): ModelProviderView => ({
  id: 'openai',
  name: 'OpenAI',
  baseURL: 'https://api.openai.com/v1',
  api: 'openai-responses',
  hasKey: true,
  models: [],
  catalog: { revision: 1, status: 'ready', updatedAt: 1, error: null, models: [model] },
  ...overrides,
})

const models = (providers: ModelProviderView[], selection: LocalSnapshot['models']['selection']): LocalSnapshot['models'] => ({ providers, selection })

test('model readiness distinguishes a missing key, missing provider and stale selected model', (): void => {
  assert.equal(hasModelProvider(models([], null)), false)
  assert.equal(hasAvailableModel(models([], null)), false)
  assert.equal(hasAvailableModel(models([provider()], null)), true)
  assert.equal(hasAvailableModel(models([provider({ hasKey: false })], null)), false)
  assert.equal(hasAvailableModel(models([provider({ catalog: { revision: 1, status: 'ready', updatedAt: 1, error: null, models: [] } })], null)), false)
  assert.equal(hasUsableModel(models([provider()], { provider: 'openai', model: 'gpt' })), true)
  assert.equal(hasUsableModel(models([provider()], null)), false)
  assert.equal(hasUsableModel(models([provider({ catalog: { revision: 1, status: 'ready', updatedAt: 1, error: null, models: [] } })], { provider: 'openai', model: 'gpt' })), false)

  assert.equal(unavailableModelReason(models([provider({ hasKey: false, name: 'Anthropic', id: 'anthropic' })], null)), 'Anthropic 缺少 API Key。')
  assert.equal(unavailableModelReason(models([provider()], null)), '尚未选择模型，请在输入框选择可用模型。')
  assert.equal(unavailableModelReason(models([provider()], { provider: 'removed', model: 'gpt' })), '所选模型所属的服务已移除，请重新选择。')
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
  assert.equal(unavailableModelReason(models([provider({ catalog: { revision: 1, status: 'loading', updatedAt: null, error: null, models: [] } })], null)), '模型目录尚未就绪，请刷新后重试。')
  assert.equal(unavailableModelReason(models([provider({ catalog: { revision: 1, status: 'error', updatedAt: null, error: '失败', models: [] } })], null)), '模型目录同步失败，请刷新后重试。')
  assert.equal(
    unavailableModelReason(models([provider({ catalog: { revision: 1, status: 'ready', updatedAt: 1, error: null, models: [] } })], null)),
    '模型目录中暂无可用模型，请刷新模型目录或手动添加模型。',
  )
  assert.equal(unavailableModelReason(models([], null)), '请先配置模型服务。')
})

test('catalog status gates readiness even when previous models remain', (): void => {
  const staleError = provider({ catalog: { revision: 2, status: 'error', updatedAt: 1, error: '失败', models: [model] } })
  const staleLoading = provider({ catalog: { revision: 2, status: 'loading', updatedAt: 1, error: null, models: [model] } })
  const staleIdle = provider({ catalog: { revision: 2, status: 'idle', updatedAt: 1, error: null, models: [model] } })
  const staleDisabled = provider({ catalog: { revision: 2, status: 'disabled', updatedAt: 1, error: null, models: [model] } })

  for (const stale of [staleError, staleLoading, staleIdle, staleDisabled]) {
    assert.equal(hasAvailableModel(models([stale], null)), false)
    assert.equal(hasUsableModel(models([stale], { provider: 'openai', model: 'gpt' })), false)
    assert.deepEqual(scheduleModelOptions(models([stale], null)), [])
    assert.equal(availableModelSelection(models([stale], null), { provider: 'openai', model: 'gpt' }), undefined)
  }
  assert.equal(unavailableModelReason(models([staleError], null)), '模型目录同步失败，请刷新后重试。')
  assert.equal(unavailableModelReason(models([staleError], { provider: 'openai', model: 'gpt' })), '模型目录同步失败，请刷新后重试。')
  assert.equal(unavailableModelReason(models([staleLoading], null)), '模型目录尚未就绪，请刷新后重试。')
  assert.equal(unavailableModelReason(models([staleLoading], { provider: 'openai', model: 'gpt' })), '模型目录尚未就绪，请刷新后重试。')
  assert.equal(unavailableModelReason(models([staleDisabled], null)), '模型目录尚未就绪，请刷新后重试。')

  assert.deepEqual(
    scheduleModelOptions(models([provider()], null)).map((option) => option.selection),
    [{ provider: 'openai', model: 'gpt' }],
  )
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
