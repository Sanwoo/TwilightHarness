/** Thin desktop host: Pi owns the only model/tool loop; main owns all authority and durable effects. */
import { Agent, type AgentMessage, type AgentOptions, type StreamFn } from '@earendil-works/pi-agent-core'
import { CapabilityStateSchema, ToolDeclarationsSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { cleanupSessionResources } from '@earendil-works/pi-ai/session-resources'
import { createInitialSystemMessage, toToolDeclaration } from '@earendil-works/pi-ai/utils/transcript'
import { parsePiTranscript, pendingPiCalls } from '../agent/pi-recovery.ts'
import { childFakeModel, demoFakeModel } from '../models/pi-model.ts'
import { PiLoadSchema, type PiLoad } from './runtime-protocol.ts'
import { buildPiAgentConfiguration } from './pi-runtime-config.ts'
import { subscribePiAgent } from './pi-runtime-hooks.ts'
import { requestFromMain } from './pi-runtime-request.ts'
import type { PiRequestState, PiRunState, PiRuntimeHost, PiRuntimeOptions } from './pi-runtime-types.ts'
export type { PiRuntimeHost, PiRuntimeOptions }

const residentAgents = new Map<string, Agent>()
/** Called only after an actor's activation and owned resources have drained. */
export const releasePiAgent = (sessionId: string): void => {
  const agent = residentAgents.get(sessionId)
  if (agent?.signal) throw new Error('Cannot release an executing Agent')
  residentAgents.delete(sessionId)
  cleanupSessionResources(sessionId)
}

const inactiveStream: StreamFn = (): never => {
  throw new Error('Agent has no active request bridge')
}

const initializePiRuntime = async (options: PiRuntimeOptions): Promise<{ state: PiRunState; messages: AgentMessage[] }> => {
  const latch: PiRequestState = { options, fatal: false, stopped: false }
  const loaded = parseDto(PiLoadSchema, JSON.parse((await requestFromMain(latch, { kind: 'load' })).text) as unknown)
  const initial = await requestFromMain(latch, { kind: 'capabilities' })
  if (initial.stop) throw new Error('Run boundary denied')
  const activeTools = parseDto(CapabilityStateSchema, JSON.parse(initial.text) as unknown).enabled
  const declarations = parseDto(ToolDeclarationsSchema, 'declarations' in initial ? initial.declarations : [])
  const messages = parsePiTranscript(loaded.context)
  if (pendingPiCalls(messages).length) throw new Error('Main did not reconcile the tool batch')
  const modelStream = options.stream ?? (loaded.role === 'main' ? demoFakeModel(messages.length > 0, loaded.files[0]?.id) : childFakeModel(loaded.role === 'browser' ? [] : loaded.files))
  const state: PiRunState = {
    options,
    loaded,
    activeTools,
    declarations,
    modelStream,
    fatal: latch.fatal,
    stopped: latch.stopped,
    requestNumber: 0,
    stepId: '',
    messagesCommitted: Promise.resolve(),
  }
  return { state, messages }
}

const applyPiInitialTranscript = (agent: Agent, configuration: AgentOptions, loaded: PiLoad, messages: AgentMessage[]): void => {
  agent.reset()
  agent.state.model = configuration.initialState!.model!
  agent.state.thinkingLevel = configuration.initialState!.thinkingLevel!
  agent.state.tools = configuration.initialState!.tools!
  const baseline = createInitialSystemMessage(configuration.initialState!.systemPrompt, agent.state.tools.map(toToolDeclaration))
  // A fork inherits conversation content; role and output instructions belong to its own activation.
  agent.state.messages = loaded.activationId
    ? [...(baseline ? [baseline] : []), ...(messages[0]?.role === 'system' ? messages.slice(1) : messages)]
    : messages[0]?.role === 'system'
      ? messages
      : [...(baseline ? [baseline] : []), ...messages]
}

const activatePiAgent = (state: PiRunState, messages: AgentMessage[]): Agent => {
  const configuration = buildPiAgentConfiguration(state, messages)
  const agent = residentAgents.get(state.loaded.sessionId) ?? new Agent(configuration)
  if (agent.signal) throw new Error('Session already has a live execution')
  applyPiInitialTranscript(agent, configuration, state.loaded, messages)
  agent.streamFunction = configuration.streamFn
  if (configuration.beforeToolCall) agent.beforeToolCall = configuration.beforeToolCall
  else delete agent.beforeToolCall
  if (configuration.finishTurn) agent.finishTurn = configuration.finishTurn
  else delete agent.finishTurn
  if (configuration.prepareRequest) agent.prepareRequest = configuration.prepareRequest
  else delete agent.prepareRequest
  residentAgents.set(state.loaded.sessionId, agent)
  state.agent = agent
  return agent
}

const runPiRuntime = async (options: PiRuntimeOptions): Promise<void> => {
  const { state, messages } = await initializePiRuntime(options)
  const agent = activatePiAgent(state, messages)
  /** Abort Pi's active stream or tool batch while retaining main's in-flight result commits. */
  const abort = (): void => {
    state.stopped = true
    agent.abort()
  }
  options.signal.addEventListener('abort', abort, { once: true })
  const unsubscribe = subscribePiAgent(state, agent)
  try {
    if (options.signal.aborted) throw new Error('Run cancelled before prompt')
    if (state.loaded.entryMode === 'continue') await agent.continue()
    else if (state.loaded.promptMessages) await agent.prompt(parsePiTranscript(state.loaded.promptMessages))
    else await agent.prompt(state.loaded.prompt)
    await state.messagesCommitted
    if (state.fatal) throw new Error('Main persistence acknowledgement failed')
    await requestFromMain(state, {
      kind: 'settle',
      failed: !!agent.state.errorMessage || agent.state.messages.some((message) => message.role === 'assistant' && message.stopReason === 'length'),
    })
  } finally {
    unsubscribe()
    // Preserve residency identity; the journal owns transcripts and each next run rehydrates them.
    agent.reset()
    agent.state.messages = []
    agent.state.tools = []
    agent.streamFunction = inactiveStream
    delete agent.beforeToolCall
    delete agent.finishTurn
    delete agent.prepareRequest
    options.signal.removeEventListener('abort', abort)
    state.key = undefined
  }
}

/** Thin desktop host: Pi owns the only model/tool loop; main owns all authority and durable effects. */
export const createPiRuntimeHost = (options: PiRuntimeOptions): PiRuntimeHost => ({
  /** Execute one activation; blocking human questions return through their original tool call. */
  run: async (): Promise<void> => runPiRuntime(options),
})
