/** Pi Agent configuration: initial transcript, tool catalog and delegated provider/hook bridges. */
import type { AgentMessage, AgentOptions, AgentRequestUpdate, AgentTurnDecision, BeforeToolCallResult, StreamFn } from '@earendil-works/pi-agent-core'
import type { AssistantMessageEventStream } from '@earendil-works/pi-ai'
import { piModel, runtimeModel } from '../models/pi-model.ts'
import { beforePiToolCall, finishPiTurn, preparePiRequest } from './pi-runtime-hooks.ts'
import { buildPiSystemPrompt } from './pi-runtime-prompt.ts'
import { runPiStream } from './pi-runtime-stream.ts'
import { piDefinitions } from './pi-runtime-tools.ts'
import type { PiRunState } from './pi-runtime-types.ts'

/** Build the Pi Agent options for one activation while keeping hooks and stream behind runtime state. */
export const buildPiAgentConfiguration = (state: PiRunState, messages: AgentMessage[]): AgentOptions => {
  const stream: StreamFn = async (_model, context, settings): Promise<AssistantMessageEventStream> => runPiStream(state, context, settings)
  return {
    sessionId: state.loaded.sessionId,
    steeringMode: 'all',
    initialState: {
      model: state.loaded.model ? runtimeModel(state.loaded.model) : piModel,
      thinkingLevel: state.loaded.reasoningEffort ?? state.loaded.model?.reasoningCapability?.default ?? 'off',
      systemPrompt: buildPiSystemPrompt(state.loaded),
      ...(messages.length ? { messages } : {}),
      tools: piDefinitions(state, state.activeTools),
    },
    /** Pi calls this for the first Step too. Retries remain inside streamFn and keep this snapshot. */
    prepareRequest: async ({ context }): Promise<AgentRequestUpdate> => preparePiRequest(state, context),
    toolExecution: 'parallel',
    /** Count and persist every outbound model attempt before Pi streams it, with provider retries disabled. */
    streamFn: stream,
    /** Main's durable intent ACK is the barrier preceding each tool effect, including later batch entries. */
    beforeToolCall: async (input): Promise<BeforeToolCallResult | undefined> => beforePiToolCall(state, input),
    /** End mixed batches explicitly: a single terminate flag does not stop Pi's normal scheduling. */
    finishTurn: async (turn): Promise<AgentTurnDecision | undefined> => finishPiTurn(state, turn),
  }
}
