/**
 * Module: renderer/settings/model-status
 * Responsibility: protocol and provider connection summaries derived from the local model snapshot.
 * Boundary: pure presentation labels; IPC and catalog refresh state stay in their owning modules.
 */
import type { ModelProvider, ModelProviderView } from '@workspace/shared/capabilities'

export type ProviderStatusTone = 'muted' | 'attention' | 'error'

/** Compact protocol label for provider rows and detail headings. */
export const modelApiLabel = (api: ModelProvider['api']): string => {
  if (api === 'openai-responses') return 'Responses API'
  if (api === 'anthropic-messages') return 'Messages API'
  return 'OpenAI 兼容'
}

/** One-line connection state that stays textual instead of relying on badges or color alone. */
export const providerStatusSummary = (provider: ModelProviderView): { label: string; tone: ProviderStatusTone } => {
  if (!provider.hasKey) return { label: '需要 API Key', tone: 'attention' }
  if (provider.catalog.status === 'error') return { label: '目录同步失败', tone: 'error' }
  if (provider.catalog.status === 'loading') return { label: '正在同步目录', tone: 'muted' }
  return { label: provider.catalog.models.length ? `已连接 · ${provider.catalog.models.length} 个模型` : '已连接', tone: 'muted' }
}

/** Reset key for catalog-local retry feedback whenever the published catalog snapshot changes. */
export const providerCatalogKey = (provider: ModelProviderView): string => [provider.id, provider.catalog.revision, provider.catalog.status, provider.catalog.updatedAt ?? ''].join(':')
