import { createHash } from 'node:crypto'
import { Value } from 'typebox/value'
import type { TSchema, Static } from 'typebox'
import {
  canonicalJson,
  snapshotJsonValue,
  ToolContentSchema,
  type JsonValue,
  type ToolContent,
  type ToolResult,
  type CapabilityState,
  type CapabilityPin,
  type ImageAttachmentRef,
  type ToolFileRefSchema,
  type OperationApprovalScope,
} from '@workspace/shared'
import type { CapabilityRole } from '../skills/trusted-skills.ts'
import type { WorkflowExecution } from '../workflows/workflow-tool.ts'

export interface ToolContext {
  readonly permissionPreset?: import('@workspace/shared').PermissionPreset
  readonly callId: string
  readonly rootCallId: string
  readonly sessionId: string
  readonly stepId: string
  readonly projectId: string
  readonly signal: AbortSignal
  readonly plugins?: {
    approval: (args: import('@workspace/shared').PluginAction) => OperationApprovalScope | undefined
    execute: (args: import('@workspace/shared').PluginAction) => Promise<import('@workspace/shared').PluginReceipt>
  }
  readonly native?: import('../native/native-service.ts').NativeBinding
  readonly browser?: import('../browser/browser-tools.ts').BrowserToolExecution
  readonly web?: import('../web/web-providers.ts').WebProviders
  readonly todo?: { allowParallelInProgress: boolean }
  readonly exitPlanMode?: (plan: string) => Promise<{ approved: boolean }>
  readonly present?: (files: import('@workspace/shared').PresentedFile[]) => import('@workspace/shared').PresentResult
  readonly worktree?: import('../worktrees/worktree-tools.ts').WorktreeExecution
  readonly workspace?: import('./workspace-tools.ts').WorkspaceToolExecution
  readonly process?: import('../process/process-tools.ts').ProcessToolExecution
  readonly ptc?: import('../ptc/ptc-host.ts').PtcExecution
  readonly workflow?: WorkflowExecution
  readonly jobs?: import('./job-tools.ts').JobToolExecution
  readonly attachments: {
    saveImages?: (images: { data: Buffer; mediaType: ImageAttachmentRef['mediaType']; name: string }[]) => Promise<ImageAttachmentRef[]>
    handle: (ref: ImageAttachmentRef | Static<typeof ToolFileRefSchema>) => { kind: 'handle'; id: string }
  }
  readonly inputs: { list: () => { id: string; name: string; bytes: number }[]; readText: (fileId: string) => string }
  readonly builtin: (name: string, args: unknown) => Promise<JsonValue>
  readonly invoke: (name: string, args: unknown, signal?: AbortSignal) => Promise<ToolResult>
}
export interface ToolDefinition {
  name: string
  description: string
  version: string
  parameters: TSchema
  output: {
    schema: TSchema
    render: (args: unknown, value: JsonValue) => ToolContent
    project?: (args: unknown, value: JsonValue, context: ToolContext) => Promise<ToolContent>
    presentation?: (args: unknown, value: JsonValue) => NonNullable<ToolResult['meta']>
    failure?: (value: JsonValue) => ToolResult['error']
  }
  execute: (args: unknown, context: ToolContext) => Promise<unknown>
  authorize?: (args: unknown, context: ToolContext) => Promise<void>
  /** Code-owned presentation of a protected operation; model arguments cannot grant it. */
  approval?: (args: unknown, context: ToolContext) => OperationApprovalScope | undefined
  isConcurrencySafe?: (args: unknown) => boolean
  roles: readonly CapabilityRole[]
  permission?: 'file' | 'browser'
  initial?: boolean
}
export interface ToolRegistry {
  setWithdrawn: (pins: readonly CapabilityPin[]) => void
  isWithdrawn: (pin: CapabilityPin) => boolean
  retain: (definition: ToolDefinition) => () => void
  drain: (definition: ToolDefinition) => Promise<void>
  rememberRetired: (pins: readonly CapabilityPin[]) => void
  validateReplacement: (previous: readonly ToolDefinition[], next: readonly ToolDefinition[]) => void
  replace: (previous: readonly ToolDefinition[], next: readonly ToolDefinition[]) => ToolDefinition[]
  register: (definition: ToolDefinition) => () => void
  get: (name: string) => ToolDefinition | undefined
  list: () => ToolDefinition[]
  snapshot: (names: readonly string[]) => ReadonlyMap<string, ToolDefinition>
}

/** A code-owned registry. Removed registrations reject new calls; retained definitions can finish their bodies. */
export const createToolRegistry = (): ToolRegistry => {
  const entries = new Map<string, ToolDefinition>()
  const withdrawn = new Set<string>()
  const retired = new Set<string>()
  const executions = new WeakMap<ToolDefinition, { count: number; drained: Set<() => void> }>()
  const validateReplacement: ToolRegistry['validateReplacement'] = (previous, next) => {
    const owned = new Set(previous)
    const names = new Set(next.map((tool) => tool.name))
    if (names.size !== next.length || next.some((tool) => !/^[a-z][A-Za-z0-9_-]{0,63}$/.test(tool.name) || (entries.has(tool.name) && !owned.has(entries.get(tool.name)!))))
      throw new Error('Invalid, conflicting or excessive tool catalog')
    const remaining = 64 - entries.size + previous.filter((tool) => entries.get(tool.name) === tool).length
    if (next.length > remaining) throw new Error(`Tool catalog exceeds B07 registry limit (64 total; ${remaining} slots available)`)
  }
  return {
    setWithdrawn: (pins) => {
      withdrawn.clear()
      pins.forEach((pin) => withdrawn.add(JSON.stringify([pin.name, pin.version, pin.hash])))
    },
    rememberRetired: (pins) => {
      pins.forEach((pin) => retired.add(JSON.stringify([pin.name, pin.version, pin.hash])))
    },
    validateReplacement,
    isWithdrawn: (pin) => retired.has(JSON.stringify([pin.name, pin.version, pin.hash])) || (!entries.has(pin.name) && withdrawn.has(JSON.stringify([pin.name, pin.version, pin.hash]))),
    replace: (previous, next) => {
      const owned = new Set(previous)
      validateReplacement(previous, next)
      const prepared = next.map((tool) => {
        const old = entries.get(tool.name)
        if (old && owned.has(old) && canonicalJson(registryToolPin(old)) === canonicalJson(registryToolPin(tool))) return old
        return Object.freeze({ ...tool, parameters: structuredClone(tool.parameters), output: Object.freeze({ ...tool.output, schema: structuredClone(tool.output.schema) }) })
      })
      previous.forEach((tool) => {
        if (entries.get(tool.name) === tool && !prepared.includes(tool)) {
          entries.delete(tool.name)
          const pin = registryToolPin(tool)
          retired.add(JSON.stringify([pin.name, pin.version, pin.hash]))
        }
      })
      prepared.forEach((tool) => {
        entries.set(tool.name, tool)
        const pin = registryToolPin(tool)
        retired.delete(JSON.stringify([pin.name, pin.version, pin.hash]))
        if (!executions.has(tool)) executions.set(tool, { count: 0, drained: new Set() })
      })
      return prepared
    },
    retain: (definition) => {
      const state = executions.get(definition)
      if (!state) throw new Error('Tool definition is not owned by this registry')
      state.count++
      let active = true
      return (): void => {
        if (!active) return
        active = false
        if (--state.count === 0) {
          state.drained.forEach((resolve) => resolve())
          state.drained.clear()
        }
      }
    },
    drain: (definition) => {
      const state = executions.get(definition)
      return state?.count
        ? new Promise((resolve) => {
            state.drained.add(resolve)
          })
        : Promise.resolve()
    },
    register: (definition): (() => void) => {
      if (!/^[a-z][A-Za-z0-9_-]{0,63}$/.test(definition.name) || entries.has(definition.name) || entries.size >= 64) throw new Error('Invalid, duplicate or excessive tool registration')
      const entry = Object.freeze({
        ...definition,
        parameters: structuredClone(definition.parameters),
        output: Object.freeze({ ...definition.output, schema: structuredClone(definition.output.schema) }),
      })
      entries.set(entry.name, entry)
      executions.set(entry, { count: 0, drained: new Set() })
      return (): void => {
        if (entries.get(entry.name) === entry) entries.delete(entry.name)
      }
    },
    get: (name) => entries.get(name),
    list: () => [...entries.values()],
    snapshot: (names) =>
      new Map(
        names.flatMap((name) => {
          const entry = entries.get(name)
          return entry ? [[name, entry]] : []
        }),
      ),
  }
}

/** Typed authoring is erased only at the registry boundary, after runtime input validation. */
export const defineTool = <I extends TSchema, O extends TSchema>(
  definition: Omit<ToolDefinition, 'parameters' | 'output' | 'execute' | 'approval'> & {
    parameters: I
    output: {
      schema: O
      render: (args: Static<I>, value: Static<O>) => ToolContent
      presentation?: (args: Static<I>, value: Static<O>) => NonNullable<ToolResult['meta']>
      failure?: (value: Static<O>) => ToolResult['error']
    }
    execute: (args: Static<I>, context: ToolContext) => Promise<Static<O>>
    approval?: (args: Static<I>, context: ToolContext) => OperationApprovalScope | undefined
  },
): ToolDefinition => definition as unknown as ToolDefinition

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

export const concurrencySafe = (tool: ToolDefinition | undefined, args: unknown): boolean => {
  try {
    return !!tool && Value.Check(tool.parameters, args) && tool.isConcurrencySafe?.(args) === true
  } catch {
    return false
  }
}

export class ToolExecutionError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ToolExecutionError'
    this.code = code
  }
}
export const toolFailure = (code: string, message: string, name = 'ToolExecutionError'): ToolResult => ({
  content: [{ type: 'text', text: message }],
  error: { code, message: message.slice(0, 2000), name },
})

/** Validate canonical output before projecting independent model content and replayable UI metadata. */
export const dispatchTool = async (tool: ToolDefinition, args: unknown, context: ToolContext): Promise<ToolResult> => {
  try {
    const value = snapshotJsonValue(await tool.execute(args, context))
    if (!Value.Check(tool.output.schema, value)) throw new ToolExecutionError('INVALID_TOOL_OUTPUT', `Tool "${tool.name}" returned invalid output`)
    const content = tool.output.project ? await tool.output.project(args, value, context) : tool.output.render(args, value)
    if (!Value.Check(ToolContentSchema, content)) throw new ToolExecutionError('INVALID_TOOL_OUTPUT', 'Tool returned invalid model content')
    const meta = tool.output.presentation?.(args, value)
    const error = tool.output.failure?.(value)
    return { value, content: snapshotJsonValue(content) as ToolContent, ...(error ? { error } : {}), ...(meta ? { meta: { renderer: meta.renderer, data: snapshotJsonValue(meta.data) } } : {}) }
  } catch (error: unknown) {
    return toolFailure(
      error instanceof ToolExecutionError ? error.code : context.signal.aborted && error instanceof Error && error.name === 'AbortError' ? 'ABORTED' : 'TOOL_EXECUTION_FAILED',
      error instanceof Error ? error.message : 'Tool execution failed',
      error instanceof Error ? error.name : undefined,
    )
  }
}
