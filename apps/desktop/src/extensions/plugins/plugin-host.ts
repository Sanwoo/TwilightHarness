import type { PluginCatalog, PluginManifest, PluginWithdrawal } from '@workspace/shared/capabilities'
import type { JsonValue } from '@workspace/shared/common'
import type { ToolRegistry } from '../../execution/tools/tool-registry.ts'
import { createTrustedSkills, type TrustedSkills } from '../skills/trusted-skills.ts'
import { activatePlugin } from './plugin-host-activation.ts'
import { createPluginHostState, pluginHostCatalog, readPluginResource, readPluginSlot, writePluginSlot, type HostPluginContext, type PluginHostResources } from './plugin-host-state.ts'

export type { HostPluginContext } from './plugin-host-state.ts'

export interface PluginHost {
  capabilities: (pluginId: string) => PluginWithdrawal | undefined
  setWithdrawnCapabilities: (records: readonly PluginWithdrawal[]) => void
  dispose: (pluginId?: string) => Promise<void>
  subscribe: (listener: () => void) => () => void
  activate: (manifest: PluginManifest, activate: (context: HostPluginContext) => { dispose: () => void | Promise<void> }, directory?: string) => () => Promise<void>
  catalog: () => PluginCatalog
  retireClient: (pluginId: string) => void
  retire: (pluginId: string) => void
  canDispose: (pluginId: string) => boolean
  read: (resources: PluginHostResources, pluginId: string, slot: 'settings' | 'resources', id: string) => JsonValue
  readResource: (pluginId: string, id: string) => JsonValue
  write: (resources: PluginHostResources, pluginId: string, id: string, revision: number, value: unknown) => Promise<JsonValue>
}

/** Create one isolated in-memory plugin host over the shared tool registry and trusted skills. */
export const createPluginHost = (registry: ToolRegistry, trustedSkills: TrustedSkills = createTrustedSkills()): PluginHost => {
  const state = createPluginHostState(registry, trustedSkills)
  return {
    capabilities: (pluginId) => {
      const module = state.modules.get(pluginId)
      return module?.directory ? module.capabilities() : undefined
    },
    setWithdrawnCapabilities: (records) => {
      state.registry.setWithdrawn(records.flatMap((record) => record.tools))
      state.trustedSkills.setWithdrawn(records.flatMap((record) => record.skills))
    },
    dispose: async (pluginId): Promise<void> => {
      if (pluginId) await state.modules.get(pluginId)?.dispose()
      else await Promise.all([...state.modules.values()].map((module) => module.dispose()))
    },
    subscribe: state.subscribe,
    activate: (input, entry, directory): (() => Promise<void>) => activatePlugin(state, input, entry, directory),
    catalog: () => pluginHostCatalog(state),
    retireClient: (id) => {
      state.retiredClients.add(id)
      state.changed()
    },
    retire: (id) => state.modules.get(id)?.retire(),
    canDispose: (id) => state.modules.get(id)?.manifest.hotReload !== false,
    readResource: (pluginId, id) => readPluginResource(state, pluginId, id),
    read: (host, pluginId, kind, id) => readPluginSlot(state, host, pluginId, kind, id),
    write: (host, pluginId, id, revision, value) => writePluginSlot(state, host, pluginId, id, revision, value),
  }
}
