import { createContext, useContext } from 'react'

export interface PluginClientState {
  loading: boolean
  catalogError: string
  activationErrors: Readonly<Record<string, string>>
}

export const emptyClientState: PluginClientState = { loading: false, catalogError: '', activationErrors: {} }
export const PluginClientContext = createContext<PluginClientState & { refresh: () => void }>({ ...emptyClientState, refresh: () => {} })
export const usePluginClientState = (): PluginClientState & { refresh: () => void } => useContext(PluginClientContext)
