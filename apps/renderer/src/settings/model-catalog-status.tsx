/**
 * Module: settings/model-catalog-status
 * Responsibility: provider catalog status summaries and inline retry controls for settings and conversation alerts.
 * Boundary: presentational catalog state; IPC refresh calls stay in this small status component.
 */
import { useState, type ReactElement } from 'react'
import type { ModelProviderView } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { RefreshCw } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { acceptModelCatalogChange, useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { providerCatalogKey } from './model-status.ts'

const catalogLabel = (provider: ModelProviderView, error: string): string => {
  const catalog = provider.catalog
  if (error) return '刷新未完成'
  if (catalog.status === 'loading') return '正在刷新目录…'
  if (catalog.status === 'error') return '目录刷新失败'
  if (catalog.status === 'idle') return '尚未读取模型目录'
  if (catalog.updatedAt !== null) return `已同步 ${provider.catalog.models.length} 个模型`
  return '目录已更新'
}

/** Full catalog diagnostics and manual refresh for the selected provider in settings. */
export const ProviderCatalogStatus = ({ provider }: { provider: ModelProviderView }): ReactElement | null => {
  const [error, setError] = useState('')
  const catalog = provider.catalog
  if (catalog.status === 'disabled') return null
  const refresh = (): void => {
    const snapshot = useLocalView.getState().snapshot
    if (!snapshot) return
    setError('')
    void desktopClient
      .getModelCatalog({ scopeId: snapshot.scopeId, generation: snapshot.generation, providerId: provider.id, refresh: true })
      .then(acceptModelCatalogChange)
      .catch((): void => setError('目录刷新未完成，请重试。'))
  }
  return (
    <div className="provider-catalog-status" aria-label={`${provider.name} 模型目录`}>
      <div className="provider-catalog-summary">
        <span role="status">{catalogLabel(provider, error)}</span>
        {catalog.updatedAt !== null ? <span className="model-catalog-time">最后更新 {new Date(catalog.updatedAt).toLocaleTimeString()}</span> : null}
      </div>
      <Button type="button" variant="ghost" size="sm" className="model-text-action" disabled={catalog.status === 'loading'} onClick={refresh} aria-label={`刷新 ${provider.name} 模型目录`}>
        <RefreshCw aria-hidden="true" />
        <span>{catalog.status === 'error' ? '重试' : '刷新'}</span>
      </Button>
      {catalog.error || error ? (
        <p role="alert" className="provider-catalog-error">
          {catalog.error ?? error}
          {catalog.updatedAt !== null ? ' 已保留上次成功目录。' : ''}
        </p>
      ) : null}
    </div>
  )
}

/** Conversation chrome only carries catalog work that needs attention. */
export const ModelCatalogAlerts = (): ReactElement | null => {
  const providers = useLocalView(useShallow((state) => state.snapshot?.models.providers.filter((provider) => provider.catalog.status === 'loading' || provider.catalog.status === 'error') ?? []))
  return providers.length ? (
    <div className="model-catalog-alerts">
      {providers.map((provider) => (
        <ProviderCatalogStatus key={providerCatalogKey(provider)} provider={provider} />
      ))}
    </div>
  ) : null
}
