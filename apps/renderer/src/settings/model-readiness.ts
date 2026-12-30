/**
 * Module: settings/model-readiness
 * Responsibility: shared derived model readiness checks for onboarding and task creation.
 * Boundary: pure renderer-side derivation; main process remains the authority for task creation.
 */
import type { LocalSnapshot } from '@workspace/shared/shell'

type ModelSettings = LocalSnapshot['models']
type ModelProviderView = NonNullable<ModelSettings>['providers'][number]

/** Only a provider with a saved key and a ready catalog exposes selectable models. */
export const providerModelsReady = (provider: ModelProviderView): boolean => provider.hasKey && provider.catalog.status === 'ready'
const catalogPending = (provider: ModelProviderView): boolean => provider.catalog.status === 'loading' || provider.catalog.status === 'idle' || provider.catalog.status === 'disabled'

/** A provider with a saved key and a ready catalog exposes models, so the composer can offer a model chooser. */
export const hasAvailableModel = (models: ModelSettings | undefined): boolean => !!models?.providers.some((provider) => providerModelsReady(provider) && provider.catalog.models.length > 0)

/** A model is usable only when the selected provider still has a key, a ready catalog and the selected model. */
export const hasUsableModel = (models: ModelSettings | undefined): boolean => {
  const selection = models?.selection
  return (
    !!selection && !!models?.providers.some((provider) => provider.id === selection.provider && providerModelsReady(provider) && provider.catalog.models.some((model) => model.id === selection.model))
  )
}

/** Distinguish first-run onboarding from a partially configured provider when explaining what is missing. */
export const hasModelProvider = (models: ModelSettings | undefined): boolean => (models?.providers.length ?? 0) > 0

/** Explain the most specific missing or stale model setting while no usable model is selected. */
export const unavailableModelReason = (models: ModelSettings | undefined): string => {
  const selection = models?.selection
  if (selection) {
    const provider = models?.providers.find((candidate) => candidate.id === selection.provider)
    if (!provider) return '所选模型所属的服务已移除，请重新选择。'
    if (!provider.hasKey) return `${provider.name || provider.id} 缺少 API Key。`
    if (catalogPending(provider)) return '模型目录尚未就绪，请刷新后重试。'
    if (provider.catalog.status === 'error') return '模型目录同步失败，请刷新后重试。'
    return '所选模型已不可用，请重新选择。'
  }
  if (hasAvailableModel(models)) return '尚未选择模型，请在输入框选择可用模型。'
  const providers = models?.providers ?? []
  const providerWithoutKey = providers.find((provider) => !provider.hasKey)
  if (providerWithoutKey) return `${providerWithoutKey.name || providerWithoutKey.id} 缺少 API Key。`
  if (providers.some(catalogPending)) return '模型目录尚未就绪，请刷新后重试。'
  if (providers.some((provider) => provider.catalog.status === 'error')) return '模型目录同步失败，请刷新后重试。'
  if (providers.length) return '模型目录中暂无可用模型，请刷新模型目录或手动添加模型。'
  return '请先配置模型服务。'
}
