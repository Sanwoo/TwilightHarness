/**
 * Module: renderer/settings/model-settings-state
 * Responsibility: session drafts, validation, mutation controller and form actions for model providers.
 * Boundary: owns model provider IPC operations; provider field rendering stays in model settings parts.
 */
import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import type { ModelProvider } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import type { Draft } from '../app/session-draft.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { acceptModelCatalogChange } from '../app/local-state.ts'
import { fallbackCustomProviderName, matchingPresetKey, providerNameFromBaseURL, uniqueProviderId, type ModelProviderPreset } from './model-presets.ts'
import { newModelEntryKey, useModelSettingsDraft, type ModelEditorState, type ModelEntryPatch, type ModelSettingsView } from './model-settings-draft.ts'
import { useModelSettingsMutation } from './model-settings-mutation.ts'

/** Draft, mutation and transient feedback state for the model settings form. */
export interface ModelSettingsController {
  view: ModelSettingsView
  draft: Draft<ModelEditorState>
  scope: { scopeId: string; generation: string }
  provider: ModelProvider
  presetKey: string | null
  key: string
  modelKeys: string[]
  editing: boolean
  removing: { id: string; name: string } | null
  pending: boolean
  setView: (view: ModelSettingsView) => void
  setProvider: (provider: ModelProvider) => void
  setKey: (key: string) => void
  setRemoving: (value: { id: string; name: string } | null) => void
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

/** Provider list editing, removal and manual model actions for the model settings panel. */
export interface ModelProviderActions {
  openPreset: (preset: ModelProviderPreset) => void
  editProvider: (id: string) => void
  cancelDialog: () => void
  addModel: (model: ModelProvider['models'][number]) => void
  removeProvider: (provider: { id: string; name: string }) => void
  confirmRemove: (id: string) => void
}

/** Draft, mutation and transient feedback state for the model settings form. */
export const useModelSettingsController = (snapshot: LocalSnapshot): ModelSettingsController => {
  const { view, draft, provider, presetKey, key, modelKeys, editing, setView, reset: resetDraft, setProvider, setKey, updateModel, removeModel } = useModelSettingsDraft(snapshot)
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)
  const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
  const { pending, run } = useModelSettingsMutation()
  const reset = (): void => {
    resetDraft()
    toast.dismiss('model-settings-validation')
    toast.dismiss('model-settings-operation')
  }
  return {
    view,
    draft,
    scope,
    provider,
    presetKey,
    key,
    modelKeys,
    editing,
    removing,
    pending,
    setView,
    setProvider,
    setKey,
    setRemoving,
    run,
    reset,
    updateModel,
    removeModel,
  }
}

/** Validate native form fields and save the provider draft with normalized model names. */
export const useModelSettingsFormHandlers = (controller: ModelSettingsController): ModelSettingsFormHandlers => {
  const { draft, scope, provider, key, editing, setView, run } = controller
  const onInvalidCapture = (event: FormEvent<HTMLFormElement>): void => {
    if (!(event.target instanceof HTMLInputElement)) return
    const target = event.target
    target.setAttribute('aria-invalid', 'true')
    target.closest('[data-slot="field"]')?.setAttribute('data-invalid', 'true')
    queueMicrotask((): void => target.focus())
    toast.error(`${target.labels?.[0]?.textContent ?? '配置字段'}：${target.validationMessage}`, { id: 'model-settings-validation' })
  }
  const onChange = (event: FormEvent<HTMLFormElement>): void => {
    if (!(event.target instanceof HTMLInputElement)) return
    event.target.removeAttribute('aria-invalid')
    event.target.closest('[data-slot="field"]')?.removeAttribute('data-invalid')
  }
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const submitted = draft.value
    const trimmedKey = key.trim()
    const name = provider.name.trim().slice(0, 100) || providerNameFromBaseURL(provider.baseURL) || fallbackCustomProviderName
    run(async () => {
      const saved = await desktopClient.saveModelProvider({
        ...scope,
        provider: { ...provider, name, models: provider.models.map((model) => ({ ...model, name: model.name || model.id })) },
        ...(trimmedKey ? { key: trimmedKey } : {}),
      })
      const savedProvider = saved.providers.find((candidate) => candidate.id === provider.id)
      const message = savedProvider?.hasKey ? (editing ? '模型服务已保存。' : '模型服务已连接。') : '模型服务已保存，仍需填写 API Key。'
      draft.reset(submitted)
      setView('list')
      if (savedProvider?.hasKey) {
        void desktopClient
          .getModelCatalog({ ...scope, providerId: provider.id, refresh: true })
          .then(acceptModelCatalogChange)
          .catch((): void => {})
      }
      toast.success(message, { id: 'model-provider-save' })
    })
  }
  return { onInvalidCapture, onChange, onSubmit }
}

const clearTransientFeedback = (): void => {
  toast.dismiss('model-settings-validation')
  toast.dismiss('model-settings-operation')
}

/** Provider dialog opening, removal and manual model actions for the model settings panel. */
export const useModelProviderActions = (controller: ModelSettingsController, savedProviders: readonly ModelProvider[]): ModelProviderActions => {
  const { draft, setView, setRemoving, removing, scope, run, reset } = controller
  const openPreset = (preset: ModelProviderPreset): void => {
    draft.change({
      selectedId: null,
      provider: {
        id: uniqueProviderId(preset.id, savedProviders),
        name: preset.name,
        baseURL: preset.baseURL,
        api: preset.api,
        models: [],
      },
      presetKey: preset.key,
      key: '',
      modelKeys: [],
      nameEdited: false,
    })
    setView('dialog')
    clearTransientFeedback()
  }
  const editProvider = (id: string): void => {
    const saved = savedProviders.find((provider) => provider.id === id)
    if (!saved) return
    const provider: ModelProvider = {
      id: saved.id,
      name: saved.name,
      baseURL: saved.baseURL,
      api: saved.api,
      models: saved.models,
    }
    draft.change({
      selectedId: id,
      provider,
      presetKey: matchingPresetKey(provider) ?? null,
      key: '',
      modelKeys: provider.models.map(() => newModelEntryKey()),
      nameEdited: true,
    })
    setView('dialog')
    clearTransientFeedback()
  }
  const cancelDialog = (): void => {
    reset()
    setView('list')
  }
  const removeProvider = (saved: { id: string; name: string }): void => setRemoving({ id: saved.id, name: saved.name })
  const confirmRemove = (target: string): void => {
    const name = removing?.name
    run(async () => {
      await desktopClient.removeModelProvider({ ...scope, providerId: target })
      if (draft.value.selectedId === target) {
        reset()
        setView('list')
      }
      setRemoving(null)
      toast.success(name ? `已删除模型服务“${name}”。` : '模型服务已删除。', { id: 'model-provider-remove' })
    })
  }
  const addModel = (model: ModelProvider['models'][number]): void => {
    const { compaction, ...rest } = model
    const nextModel = compaction === undefined ? rest : { ...rest, compaction }
    draft.change((current) => ({
      provider: {
        ...current.provider,
        models: [...current.provider.models, nextModel],
      },
      modelKeys: [...current.modelKeys, newModelEntryKey()],
    }))
  }
  return { openPreset, editProvider, cancelDialog, addModel, removeProvider, confirmRemove }
}
