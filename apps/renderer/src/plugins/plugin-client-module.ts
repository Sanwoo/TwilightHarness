import type { PluginCatalog } from '@workspace/shared'
import type { ClientPluginContext } from './plugin-runtime.tsx'

export type ClientModule = { activate: (context: ClientPluginContext) => { dispose: () => void } }
// External URLs are issued only by the active Host catalog and served by its revocable local protocol.
export const loadPluginClient = async (module: PluginCatalog[number]): Promise<ClientModule> => {
  const entry = module.clientEntry
  if (!entry) return { activate: () => ({ dispose: () => {} }) }
  if (entry === 'general/client.js') return import('./builtin-plugin-client.tsx')
  if (!entry.startsWith(`twilight-plugin://${module.id}/`)) throw new Error('Client resource is not installed')
  return import(/* @vite-ignore */ entry)
}
