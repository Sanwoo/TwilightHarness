import type { BuiltinCatalog } from '@workspace/shared/capabilities'
import type { ClientPluginContext } from './plugin-runtime.tsx'

export type ClientModule = { activate: (context: ClientPluginContext) => { dispose: () => void } }
// Only the precompiled built-in client is part of the trusted application bundle.
// Installed third-party client code is untrusted and must never import into the bridge-exposed document.
export const loadPluginClient = async (module: BuiltinCatalog[number]): Promise<ClientModule> => {
  const entry = module.clientEntry
  if (!entry) return { activate: () => ({ dispose: () => {} }) }
  if (entry === 'general/client.js') return import('./builtin-plugin-client.tsx')
  throw new Error('External plugin client modules cannot run in the privileged workbench renderer')
}
