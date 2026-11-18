import { createToolRegistry, type ToolRegistry } from '../execution/tools/tool-registry.ts'
import { createPluginHost, type PluginHost } from '../extensions/plugins/plugin-host.ts'
import { activate, manifest } from './builtin-plugin.ts'
import { createTrustedSkills, type TrustedSkills } from '../extensions/skills/trusted-skills.ts'

export interface PluginRuntime {
  registry: ToolRegistry
  pluginHost: PluginHost
  trustedSkills: TrustedSkills
}

/** Each application or test explicitly owns its built-ins and their registration lifetime. */
export const createBuiltinPlugins = (): PluginRuntime => {
  const registry = createToolRegistry()
  const trustedSkills = createTrustedSkills()
  const pluginHost = createPluginHost(registry, trustedSkills)
  pluginHost.activate(manifest, activate)
  return { registry, pluginHost, trustedSkills }
}
