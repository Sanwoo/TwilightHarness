import {
  type CapabilityPin,
  type ImageAttachmentRef,
  type PluginAction,
  type PluginReceipt,
  type ToolContent,
  type ToolFileRefSchema,
  type ToolResult,
  capabilityPinKey,
  ToolContentSchema,
} from '@workspace/shared/capabilities'
import { type JsonValue, snapshotJsonValue } from '@workspace/shared/common'
import type { OperationApprovalScope, PermissionPreset } from '@workspace/shared/tasks'
import type { PresentedFile, PresentResult } from '@workspace/shared/resources'
import type { Static, TSchema } from 'typebox'
import { Value } from 'typebox/value'
import { type BrowserToolExecution } from '../../capabilities/browser/browser-tools.ts'
import { type NativeBinding } from '../../capabilities/native/native-service.ts'
import { type ProcessToolExecution } from '../../platform/process/process-tools.ts'
import { type PtcExecution } from '../ptc/ptc-host.ts'
import type { CapabilityRole } from '../../extensions/skills/trusted-skills.ts'
import { type WebProviders } from '../../capabilities/web/web-providers.ts'
import type { WorkflowExecution } from '../../automation/workflows/workflow-tool.ts'
import { type WorktreeExecution } from '../../capabilities/worktrees/worktree-tools.ts'
import { type JobToolExecution } from '../../automation/jobs/job-tools.ts'
import { type WorkspaceToolExecution } from '../../resources/workspace/workspace-tools.ts'
import {
  drainRegistryTool,
  isRegistryPinWithdrawn,
  registerRegistryTool,
  replaceRegistryTools,
  retainRegistryTool,
  validateRegistryReplacement,
  type RegistryState,
} from './tool-registry-lifecycle.ts'

/** Hash the code-owned tool shape and approval marker into a stable capability pin. */
export { registryToolPin } from './tool-registry-lifecycle.ts'

export interface ToolContext {
  readonly permissionPreset?: PermissionPreset | undefined
  readonly callId: string
  readonly rootCallId: string
  readonly sessionId: string
  readonly stepId: string
  readonly projectId: string
  readonly signal: AbortSignal
  readonly plugins?:
    | {
        approval: (args: PluginAction) => OperationApprovalScope | undefined | Promise<OperationApprovalScope | undefined>
        execute: (args: PluginAction) => Promise<PluginReceipt>
      }
    | undefined
  readonly native?: NativeBinding | undefined
  readonly browser?: BrowserToolExecution | undefined
  readonly web?: WebProviders | undefined
  readonly todo?: { allowParallelInProgress: boolean } | undefined
  readonly exitPlanMode?: ((plan: string) => Promise<{ approved: boolean }>) | undefined
  readonly present?: ((files: PresentedFile[]) => PresentResult) | undefined
  readonly worktree?: WorktreeExecution | undefined
  readonly workspace?: WorkspaceToolExecution | undefined
  readonly process?: ProcessToolExecution | undefined
  readonly ptc?: PtcExecution | undefined
  readonly workflow?: WorkflowExecution | undefined
  readonly jobs?: JobToolExecution | undefined
  readonly attachments: {
    saveImages?: ((images: { data: Buffer; mediaType: ImageAttachmentRef['mediaType']; name: string }[]) => Promise<ImageAttachmentRef[]>) | undefined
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
    /** Bound durable replay, reusing the dispatched presentation when it already contains the recorded value. */
    record?: (args: unknown, value: JsonValue, meta: ToolResult['meta']) => JsonValue
    failure?: (value: JsonValue) => ToolResult['error']
  }
  execute: (args: unknown, context: ToolContext) => Promise<unknown>
  authorize?: (args: unknown, context: ToolContext) => Promise<void>
  /** Code-owned presentation of a protected operation; model arguments cannot grant it. */
  approval?: (args: unknown, context: ToolContext) => OperationApprovalScope | undefined | Promise<OperationApprovalScope | undefined>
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
  const state: RegistryState = { entries: new Map(), withdrawn: new Set(), retired: new Set(), executions: new WeakMap() }
  return {
    setWithdrawn: (pins) => {
      state.withdrawn.clear()
      pins.forEach((pin) => state.withdrawn.add(capabilityPinKey(pin)))
    },
    rememberRetired: (pins) => {
      pins.forEach((pin) => state.retired.add(capabilityPinKey(pin)))
    },
    validateReplacement: (previous, next) => validateRegistryReplacement(state, previous, next),
    isWithdrawn: (pin) => isRegistryPinWithdrawn(state, pin),
    replace: (previous, next) => replaceRegistryTools(state, previous, next),
    retain: (definition) => retainRegistryTool(state, definition),
    drain: (definition) => drainRegistryTool(state, definition),
    register: (definition) => registerRegistryTool(state, definition),
    get: (name) => state.entries.get(name),
    list: () => [...state.entries.values()],
    snapshot: (names) =>
      new Map(
        names.flatMap((name) => {
          const entry = state.entries.get(name)
          return entry ? [[name, entry]] : []
        }),
      ),
  }
}

/** Typed authoring is erased only at the registry boundary, after runtime input validation. */
export const defineTool = <I extends TSchema, O extends TSchema>(
  definition: Omit<ToolDefinition, 'parameters' | 'output' | 'execute' | 'approval' | 'authorize' | 'isConcurrencySafe'> & {
    parameters: I
    output: {
      schema: O
      render: (args: Static<I>, value: Static<O>) => ToolContent
      project?: (args: Static<I>, value: Static<O>, context: ToolContext) => Promise<ToolContent>
      presentation?: (args: Static<I>, value: Static<O>) => NonNullable<ToolResult['meta']>
      record?: (args: Static<I>, value: Static<O>, meta: ToolResult['meta']) => JsonValue
      failure?: (value: Static<O>) => ToolResult['error']
    }
    execute: (args: Static<I>, context: ToolContext) => Promise<Static<O>>
    authorize?: (args: Static<I>, context: ToolContext) => Promise<void>
    isConcurrencySafe?: (args: Static<I>) => boolean
    approval?: (args: Static<I>, context: ToolContext) => OperationApprovalScope | undefined | Promise<OperationApprovalScope | undefined>
  },
): ToolDefinition => definition as unknown as ToolDefinition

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
