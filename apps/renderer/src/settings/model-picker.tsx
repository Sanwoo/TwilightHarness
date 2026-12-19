import type { ModelProviderView, ModelSelection } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { FieldGroup } from '@workspace/ui/components/field'
import { useId, useState, type ReactElement, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { acceptModelCatalogChange, useLocalView } from '../app/local-state.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { useModelCatalogRefresh, useModelSelectionChooser } from './model-picker-state.ts'
import { ModelPickerControls } from './model-picker-parts.tsx'

const CatalogStatus = ({ provider, children }: { provider: ModelProviderView; children?: ReactNode }): ReactElement | null => {
  const [error, setError] = useState('')
  const catalog = provider.catalog
  if (catalog.status === 'disabled') return null
  return (
    <div className="model-catalog-status" aria-label={`${provider.name} 模型目录`}>
      <span role="status" className="model-catalog-summary">
        {provider.name} · {catalog.status === 'loading' ? '正在刷新…' : catalog.status === 'error' ? '刷新失败' : catalog.status === 'idle' ? '尚未读取目录' : '目录已更新'}
        {children}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={catalog.status === 'loading'}
        onClick={(): void => {
          const snapshot = useLocalView.getState().snapshot
          if (!snapshot) return
          setError('')
          void desktopClient
            .getModelCatalog({ scopeId: snapshot.scopeId, generation: snapshot.generation, providerId: provider.id, refresh: true })
            .then(acceptModelCatalogChange)
            .catch((): void => setError('目录刷新未完成，请重试。'))
        }}
        aria-label={`刷新 ${provider.name} 模型目录`}
      >
        {catalog.status === 'error' ? '重试' : '刷新目录'}
      </Button>
      {catalog.error || error ? (
        <span role="alert">
          {catalog.error ?? error}
          {catalog.updatedAt !== null ? ' 已保留上次成功目录。' : ''}
        </span>
      ) : null}
    </div>
  )
}

/** Full catalog diagnostics and manual refresh live alongside provider configuration. */
export const ModelCatalogs = (): ReactElement => {
  const providers = useLocalView((state) => state.snapshot?.models.providers)
  return (
    <div className="model-catalogs">
      {providers?.map((provider) => (
        <CatalogStatus key={provider.id} provider={provider}>
          {provider.catalog.updatedAt !== null ? ` · 最后更新 ${new Date(provider.catalog.updatedAt).toLocaleTimeString()}` : ''}
        </CatalogStatus>
      ))}
    </div>
  )
}

/** Conversation chrome only carries catalog work that needs attention. */
export const ModelCatalogAlerts = (): ReactElement | null => {
  const providers = useLocalView(useShallow((state) => state.snapshot?.models.providers.filter((provider) => provider.catalog.status === 'loading' || provider.catalog.status === 'error') ?? []))
  return providers.length ? (
    <div className="model-catalogs">
      {providers.map((provider) => (
        <CatalogStatus key={provider.id} provider={provider} />
      ))}
    </div>
  ) : null
}

export const ModelPicker = ({ task, showSettingsLink = true }: { task?: { task_id: string; model?: ModelSelection }; showSettingsLink?: boolean }): ReactElement | null => {
  const { pathname } = useLocation()
  const id = useId()
  const { models, scopeId, generation } = useLocalView(useShallow((state) => ({ models: state.snapshot?.models, scopeId: state.snapshot?.scopeId, generation: state.snapshot?.generation })))
  const providerIds =
    models?.providers
      .filter((provider) => provider.listing !== false)
      .map((provider) => provider.id)
      .join('\n') ?? ''
  useModelCatalogRefresh(scopeId, generation, providerIds)
  const { error, pending, setError, select } = useModelSelectionChooser(task, scopeId, generation)
  if (!models || !scopeId || generation === undefined) return null
  const options = models.providers.flatMap((provider) =>
    provider.catalog.models.map((model) => ({
      value: JSON.stringify([provider.id, model.id]),
      label: `${provider.name} / ${model.name}`,
      reasoning: model.reasoning,
      badge: model.badge,
      selection: { provider: provider.id, model: model.id },
    })),
  )
  const selected = task?.model ?? models.selection
  const value = selected ? JSON.stringify([selected.provider, selected.model]) : ''
  const available = options.find((option) => option.value === value)
  return (
    <FieldGroup className="model-picker">
      <ModelPickerControls
        id={id}
        pathname={pathname}
        showSettingsLink={showSettingsLink}
        value={value}
        available={available}
        options={options}
        selected={selected}
        pending={pending}
        providerIds={providerIds}
        scopeId={scopeId}
        generation={generation}
        setError={setError}
        onChoose={select}
      />
      {selected && !available ? (
        <p role="status" className="model-picker-notice">
          原模型 {selected.provider} / {selected.model} 不可用，请重新选择。
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="model-picker-notice">
          {error}
        </p>
      ) : null}
    </FieldGroup>
  )
}
