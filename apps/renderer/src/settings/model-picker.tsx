/**
 * Module: renderer/settings/model-picker
 * Responsibility: model selection and reasoning effort picker backed by provider model catalogs.
 * Boundary: reads local model snapshot and owns selection IPC; presentational controls live in model-picker-parts.
 */
import type { ModelSelection } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { useMemo, type ReactElement } from 'react'
import { useLocation } from 'react-router'
import { useShallow } from 'zustand/react/shallow'
import { useLocalView } from '../app/local-state.ts'
import { useModelCatalogRefresh, useModelSelectionChooser } from './model-picker-state.ts'
import { ModelPickerControls, type ModelPickerOption } from './model-picker-parts.tsx'

const buildModelOptions = (models: LocalSnapshot['models'] | undefined): ModelPickerOption[] =>
  models?.providers.flatMap((provider) =>
    provider.catalog.models.map((model) => ({
      value: JSON.stringify([provider.id, model.id]),
      label: `${provider.name} / ${model.name}`,
      providerId: provider.id,
      providerName: provider.name,
      modelName: model.name,
      reasoning: model.reasoning,
      ...(model.badge ? { badge: model.badge } : {}),
      selection: { provider: provider.id, model: model.id },
    })),
  ) ?? []

const refreshableProviderIds = (models: LocalSnapshot['models'] | undefined): string =>
  models?.providers
    .filter((provider) => provider.listing !== false)
    .map((provider) => provider.id)
    .join('\n') ?? ''

const ModelPickerNotices = ({ selected, unavailable, error }: { selected: ModelSelection | null; unavailable: boolean; error: string }): ReactElement => (
  <>
    {selected && unavailable ? (
      <p role="status" className="model-picker-notice">
        原模型 {selected.provider} / {selected.model} 不可用，请重新选择。
      </p>
    ) : null}
    {error ? (
      <p role="alert" className="model-picker-notice">
        {error}
      </p>
    ) : null}
  </>
)

/** Model chooser for task headers, the new-task composer and the settings default-model card. */
export const ModelPicker = ({ task, showSettingsLink = true }: { task?: { task_id: string; model?: ModelSelection }; showSettingsLink?: boolean }): ReactElement | null => {
  const { pathname } = useLocation()
  const { models, scopeId, generation } = useLocalView(useShallow((state) => ({ models: state.snapshot?.models, scopeId: state.snapshot?.scopeId, generation: state.snapshot?.generation })))
  const options = useMemo(() => buildModelOptions(models), [models])
  const providerIds = refreshableProviderIds(models)
  useModelCatalogRefresh(scopeId, generation, providerIds)
  const { error, pending, setError, select } = useModelSelectionChooser(task, scopeId, generation)
  if (!models || !scopeId || generation === undefined) return null
  const selected = task?.model ?? models.selection
  const value = selected ? JSON.stringify([selected.provider, selected.model]) : ''
  const available = options.find((option) => option.value === value)
  return (
    <div className="model-picker">
      <ModelPickerControls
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
      <ModelPickerNotices selected={selected} unavailable={!available} error={error} />
    </div>
  )
}
