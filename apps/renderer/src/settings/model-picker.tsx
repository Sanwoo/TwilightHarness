import { Link } from 'react-router'
import { useEffect, useState, type ReactElement } from 'react'
import type { ModelSelection, ModelProviderView } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@workspace/ui/components/select'
import { Badge } from '@workspace/ui/components/badge'
import { refreshLocalView, useLocalView, acceptModelCatalogChange } from '../app/local-state.ts'
import { refreshWorkbench } from '../app/workbench-state.ts'

const CatalogStatus = ({ provider }: { provider: ModelProviderView }): ReactElement | null => {
  const snapshot = useLocalView((state) => state.snapshot)
  const [error, setError] = useState('')
  const catalog = provider.catalog
  if (catalog.status === 'disabled') return null
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" aria-label={`${provider.name} 模型目录`}>
      <span role="status" className="text-muted-foreground">
        {provider.name} · {catalog.status === 'loading' ? '正在刷新…' : catalog.status === 'error' ? '刷新失败' : catalog.status === 'idle' ? '尚未读取目录' : '目录已更新'}
        {catalog.updatedAt !== null ? ` · 最后更新 ${new Date(catalog.updatedAt).toLocaleTimeString()}` : ''}
      </span>
      <Button
        variant="ghost"
        size="sm"
        disabled={catalog.status === 'loading'}
        onClick={(): void => {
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
        <span role="alert" className="text-destructive basis-full">
          {catalog.error ?? error}
          {catalog.updatedAt !== null ? ' 已保留上次成功目录。' : ''}
        </span>
      ) : null}
    </div>
  )
}

export const ModelPicker = ({ task }: { task?: { task_id: string; model?: ModelSelection } }): ReactElement | null => {
  const snapshot = useLocalView((state) => state.snapshot)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const providerIds =
    snapshot?.models.providers
      .filter((provider) => provider.listing !== false)
      .map((provider) => provider.id)
      .join('\n') ?? ''
  const scopeId = snapshot?.scopeId
  const generation = snapshot?.generation
  useEffect((): void => {
    if (!scopeId || !generation || !providerIds) return
    providerIds.split('\n').forEach((providerId): void => {
      void window
        .harness!.getModelCatalog({ scopeId, generation, providerId })
        .then(acceptModelCatalogChange)
        .catch((): void => {})
    })
  }, [providerIds, scopeId, generation])
  if (!snapshot) return null
  const options = (snapshot.models.providers ?? []).flatMap((provider) =>
    provider.catalog.models.map((model) => ({
      value: JSON.stringify([provider.id, model.id]),
      label: `${provider.name} / ${model.name}`,
      reasoning: model.reasoning,
      badge: model.badge,
      selection: { provider: provider.id, model: model.id },
    })),
  )
  const selected = task?.model ?? snapshot.models.selection
  const value = selected ? JSON.stringify([selected.provider, selected.model]) : ''
  const available = options.find((option) => option.value === value)
  const choose = async (selection: ModelSelection): Promise<void> => {
    setPending(true)
    setError('')
    const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
    try {
      if (task) await window.harness!.selectTaskModel({ ...scope, taskId: task.task_id, expectedModel: task.model, selection })
      else await window.harness!.setDefaultModel({ ...scope, selection })
      await refreshLocalView()
      await refreshWorkbench(scope)
    } catch {
      setError('模型选择未确认，请刷新后重试。')
    } finally {
      setPending(false)
    }
  }
  return (
    <FieldGroup className="gap-2">
      <Field>
        <FieldLabel>模型</FieldLabel>
        <Select
          value={available ? value : ''}
          disabled={pending || !options.length}
          onOpenChange={(open): void => {
            if (!open || !providerIds) return
            providerIds.split('\n').forEach((providerId): void => {
              void window
                .harness!.getModelCatalog({ scopeId: snapshot.scopeId, generation: snapshot.generation, providerId })
                .then(acceptModelCatalogChange)
                .catch((): void => setError('模型目录读取未完成，请重试刷新。'))
            })
          }}
          onValueChange={(value): void => {
            const option = options.find((entry) => entry.value === value)
            if (option) void choose(option.selection)
          }}
        >
          <SelectTrigger aria-label="模型" className="min-w-0">
            <SelectValue placeholder="选择模型" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                  {option.badge ? <Badge variant={option.badge.tone === 'danger' ? 'destructive' : 'secondary'}>{option.badge.text}</Badge> : null}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {selected && !available ? (
          <p role="status">
            原模型 {selected.provider} / {selected.model} 不可用，请重新选择。
          </p>
        ) : null}
      </Field>
      {available?.reasoning && selected ? (
        <Field>
          <FieldLabel>推理强度</FieldLabel>
          <Select
            value={selected.reasoningEffort ?? 'off'}
            disabled={pending}
            onValueChange={(value): void => {
              const effort = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].find((effort) => effort === value)
              if (effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'xhigh' || effort === 'max') void choose({ ...selected, reasoningEffort: effort })
              else void choose({ provider: selected.provider, model: selected.model })
            }}
          >
            <SelectTrigger aria-label="推理强度">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((effort) => (
                  <SelectItem key={effort} value={effort}>
                    {effort === 'off' ? '默认' : effort}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      {snapshot.models.providers.map((provider) => (
        <CatalogStatus key={provider.id} provider={provider} />
      ))}
      <Link className="text-sm underline" to="/settings?tab=models">
        配置模型与 Key
      </Link>
      {error ? <p role="alert">{error}</p> : null}
    </FieldGroup>
  )
}
