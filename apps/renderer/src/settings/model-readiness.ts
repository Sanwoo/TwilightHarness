/**
 * Module: settings/model-readiness
 * Responsibility: shared derived model readiness checks for onboarding and task creation.
 * Boundary: pure renderer-side derivation; main process remains the authority for task creation.
 */
import type { LocalSnapshot } from '@workspace/shared/shell'

type ModelSettings = LocalSnapshot['models']

/** A model is usable only when the selected provider still has a key and exposes the selected catalog model. */
export const hasUsableModel = (models: ModelSettings | undefined): boolean => {
  const selection = models?.selection
  return !!selection && !!models?.providers.some((provider) => provider.id === selection.provider && provider.hasKey && provider.catalog.models.some((model) => model.id === selection.model))
}

/** Distinguish first-run onboarding from a partially configured provider when explaining what is missing. */
export const hasModelProvider = (models: ModelSettings | undefined): boolean => (models?.providers.length ?? 0) > 0

/** Explain the most specific missing or stale model setting while the selected model is unusable. */
export const unavailableModelReason = (models: ModelSettings | undefined): string => {
  const selection = models?.selection
  if (selection) {
    const provider = models?.providers.find((candidate) => candidate.id === selection.provider)
    if (!provider) return '默认模型所属的服务已移除，请重新选择模型。'
    if (!provider.hasKey) return `${provider.name || provider.id} 缺少 API Key。`
    if (provider.catalog.status === 'loading' || provider.catalog.status === 'idle') return '模型目录尚未就绪，请刷新后重试。'
    if (provider.catalog.status === 'error') return '模型目录同步失败，请刷新后重试。'
    return '所选模型已不可用，请重新选择。'
  }
  const providerWithoutKey = models?.providers.find((provider) => !provider.hasKey)
  if (providerWithoutKey) return `${providerWithoutKey.name || providerWithoutKey.id} 缺少 API Key。`
  return '尚未选择默认模型，请选择一个可用模型。'
}
