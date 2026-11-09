import { create } from 'zustand'
import { defaultPreferences, parsePreferences, type Preferences, type LocalScopeInput } from '@workspace/contracts'

interface PreferenceView {
  preferences: Preferences
  ready: boolean
}
export const usePreferenceView = create<PreferenceView>()((): PreferenceView => ({ preferences: defaultPreferences(), ready: false }))
let epoch = 0
let current: { save: (value: Preferences) => Promise<void>; scopeId: string; generation: string } | undefined

/** Subscribe only to confirmed preferences, excluding tasks, credentials and optimistic candidates. */
export const usePreferences = (): Preferences => usePreferenceView((state: PreferenceView): Preferences => state.preferences)
/** Expose edit readiness after the active scope completes explicit hydration. */
export const usePreferencesReady = (): boolean => usePreferenceView((state: PreferenceView): boolean => state.ready)

/** Destroy the old public view so its delayed storage results can no longer publish. */
export const clearPreferences = (): void => {
  epoch++
  current = undefined
  usePreferenceView.setState({ preferences: defaultPreferences(), ready: false })
}

/** Hydrate confirmed preferences for one main-issued scope. */
export const hydratePreferences = async (scope: LocalScopeInput): Promise<void> => {
  if (current?.scopeId === scope.scopeId && current.generation === scope.generation && usePreferenceView.getState().ready) return
  clearPreferences()
  const ownedEpoch = epoch
  const bridge = window.harness
  if (!bridge) throw new Error('Desktop bridge unavailable')
  let revision = 0
  let queue = Promise.resolve()
  const guard = (): void => {
    if (ownedEpoch !== epoch) throw new Error('Preference scope expired')
  }
  const load = async (): Promise<Preferences> => {
    guard()
    const result = await bridge.loadUiPreferences(scope)
    guard()
    revision = result.revision
    return parsePreferences(result.preferences)
  }
  const preferences = await load()
  current = {
    scopeId: scope.scopeId,
    generation: scope.generation,
    /** Serialize candidate changes, acknowledgement and recovery as one operation. */
    save: (value: Preferences): Promise<void> => {
      const candidate = parsePreferences(value)
      const task = queue.then(async (): Promise<void> => {
        guard()
        if (!usePreferenceView.getState().ready) throw new Error('Preference recovery required')
        try {
          const result = await bridge.saveUiPreferences({ ...scope, expectedRevision: revision, preferences: candidate })
          guard()
          revision = result.revision
          usePreferenceView.setState({ preferences: parsePreferences(result.preferences) })
        } catch (error: unknown) {
          guard()
          usePreferenceView.setState({ ready: false })
          try {
            const restored = await load()
            usePreferenceView.setState({ preferences: restored, ready: true })
          } catch {
            guard()
          }
          throw error
        }
      })
      queue = task.catch((): void => {})
      return task
    },
  }
  usePreferenceView.setState({ preferences, ready: true })
}

/** Save only in the hydrated current scope; anonymous probe preferences are never imported. */
export const savePreferences = async (preferences: Preferences): Promise<void> => {
  if (!current || !usePreferenceView.getState().ready) throw new Error('Preferences not hydrated')
  await current.save(preferences)
}
