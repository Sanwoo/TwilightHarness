/**
 * Module: renderer/settings/model-settings-draft
 * Responsibility: retained provider editor and page drafts for the model settings tab.
 * Boundary: owns only local draft state; IPC mutations and feedback live in model-settings-state.
 */
import type { ModelProvider } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { providerNameFromBaseURL } from './model-presets.ts'

/** Top-level model settings surface; the provider editor is a dialog over the list. */
export type ModelSettingsView = 'list' | 'dialog'

export interface ModelEditorState {
  selectedId: string | null
  provider: ModelProvider
  presetKey: string | null
  key: string
  modelKeys: string[]
  nameEdited: boolean
}

/** Model fields may explicitly clear the optional compaction override. */
export type ModelEntryPatch = Omit<Partial<ModelProvider['models'][number]>, 'compaction'> & { compaction?: NonNullable<ModelProvider['models'][number]['compaction']> | undefined }

const modelViews = createSessionDraft<{ view: ModelSettingsView }>()
const modelEditors = createSessionDraft<ModelEditorState>()
let modelKeySequence = 0
/** Unique stable key for a manual model entry across draft updates. */
export const newModelEntryKey = (): string => `model-entry-${++modelKeySequence}`

const initialEditorState: ModelEditorState = {
  selectedId: null,
  provider: { id: '', name: '', baseURL: '', api: 'openai-completions', models: [] },
  presetKey: null,
  key: '',
  modelKeys: [],
  nameEdited: false,
}

export interface ModelSettingsDraft {
  view: ModelSettingsView
  draft: Draft<ModelEditorState>
  provider: ModelProvider
  presetKey: string | null
  key: string
  modelKeys: string[]
  editing: boolean
  setView: (view: ModelSettingsView) => void
  reset: () => void
  setProvider: (provider: ModelProvider) => void
  setKey: (key: string) => void
  updateModel: (index: number, patch: ModelEntryPatch) => void
  removeModel: (index: number) => void
}

export const useModelSettingsDraft = (snapshot: LocalSnapshot): ModelSettingsDraft => {
  const viewDraft = modelViews.useDraft(snapshot, 'page', { view: 'list' })
  const draft = modelEditors.useDraft(snapshot, 'editor', initialEditorState)
  const { selectedId, provider, presetKey, key, modelKeys } = draft.value
  const editing = selectedId !== null && snapshot.models.providers.some((saved) => saved.id === selectedId)
  const setView = (value: ModelSettingsView): void => viewDraft.change({ view: value })
  const reset = (): void => draft.reset()
  const setProvider = (value: ModelProvider): void =>
    draft.change((current) => {
      const nameEdited = current.nameEdited || value.name !== current.provider.name
      const customService = current.presetKey === null || current.presetKey === 'custom'
      const derivedName = !nameEdited && customService && value.baseURL !== current.provider.baseURL ? providerNameFromBaseURL(value.baseURL) : value.name
      return { provider: { ...value, name: derivedName }, nameEdited }
    })
  const setKey = (value: string): void => draft.change({ key: value })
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
  return { view: viewDraft.value.view, draft, provider, presetKey, key, modelKeys, editing, setView, reset, setProvider, setKey, updateModel, removeModel }
}
