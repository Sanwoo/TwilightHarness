import { type Preferences, type LocalScopeInput, defaultPreferences, parsePreferences } from '@workspace/shared/shell'
import { createSerialQueue } from '@workspace/shared/common'
import { create } from 'zustand'
import { getDesktopBridge } from '../app/clients/settings.ts'

interface PreferenceView {
  preferences: Preferences
  ready: boolean
}
export const usePreferenceView = create<PreferenceView>()((): PreferenceView => ({ preferences: { ...defaultPreferences(), theme: getDesktopBridge()?.initialTheme ?? 'system' }, ready: false }))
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
  usePreferenceView.setState((state) => ({ preferences: { ...defaultPreferences(), ...(state.preferences.theme !== undefined ? { theme: state.preferences.theme } : {}) }, ready: false }))
}

/** Hydrate confirmed preferences for one main-issued scope. */
export const hydratePreferences = async (scope: LocalScopeInput): Promise<void> => {
  if (current?.scopeId === scope.scopeId && current.generation === scope.generation && usePreferenceView.getState().ready) return
  clearPreferences()
  const ownedEpoch = epoch
  const bridge = getDesktopBridge()
  if (!bridge) throw new Error('Desktop bridge unavailable')
  let revision = 0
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
    save: (value: Preferences): Promise<void> => {
      const candidate = parsePreferences(value)
      const task = queue.run(async (): Promise<void> => {
        guard()
        if (!usePreferenceView.getState().ready) throw new Error('Preference recovery required')
        try {
          const result = await bridge.saveUiPreferences({ ...scope, expectedRevision: revision, preferences: candidate })
          guard()
          revision = result.revision
          usePreferenceView.setState({ preferences: result.preferences })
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
