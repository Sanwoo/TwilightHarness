import {
  parseDto,
  pluginAbiVersion,
  PluginManifestSchema,
  snapshotJsonValue,
  type PluginManifest,
  type PluginCatalog,
  type JsonValue,
  type PluginWithdrawal,
  type CapabilityPin,
} from '@workspace/shared'
import { registryToolPin, type ToolRegistry, type ToolDefinition } from '../tools/tool-registry.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import type { TSchema } from 'typebox'
import { createTrustedSkills, type TrustedSkills, type PluginSkill } from '../skills/trusted-skills.ts'
import { randomUUID } from 'node:crypto'
import { packageFile } from './plugin-package.ts'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

interface ResourceSlot {
  read: () => unknown
}
interface SettingSlot {
  read: (resources: ProfileResources) => unknown
  schema: TSchema
  write: (resources: ProfileResources, revision: number, value: unknown) => Promise<unknown>
}
export interface HostPluginContext {
  tools: Pick<ToolRegistry, 'register'>
  settings: { register: (id: string, slot: SettingSlot) => () => void }
  resources: { register: (id: string, slot: ResourceSlot) => () => void }
  skills: Pick<TrustedSkills, 'summaries' | 'read'> & { register: (name: string, skill?: PluginSkill) => () => void }
}
export interface PluginHost {
  capabilities: (pluginId: string) => PluginWithdrawal | undefined
  setWithdrawnCapabilities: (records: readonly PluginWithdrawal[]) => void
  dispose: (pluginId?: string) => Promise<void>
  subscribe: (listener: () => void) => () => void
  activate: (manifest: PluginManifest, activate: (context: HostPluginContext) => { dispose: () => void | Promise<void> }, directory?: string) => () => Promise<void>
  catalog: () => PluginCatalog
  resolveClient: (pluginId: string, entry: string) => string
  clientFile: (url: string) => string
  retireClient: (pluginId: string) => void
  retire: (pluginId: string) => void
  canDispose: (pluginId: string) => boolean
  read: (resources: ProfileResources, pluginId: string, slot: 'settings' | 'resources', id: string) => JsonValue
  readResource: (pluginId: string, id: string) => JsonValue
  write: (resources: ProfileResources, pluginId: string, id: string, revision: number, value: unknown) => Promise<JsonValue>
}
// Only these precompiled resources ship with this installation. No path/URL is ever imported from IPC.
const clientResources = new Map([['general/client.js', 'src/plugins/builtin-plugin-client.tsx']])
const rendererRoot = fileURLToPath(new URL(import.meta.url.includes('app.asar/') ? '../../renderer/' : '../../../renderer/dist/', import.meta.url))

export const createPluginHost = (registry: ToolRegistry, trustedSkills: TrustedSkills = createTrustedSkills()): PluginHost => {
  const modules = new Map<string, { manifest: PluginManifest; dispose: () => Promise<void>; retire: () => void; directory?: string; token: string; capabilities: () => PluginWithdrawal }>()
  const settings = new Map<string, SettingSlot>()
  const resources = new Map<string, ResourceSlot>()
  const skills = new Set<string>()
  const listeners = new Set<() => void>()
  const retiredClients = new Set<string>()
  const retiredModules = new Set<string>()
  const changed = (): void => {
    listeners.forEach((listener) => listener())
  }
  const readResource = (pluginId: string, id: string): JsonValue => {
    const slot = resources.get(`${pluginId}:${id}`)
    if (!modules.has(pluginId) || !slot) throw new Error('Unregistered plugin resource')
    return snapshotJsonValue(slot.read())
  }
  const resolveClient = (pluginId: string, entry: string): string => {
    const installed = modules.get(pluginId)?.manifest
    const module = modules.get(pluginId)
    if (module?.directory && installed?.clientEntry === entry && !retiredClients.has(pluginId)) {
      return `twilight-plugin://${pluginId}/${module.token}/${entry}`
    }
    const resource = clientResources.get(entry)
    if (!installed || installed.clientEntry !== entry || !resource || !entry.startsWith(`${pluginId}/`)) throw new Error('Unregistered or out-of-scope client resource')
    const build = JSON.parse(readFileSync(join(rendererRoot, '.vite/manifest.json'), 'utf8')) as Record<string, { file: string }>
    const file = build[resource]?.file
    if (typeof file !== 'string' || !/^assets\/[a-zA-Z0-9_-]+\.js$/.test(file)) throw new Error('Client resource is absent from the local build')
    const root = realpathSync(rendererRoot)
    const path = join(root, file)
    if (relative(root, realpathSync(path)).startsWith(`..${sep}`) || lstatSync(path).isSymbolicLink() || lstatSync(dirname(path)).isSymbolicLink() || !lstatSync(path).isFile())
      throw new Error('Client resource escaped its installation')
    return entry
  }
  return {
    capabilities: (pluginId) => {
      const module = modules.get(pluginId)
      return module?.directory ? module.capabilities() : undefined
    },
    setWithdrawnCapabilities: (records) => {
      registry.setWithdrawn(records.flatMap((record) => record.tools))
      trustedSkills.setWithdrawn(records.flatMap((record) => record.skills))
    },
    dispose: async (pluginId): Promise<void> => {
      if (pluginId) await modules.get(pluginId)?.dispose()
      else await Promise.all([...modules.values()].map((module) => module.dispose()))
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return (): void => {
        listeners.delete(listener)
      }
    },
    activate: (input, entry, directory): (() => Promise<void>) => {
      const manifest = parseDto(PluginManifestSchema, input)
      if (manifest.abiVersion !== pluginAbiVersion || !manifest.platforms.includes(process.platform as 'darwin' | 'win32' | 'linux') || modules.has(manifest.id) || modules.size >= 16)
        throw new Error('Plugin ABI/platform unavailable or duplicate')
      if (directory && manifest.clientEntry) packageFile(directory, manifest.clientEntry)
      const releases: (() => void)[] = []
      let admitting = true
      const tools: ToolDefinition[] = []
      const skillPins = new Map<string, CapabilityPin>()
      const own = (release: () => void): (() => void) => {
        let active = true
        const dispose = (): void => {
          if (active) {
            active = false
            release()
          }
        }
        releases.push(dispose)
        return dispose
      }
      const register = <T>(map: Map<string, T>, declared: string[], id: string, value: T): (() => void) => {
        const key = `${manifest.id}:${id}`
        if (!admitting || !declared.includes(id) || map.has(key)) throw new Error('Plugin slot is inactive, undeclared or duplicate')
        map.set(key, value)
        return own((): void => {
          if (map.get(key) === value) map.delete(key)
        })
      }
      let instance: { dispose: () => void | Promise<void> }
      try {
        instance = entry({
          tools: {
            register: (tool) => {
              if (!admitting || !manifest.tools.includes(tool.name)) throw new Error('Inactive or undeclared plugin tool')
              if (directory && !tool.name.startsWith(`${manifest.id}_`)) throw new Error('Tool is outside the plugin namespace')
              const release = registry.register(tool)
              tools.push(registry.get(tool.name)!)
              return own(release)
            },
          },
          settings: { register: (id, slot) => register(settings, manifest.settings, id, slot) },
          resources: { register: (id, slot) => register(resources, manifest.resources, id, slot) },
          skills: {
            summaries: trustedSkills.summaries,
            read: trustedSkills.read,
            register: (name, skill) => {
              if (!admitting || !manifest.skills.includes(name) || skills.has(name)) throw new Error('Inactive, undeclared or duplicate plugin skill')
              if (directory && (!skill || !name.startsWith(`${manifest.id}-`))) throw new Error('Skill is outside the plugin namespace')
              const release = trustedSkills.register(name, skill)
              if (directory) skillPins.set(name, trustedSkills.pin(name))
              skills.add(name)
              return own((): void => {
                release()
                skills.delete(name)
                skillPins.delete(name)
              })
            },
          },
        })
        if (!instance || typeof instance.dispose !== 'function') throw new Error('Plugin activate must return a dispose function')
      } catch (error: unknown) {
        admitting = false
        releases.reverse().forEach((release) => release())
        throw error
      }
      const retire = (): void => {
        if (!admitting) return
        admitting = false
        releases.reverse().forEach((release) => release())
        retiredModules.add(manifest.id)
        retiredClients.add(manifest.id)
        changed()
      }
      let disposal: Promise<void> | undefined
      const dispose = (): Promise<void> => {
        if (disposal) return disposal
        retire()
        modules.delete(manifest.id)
        retiredModules.delete(manifest.id)
        retiredClients.delete(manifest.id)
        changed()
        disposal = Promise.all(tools.map((tool) => registry.drain(tool))).then(() => instance.dispose())
        return disposal
      }
      modules.set(manifest.id, {
        manifest: structuredClone(manifest),
        dispose,
        retire,
        ...(directory ? { directory } : {}),
        token: randomUUID(),
        capabilities: () => ({
          pluginId: manifest.id,
          tools: tools
            .filter((tool) => registry.get(tool.name) === tool)
            .map((tool) => {
              const { name, version, hash } = registryToolPin(tool)
              return { name, version, hash }
            }),
          skills: [...skillPins.values()],
        }),
      })
      retiredClients.delete(manifest.id)
      retiredModules.delete(manifest.id)
      changed()
      return dispose
    },
    catalog: () =>
      [...modules.values()]
        .filter(({ manifest }) => !retiredModules.has(manifest.id))
        .map(({ manifest }) => ({
          id: manifest.id,
          version: manifest.version,
          ...(manifest.clientEntry && !retiredClients.has(manifest.id) ? { clientEntry: resolveClient(manifest.id, manifest.clientEntry) } : {}),
          settings: [...manifest.settings],
          settingSchemas: manifest.settings.flatMap((id) => {
            const slot = settings.get(`${manifest.id}:${id}`)
            return slot ? [{ id, schema: snapshotJsonValue(JSON.parse(JSON.stringify(slot.schema))) }] : []
          }),
          resources: [...manifest.resources],
        })),
    resolveClient,
    canDispose: (id) => modules.get(id)?.manifest.hotReload !== false,
    retireClient: (id) => {
      retiredClients.add(id)
      changed()
    },
    retire: (id) => modules.get(id)?.retire(),
    clientFile: (input) => {
      const url = new URL(input)
      const module = modules.get(url.hostname)
      const [token, ...parts] = decodeURIComponent(url.pathname).slice(1).split('/')
      if (url.protocol !== 'twilight-plugin:' || !module?.directory || module.token !== token || retiredClients.has(url.hostname) || !module.manifest.clientEntry || url.search || url.hash)
        throw new Error('Inactive client resource')
      return packageFile(module.directory, parts.join('/'))
    },
    readResource,
    read: (host, pluginId, kind, id) => {
      if (kind === 'resources') return readResource(pluginId, id)
      const slot = settings.get(`${pluginId}:${id}`)
      if (!modules.has(pluginId) || !slot) throw new Error('Unregistered plugin slot')
      return snapshotJsonValue(slot.read(host))
    },
    write: async (host, pluginId, id, revision, value) => {
      const slot = settings.get(`${pluginId}:${id}`)
      if (!modules.has(pluginId) || !slot) throw new Error('Unregistered plugin setting')
      return snapshotJsonValue(await slot.write(host, revision, parseDto(slot.schema, value)))
    },
  }
}
