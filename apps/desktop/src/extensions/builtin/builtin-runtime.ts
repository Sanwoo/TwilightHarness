/**
 * Internal builtin capabilities host: registers the general tools, skills, settings and resources directly.
 * This is not part of the external plugin contract; third-party packages never execute in this path.
 */
import type { JsonValue } from '@workspace/shared/common'
import { createChangeNotifier, parseDto, snapshotJsonValue } from '@workspace/shared/common'
import type { BuiltinCatalog } from '@workspace/shared/capabilities'
import type { TSchema } from 'typebox'
import type { ExecutionResources, ProfileScopeResources, CapabilityResources } from '../../kernel/contracts/profile.ts'
import type { ToolRegistry } from '../../execution/tools/tool-registry.ts'
import type { ToolDefinition } from '../../execution/tools/tool-registry.ts'
import type { PluginSkill, TrustedSkills } from '../skills/trusted-skills.ts'
import { activate } from './general.ts'

/** Resource view visible to builtin setting slots. */
export type BuiltinHostResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision'> &
  Pick<CapabilityResources, 'skills'> &
  Pick<ExecutionResources, 'executionSettings' | 'saveExecutionSettings'>

export interface BuiltinSettingSlot {
  read: (resources: BuiltinHostResources) => unknown
  schema: TSchema
  write: (resources: BuiltinHostResources, revision: number, value: unknown) => Promise<unknown>
}

export interface BuiltinResourceSlot {
  read: () => unknown
}

/** Registration context exposed to the internal general module only. */
export interface BuiltinPluginContext {
  tools: Pick<ToolRegistry, 'register'>
  settings: { register: (id: string, slot: BuiltinSettingSlot) => () => void }
  resources: { register: (id: string, slot: BuiltinResourceSlot) => () => void }
  skills: Pick<TrustedSkills, 'summaries' | 'read'> & { register: (name: string, skill?: PluginSkill) => () => void }
}

/** Internal builtin capability host consumed by IPC/resources adapters. */
export interface BuiltinRuntime {
  catalog: () => BuiltinCatalog
  subscribe: (listener: () => void) => () => void
  readSetting: (resources: BuiltinHostResources, id: string) => JsonValue
  readResource: (id: string) => JsonValue
  writeSetting: (resources: BuiltinHostResources, id: string, revision: number, value: unknown) => Promise<JsonValue>
  dispose: () => Promise<void>
}

export const builtinPluginId = 'general'

/** Create the internal general module over the shared tool registry and trusted skills. */
export const createBuiltinRuntime = (registry: ToolRegistry, trustedSkills: TrustedSkills): BuiltinRuntime => {
  const settings = new Map<string, BuiltinSettingSlot>()
  const resources = new Map<string, BuiltinResourceSlot>()
  const listeners = createChangeNotifier()
  const context: BuiltinPluginContext = {
    tools: { register: (tool: ToolDefinition) => registry.register(tool) },
    settings: {
      register: (id, slot) => {
        if (settings.has(id)) throw new Error('Duplicate builtin setting slot')
        settings.set(id, slot)
        listeners.notify()
        return (): void => {
          if (settings.get(id) === slot) settings.delete(id)
          listeners.notify()
        }
      },
    },
    resources: {
      register: (id, slot) => {
        if (resources.has(id)) throw new Error('Duplicate builtin resource slot')
        resources.set(id, slot)
        listeners.notify()
        return (): void => {
          if (resources.get(id) === slot) resources.delete(id)
          listeners.notify()
        }
      },
    },
    skills: {
      summaries: trustedSkills.summaries,
      read: trustedSkills.read,
      register: (name, skill) => trustedSkills.register(name, skill),
    },
  }
  const activation = activate(context)
  let disposed = false
  const readResource = (id: string): JsonValue => {
    const slot = resources.get(id)
    if (!slot) throw new Error('Unregistered builtin resource')
    return snapshotJsonValue(slot.read())
  }
  const readSetting = (resourcesView: BuiltinHostResources, id: string): JsonValue => {
    const slot = settings.get(id)
    if (!slot) throw new Error('Unregistered builtin setting')
    return snapshotJsonValue(slot.read(resourcesView))
  }
  return {
    catalog: (): BuiltinCatalog =>
      disposed
        ? []
        : [
            {
              id: builtinPluginId,
              version: '1.0.0',
              clientEntry: 'general/client.js',
              settings: [...settings.keys()],
              settingSchemas: [...settings.keys()].flatMap((id) => {
                const slot = settings.get(id)
                return slot ? [{ id, schema: snapshotJsonValue(JSON.parse(JSON.stringify(slot.schema))) }] : []
              }),
              resources: [...resources.keys()],
            },
          ],
    subscribe: listeners.subscribe,
    readResource,
    readSetting,
    writeSetting: async (resourcesView, id, revision, value) => {
      const slot = settings.get(id)
      if (!slot) throw new Error('Unregistered builtin setting')
      return snapshotJsonValue(await slot.write(resourcesView, revision, parseDto(slot.schema, value)))
    },
    dispose: async (): Promise<void> => {
      disposed = true
      await activation.dispose()
      settings.clear()
      resources.clear()
      listeners.clear()
    },
  }
}
