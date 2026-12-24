/**
 * Module: execution/agent/pi-tool-batch-runtime
 * Responsibility: admitted batch lifecycle, rolling tool execution and durable result replay.
 * Boundary: commits and authorization remain host callbacks; results replay only from committed artifacts.
 */
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { PiReplySchema, type PiOperation, type PiReply } from '../runtime/runtime-protocol.ts'
import { parseDto } from '@workspace/shared/common'
import { toolReply as reply } from '../tools/pi-content-tools.ts'
import type { Call, PreparedTool } from '../tools/pi-tool-execution.ts'
import { concurrencySafe, toolFailure, type ToolDefinition } from '../tools/tool-registry.ts'
import { executeToolBatch } from '../tools/tool-scheduler.ts'
import { ensureToolIntent } from './pi-tool-batch-intents.ts'
import { completePreparedTool, dispatchPreparedTool, prepareToolCall } from './pi-tool-batch-prepare.ts'
import type { ToolBatchState } from './pi-tool-batch-state.ts'
import { automaticToolBatchLimit } from '@workspace/shared/tasks'
import { samePiArguments } from './pi-recovery.ts'

/** Pin the allowed enabled tools for this batch and return their ordered definitions. */
export const pinStepTools = (state: ToolBatchState, enabled: string[]): readonly ToolDefinition[] => {
  state.stepTools = state.options.registry.snapshot(enabled)
  return [...state.stepTools.values()]
}

/** Admit one assistant tool intent, extending the current batch or starting a fresh one after results. */
export const admitToolIntent = async (state: ToolBatchState, operation: Extract<PiOperation, { kind: 'intent' }>, enabled: string[]): Promise<PiReply> => {
  if (state.batch && state.results.size && !state.calls.some((call) => call.id === operation.callId)) {
    await state.batch
    state.calls = []
    state.batch = undefined
    state.stoppedBatch = false
  }
  const args: unknown = JSON.parse(operation.args)
  const planned = state.calls.find((call) => call.id === operation.callId)
  if (state.calls.length && (!planned || planned.name !== operation.name || !samePiArguments(JSON.stringify(planned.arguments), args)))
    throw new Error('Tool call is outside the admitted assistant batch')
  if (!state.options.registry.get(operation.name)) return { ...reply('Unregistered tool', false, true), result: toolFailure('UNKNOWN_TOOL', `Unknown tool "${operation.name}"`) }
  await ensureToolIntent(state, { id: operation.callId, name: operation.name, arguments: args })
  if (!state.calls.length) {
    state.calls = [{ id: operation.callId, name: operation.name, arguments: args }]
    state.batch = undefined
    state.stoppedBatch = false
  }
  state.stepTools ??= state.options.registry.snapshot(enabled)
  return reply('Intent committed')
}

/** Finish an admitted batch before a toolResult message is accepted. */
export const beforeBatchMessage = async (state: ToolBatchState, message: AgentMessage): Promise<void> => {
  if (message.role === 'toolResult' && state.calls.length) await runToolBatch(state)
}

/** Replace the admitted batch with the assistant's bounded tool call list. */
export const acceptAssistantMessage = async (state: ToolBatchState, message: Extract<AgentMessage, { role: 'assistant' }>): Promise<void> => {
  if (state.batch) await state.batch
  state.calls = message.content.flatMap((part): Call[] => (part.type === 'toolCall' ? [{ id: part.id, name: part.name, arguments: part.arguments }] : []))
  state.batch = undefined
  state.stoppedBatch = false
}

/** Execute one admitted call from the current assistant batch and return its durable reply. */
export const executeToolCall = async (state: ToolBatchState, callId: string): Promise<PiReply> => {
  if (!state.calls.some((call) => call.id === callId)) return reply('Tool call is outside the admitted assistant batch', true, true)
  await runToolBatch(state)
  return readToolResult(state, callId)
}

/** Replay only a committed durable result for an acknowledged call id. */
export const readToolResult = async (state: ToolBatchState, callId: string): Promise<PiReply> => {
  if (state.batch) await state.batch
  const intent = state.intents.get(callId)
  const recorded = intent ? state.options.state().tools.find((tool) => tool.id === intent.id) : undefined
  // A durable result is the only ACK retry source, including after cancellation.
  if (recorded?.result) return parseDto(PiReplySchema, JSON.parse(state.options.resources.readArtifact(state.options.task.projectId, recorded.result)) as unknown)
  return reply('No committed result for this call', true, true)
}

/** Run the admitted calls through the ordered rolling tool scheduler. */
export const runToolBatch = (state: ToolBatchState): Promise<void> => {
  if (state.batch) return state.batch
  state.batchActive = true
  const prepared = new Map<string, PreparedTool>()
  state.batch = executeToolBatch(state.calls, {
    signal: state.options.signal,
    limit: automaticToolBatchLimit,
    stopped: () => state.stoppedBatch,
    parallel: (call) => concurrencySafe(state.stepTools?.get(call.name), call.arguments),
    prepare: async (call) => {
      const entry = await prepareToolCall(state, call)
      prepared.set(call.id, entry)
      return entry
    },
    dispatch: (entry) => dispatchPreparedTool(state, entry),
    complete: async (call, outcome): Promise<void> => {
      await completePreparedTool(state, prepared.get(call.id)!, outcome)
    },
    skip: async (call) => {
      const entry = await prepareToolCall(state, call, true)
      prepared.set(call.id, entry)
      return entry.immediate!
    },
  }).finally((): void => {
    state.batchActive = false
    prepared.forEach((entry) => entry.release())
  })
  return state.batch
}

/** Await any active admitted batch for clean drain. */
export const drainToolBatch = async (state: ToolBatchState): Promise<void> => {
  if (state.batch) await state.batch
}

/** Close the browser resource owned by the current admitted batch, if any. */
export const closeBatchBrowser = async (state: ToolBatchState): Promise<void> => {
  await state.browser.current?.close()
}
