import { createToolRegistry } from '../execution/tools/tool-registry.ts'
import { createPluginHost } from '../extensions/plugins/plugin-host.ts'
import { activate, manifest } from './builtin-plugin.ts'
import { createTrustedSkills } from '../extensions/skills/trusted-skills.ts'
import type { PluginRuntime } from '../kernel/contracts/profile.ts'

export type { PluginRuntime } from '../kernel/contracts/profile.ts'

/** Each application or test explicitly owns its built-ins and their registration lifetime. */
export const createBuiltinPlugins = (): PluginRuntime => {
  const registry = createToolRegistry()
  const trustedSkills = createTrustedSkills()
  const pluginHost = createPluginHost(registry, trustedSkills)
  pluginHost.activate(manifest, activate)
  return { registry, pluginHost, trustedSkills }
}
