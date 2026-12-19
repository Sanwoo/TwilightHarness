import type { ReactElement, ReactNode } from 'react'
import { PluginClientContext } from './plugin-client-state.ts'
import { useLocalView } from '../app/local-state.ts'
import { usePluginClientLifecycle } from './plugin-runtime-lifecycle.tsx'

/** Provider for loaded plugin clients scoped to the current profile snapshot. */
export const PluginProvider = ({ children }: { children: ReactNode }): ReactElement => {
  const scopeId = useLocalView((state) => state.snapshot?.scopeId)
  const generation = useLocalView((state) => state.snapshot?.generation)
  const { state, refresh } = usePluginClientLifecycle(scopeId, generation)
  return <PluginClientContext value={{ ...state, refresh }}>{children}</PluginClientContext>
}

export type { ClientPluginContext } from './plugin-runtime-store'
export { PluginActivationError, PluginCatalogStatus, PluginResource, PluginSettings, ToolResultCard } from './plugin-runtime-components'
