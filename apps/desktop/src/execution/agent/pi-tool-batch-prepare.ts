/**
 * Module: execution/agent/pi-tool-batch-prepare
 * Responsibility: per-call tool context preparation, nested dispatch and result acknowledgement.
 * Boundary: policy and authorization stay in the host callbacks invoked by the tool execution pipeline.
 */
import { randomUUID } from 'node:crypto'
import type { ToolResult } from '@workspace/shared/capabilities'
import type { PiReply } from '../runtime/runtime-protocol.ts'
import type { BuiltinContext, BuiltinEffects } from '../tools/pi-builtin-execution.ts'
import { bindPiToolContext } from '../tools/pi-tool-context.ts'
import { completePiTool, dispatchPiTool, preparePiTool, type Call, type PreparedTool } from '../tools/pi-tool-execution.ts'
import { concurrencySafe, toolFailure, type ToolContext, type ToolDefinition } from '../tools/tool-registry.ts'
import { ensureToolIntent } from './pi-tool-batch-intents.ts'
import type { ToolBatchState } from './pi-tool-batch-state.ts'

const batchBuiltinContext = (state: ToolBatchState, callId: string, callSignal: AbortSignal): BuiltinContext => {
  const options = state.options
  return {
    resources: options.resources,
    allowParallelInProgress: options.allowParallelInProgress,
    task: options.task,
    allowedInputs: options.allowedInputs,
    blob: options.blob,
    corrections: options.corrections,
    state: options.state,
    rootState: options.rootState,
    save: options.save,
    gate: options.gate,
    permissions: options.permissions,
    skills: options.skills,
    role: options.role,
    step: options.step,
    actorId: options.actorId,
    actorAttempt: options.actorAttempt,
    activations: options.activations,
    callId,
    signal: callSignal,
    ...(options.childId !== undefined ? { childId: options.childId } : {}),
    questionConfig: options.questionConfig,
  }
}

/** Dispatch one prepared call through the shared tool execution pipeline. */
export const dispatchPreparedTool = (state: ToolBatchState, prepared: PreparedTool): Promise<ToolResult> => dispatchPiTool(prepared, state.toolExecution)

/** Complete one prepared call, acknowledge its reply and release retained resources. */
export const completePreparedTool = async (state: ToolBatchState, prepared: PreparedTool, outcome: ToolResult): Promise<PiReply> => {
  const output = await completePiTool(prepared, outcome, state.toolExecution)
  state.results.set(prepared.call.id, output)
  state.stoppedBatch ||= output.stop
  prepared.release()
  return output
}

const createNestedInvoke =
  (state: ToolBatchState, call: Call, tool: ToolDefinition | undefined, nested: { accepting: boolean; work: Promise<void> }, callSignal: AbortSignal): ToolContext['invoke'] =>
  (name, args, invocationSignal) => {
    // A default-exclusive transport can invoke admitted tools through this same pipeline.
    // Parallel parents cannot introduce an exclusive operation across a sibling barrier.
    if (!nested.accepting || concurrencySafe(tool, call.arguments)) return Promise.resolve(toolFailure('TOOL_POLICY_REJECTED', 'Nested dispatch requires an active exclusive parent'))
    const work = nested.work.then(async (): Promise<ToolResult> => {
      const child = await prepareToolCall(state, {
        id: randomUUID(),
        name,
        arguments: args,
        rootCallId: call.rootCallId ?? call.id,
        parentCallId: call.id,
        signal: AbortSignal.any([callSignal, ...(invocationSignal ? [invocationSignal] : [])]),
      })
      try {
        const outcome = await dispatchPreparedTool(state, child)
        const recorded = (await completePreparedTool(state, child, outcome)).result!
        // A program receives the full value only after its bounded replay record is durable.
        return recorded.error || outcome.value === undefined ? recorded : { ...recorded, value: outcome.value }
      } finally {
        child.release()
      }
    })
    nested.work = work.then((): void => {})
    return work
  }

/** Prepare one admitted call with its bound context, durable intent and live policy checks. */
export const prepareToolCall = async (state: ToolBatchState, call: Call, skip = false): Promise<PreparedTool> => {
  const options = state.options
  const callSignal = call.signal ? AbortSignal.any([options.signal, call.signal]) : options.signal
  const intent = await ensureToolIntent(state, call)
  const tool = state.stepTools?.get(call.name)
  const effects: BuiltinEffects = { sources: [], draft: null, invalidDraft: false }
  const scope = Symbol(call.id)
  const nested = { accepting: false, work: Promise.resolve() }
  const context = bindPiToolContext({
    builtin: batchBuiltinContext(state, call.id, callSignal),
    sessionId: options.sessionId,
    turnId: options.turnId,
    call,
    intent,
    tool,
    effects,
    scope,
    registry: options.registry,
    stepTools: state.stepTools,
    attachments: state.attachments,
    browser: state.browser,
    browserFactory: options.browserFactory,
    permits: options.permits,
    lifecycleContext: options.lifecycleContext,
    invoke: createNestedInvoke(state, call, tool, nested, callSignal),
  })
  const prepared: PreparedTool = { call, intent, tool, args: call.arguments, context, scope, effects, executed: false, nested, release: (): void => {} }
  return preparePiTool(prepared, skip, {
    ...state.toolExecution,
    childId: options.childId,
    actorId: options.actorId,
    actorAttempt: options.actorAttempt,
    rootState: options.rootState,
    capabilities: options.capabilities,
    questionConfig: options.questionConfig,
    stopped: () => state.stoppedBatch,
  })
}
