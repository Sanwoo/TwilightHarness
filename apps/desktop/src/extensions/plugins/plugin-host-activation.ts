/**
 * Module: extensions/plugins/plugin-host-activation
 * Responsibility: validate, activate, retire and dispose one local plugin module with namespaced slot ownership.
 * Boundary: host-privileged local modules only; every registration is rolled back when activation fails or retires.
 */
import { type CapabilityPin, type PluginManifest, pluginAbiVersion, PluginManifestSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { registryToolPin, type ToolDefinition } from '../../execution/tools/tool-registry.ts'
import type { HostPluginContext, PluginHostState } from './plugin-host-state.ts'
import { packageFile } from './plugin-package.ts'

type PluginActivationEntry = (context: HostPluginContext) => { dispose: () => void | Promise<void> }

interface ActivationSession {
  admitting: boolean
  releases: (() => void)[]
  tools: ToolDefinition[]
  skillPins: Map<string, CapabilityPin>
  own: (release: () => void) => () => void
  register: <T>(map: Map<string, T>, declared: string[], id: string, value: T) => () => void
}

const validateActivationManifest = (state: PluginHostState, input: PluginManifest, directory?: string): PluginManifest => {
  const manifest = parseDto(PluginManifestSchema, input)
  if (manifest.abiVersion !== pluginAbiVersion || !manifest.platforms.includes(process.platform as 'darwin' | 'win32' | 'linux') || state.modules.has(manifest.id) || state.modules.size >= 16)
    throw new Error('Plugin ABI/platform unavailable or duplicate')
  if (directory && manifest.clientEntry) packageFile(directory, manifest.clientEntry)
  return manifest
}

const createActivationSession = (manifest: PluginManifest): ActivationSession => {
  const releases: (() => void)[] = []
  const tools: ToolDefinition[] = []
  const skillPins = new Map<string, CapabilityPin>()
  const session: ActivationSession = {
    admitting: true,
    releases,
    tools,
    skillPins,
    own: (release) => {
      let active = true
      const dispose = (): void => {
        if (active) {
          active = false
          release()
        }
      }
      releases.push(dispose)
      return dispose
    },
    register: (map, declared, id, value) => {
      const key = `${manifest.id}:${id}`
      if (!session.admitting || !declared.includes(id) || map.has(key)) throw new Error('Plugin slot is inactive, undeclared or duplicate')
      map.set(key, value)
      return session.own((): void => {
        if (map.get(key) === value) map.delete(key)
      })
    },
  }
  return session
}

const createHostContext = (state: PluginHostState, manifest: PluginManifest, directory: string | undefined, session: ActivationSession): HostPluginContext => ({
  tools: {
    register: (tool) => {
      if (!session.admitting || !manifest.tools.includes(tool.name)) throw new Error('Inactive or undeclared plugin tool')
      if (directory && !tool.name.startsWith(`${manifest.id}_`)) throw new Error('Tool is outside the plugin namespace')
      const release = state.registry.register(tool)
      session.tools.push(state.registry.get(tool.name)!)
      return session.own(release)
    },
  },
  settings: { register: (id, slot) => session.register(state.settings, manifest.settings, id, slot) },
  resources: { register: (id, slot) => session.register(state.resources, manifest.resources, id, slot) },
  skills: {
    summaries: state.trustedSkills.summaries,
    read: state.trustedSkills.read,
    register: (name, skill) => {
      if (!session.admitting || !manifest.skills.includes(name) || state.skills.has(name)) throw new Error('Inactive, undeclared or duplicate plugin skill')
      if (directory && (!skill || !name.startsWith(`${manifest.id}-`))) throw new Error('Skill is outside the plugin namespace')
      const release = state.trustedSkills.register(name, skill)
      if (directory) session.skillPins.set(name, state.trustedSkills.pin(name))
      state.skills.add(name)
      return session.own((): void => {
        release()
        state.skills.delete(name)
        session.skillPins.delete(name)
      })
    },
  },
})

const rollbackActivation = (session: ActivationSession): void => {
  session.admitting = false
  session.releases.reverse().forEach((release) => release())
}

const retireActivation = (state: PluginHostState, manifest: PluginManifest, session: ActivationSession): void => {
  if (!session.admitting) return
  session.admitting = false
  session.releases.reverse().forEach((release) => release())
  state.retiredModules.add(manifest.id)
  state.retiredClients.add(manifest.id)
  state.changed()
}

const registerActivatedModule = (state: PluginHostState, manifest: PluginManifest, directory: string | undefined, session: ActivationSession, dispose: () => Promise<void>): void => {
  state.modules.set(manifest.id, {
    manifest: structuredClone(manifest),
    dispose,
    retire: () => retireActivation(state, manifest, session),
    ...(directory ? { directory } : {}),
    capabilities: () => ({
      pluginId: manifest.id,
      tools: session.tools
        .filter((tool) => state.registry.get(tool.name) === tool)
        .map((tool) => {
          const { name, version, hash } = registryToolPin(tool)
          return { name, version, hash }
        }),
      skills: [...session.skillPins.values()],
    }),
  })
}

/** Activate one validated local plugin module and return its memoized disposal handle. */
export const activatePlugin = (state: PluginHostState, input: PluginManifest, entry: PluginActivationEntry, directory?: string): (() => Promise<void>) => {
  const manifest = validateActivationManifest(state, input, directory)
  const session = createActivationSession(manifest)
  const context = createHostContext(state, manifest, directory, session)
  let instance: { dispose: () => void | Promise<void> }
  try {
    instance = entry(context)
    if (!instance || typeof instance.dispose !== 'function') throw new Error('Plugin activate must return a dispose function')
  } catch (error: unknown) {
    rollbackActivation(session)
    throw error
  }
  let disposal: Promise<void> | undefined
  const retire = (): void => retireActivation(state, manifest, session)
  const dispose = (): Promise<void> => {
    if (disposal) return disposal
    retire()
    state.modules.delete(manifest.id)
    state.retiredModules.delete(manifest.id)
    state.retiredClients.delete(manifest.id)
    state.changed()
    disposal = Promise.all(session.tools.map((tool) => state.registry.drain(tool))).then(() => instance.dispose())
    return disposal
  }
  registerActivatedModule(state, manifest, directory, session, dispose)
  state.retiredClients.delete(manifest.id)
  state.retiredModules.delete(manifest.id)
  state.changed()
  return dispose
}
