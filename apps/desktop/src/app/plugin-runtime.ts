import { createToolRegistry } from '../execution/tools/tool-registry.ts'
import { createBuiltinRuntime } from '../extensions/builtin/builtin-runtime.ts'
import { createTrustedSkills } from '../extensions/skills/trusted-skills.ts'
import type { PluginRuntime } from '../kernel/contracts/profile.ts'

export type { PluginRuntime } from '../kernel/contracts/profile.ts'

/** Each application or test explicitly owns its built-ins and their registration lifetime. */
export const createBuiltinPlugins = (): PluginRuntime => {
  const registry = createToolRegistry()
  const trustedSkills = createTrustedSkills()
  const builtin = createBuiltinRuntime(registry, trustedSkills)
  return { registry, builtin, trustedSkills }
}
