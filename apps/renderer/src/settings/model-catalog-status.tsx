/**
 * Module: settings/model-catalog-status
 * Responsibility: provider catalog status summaries and inline retry controls for settings and conversation alerts.
 * Boundary: presentational catalog state; IPC refresh calls stay in this small status component.
 */
import { useState, type ReactElement } from 'react'
import type { ModelProviderView } from '@workspace/shared/capabilities'
import { RefreshCw } from 'lucide-react'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { useShallow } from 'zustand/react/shallow'
import { acceptModelCatalogChange, useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { providerCatalogKey } from './model-status.ts'
import { SettingsTextButton } from './settings-feedback.tsx'

const catalogLabel = (provider: ModelProviderView, error: string): string => {
  const catalog = provider.catalog
  if (error) return '刷新失败'
  if (catalog.status === 'error') return '目录刷新失败'
  if (catalog.status === 'idle' || catalog.status === 'disabled') return '尚未读取模型目录'
  if (catalog.updatedAt !== null) return `已同步 ${catalog.models.length} 个模型`
  return '目录已更新'
}

/** Full catalog diagnostics and manual refresh for the selected provider in settings. */
export const ProviderCatalogStatus = ({ provider }: { provider: ModelProviderView }): ReactElement | null => {
  const [error, setError] = useState('')
  const catalog = provider.catalog
  const refresh = (): void => {
    const snapshot = useLocalView.getState().snapshot
    if (!snapshot) return
    setError('')
    void desktopClient
      .getModelCatalog({ scopeId: snapshot.scopeId, generation: snapshot.generation, providerId: provider.id, refresh: true })
      .then(acceptModelCatalogChange)
      .catch((failure: unknown): void => setError(`模型目录刷新失败：${ipcErrorMessage(failure, '请重试。')}`))
  }
  return (
    <div className="provider-catalog-status" aria-label={`${provider.name} 模型目录`}>
      <div className="provider-catalog-summary">
        {catalog.status === 'loading' && !error ? (
          <Skeleton className="h-4 w-28" role="status" aria-busy="true" aria-label={`${provider.name} 模型目录正在刷新`} />
        ) : (
          <span role="status">{catalogLabel(provider, error)}</span>
        )}
        {catalog.updatedAt !== null ? <span className="model-catalog-time">最后更新 {new Date(catalog.updatedAt).toLocaleTimeString()}</span> : null}
      </div>
      <SettingsTextButton disabled={catalog.status === 'loading'} onClick={refresh} aria-label={`刷新 ${provider.name} 模型目录`}>
        <RefreshCw aria-hidden="true" />
        <span>{catalog.status === 'error' ? '重试' : '刷新'}</span>
      </SettingsTextButton>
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
