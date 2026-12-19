/**
 * Module: automation/workflows/workflow-host-channel
 * Responsibility: supervised workflow process RPC dispatch, member lifecycle and event emission.
 * Boundary: runs in main through ProcessHost; all real agent work delegates to the existing Pi child Host.
 */
import { WorkflowError, WorkflowResultSchema, type ModelSelection, type WorkflowEvent, type WorkflowInput, type WorkflowMember, type WorkflowResult } from '@workspace/shared/capabilities'
import { parseDto, snapshotJsonValue, type JsonValue } from '@workspace/shared/common'
import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import { subagentHost, type SubagentParent } from '../../execution/agent/subagent-host.ts'
import type { JobHandle } from '../jobs/job-registry.ts'
import { validateWorkflowAgentOptions, type WorkflowAgentOptions } from './workflow-validation.ts'

const CallSchema = Type.Object({ method: Type.Enum(['init', 'phase', 'log', 'agent', 'result', 'complete']), args: Type.Unknown() }, { additionalProperties: false })
const AgentSchema = Type.Object(
  { prompt: Type.String({ minLength: 1 }), seq: Type.Integer({ minimum: 1, maximum: 1000 }), phase: Type.Optional(Type.String()), opts: Type.Record(Type.String(), Type.Unknown()) },
  { additionalProperties: false },
)

/** Event payload carried on the harness.workflow namespace. */
export type WorkflowEventData = WorkflowEvent extends infer E ? (E extends WorkflowEvent ? Omit<E, 'namespace' | 'runId' | 'time'> : never) : never

/** Live state of one workflow member agent. */
export interface WorkflowMemberState {
  info: WorkflowMember
  done: Promise<void>
  ended: boolean
  cleanup?: Promise<void>
  value?: JsonValue
  error?: string
}

/** Shared mutable state for one workflow process channel. */
export interface WorkflowChannelState {
  completion?: WorkflowResult
  eventBytes: number
  narrations: number
}

/** Shared state for one supervised workflow run and its control channel. */
export interface WorkflowChannelContext {
  resources: PiResources
  parent: SubagentParent
  input: WorkflowInput
  job?: JobHandle | undefined
  abort: AbortController
  guard: () => void
  emit: (data: WorkflowEventData) => Promise<void>
  members: Map<string, WorkflowMemberState>
  children: ReturnType<typeof subagentHost>
  state: WorkflowChannelState
}

type WorkflowCall = Static<typeof CallSchema>
type WorkflowMemberSettlement = Awaited<ReturnType<WorkflowChannelContext['children']['wait']>>[number]

/** Dispose a workflow member once through the existing Pi child Host cleanup path. */
export const disposeWorkflowMember = (context: WorkflowChannelContext, id: string, member: WorkflowMemberState): Promise<void> => (member.cleanup ??= context.children.dispose(context.parent, id))

/** Emit the terminal workflow/agent-end event for a member at most once. */
export const endWorkflowMember = async (context: WorkflowChannelContext, member: WorkflowMemberState, outcome: 'completed' | 'failed' | 'cancelled'): Promise<void> => {
  if (member.ended) return
  member.ended = true
  await context.emit({ type: 'workflow/agent-end', member: member.info, outcome })
}

const recordWorkflowNarration = async (context: WorkflowChannelContext, method: 'phase' | 'log', args: unknown): Promise<{ value: null }> => {
  if (typeof args !== 'string' || (method === 'phase' && !args.length)) throw new WorkflowError('INVALID_ARGUMENT', 'Expected a progress string')
  context.state.eventBytes += Buffer.byteLength(args)
  if (context.state.eventBytes > 262144 || ++context.state.narrations > 2048) throw new WorkflowError('ITEM_CAP', 'Workflow narration exceeds 256 KiB or 2048 entries')
  await context.emit(method === 'phase' ? { type: 'workflow/phase', title: args } : { type: 'workflow/log', message: args })
  return { value: null }
}

const readWorkflowMemberResult = async (context: WorkflowChannelContext, args: unknown, rpcSignal: AbortSignal): Promise<{ value: { value: JsonValue } }> => {
  if (typeof args !== 'string' || !context.members.has(args)) throw new WorkflowError('INVALID_ARGUMENT', 'Unknown Workflow member')
  const member = context.members.get(args)!
  rpcSignal.throwIfAborted()
  let cancel = (): void => {}
  await Promise.race([
    member.done,
    new Promise<never>((_resolve, reject) => {
      cancel = (): void => reject(rpcSignal.reason)
      rpcSignal.addEventListener('abort', cancel, { once: true })
      if (rpcSignal.aborted) cancel()
    }),
  ]).finally(() => rpcSignal.removeEventListener('abort', cancel))
  rpcSignal.throwIfAborted()
  context.guard()
  if (member.error) throw new WorkflowError('AGENT_RESULT', member.error)
  return { value: { value: member.value ?? null } }
}

const workflowMemberLabel = (opts: WorkflowAgentOptions, prompt: string): string => {
  const firstLine = prompt.split('\n')[0]!
  return opts.label ?? (firstLine.length > 48 ? `${firstLine.slice(0, 47)}…` : firstLine)
}

const resolveWorkflowAgentModel = (context: WorkflowChannelContext, opts: WorkflowAgentOptions): ModelSelection | undefined => {
  const parentTask = context.resources.readTask(context.parent.taskId)
  const inheritedModel = context.parent.id === parentTask.taskId ? parentTask.agent?.model : parentTask.children.find((child) => child.id === context.parent.id)?.work?.agent.model
  return opts.provider !== undefined || opts.model !== undefined ? { provider: opts.provider ?? inheritedModel?.provider ?? '', model: opts.model ?? inheritedModel?.model ?? '' } : undefined
}

const settleWorkflowMember = async (context: WorkflowChannelContext, childId: string, member: WorkflowMemberState, opts: WorkflowAgentOptions): Promise<void> => {
  let settled: WorkflowMemberSettlement | undefined
  while (!settled) settled = (await context.children.wait(context.parent, [childId], context.abort.signal, 30000))[0]
  const valid = settled.phase === 'completed' && (!opts.schema || (settled.structured !== undefined && Value.Check(opts.schema, settled.structured)))
  const value = valid ? (opts.schema ? settled.structured! : settled.output) : null
  await disposeWorkflowMember(context, childId, member)
  await endWorkflowMember(context, member, valid ? 'completed' : 'failed')
  member.value = value
}

const startWorkflowMember = async (context: WorkflowChannelContext, args: unknown, markStarting: () => void): Promise<{ value: { childId: string } }> => {
  const input = parseDto(AgentSchema, args)
  const opts = validateWorkflowAgentOptions(snapshotJsonValue(input.opts), (code, message): never => {
    throw new WorkflowError(code, message)
  })
  if (context.members.size >= 1000 || [...context.members.values()].some((row) => row.info.seq === input.seq)) throw new WorkflowError('AGENT_CAP', 'Repeated sequence or total agent cap reached')
  const model = resolveWorkflowAgentModel(context, opts)
  markStarting()
  const receipt = await context.children.start(
    context.parent,
    { prompt: input.prompt, delivery: 'caller', ...(opts.schema ? { outputSchema: opts.schema } : {}), ...(model ? { model } : {}) },
    'spawn',
    context.abort.signal,
  )
  const member: WorkflowMemberState = {
    info: {
      seq: input.seq,
      childId: receipt.childId,
      label: workflowMemberLabel(opts, input.prompt),
      ...(input.phase === undefined ? {} : { phase: input.phase }),
    },
    done: Promise.resolve(),
    ended: false,
  }
  context.members.set(receipt.childId, member)
  await context.emit({ type: 'workflow/agent-start', member: member.info })
  member.done = settleWorkflowMember(context, receipt.childId, member, opts).catch(async (error: unknown): Promise<void> => {
    member.error = String(error)
    if (!context.abort.signal.aborted) await endWorkflowMember(context, member, 'failed')
  })
  void member.done.catch(() => {})
  return { value: { childId: receipt.childId } }
}

const dispatchWorkflowCall = async (context: WorkflowChannelContext, concurrency: number, call: WorkflowCall, rpcSignal: AbortSignal, markStarting: () => void): Promise<JsonValue> => {
  if (call.method === 'init') return { value: snapshotJsonValue({ ...context.input, concurrency }) }
  if (call.method === 'phase' || call.method === 'log') return recordWorkflowNarration(context, call.method, call.args)
  if (call.method === 'complete') {
    context.state.completion = parseDto(WorkflowResultSchema, call.args)
    return { value: null }
  }
  if (call.method === 'result') return readWorkflowMemberResult(context, call.args, rpcSignal)
  return startWorkflowMember(context, call.args, markStarting)
}

const invokeWorkflowTool = async (context: WorkflowChannelContext, concurrency: number, name: string, raw: unknown, rpcSignal: AbortSignal): Promise<JsonValue> => {
  let method: string | undefined
  let starting = false
  try {
    context.guard()
    const call = parseDto(CallSchema, raw)
    if ((name === 'workflow_result') !== (call.method === 'result')) throw new WorkflowError('INVALID_ARGUMENT', 'Invalid Workflow channel')
    method = call.method
    if (context.state.completion) throw new WorkflowError('INVALID_ARGUMENT', 'Workflow already completed')
    return await dispatchWorkflowCall(context, concurrency, call, rpcSignal, () => {
      starting = true
    })
  } catch (error: unknown) {
    return {
      error: {
        code: error instanceof WorkflowError ? error.code : starting ? 'AGENT_START' : method === 'result' ? 'AGENT_RESULT' : 'INVALID_ARGUMENT',
        message: String(error).slice(0, 2000),
      },
    }
  }
}

/** Create the tool invocation bridge bound to one workflow process and its member state. */
export const createWorkflowInvoke = (context: WorkflowChannelContext, concurrency: number): ((name: string, raw: unknown, rpcSignal: AbortSignal) => Promise<JsonValue>) => {
  return (name, raw, rpcSignal) => invokeWorkflowTool(context, concurrency, name, raw, rpcSignal)
}
