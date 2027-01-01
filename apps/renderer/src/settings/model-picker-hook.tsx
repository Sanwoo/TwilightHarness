/**
 * Module: renderer/settings/model-picker-hook
 * Responsibility: shared model selection state and reasoning effort controls for composer surfaces.
 * Boundary: reads local model snapshot and owns selection IPC; presentational controls live in model-picker-parts.
 */
import type { ModelSelection } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useLocalView } from '../app/local-state.ts'
import { useModelCatalogRefresh, useModelSelectionChooser } from './model-picker-state.ts'
import { ModelPickerControls, ModelPickerNotices, type ModelPickerOption } from './model-picker-parts.tsx'
import { selectionNeedsReasoningNormalization } from './model-reasoning.ts'
import { providerModelsReady } from './model-readiness.ts'

const buildModelOptions = (models: LocalSnapshot['models'] | undefined): ModelPickerOption[] =>
  models?.providers.flatMap((provider) =>
    providerModelsReady(provider)
      ? provider.catalog.models.map((model) => ({
          value: JSON.stringify([provider.id, model.id]),
          label: `${provider.name} / ${model.name}`,
          providerId: provider.id,
          providerName: provider.name,
          modelName: model.name,
          reasoning: model.reasoning,
          ...(model.reasoningCapability ? { reasoningCapability: model.reasoningCapability } : {}),
          ...(model.badge ? { badge: model.badge } : {}),
          selection: { provider: provider.id, model: model.id },
        }))
      : [],
  ) ?? []

const refreshableProviderIds = (models: LocalSnapshot['models'] | undefined): string =>
  models?.providers
    .filter((provider) => provider.hasKey)
    .map((provider) => provider.id)
    .join('\n') ?? ''

const normalizationKeyFor = (selected: ModelSelection | null, available: ModelPickerOption | undefined, scopeId: string | undefined, generation: string | undefined): string =>
  selected && available && selectionNeedsReasoningNormalization(selected, available)
    ? `${scopeId ?? ''}\n${generation ?? ''}\n${selected.provider}\n${selected.model}\n${selected.reasoningEffort}`
    : ''

const selectionKeyFor = (selection: ModelSelection | null): string => (selection ? `${selection.provider}\n${selection.model}\n${selection.reasoningEffort ?? ''}` : '')

const taskKeyFor = (task: { task_id: string; model?: ModelSelection } | undefined): string => (task ? `${task.task_id}\n${selectionKeyFor(task.model ?? null)}` : '')

interface NormalizationAttempt {
  key: string
  taskKey: string
  models: LocalSnapshot['models'] | undefined
  selectedKey: string
  inFlight: boolean
  failed: boolean
  attemptToken: number
}

/** Shared model chooser state for the task header, follow-up composer and new-task composer. */
export const useModelPicker = (task?: { task_id: string; model?: ModelSelection }, enabled = true): { controls: ReactElement; notices: ReactElement } | null => {
  const { models, scopeId, generation } = useLocalView(useShallow((state) => ({ models: state.snapshot?.models, scopeId: state.snapshot?.scopeId, generation: state.snapshot?.generation })))
  const options = buildModelOptions(models)
  const providerIds = refreshableProviderIds(models)
  const activeScopeId = enabled ? scopeId : undefined
  const activeGeneration = enabled ? generation : undefined
  const { error, normalizeError, pending, clearNormalizeError, select, normalize } = useModelSelectionChooser(task, activeScopeId, activeGeneration)
  const {
    error: catalogError,
    clearError: clearCatalogError,
    refresh: refreshCatalogs,
    successCount: catalogSuccessCount,
  } = useModelCatalogRefresh(activeScopeId, activeGeneration, enabled ? providerIds : '')
  const selected = task?.model ?? models?.selection ?? null
  const value = selected ? JSON.stringify([selected.provider, selected.model]) : ''
  const available = options.find((option) => option.value === value)
  const normalizationKey = normalizationKeyFor(selected, available, scopeId, generation)
  const selectedKey = selectionKeyFor(selected)
  const taskKey = taskKeyFor(task)
  const normalizationAttempt = useRef<NormalizationAttempt | null>(null)
  const [manualRetry, setManualRetry] = useState(0)
  const normalizationRetry = manualRetry + catalogSuccessCount
  const retryNormalization = (): void => setManualRetry((current) => current + 1)
  useEffect((): void => {
    if (!enabled || !normalizationKey) {
      normalizationAttempt.current = null
      clearNormalizeError()
      return
    }
    if (!selected || pending) return
    const previous = normalizationAttempt.current
    const sameOpportunity = previous?.key === normalizationKey && previous.taskKey === taskKey && previous.models === models && previous.selectedKey === selectedKey
    if (!sameOpportunity) {
      normalizationAttempt.current = {
        key: normalizationKey,
        taskKey,
        models,
        selectedKey,
        inFlight: false,
        failed: false,
        attemptToken: -1,
      }
    }
    const attempt = normalizationAttempt.current
    if (!attempt || attempt.inFlight || attempt.attemptToken === normalizationRetry) return
    if (attempt.attemptToken !== -1 && !attempt.failed) return
    attempt.inFlight = true
    attempt.failed = false
    attempt.attemptToken = normalizationRetry
    void normalize({ provider: selected.provider, model: selected.model }).then((ok): void => {
      if (normalizationAttempt.current !== attempt) return
      attempt.inFlight = false
      attempt.failed = !ok
    })
  }, [clearNormalizeError, enabled, models, normalizationKey, normalize, normalizationRetry, pending, selected, selectedKey, taskKey])
  if (!enabled || !models || !scopeId || generation === undefined) return null
  return {
    controls: (
      <ModelPickerControls
        value={value}
        available={available}
        options={options}
        selected={selected}
        pending={pending}
        onOpenMenu={(): void => {
          clearCatalogError()
          refreshCatalogs({ reportSuccess: false })
          retryNormalization()
        }}
        onChoose={select}
      />
    ),
    notices: <ModelPickerNotices selected={selected} unavailable={!available} catalogError={catalogError} error={error} normalizeError={normalizeError} onRetryNormalization={retryNormalization} />,
  }
}
