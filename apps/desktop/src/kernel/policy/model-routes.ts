/**
 * Module: kernel/policy/model-routes
 * Responsibility: pure model route/summary projection and shared provider diff formatting.
 * Boundary: depends only on shared DTOs and policy shared helpers; no runtime state.
 */
import type { ModelProvider, ModelProviderView, ModelRoute } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import { escapedText, modelSummaryRouteText, type ModelSummaryRoute } from './shared.ts'

const modelSummaryRoute = (providers: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[], target: { provider: string; model: string }): ModelSummaryRoute => {
  const provider = providers.find((row) => row.id === target.provider)
  return { provider: target.provider, model: target.model, ...(provider ? { baseURL: provider.baseURL, api: provider.api } : {}) }
}

const providerModelCompaction = (providers: readonly ModelProviderView[], providerId: string, modelId: string): ModelRoute['compaction'] => {
  const provider = providers.find((row) => row.id === providerId)
  return provider?.catalog.models.find((model) => model.id === modelId)?.compaction ?? provider?.models.find((model) => model.id === modelId)?.compaction
}

/** Resolve the effective summary model route for a configured model. */
export const modelSummary = (providers: readonly ModelProviderView[], model: { provider: string; id: string; compaction?: ModelRoute['compaction'] }): ModelSummaryRoute => {
  const compaction = model.compaction ?? providerModelCompaction(providers, model.provider, model.id)
  return modelSummaryRoute(providers, compaction?.summaryTarget ?? { provider: model.provider, model: model.id })
}

/** Project a provider view and model into a stable route state for binding comparisons. */
export const modelRouteState = (
  providers: readonly ModelProviderView[],
  model: { provider: string; id: string; baseURL: string; api: string; compaction?: ModelRoute['compaction'] },
): { provider: string; model: string; baseURL: string; api: string; summary: ModelSummaryRoute } => ({
  provider: model.provider,
  model: model.id,
  baseURL: model.baseURL,
  api: model.api,
  summary: modelSummary(providers, model),
})

/** Stable model route state used in guarded operation bindings. */
export type ModelRouteState = ReturnType<typeof modelRouteState>

/** Summary target model identity resolved for an endpoint change. */
export interface SummaryRouteReference {
  provider: string
  model: string
  targetModel: string
}

/** Format the model and endpoint lines shown in real-model confirmation details. */
export const realModelRouteDetailLines = (input: { model?: string; baseURL?: string; summary?: ModelSummaryRoute }): string[] => [
  `模型：${escapedText(input.model ?? '已配置的默认模型')}`,
  `模型端点：${escapedText(input.baseURL ?? '由当前模型配置解析')}`,
  ...(input.summary ? [`摘要模型端点：${modelSummaryRouteText(input.summary)}`] : []),
]

type ModelDefinition = ModelProvider['models'][number]

/** Serialize the summary targets of a provider's models for stable equality checks. */
export const providerSummaryTargets = (models: readonly ModelDefinition[]): string =>
  canonicalJson(models.flatMap((model) => (model.compaction?.summaryTarget ? [[model.id, model.compaction.summaryTarget.provider, model.compaction.summaryTarget.model]] : [])))

/** Format summary route lines for each model that overrides the provider's default target. */
export const providerSummaryLines = (models: readonly ModelDefinition[], providers: readonly Pick<ModelProvider, 'id' | 'baseURL' | 'api'>[]): string[] =>
  models.flatMap((model) => {
    const target = model.compaction?.summaryTarget
    return target ? [`- ${escapedText(model.id)} → ${modelSummaryRouteText(modelSummaryRoute(providers, target))}`] : []
  })
