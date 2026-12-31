import { type Preferences, type LocalScopeInput, defaultPreferences, parsePreferences } from '@workspace/shared/shell'
import { createSerialQueue } from '@workspace/shared/common'
import { create } from 'zustand'
import { getDesktopBridge } from '../app/clients/settings.ts'

interface PreferenceView {
  preferences: Preferences
  candidate: Preferences
  ready: boolean
}
const initialPreferences = (theme?: Preferences['theme']): Preferences => ({ ...defaultPreferences(), ...(theme !== undefined ? { theme } : {}) })
export const usePreferenceView = create<PreferenceView>()((): PreferenceView => {
  const preferences = initialPreferences(getDesktopBridge()?.initialTheme ?? 'system')
  return { preferences, candidate: preferences, ready: false }
})
export type PreferencesUpdater = (current: Preferences) => Preferences
let epoch = 0
let current: { save: (update: PreferencesUpdater) => Promise<void>; scopeId: string; generation: string } | undefined

/** Subscribe to the optimistic candidate view that keeps controls responsive while saves are queued. */
export const usePreferences = (): Preferences => usePreferenceView((state: PreferenceView): Preferences => state.candidate)
/** Expose edit readiness after the active scope completes explicit hydration. */
export const usePreferencesReady = (): boolean => usePreferenceView((state: PreferenceView): boolean => state.ready)

/** Destroy the old public view so its delayed storage results can no longer publish. */
export const clearPreferences = (): void => {
  epoch++
  current = undefined
  usePreferenceView.setState((state) => {
    const preferences = initialPreferences(state.preferences.theme)
    return { preferences, candidate: preferences, ready: false }
  })
}

/** Hydrate confirmed preferences for one main-issued scope. */
export const hydratePreferences = async (scope: LocalScopeInput): Promise<void> => {
  if (current?.scopeId === scope.scopeId && current.generation === scope.generation && usePreferenceView.getState().ready) return
  clearPreferences()
  const ownedEpoch = epoch
  const bridge = getDesktopBridge()
  if (!bridge) throw new Error('Desktop bridge unavailable')
  let revision = 0
  let latestOptimistic = 0
  const queue = createSerialQueue()
  const guard = (): void => {
    if (ownedEpoch !== epoch) throw new Error('Preference scope expired')
  }
  const load = async (): Promise<Preferences> => {
    guard()
    const result = await bridge.loadUiPreferences(scope)
    guard()
    revision = result.revision
    return result.preferences
  }
  const preferences = await load()
  current = {
    scopeId: scope.scopeId,
    generation: scope.generation,
    /** Serialize candidate changes, acknowledgement and recovery as one operation. */
    save: (update: PreferencesUpdater): Promise<void> => {
      const optimisticId = ++latestOptimistic
      const optimistic = parsePreferences(update(usePreferenceView.getState().candidate))
      usePreferenceView.setState({ candidate: optimistic })
      const task = queue.run(async (): Promise<void> => {
        guard()
        if (!usePreferenceView.getState().ready) throw new Error('Preference recovery required')
        const candidate = parsePreferences(update(usePreferenceView.getState().preferences))
        try {
          const result = await bridge.saveUiPreferences({ ...scope, expectedRevision: revision, preferences: candidate })
          guard()
          revision = result.revision
          usePreferenceView.setState((state) => ({
            preferences: result.preferences,
            ...(optimisticId === latestOptimistic ? { candidate: result.preferences } : { candidate: state.candidate }),
          }))
        } catch (error: unknown) {
          guard()
          usePreferenceView.setState({ ready: false })
          try {
            const restored = await load()
            usePreferenceView.setState({ preferences: restored, candidate: restored, ready: true })
          } catch {
            guard()
          }
          throw error
        }
      })
      return task
    },
  }
  usePreferenceView.setState({ preferences, candidate: preferences, ready: true })
}

/** Save an update against the latest confirmed preferences in the hydrated current scope. */
export const savePreferences = async (update: PreferencesUpdater): Promise<void> => {
  if (!current || !usePreferenceView.getState().ready) throw new Error('Preferences not hydrated')
  await current.save(update)
}
