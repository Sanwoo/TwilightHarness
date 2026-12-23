/**
 * Module: extensions/plugins/plugin-host-state
 * Responsibility: shared in-memory host state, catalog projection, slot access and local client resource resolution.
 * Boundary: local plugin host only; renderer-supplied paths and URLs are never executed or resolved from IPC.
 */
import { type PluginCatalog, type PluginManifest, type PluginWithdrawal } from '@workspace/shared/capabilities'
import { type JsonValue, createChangeNotifier, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { TSchema } from 'typebox'
import type { CapabilityResources, ExecutionResources, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import type { ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { PluginSkill, TrustedSkills } from '../skills/trusted-skills.ts'

/** A plugin-owned resource slot read through the host boundary. */
export interface ResourceSlot {
  read: () => unknown
}

/** Resource view visible to plugin setting slots. */
export type PluginHostResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision'> &
  Pick<CapabilityResources, 'skills'> &
  Pick<ExecutionResources, 'executionSettings' | 'saveExecutionSettings'>

/** A plugin-owned settings slot with validation and persistence hooks. */
export interface SettingSlot {
  read: (resources: PluginHostResources) => unknown
  schema: TSchema
  write: (resources: PluginHostResources, revision: number, value: unknown) => Promise<unknown>
}

/** Activation context exposed to one approved plugin module. */
export interface HostPluginContext {
  tools: Pick<ToolRegistry, 'register'>
  settings: { register: (id: string, slot: SettingSlot) => () => void }
  resources: { register: (id: string, slot: ResourceSlot) => () => void }
  skills: Pick<TrustedSkills, 'summaries' | 'read'> & { register: (name: string, skill?: PluginSkill) => () => void }
}

/** Registered module entry managed by the host. */
export interface PluginModuleEntry {
  manifest: PluginManifest
  dispose: () => Promise<void>
  retire: () => void
  directory?: string
  capabilities: () => PluginWithdrawal
}

/** Mutable in-memory registries owned by one plugin host instance. */
export interface PluginHostState {
  registry: ToolRegistry
  trustedSkills: TrustedSkills
  modules: Map<string, PluginModuleEntry>
  settings: Map<string, SettingSlot>
  resources: Map<string, ResourceSlot>
  skills: Set<string>
  retiredClients: Set<string>
  retiredModules: Set<string>
  changed: () => void
  subscribe: (listener: () => void) => () => void
}

// Only these precompiled resources ship with this installation. No path/URL is ever imported from IPC.
const clientResources = new Map([['general/client.js', 'src/plugins/builtin-plugin-client.tsx']])
const rendererRoot = fileURLToPath(new URL(import.meta.url.includes('app.asar/') ? '../../../renderer/' : '../../../../renderer/dist/', import.meta.url))

/** Create the isolated in-memory registries for one plugin host. */
export const createPluginHostState = (registry: ToolRegistry, trustedSkills: TrustedSkills): PluginHostState => {
  const listeners = createChangeNotifier()
  return {
    registry,
    trustedSkills,
    modules: new Map(),
    settings: new Map(),
    resources: new Map(),
    skills: new Set(),
    retiredClients: new Set(),
    retiredModules: new Set(),
    changed: () => listeners.notify(),
    subscribe: listeners.subscribe,
  }
}

/** Read one plugin resource slot only while its module remains registered. */
export const readPluginResource = (state: PluginHostState, pluginId: string, id: string): JsonValue => {
  const slot = state.resources.get(`${pluginId}:${id}`)
  if (!state.modules.has(pluginId) || !slot) throw new Error('Unregistered plugin resource')
  return snapshotJsonValue(slot.read())
}

const resolvePluginClient = (state: PluginHostState, pluginId: string, entry: string): string => {
  const module = state.modules.get(pluginId)
  const installed = module?.manifest
  const resource = clientResources.get(entry)
  if (!installed || module.directory || installed.clientEntry !== entry || !resource || !entry.startsWith(`${pluginId}/`) || state.retiredClients.has(pluginId))
    throw new Error('Unregistered or out-of-scope client resource')
  const build = JSON.parse(readFileSync(join(rendererRoot, '.vite/manifest.json'), 'utf8')) as Record<string, { file: string }>
  const file = build[resource]?.file
  if (typeof file !== 'string' || !/^assets\/[a-zA-Z0-9_-]+\.js$/.test(file)) throw new Error('Client resource is absent from the local build')
  const root = realpathSync.native(rendererRoot)
  const path = join(root, file)
  if (relative(root, realpathSync.native(path)).startsWith(`..${sep}`) || lstatSync(path).isSymbolicLink() || lstatSync(dirname(path)).isSymbolicLink() || !lstatSync(path).isFile())
    throw new Error('Client resource escaped its installation')
  return entry
}

/** Project the public plugin catalog with resolved settings schemas and safe client entries. */
export const pluginHostCatalog = (state: PluginHostState): PluginCatalog =>
  [...state.modules.values()]
    .filter(({ manifest }) => !state.retiredModules.has(manifest.id))
    .map(({ manifest, directory }) => ({
      id: manifest.id,
      version: manifest.version,
      // Only the precompiled built-in client may execute inside the privileged workbench renderer.
      // Installed third-party client modules have no isolated host yet, so never advertise them into it.
      ...(manifest.clientEntry && !state.retiredClients.has(manifest.id) && !directory ? { clientEntry: resolvePluginClient(state, manifest.id, manifest.clientEntry) } : {}),
      settings: [...manifest.settings],
      settingSchemas: manifest.settings.flatMap((id) => {
        const slot = state.settings.get(`${manifest.id}:${id}`)
        return slot ? [{ id, schema: snapshotJsonValue(JSON.parse(JSON.stringify(slot.schema))) }] : []
      }),
      resources: [...manifest.resources],
    }))

/** Read either a plugin resource or a settings slot snapshot. */
export const readPluginSlot = (state: PluginHostState, host: PluginHostResources, pluginId: string, kind: 'settings' | 'resources', id: string): JsonValue => {
  if (kind === 'resources') return readPluginResource(state, pluginId, id)
  const slot = state.settings.get(`${pluginId}:${id}`)
  if (!state.modules.has(pluginId) || !slot) throw new Error('Unregistered plugin slot')
  return snapshotJsonValue(slot.read(host))
}

/** Validate and write one plugin settings slot snapshot. */
export const writePluginSlot = async (state: PluginHostState, host: PluginHostResources, pluginId: string, id: string, revision: number, value: unknown): Promise<JsonValue> => {
  const slot = state.settings.get(`${pluginId}:${id}`)
  if (!state.modules.has(pluginId) || !slot) throw new Error('Unregistered plugin setting')
  return snapshotJsonValue(await slot.write(host, revision, parseDto(slot.schema, value)))
}
