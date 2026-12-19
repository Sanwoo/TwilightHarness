/**
 * Module: execution/tools/tool-registry-lifecycle
 * Responsibility: code-owned tool registry state transitions, replacements, retention and drainage.
 * Boundary: removed registrations reject new calls; retained definitions can finish their bodies.
 */
import { canonicalJson } from '@workspace/shared/common'
import { capabilityPinKey, type CapabilityPin, type CapabilityState } from '@workspace/shared/capabilities'
import { createHash } from 'node:crypto'
import type { ToolDefinition } from './tool-registry.ts'

/** Mutable registry state owned by one code-owned tool registry instance. */
export interface RegistryState {
  entries: Map<string, ToolDefinition>
  withdrawn: Set<string>
  retired: Set<string>
  executions: WeakMap<ToolDefinition, { count: number; drained: Set<() => void> }>
}

/** Validate that a replacement catalog has unique, bounded names without stealing foreign entries. */
export const validateRegistryReplacement = (state: RegistryState, previous: readonly ToolDefinition[], next: readonly ToolDefinition[]): void => {
  const owned = new Set(previous)
  const names = new Set(next.map((tool) => tool.name))
  if (names.size !== next.length || next.some((tool) => !/^[a-z][A-Za-z0-9_-]{0,63}$/.test(tool.name) || (state.entries.has(tool.name) && !owned.has(state.entries.get(tool.name)!))))
    throw new Error('Invalid, conflicting or excessive tool catalog')
  const remaining = 64 - state.entries.size + previous.filter((tool) => state.entries.get(tool.name) === tool).length
  if (next.length > remaining) throw new Error(`Tool catalog exceeds B07 registry limit (64 total; ${remaining} slots available)`)
}

/** Replace registered definitions, retiring removed pins and preserving unchanged frozen tool objects. */
export const replaceRegistryTools = (state: RegistryState, previous: readonly ToolDefinition[], next: readonly ToolDefinition[]): ToolDefinition[] => {
  const owned = new Set(previous)
  validateRegistryReplacement(state, previous, next)
  const prepared = next.map((tool) => {
    const old = state.entries.get(tool.name)
    if (old && owned.has(old) && canonicalJson(registryToolPin(old)) === canonicalJson(registryToolPin(tool))) return old
    return Object.freeze({ ...tool, parameters: structuredClone(tool.parameters), output: Object.freeze({ ...tool.output, schema: structuredClone(tool.output.schema) }) })
  })
  previous.forEach((tool) => {
    if (state.entries.get(tool.name) === tool && !prepared.includes(tool)) {
      state.entries.delete(tool.name)
      state.retired.add(capabilityPinKey(registryToolPin(tool)))
    }
  })
  prepared.forEach((tool) => {
    state.entries.set(tool.name, tool)
    const pin = registryToolPin(tool)
    state.retired.delete(capabilityPinKey(pin))
    if (!state.executions.has(tool)) state.executions.set(tool, { count: 0, drained: new Set() })
  })
  return prepared
}

/** Retain one owned tool definition until the returned release function is called once. */
export const retainRegistryTool = (state: RegistryState, definition: ToolDefinition): (() => void) => {
  const execution = state.executions.get(definition)
  if (!execution) throw new Error('Tool definition is not owned by this registry')
  execution.count++
  let active = true
  return (): void => {
    if (!active) return
    active = false
    if (--execution.count === 0) {
      execution.drained.forEach((resolve) => resolve())
      execution.drained.clear()
    }
  }
}

/** Wait until every retained execution of a definition has been released. */
export const drainRegistryTool = (state: RegistryState, definition: ToolDefinition): Promise<void> => {
  const execution = state.executions.get(definition)
  return execution?.count
    ? new Promise((resolve) => {
        execution.drained.add(resolve)
      })
    : Promise.resolve()
}

/** Register one new bounded definition and return its idempotent removal function. */
export const registerRegistryTool = (state: RegistryState, definition: ToolDefinition): (() => void) => {
  if (!/^[a-z][A-Za-z0-9_-]{0,63}$/.test(definition.name) || state.entries.has(definition.name) || state.entries.size >= 64) throw new Error('Invalid, duplicate or excessive tool registration')
  const entry = Object.freeze({
    ...definition,
    parameters: structuredClone(definition.parameters),
    output: Object.freeze({ ...definition.output, schema: structuredClone(definition.output.schema) }),
  })
  state.entries.set(entry.name, entry)
  state.executions.set(entry, { count: 0, drained: new Set() })
  return (): void => {
    if (state.entries.get(entry.name) === entry) state.entries.delete(entry.name)
  }
}

/** Whether a capability pin is retired, or withdrawn while its name is no longer registered. */
export const isRegistryPinWithdrawn = (state: RegistryState, pin: CapabilityPin): boolean =>
  state.retired.has(capabilityPinKey(pin)) || (!state.entries.has(pin.name) && state.withdrawn.has(capabilityPinKey(pin)))

/** Hash the code-owned tool shape and approval marker into a stable capability pin. */
export const registryToolPin = (tool: ToolDefinition): CapabilityState['tools'][number] => ({
  name: tool.name,
  description: tool.description,
  version: tool.version,
  hash: createHash('sha256')
    .update(
      canonicalJson({ name: tool.name, parameters: tool.parameters, output: tool.output.schema, description: tool.description, version: tool.version, ...(tool.approval ? { approval: true } : {}) }),
    )
    .digest('hex'),
})
