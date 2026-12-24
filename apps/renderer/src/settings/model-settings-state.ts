/**
 * Module: renderer/settings/model-settings-state
 * Responsibility: session drafts, validation, mutation controller and form actions for model providers.
 * Boundary: owns model provider IPC operations; provider field rendering stays in model settings parts.
 */
import { useState, type FormEvent } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import type { Draft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { uniqueProviderId, type ModelProviderPreset } from './model-presets.ts'
import { newModelEntryKey, useModelSettingsDraft, type ModelDraftState, type ModelEntryPatch, type ModelSettingsView } from './model-settings-draft.ts'
import { useModelSettingsMutation } from './model-settings-mutation.ts'

/** Draft, mutation and transient feedback state for the model settings form. */
export interface ModelSettingsController {
  view: ModelSettingsView
  selection: Draft<{ id: string | null }>
  draft: Draft<ModelDraftState>
  scope: { scopeId: string; generation: string }
  provider: ModelProvider
  presetKey: string | null
  key: string
  memory: boolean
  modelKeys: string[]
  editing: boolean
  removing: { id: string; name: string } | null
  discovered: string[] | null
  validationError: string
  pending: boolean
  message: string
  setView: (view: ModelSettingsView) => void
  setProvider: (provider: ModelProvider) => void
  setPresetKey: (presetKey: string | null) => void
  setKey: (key: string) => void
  setMemory: (memory: boolean) => void
  setRemoving: (value: { id: string; name: string } | null) => void
  setDiscovered: (value: string[] | null) => void
  setValidationError: (value: string) => void
  clearError: () => void
  run: (action: () => Promise<unknown>) => void
  reset: () => void
  updateModel: (index: number, patch: ModelEntryPatch) => void
  removeModel: (index: number) => void
}

/** Native form validation and submit handlers for the model settings form. */
export interface ModelSettingsFormHandlers {
  onInvalidCapture: (event: FormEvent<HTMLFormElement>) => void
  onChange: (event: FormEvent<HTMLFormElement>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

/** Provider list selection, removal and discovery actions for the model settings panel. */
export interface ModelProviderActions {
  addProvider: () => void
  applyPreset: (preset: ModelProviderPreset) => void
  addModel: () => void
  discoverModels: () => void
  editProvider: (id: string) => void
  removeProvider: (provider: { id: string; name: string }) => void
  confirmRemove: (id: string) => void
}

/** Draft, mutation and transient feedback state for the model settings form. */
export const useModelSettingsController = (snapshot: LocalSnapshot): ModelSettingsController => {
  const { view, selection, draft, provider, presetKey, key, memory, modelKeys, editing, setView, setProvider, setPresetKey, setKey, setMemory, updateModel, removeModel } =
    useModelSettingsDraft(snapshot)
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)
  const [discovered, setDiscovered] = useState<string[] | null>(null)
  const [validationError, setValidationError] = useState('')
  const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
  const { pending, isError, error, run, clearError } = useModelSettingsMutation()
  const message = validationError || (isError ? ipcErrorMessage(error, '操作未完成，请检查模型配置后重试。') : '')
  const reset = (): void => {
    draft.reset()
    selection.reset()
    setDiscovered(null)
    setValidationError('')
    clearError()
  }
  return {
    view,
    selection,
    draft,
    scope,
    provider,
    presetKey,
    key,
    memory,
    modelKeys,
    editing,
    removing,
    discovered,
    validationError,
    pending,
    message,
    setView,
    setProvider,
    setPresetKey,
    setKey,
    setMemory,
    setRemoving,
    setDiscovered,
    setValidationError,
    clearError,
    run,
    reset,
    updateModel,
    removeModel,
  }
}

/** Validate native form fields and save the provider draft with normalized model names. */
export const useModelSettingsFormHandlers = (controller: ModelSettingsController): ModelSettingsFormHandlers => {
  const { draft, selection, scope, provider, key, memory, editing, setView, run, setDiscovered, setValidationError } = controller
  const onInvalidCapture = (event: FormEvent<HTMLFormElement>): void => {
    if (!(event.target instanceof HTMLInputElement)) return
    const target = event.target
    target.setAttribute('aria-invalid', 'true')
    target.closest('[data-slot="field"]')?.setAttribute('data-invalid', 'true')
    for (let ancestor = target.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const trigger = ancestor.querySelector<HTMLElement>(':scope > [data-slot="collapsible-trigger"]')
      if (trigger?.getAttribute('data-state') === 'closed') trigger.click()
    }
    queueMicrotask((): void => target.focus())
    setValidationError(`${target.labels?.[0]?.textContent ?? '配置字段'}：${target.validationMessage}`)
  }
  const onChange = (event: FormEvent<HTMLFormElement>): void => {
    if (!(event.target instanceof HTMLInputElement)) return
    event.target.removeAttribute('aria-invalid')
    event.target.closest('[data-slot="field"]')?.removeAttribute('data-invalid')
    setValidationError('')
  }
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const submitted = draft.value
    run(async () => {
      await desktopClient.saveModelProvider({
        ...scope,
        provider: { ...provider, models: provider.models.map((model) => ({ ...model, name: model.name || model.id })) },
        ...(key ? { key } : {}),
        persistence: memory ? 'memory' : 'protected',
      })
      draft.reset(submitted)
      selection.change({ id: provider.id })
      setDiscovered(null)
      if (!editing) setView('list')
    })
  }
  return { onInvalidCapture, onChange, onSubmit }
}

const clearTransientFeedback = (controller: ModelSettingsController): void => {
  controller.setDiscovered(null)
  controller.setValidationError('')
  controller.clearError()
}

/** Provider list editing, preset creation, removal and discovery actions for the model settings panel. */
export const useModelProviderActions = (controller: ModelSettingsController, savedProviders: readonly ModelProvider[]): ModelProviderActions => {
  const { selection, draft, setView, setDiscovered, setRemoving, setProvider, setPresetKey, provider, key, scope, run, reset } = controller
  const addProvider = (): void => {
    selection.change({ id: null })
    setView('choose')
    clearTransientFeedback(controller)
  }
  const applyPreset = (preset: ModelProviderPreset): void => {
    draft.reset()
    setProvider({
      id: uniqueProviderId(preset.id, savedProviders),
      name: preset.name,
      baseURL: preset.baseURL,
      api: preset.api,
      models: [],
    })
    setPresetKey(preset.key)
    setView('detail')
    clearTransientFeedback(controller)
  }
  const editProvider = (id: string): void => {
    selection.change({ id })
    setView('detail')
    clearTransientFeedback(controller)
  }
  const removeProvider = (saved: { id: string; name: string }): void => setRemoving({ id: saved.id, name: saved.name })
  const confirmRemove = (target: string): void => {
    setRemoving(null)
    run(async () => {
      await desktopClient.removeModelProvider({ ...scope, providerId: target })
      if (selection.value.id === target) {
        reset()
        setView(savedProviders.length > 1 ? 'list' : 'choose')
      }
    })
  }
  const addModel = (): void => {
    draft.change((current) => ({
      provider: {
        ...current.provider,
        models: [...current.provider.models, { id: '', name: '', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }],
      },
      modelKeys: [...current.modelKeys, newModelEntryKey()],
    }))
  }
  const discoverModels = (): void => {
    void run(async () => {
      const ids = await desktopClient.discoverModels({
        ...scope,
        provider: { id: provider.id, name: provider.name, api: provider.api, baseURL: provider.baseURL },
        ...(key ? { key } : {}),
      })
      setDiscovered(ids)
    })
  }
  return { addProvider, applyPreset, addModel, discoverModels, editProvider, removeProvider, confirmRemove }
}
