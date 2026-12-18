import type { ModelProviderView, ModelSelection } from '@workspace/shared'
import { Badge } from '@workspace/ui/components/badge'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useEffect, useId, useState, type ReactElement, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { acceptModelCatalogChange, refreshLocalView, useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { refreshWorkbench } from '../workbench/workbench-state.ts'

const reasoningEfforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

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
          void window
            .harness!.getModelCatalog({ scopeId: snapshot.scopeId, generation: snapshot.generation, providerId: provider.id, refresh: true })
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
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const providerIds =
    models?.providers
      .filter((provider) => provider.listing !== false)
      .map((provider) => provider.id)
      .join('\n') ?? ''
  useEffect((): void => {
    if (!scopeId || !generation || !providerIds) return
    providerIds.split('\n').forEach((providerId): void => {
      void window
        .harness!.getModelCatalog({ scopeId, generation, providerId })
        .then(acceptModelCatalogChange)
        .catch((): void => {})
    })
  }, [providerIds, scopeId, generation])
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
  const choose = async (selection: ModelSelection): Promise<void> => {
    setPending(true)
    setError('')
    const scope = { scopeId, generation }
    try {
      if (task) await window.harness!.selectTaskModel({ ...scope, taskId: task.task_id, expectedModel: task.model, selection })
      else await window.harness!.setDefaultModel({ ...scope, selection })
      await Promise.all([refreshLocalView(), refreshWorkbench(scope)])
    } catch (error: unknown) {
      setError(ipcErrorMessage(error, '模型选择未确认，请刷新后重试。'))
    } finally {
      setPending(false)
    }
  }
  return (
    <FieldGroup className="model-picker">
      <div className="model-picker-controls">
        <Field orientation="horizontal" className="model-picker-model">
          <FieldLabel htmlFor={`${id}-model`}>模型</FieldLabel>
          <Select
            value={available ? value : ''}
            disabled={pending || !options.length}
            onOpenChange={(open): void => {
              if (!open || !providerIds) return
              providerIds.split('\n').forEach((providerId): void => {
                void window
                  .harness!.getModelCatalog({ scopeId, generation, providerId })
                  .then(acceptModelCatalogChange)
                  .catch((): void => setError('模型目录读取未完成，请重试刷新。'))
              })
            }}
            onValueChange={(value): void => {
              const option = options.find((entry) => entry.value === value)
              if (option) void choose(option.selection)
            }}
          >
            <SelectTrigger id={`${id}-model`} aria-label="模型" size="sm">
              <SelectValue placeholder="选择模型" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                    {option.badge ? (
                      <Badge className="ml-2 align-middle" variant={option.badge.tone === 'danger' ? 'destructive' : 'secondary'}>
                        {option.badge.text}
                      </Badge>
                    ) : null}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {available?.reasoning && selected ? (
          <Field orientation="horizontal" className="model-picker-reasoning">
            <FieldLabel htmlFor={`${id}-reasoning`}>推理强度</FieldLabel>
            <Select
              value={selected.reasoningEffort ?? 'off'}
              disabled={pending}
              onValueChange={(value): void => {
                const effort = reasoningEfforts.find((effort) => effort === value)
                void choose(effort && effort !== 'off' ? { ...selected, reasoningEffort: effort } : { provider: selected.provider, model: selected.model })
              }}
            >
              <SelectTrigger id={`${id}-reasoning`} aria-label="推理强度" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {reasoningEfforts.map((effort) => (
                    <SelectItem key={effort} value={effort}>
                      {effort === 'off' ? '默认' : effort}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        ) : null}
        {showSettingsLink ? (
          <Link className="model-picker-settings" viewTransition={pathname !== '/settings'} to="/settings?tab=models">
            配置模型与 Key
          </Link>
        ) : null}
      </div>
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
