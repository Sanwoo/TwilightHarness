/**
 * Module: renderer/plugins/plugin-runtime-slots
 * Responsibility: reactive availability check for registered client setting slots.
 * Boundary: read-only registry subscription; slot ownership stays in plugin-runtime-store.
 */
import { useSyncExternalStore } from 'react'
import { snapshot, subscribe } from './plugin-runtime-store.ts'

/** Whether a client setting renderer is registered for any declared slot of one plugin. */
export const usePluginSettingsAvailable = (pluginId: string): boolean => {
  const slots = useSyncExternalStore(subscribe, snapshot)
  return [...slots.keys()].some((key) => key.startsWith(`settings:${pluginId}:`))
}
