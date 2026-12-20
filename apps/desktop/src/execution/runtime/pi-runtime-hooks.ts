/** Pi agent hooks: request preparation, tool intent admission, turn settlement, steering and event commits. */
import type { Agent, AgentContext, AgentMessage, AgentRequestUpdate, AgentTurnContext, AgentTurnDecision, BeforeToolCallContext, BeforeToolCallResult } from '@earendil-works/pi-agent-core'
import { getCurrentSystemMessage, getCurrentTools, getToolStateChanges, toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import type { SystemMessage } from '@earendil-works/pi-ai'
import { CapabilityStateSchema, ToolDeclarationsSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import { parsePiTranscript } from '../agent/pi-recovery.ts'
import { planPrompt } from '../control/plan-prompt.ts'
import { piModelRoute } from '../models/pi-model.ts'
import type { PiOperation, PiReply } from './runtime-protocol.ts'
import { requestFromMain } from './pi-runtime-request.ts'
import { piDefinitions } from './pi-runtime-tools.ts'
import type { PiRunState } from './pi-runtime-types.ts'

/** Prepare each provider request with fresh step identity, tool snapshot and plan policy section. */
export const preparePiRequest = async (state: PiRunState, context: AgentContext): Promise<AgentRequestUpdate> => {
  await state.messagesCommitted
  state.stepId = randomUUID()
  const result = await requestFromMain(state, { kind: 'step', stepId: state.stepId, model: state.loaded.model ?? piModelRoute })
  if (result.stop) {
    state.stopped = true
    throw new Error('Request boundary denied')
  }
  const current = parseDto(CapabilityStateSchema, JSON.parse(result.text) as unknown)
  state.activeTools = current.enabled
  state.declarations = parseDto(ToolDeclarationsSchema, 'declarations' in result ? result.declarations : [])
  const tools = piDefinitions(state, state.activeTools)
  const changes = getToolStateChanges(getCurrentTools(context.messages), tools.map(toToolDeclaration))
  const section = 'planActive' in result && result.planActive ? planPrompt : null
  const changed = (getCurrentSystemMessage(context.messages)?.sections?.['plan:policy'] ?? null) !== section
  const update: SystemMessage = { role: 'system', content: '', timestamp: Date.now(), ...changes, ...(changed ? { sections: { 'plan:policy': section } } : {}) }
  if (changed || changes.toolsAdded.length || changes.toolsRemoved.length) {
    await requestFromMain(state, { kind: 'message', text: JSON.stringify(update) })
    return { context: { ...context, tools, messages: [...context.messages, update] } }
  }
  return { context: { ...context, tools } }
}

/** Main's durable intent ACK is the barrier preceding each tool effect, including later batch entries. */
export const beforePiToolCall = async (state: PiRunState, { toolCall, args }: BeforeToolCallContext): Promise<BeforeToolCallResult | undefined> => {
  await state.messagesCommitted
  if (state.stopped || state.fatal || state.options.signal.aborted) return { block: true, reason: 'Run stopped before this tool.', terminate: true }
  if (!state.activeTools.includes(toolCall.name)) return { block: true, reason: 'Unregistered tool' }
  const result = await requestFromMain(state, { kind: 'intent', callId: toolCall.id, name: toolCall.name, args: JSON.stringify(args) })
  state.stopped ||= result.stop
  return result.stop || result.isError ? { block: true, reason: result.text, terminate: result.stop } : undefined
}

const completeMissingToolResults = async (state: PiRunState, context: AgentContext, message: AgentTurnContext['message'], toolResults: AgentTurnContext['toolResults']): Promise<void> => {
  // Pi abort may skip remaining tool calls. Complete their transcript outcomes without executing them.
  const finished = new Set(toolResults.map((result): string => result.toolCallId))
  for (const call of message.content) {
    if (call.type !== 'toolCall' || finished.has(call.id)) continue
    const result: AgentMessage = {
      role: 'toolResult',
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: 'text', text: 'Run stopped; tool was not executed.' }],
      isError: true,
      timestamp: Date.now(),
    }
    context.messages.push(result)
    if (!state.fatal) await requestFromMain(state, { kind: 'message', text: JSON.stringify(result) })
  }
}

const applySteeringInputs = (state: PiRunState, steering: NonNullable<PiReply['steering']>): void => {
  const agent = state.agent!
  for (const input of steering) {
    for (const background of parsePiTranscript(input.context ?? '')) agent.steer(background)
    const message: AgentMessage & { steeringId?: string } = input.message
      ? parsePiTranscript(`[${input.message}]`)[0]!
      : { role: 'user', content: input.text, timestamp: input.timestamp, steeringId: input.id }
    agent.steer(message)
  }
}

/** End mixed batches explicitly and convert durable steering or stop results into a turn decision. */
export const finishPiTurn = async (state: PiRunState, { context, message, toolResults }: AgentTurnContext): Promise<AgentTurnDecision | undefined> => {
  await state.messagesCommitted
  await completeMissingToolResults(state, context, message, toolResults)
  if (state.fatal) return { action: 'end' }
  const saved = await requestFromMain(state, {
    kind: 'turn',
    context: JSON.stringify(context.messages),
    failed: ['error', 'aborted', 'length'].includes(message.stopReason),
    stopReason: message.stopReason,
    noProgress: toolResults.length === 0,
  })
  if ('context' in saved && saved.context) context.messages = parsePiTranscript(saved.context)
  if (saved.stop || state.options.signal.aborted) {
    state.stopped ||= saved.stop
    return { action: 'end' }
  }
  if ('steering' in saved && saved.steering?.length) {
    applySteeringInputs(state, saved.steering)
    state.stopped = false
    return { action: 'continue' }
  }
  state.stopped ||= saved.stop
  return state.stopped || state.options.signal.aborted ? { action: 'end' } : undefined
}

const commitAssistantMessage = (state: PiRunState, message: AgentMessage): void => {
  const operation: PiOperation = {
    kind: 'message',
    text: JSON.stringify(message),
    ...(message.role === 'assistant'
      ? {
          ...(state.requestId ? { requestId: state.requestId } : {}),
          outputTokens: message.usage.output,
          failed: ['error', 'aborted', 'length'].includes(message.stopReason),
        }
      : {}),
  }
  state.messagesCommitted = state.messagesCommitted.then(async (): Promise<void> => {
    await requestFromMain(state, operation)
  })
  // Pi emits synchronously; the next tool/step and settle await the durable message queue.
  void state.messagesCommitted.catch((): void => {})
}

/** Subscribe to Pi events: persist completed messages in order and stream bounded text partials. */
export const subscribePiAgent = (state: PiRunState, agent: Agent): (() => void) =>
  agent.subscribe((event): void => {
    if (state.fatal) return
    if (event.type === 'message_end') commitAssistantMessage(state, event.message)
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta' && state.requestId) {
      const delta = event.assistantMessageEvent.delta
      for (let offset = 0; offset < delta.length; offset += 2000) state.options.partial(delta.slice(offset, offset + 2000), state.requestId)
    }
  })
