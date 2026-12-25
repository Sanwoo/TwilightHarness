import type { CapabilityState, CapabilityUsage } from '@workspace/shared/capabilities'
import { type JsonValue, parseDto } from '@workspace/shared/common'
import { type TaskState, piToolSchemas } from '@workspace/shared/tasks'
import { recordSkillRead, type SkillCatalog, type SkillProvider } from '../../extensions/skills/skill-provider.ts'
import type { CapabilityRole, TrustedSkills } from '../../extensions/skills/trusted-skills.ts'
import { todoCapabilities } from '../tools/todo-tool.ts'
import { registryToolPin, type ToolRegistry } from '../tools/tool-registry.ts'

export type ToolName = string
const management = ['read_skill', 'discover_tools', 'enable_tools']

/** Registry declarations intersect code-owned roles with live project authority. */
export const allowedTools = (role: CapabilityRole, fileAccess: boolean, browserAccess: boolean, registry: ToolRegistry): string[] =>
  registry
    .list()
    .filter((tool) => tool.roles.includes(role) && (tool.permission !== 'file' || fileAccess) && (tool.permission !== 'browser' || browserAccess))
    .map((tool) => tool.name)

export const toolPin = (name: string, registry: ToolRegistry): CapabilityState['tools'][number] => {
  const tool = registry.get(name)
  if (!tool) throw new Error('Unregistered tool')
  return registryToolPin(tool)
}

/** Start with compact summaries; small role tool sets need no ceremonial discovery calls. */
export const initialCapabilities = (role: CapabilityRole, fileAccess: boolean, skills: SkillProvider, browserAccess: boolean, registry: ToolRegistry): CapabilityState => {
  const names = allowedTools(role, fileAccess, browserAccess, registry).filter((name) => name !== 'exit_plan_mode')
  const small = names.filter((name): boolean => !management.includes(name)).length <= 5
  return {
    skills: skills.summaries(role),
    tools: names.map((name) => toolPin(name, registry)),
    enabled: names.filter((name): boolean => small || management.includes(name) || registry.get(name)?.initial === true),
    pending: [],
    usedTools: [],
    usedSkills: [],
    discoveryCalls: 0,
    loadCalls: 0,
    contentBytes: 0,
  }
}

/** Keep historical pins, accepting disappearance only with an exact Host-owned withdrawal. */
export const verifyCapabilities = (state: CapabilityState, role: CapabilityRole, fileAccess: boolean, skills: SkillProvider, browserAccess: boolean, registry: ToolRegistry): void => {
  const liveSkills = skills.summaries(role)
  const liveSkillKeys = new Set(liveSkills.map((live): string => JSON.stringify(live)))
  const permitted = new Set(allowedTools(role, fileAccess, browserAccess, registry))
  const toolNames = new Set(state.tools.map((pin): string => pin.name))
  if (
    state.skills.filter((pin) => !pin.source).some((pin): boolean => !skills.isWithdrawn?.(pin) && !liveSkillKeys.has(JSON.stringify(pin))) ||
    state.tools.some((pin): boolean => !registry.isWithdrawn(pin) && (!permitted.has(pin.name as ToolName) || JSON.stringify(pin) !== JSON.stringify(toolPin(pin.name, registry)))) ||
    [...state.enabled, ...state.pending, ...state.usedTools].some((name): boolean => !toolNames.has(name)) ||
    state.usedSkills
      .filter((pin) => !pin.source)
      .some(
        (pin): boolean => !skills.isWithdrawn?.(pin) && !liveSkills.some((skill): boolean => skill.available && skill.name === pin.name && skill.hash === pin.hash && skill.version === pin.version),
      )
  )
    throw new Error('能力版本或本机权限不匹配；保留检查点，请核验后创建新任务。')
}

/** Model-facing catalogs omit withdrawn registrations; durable usage pins remain unchanged. */
export const activeCapabilities = (state: CapabilityState, registry: ToolRegistry, skills: SkillProvider): CapabilityState => {
  const tools = state.tools.filter((pin) => !!registry.get(pin.name) && !registry.isWithdrawn(pin))
  const names = new Set(tools.map((pin) => pin.name))
  return {
    ...state,
    tools,
    skills: state.skills.filter((pin) => !!pin.source || !skills.isWithdrawn?.(pin)),
    enabled: state.enabled.filter((name) => names.has(name)),
    pending: state.pending.filter((name) => names.has(name)),
  }
}

/** Project only actual usage pins from the executing device, without bodies, arguments or credentials. */
export const capabilityUsage = (task: TaskState): CapabilityUsage =>
  [
    { actorId: task.taskId, role: 'main' as const, state: task.agent?.capabilities },
    ...task.children.filter((child): boolean => !!child.work).map((child) => ({ actorId: child.id, role: child.work!.role, state: child.work!.agent.capabilities })),
  ]
    .filter((actor): boolean => !!actor.state)
    .map(({ actorId, role, state }) => ({
      actorId,
      role,
      skills: state!.usedSkills.map(({ name, version, hash, source, contentHash }) => ({ name, version, hash, ...(source ? { source, contentHash } : {}) })),
      tools: state!.tools.filter((pin): boolean => state!.usedTools.includes(pin.name)).map(({ name, version, hash }) => ({ name, version, hash })),
    }))

/** Safely describe this installation for comparison; a broken resource is never reported as available. */
export const localSkillInventory = (skills: TrustedSkills): CapabilityState['skills'] => {
  try {
    return skills.summaries('main')
  } catch {
    return []
  }
}

/** Evaluate capability discovery against the pinned role; the broker still owns admission and durable commits. */
export const executeCapabilityTool = async (
  name: ToolName,
  args: unknown,
  state: CapabilityState,
  role: CapabilityRole,
  skills: SkillProvider,
  fileAccess: boolean,
  browserAccess: boolean,
  registry: ToolRegistry,
  allowParallelInProgress = true,
  available: (name: string) => boolean = (): boolean => true,
  signal?: AbortSignal,
): Promise<{ state: CapabilityState; value: JsonValue; isError: boolean }> => {
  let current = structuredClone(state)
  try {
    let text: string
    let value: JsonValue
    if (name === 'read_skill') {
      if (current.loadCalls >= 12) throw new Error('Skill load call budget exhausted')
      current.loadCalls++
      const input = parseDto(piToolSchemas.read_skill, args)
      const result = await skills.read(role, input.name, input.file, 'model', signal)
      signal?.throwIfAborted()
      if (!current.skills.some((pin): boolean => pin.name === result.summary.name && (!!result.summary.source || pin.hash === result.summary.hash))) throw new Error('Skill is not pinned in this run')
      value = { ...result }
      text = JSON.stringify(value)
      if (current.contentBytes + Buffer.byteLength(text) > 65536) throw new Error('Capability content budget exhausted')
      current = recordSkillRead(current, result)
    } else {
      if (current.discoveryCalls >= 12) throw new Error('Tool discovery/enable call budget exhausted')
      current.discoveryCalls++
      if (name === 'discover_tools') {
        const { query } = parseDto(piToolSchemas.discover_tools, args)
        value = todoCapabilities(current, allowParallelInProgress).tools.filter(
          (tool): boolean =>
            allowedTools(role, fileAccess, browserAccess, registry).includes(tool.name) && available(tool.name) && `${tool.name} ${tool.description}`.toLowerCase().includes(query.toLowerCase()),
        )
        text = JSON.stringify(value)
      } else {
        const { names } = parseDto(piToolSchemas.enable_tools, args)
        if (names.some((name): boolean => !available(name) || !current.tools.some((tool): boolean => tool.name === name) || !allowedTools(role, fileAccess, browserAccess, registry).includes(name)))
          throw new Error('Tool exceeds role or project permissions')
        const pending = [...new Set([...current.pending, ...names.filter((name): boolean => !current.enabled.includes(name))])]
        value = { pending, effective: 'next_model_request' }
        text = JSON.stringify(value)
        if (current.contentBytes + Buffer.byteLength(text) > 65536) throw new Error('Capability content budget exhausted')
        current.pending = pending
      }
      if (current.contentBytes + Buffer.byteLength(text) > 65536) throw new Error('Capability content budget exhausted')
    }
    current.contentBytes += Buffer.byteLength(text)
    return { state: current, value, isError: false }
  } catch (error: unknown) {
    signal?.throwIfAborted()
    return { state: current, value: error instanceof Error ? error.message : 'Capability request rejected', isError: true }
  }
}

/** Project observed catalogs without changing historical usage pins. */
export const refreshCapabilityCatalog = (pinned: CapabilityState, role: CapabilityRole, skills: SkillProvider, registry: ToolRegistry, observation?: SkillCatalog): CapabilityState => {
  const admitted = { ...pinned, tools: pinned.tools.filter((pin) => !registry.isWithdrawn(pin) || (!registry.get(pin.name) && pinned.usedTools.includes(pin.name))) }
  return observation
    ? { ...admitted, skills: skills.summaries(role), skillsIncomplete: !observation.complete, skillDiagnostics: observation.diagnostics }
    : { ...admitted, skills: activeCapabilities(pinned, registry, skills).skills }
}

/** Activate pending and newly available tools at the accepted Step boundary. */
export const activateStepCapabilities = (
  current: CapabilityState,
  role: CapabilityRole,
  fileAccess: boolean,
  browserAccess: boolean,
  registry: ToolRegistry,
  delegated: boolean,
  planEntered: boolean,
): CapabilityState => {
  const added = delegated
    ? []
    : allowedTools(role, fileAccess, browserAccess, registry).filter((name) => (name !== 'exit_plan_mode' || planEntered) && !current.tools.some((tool) => tool.name === name))
  const next: CapabilityState = {
    ...current,
    tools: [...current.tools, ...added.map((name) => toolPin(name, registry))],
    enabled: [...new Set([...current.enabled, ...current.pending, ...added.filter((name) => registry.get(name)?.initial)])].filter((name) => !!registry.get(name)),
    pending: [],
  }
  return next
}
