/**
 * Module: renderer/settings/model-settings-draft
 * Responsibility: retained provider, form and page drafts for the model settings tab.
 * Boundary: owns only local draft state; IPC mutations and feedback live in model-settings-state.
 */
import type { ModelProvider } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { matchingPresetKey } from './model-presets.ts'

/** Top-level pages inside the models settings tab; the provider form is reached from the list or service chooser. */
export type ModelSettingsView = 'list' | 'choose' | 'detail'

export interface ModelDraftState {
  provider: ModelProvider
  presetKey: string | null
  key: string
  memory: boolean
  modelKeys: string[]
}

/** Model fields may explicitly clear the optional compaction override. */
export type ModelEntryPatch = Omit<Partial<ModelProvider['models'][number]>, 'compaction'> & { compaction?: NonNullable<ModelProvider['models'][number]['compaction']> | undefined }

const modelSelection = createSessionDraft<{ id: string | null }>()
const modelViews = createSessionDraft<{ view: ModelSettingsView }>()
const modelDrafts = createSessionDraft<ModelDraftState>()
let modelKeySequence = 0
/** Unique stable key for a manual model entry across draft updates. */
export const newModelEntryKey = (): string => `model-entry-${++modelKeySequence}`
const modelKeysFor = (provider: ModelProvider): string[] => provider.models.map(() => newModelEntryKey())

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

export interface ModelSettingsDraft {
  view: ModelSettingsView
  selection: Draft<{ id: string | null }>
  draft: Draft<ModelDraftState>
  provider: ModelProvider
  presetKey: string | null
  key: string
  memory: boolean
  modelKeys: string[]
  editing: boolean
  setView: (view: ModelSettingsView) => void
  setProvider: (provider: ModelProvider) => void
  setPresetKey: (presetKey: string | null) => void
  setKey: (key: string) => void
  setMemory: (memory: boolean) => void
  updateModel: (index: number, patch: ModelEntryPatch) => void
  removeModel: (index: number) => void
}

export const useModelSettingsDraft = (snapshot: LocalSnapshot): ModelSettingsDraft => {
  const selection = modelSelection.useDraft(snapshot, 'provider', { id: snapshot.models.providers[0]?.id ?? null })
  const viewDraft = modelViews.useDraft(snapshot, 'page', { view: snapshot.models.providers.length ? 'list' : 'choose' })
  const selectedId = selection.value.id !== null && snapshot.models.providers.some((provider) => provider.id === selection.value.id) ? selection.value.id : null
  const savedProvider = selectedId === null ? undefined : snapshot.models.providers.find((provider) => provider.id === selectedId)
  const initialProvider = initialProviderFor(savedProvider)
  const draft = modelDrafts.useDraft(snapshot, JSON.stringify(selectedId), {
    provider: initialProvider,
    presetKey: matchingPresetKey(initialProvider) ?? null,
    key: '',
    memory: savedProvider?.persistence === 'memory' || !snapshot.protectedStorage,
    modelKeys: modelKeysFor(initialProvider),
  })
  const { provider, presetKey, key, memory, modelKeys } = draft.value
  const editing = savedProvider !== undefined
  const setView = (value: ModelSettingsView): void => viewDraft.change({ view: value })
  const setProvider = (value: ModelProvider): void => draft.change({ provider: value })
  const setPresetKey = (value: string | null): void => draft.change({ presetKey: value })
  const setKey = (value: string): void => draft.change({ key: value })
  const setMemory = (value: boolean): void => draft.change({ memory: value })
  const updateModel = (index: number, patch: ModelEntryPatch): void => {
    draft.change((current) => ({
      provider: {
        ...current.provider,
        models: current.provider.models.map((model, position) => {
          if (position !== index) return model
          const { compaction, ...rest } = patch
          if (!('compaction' in patch)) return { ...model, ...rest }
          if (compaction !== undefined) return { ...model, ...rest, compaction }
          const next = { ...model, ...rest }
          delete next.compaction
          return next
        }),
      },
    }))
  }
  const removeModel = (index: number): void => {
    draft.change((current) => ({
      provider: { ...current.provider, models: current.provider.models.filter((_model, position) => position !== index) },
      modelKeys: current.modelKeys.filter((_key, position) => position !== index),
    }))
  }
  return { view: viewDraft.value.view, selection, draft, provider, presetKey, key, memory, modelKeys, editing, setView, setProvider, setPresetKey, setKey, setMemory, updateModel, removeModel }
}
