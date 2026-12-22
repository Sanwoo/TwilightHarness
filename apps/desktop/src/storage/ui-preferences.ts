import { canonicalJson } from '@workspace/shared/common'
import { type LocalInput, type LocalScopeInput, type ReadingAnchor, type UiPreferencesView, projectPreferences } from '@workspace/shared/shell'
import type { SessionResourceLayout } from '@workspace/shared/resources'
import type { DurableStore } from './durable-store.ts'
import type { PreferencesState } from './profile-storage-schema.ts'

const applyPreferences = (state: PreferencesState, preferences: UiPreferencesView['preferences']): PreferencesState => ({
  revision: state.revision + 1,
  preferences: projectPreferences(preferences),
})

const removeSessionFromPreferences = (state: PreferencesState, projectId: string, conversationId: string): UiPreferencesView['preferences'] => {
  const keep = (row: { projectId: string; conversationId: string }): boolean => row.projectId !== projectId || row.conversationId !== conversationId
  const reading = (state.preferences.reading ?? []).filter(keep)
  const resources = (state.preferences.resources ?? []).filter(keep)
  return {
    ...(resources.length ? { resources } : {}),
    density: state.preferences.density,
    showRuntimeDetails: state.preferences.showRuntimeDetails,
    ...(state.preferences.theme ? { theme: state.preferences.theme } : {}),
    ...(reading.length ? { reading } : {}),
  }
}

export const createUiPreferences = ({
  scope,
  store,
  guard,
}: {
  scope: LocalScopeInput
  store: DurableStore<PreferencesState>
  guard: (input: LocalScopeInput) => void
}): {
  loadPreferences: (input: LocalScopeInput) => UiPreferencesView
  savePreferences: (input: LocalInput<'saveUiPreferences'>, anchor?: ReadingAnchor, workspace?: SessionResourceLayout) => Promise<UiPreferencesView>
  removeSessionPreferences: (input: LocalScopeInput, projectId: string, conversationId: string) => Promise<UiPreferencesView>
} => {
  const loadPreferences = (input: LocalScopeInput): UiPreferencesView => {
    guard(input)
    const state = store.read()
    return { ...scope, revision: state.revision, preferences: projectPreferences(state.preferences) }
  }
  const savePreferences: ReturnType<typeof createUiPreferences>['savePreferences'] = async (input, anchor, workspace) => {
    await store.commit(
      input.expectedRevision,
      (): void => guard(input),
      (state: PreferencesState): PreferencesState => {
        const reading = anchor
          ? [...(state.preferences.reading ?? []).filter((row): boolean => row.projectId !== anchor.projectId || row.conversationId !== anchor.conversationId).slice(-49), anchor]
          : state.preferences.reading
        const resources = workspace
          ? [...(state.preferences.resources ?? []).filter((row): boolean => row.projectId !== workspace.projectId || row.conversationId !== workspace.conversationId).slice(-29), workspace]
          : state.preferences.resources
        return applyPreferences(state, {
          ...(resources ? { resources } : {}),
          density: input.preferences.density,
          showRuntimeDetails: input.preferences.showRuntimeDetails,
          theme: input.preferences.theme ?? 'system',
          ...(reading ? { reading } : {}),
        })
      },
    )
    return loadPreferences(input)
  }
  const removeSessionPreferences: ReturnType<typeof createUiPreferences>['removeSessionPreferences'] = async (input, projectId, conversationId) => {
    const state = store.read()
    const preferences = removeSessionFromPreferences(state, projectId, conversationId)
    if (canonicalJson(projectPreferences(preferences)) === canonicalJson(projectPreferences(state.preferences))) return loadPreferences(input)
    await store.commit(
      state.revision,
      (): void => guard(input),
      (saved: PreferencesState): PreferencesState => applyPreferences(saved, preferences),
    )
    return loadPreferences(input)
  }
  return { loadPreferences, savePreferences, removeSessionPreferences }
}
