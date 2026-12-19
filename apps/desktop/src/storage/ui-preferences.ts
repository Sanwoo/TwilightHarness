import { type LocalInput, type LocalScopeInput, type ReadingAnchor, type UiPreferencesView, projectPreferences } from '@workspace/shared/shell'
import type { SessionResourceLayout } from '@workspace/shared/resources'
import type { DurableStore } from './durable-store.ts'
import type { PreferencesState } from './profile-storage-schema.ts'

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
} => {
  const loadPreferences = (input: LocalScopeInput): UiPreferencesView => {
    guard(input)
    const state = store.read()
    return { ...scope, revision: state.revision, preferences: projectPreferences(state.preferences) }
  }
  return {
    loadPreferences,
    savePreferences: async (input, anchor, workspace) => {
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
          return {
            revision: state.revision + 1,
            preferences: projectPreferences({
              ...(resources ? { resources } : {}),
              density: input.preferences.density,
              showRuntimeDetails: input.preferences.showRuntimeDetails,
              theme: input.preferences.theme ?? 'system',
              ...(reading ? { reading } : {}),
            }),
          }
        },
      )
      return loadPreferences(input)
    },
  }
}
