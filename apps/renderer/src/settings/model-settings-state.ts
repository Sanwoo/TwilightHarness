/**
 * Module: renderer/settings/model-settings-state
 * Responsibility: session drafts, validation, mutation controller and form actions for model providers.
 * Boundary: owns model provider IPC operations; provider field rendering stays in model settings parts.
 */
import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { refreshLocalView } from '../app/local-state.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { localQueries } from '../app/query-client.ts'
import { desktopClient } from '../app/clients/settings.ts'

const modelSelection = createSessionDraft<{ id: string | null }>()
const modelDrafts = createSessionDraft<{ provider: ModelProvider; key: string; memory: boolean }>()

/** Model fields may explicitly clear the optional compaction override. */
export type ModelEntryPatch = Omit<Partial<ModelProvider['models'][number]>, 'compaction'> & { compaction?: NonNullable<ModelProvider['models'][number]['compaction']> | undefined }

/** Draft, mutation and transient feedback state for the model settings form. */
export interface ModelSettingsController {
  selection: Draft<{ id: string | null }>
  draft: Draft<{ provider: ModelProvider; key: string; memory: boolean }>
  scope: { scopeId: string; generation: string }
  provider: ModelProvider
  key: string
  memory: boolean
  editing: boolean
  removing: { id: string; name: string } | null
  discovered: string[] | null
  validationError: string
  pending: boolean
  message: string
  setProvider: (provider: ModelProvider) => void
  setKey: (key: string) => void
  setMemory: (memory: boolean) => void
  setRemoving: (value: { id: string; name: string } | null) => void
  setDiscovered: (value: string[] | null) => void
  setValidationError: (value: string) => void
  run: (action: () => Promise<unknown>) => void
  reset: () => void
  updateModel: (index: number, patch: ModelEntryPatch) => void
}

/** Native form validation and submit handlers for the model settings form. */
export interface ModelSettingsFormHandlers {
  onInvalidCapture: (event: FormEvent<HTMLFormElement>) => void
  onChange: (event: FormEvent<HTMLFormElement>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

/** Provider list selection, removal and discovery actions for the model settings panel. */
export interface ModelProviderActions {
  addModel: () => void
  discoverModels: () => void
  editProvider: (id: string) => void
  removeProvider: (provider: { id: string; name: string }) => void
  confirmRemove: (id: string) => void
}

const blankProvider = (): ModelProvider => ({
  id: '',
  name: '',
  baseURL: '',
  api: 'openai-completions',
  models: [],
})

const initialProviderFor = (savedProvider: ModelProvider | undefined): ModelProvider =>
  savedProvider
    ? {
        id: savedProvider.id,
        name: savedProvider.name,
        api: savedProvider.api,
        baseURL: savedProvider.baseURL,
        models: savedProvider.models,
        ...(savedProvider.listing !== undefined ? { listing: savedProvider.listing } : {}),
        ...(savedProvider.modelsMaxAgeMs !== undefined ? { modelsMaxAgeMs: savedProvider.modelsMaxAgeMs } : {}),
        ...(savedProvider.retryPolicy !== undefined ? { retryPolicy: savedProvider.retryPolicy } : {}),
      }
    : blankProvider()

interface ModelSettingsDraft {
  selection: Draft<{ id: string | null }>
  draft: Draft<{ provider: ModelProvider; key: string; memory: boolean }>
  provider: ModelProvider
  key: string
  memory: boolean
  editing: boolean
  setProvider: (provider: ModelProvider) => void
  setKey: (key: string) => void
  setMemory: (memory: boolean) => void
  updateModel: (index: number, patch: ModelEntryPatch) => void
}

const useModelSettingsDraft = (snapshot: LocalSnapshot): ModelSettingsDraft => {
  const selection = modelSelection.useDraft(snapshot, 'provider', { id: null })
  const savedProvider = snapshot.models.providers.find((provider) => provider.id === selection.value.id)
  const draft = modelDrafts.useDraft(snapshot, JSON.stringify(selection.value.id), {
    provider: initialProviderFor(savedProvider),
    key: '',
    memory: !snapshot.protectedStorage,
  })
  const { provider, key, memory } = draft.value
  const editing = selection.value.id !== null
  const setProvider = (value: ModelProvider): void => draft.change({ provider: value })
  const setKey = (value: string): void => draft.change({ key: value })
  const setMemory = (value: boolean): void => draft.change({ memory: value })
  const updateModel = (index: number, patch: ModelEntryPatch): void =>
    setProvider({
      ...provider,
      models: provider.models.map((model, position) => {
        if (position !== index) return model
        const { compaction, ...rest } = patch
        if (!('compaction' in patch)) return { ...model, ...rest }
        if (compaction !== undefined) return { ...model, ...rest, compaction }
        const next = { ...model, ...rest }
        delete next.compaction
        return next
      }),
    })
  return { selection, draft, provider, key, memory, editing, setProvider, setKey, setMemory, updateModel }
}

const useModelSettingsMutation = (): { pending: boolean; isError: boolean; error: Error | null; run: (action: () => Promise<unknown>) => void } => {
  const mutation = useMutation(
    {
      mutationFn: async (action: () => Promise<unknown>): Promise<void> => {
        await action()
        await refreshLocalView()
      },
      retry: false,
      networkMode: 'always',
    },
    localQueries,
  )
  return { pending: mutation.isPending, isError: mutation.isError, error: mutation.error as Error | null, run: mutation.mutate }
}

/** Draft, mutation and transient feedback state for the model settings form. */
export const useModelSettingsController = (snapshot: LocalSnapshot): ModelSettingsController => {
  const draftState = useModelSettingsDraft(snapshot)
  const { selection, draft, provider, key, memory, editing, setProvider, setKey, setMemory, updateModel } = draftState
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null)
  const [discovered, setDiscovered] = useState<string[] | null>(null)
  const [validationError, setValidationError] = useState('')
  const scope = { scopeId: snapshot.scopeId, generation: snapshot.generation }
  const { pending, isError, error, run } = useModelSettingsMutation()
  const message = validationError || (isError ? ipcErrorMessage(error, '操作未完成，请检查模型配置后重试。') : '')
  const reset = (): void => {
    draft.reset()
    selection.reset()
    setDiscovered(null)
    setValidationError('')
  }
  return {
    selection,
    draft,
    scope,
    provider,
    key,
    memory,
    editing,
    removing,
    discovered,
    validationError,
    pending,
    message,
    setProvider,
    setKey,
    setMemory,
    setRemoving,
    setDiscovered,
    setValidationError,
    run,
    reset,
    updateModel,
  }
}

/** Validate native form fields and save the provider draft with normalized model names. */
export const useModelSettingsFormHandlers = (controller: ModelSettingsController): ModelSettingsFormHandlers => {
  const { draft, selection, scope, provider, key, memory, run, setDiscovered, setValidationError } = controller
  const onInvalidCapture = (event: FormEvent<HTMLFormElement>): void => {
    if (!(event.target instanceof HTMLInputElement)) return
    event.target.setAttribute('aria-invalid', 'true')
    event.target.closest('[data-slot="field"]')?.setAttribute('data-invalid', 'true')
    const details = event.target.closest('details')
    if (details) details.open = true
    setValidationError(`${event.target.labels?.[0]?.textContent ?? '配置字段'}：${event.target.validationMessage}`)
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
      selection.reset(selection.value)
      setDiscovered(null)
    })
  }
  return { onInvalidCapture, onChange, onSubmit }
}

/** Provider list editing, removal, model addition and remote catalog discovery actions. */
export const useModelProviderActions = (controller: ModelSettingsController): ModelProviderActions => {
  const { selection, setDiscovered, setValidationError, setRemoving, setProvider, provider, key, scope, run, reset } = controller
  const editProvider = (id: string): void => {
    selection.change({ id })
    setDiscovered(null)
    setValidationError('')
  }
  const removeProvider = (saved: { id: string; name: string }): void => setRemoving({ id: saved.id, name: saved.name })
  const confirmRemove = (target: string): void => {
    setRemoving(null)
    run(async () => {
      await desktopClient.removeModelProvider({ ...scope, providerId: target })
      if (selection.value.id === target) reset()
    })
  }
  const addModel = (): void => setProvider({ ...provider, models: [...provider.models, { id: '', name: '', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false }] })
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
  return { addModel, discoverModels, editProvider, removeProvider, confirmRemove }
}
