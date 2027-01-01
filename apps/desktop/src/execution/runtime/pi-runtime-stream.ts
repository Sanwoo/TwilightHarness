/** Pi model stream bridge: durable request admission, bounded provider fallback and error normalization. */
import { createHash } from 'node:crypto'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage, AssistantMessageEventStream } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { parseDto } from '@workspace/shared/common'
import type { ModelFailure } from '@workspace/shared/tasks'
import { parsePiTranscript } from '../agent/pi-recovery.ts'
import { piModel, piModelRoute, runtimeStreamModel } from '../models/pi-model.ts'
import { providerFailure, providerRetryAfter } from '../models/pi-provider-failure.ts'
import { PiCredentialSchema } from './runtime-protocol.ts'
import { requestFromMain } from './pi-runtime-request.ts'
import type { PiRunState } from './pi-runtime-types.ts'

const modelApis = { 'openai-completions': openAICompletionsApi(), 'openai-responses': openAIResponsesApi(), 'anthropic-messages': anthropicMessagesApi() }

type StreamContext = Parameters<StreamFn>[1]
type StreamSettings = Parameters<StreamFn>[2]

interface PiStreamSession {
  state: PiRunState
  output: AssistantMessageEventStream
  context: StreamContext
  settings: StreamSettings
  started: boolean
  partial?: AssistantMessage | undefined
  providerError?: ModelFailure | undefined
  providerSelected: boolean
}

const failureMessage = (session: PiStreamSession, error: unknown): AssistantMessage => ({
  role: 'assistant',
  content: session.partial?.content ?? [],
  api: session.state.route?.api ?? piModel.api,
  provider: session.state.route?.provider ?? piModel.provider,
  model: session.state.route?.id ?? piModel.id,
  usage: session.partial?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  stopReason: session.state.options.signal.aborted ? 'aborted' : 'error',
  timestamp: Date.now(),
  errorMessage: error instanceof Error ? error.message : String(error),
})

const startPiAttempt = async (state: PiRunState, session: PiStreamSession): Promise<StreamContext> => {
  if (state.stopped || state.options.signal.aborted) throw new Error('Run stopped')
  state.requestId = createHash('sha256').update(`${state.loaded.requestPrefix}/${++state.requestNumber}`).digest('hex')
  state.route = state.loaded.model ?? piModelRoute
  const admitted = await requestFromMain(state, {
    kind: 'request',
    stepId: state.stepId,
    attemptId: state.requestId,
    requestId: state.requestId,
    context: JSON.stringify(session.context.messages),
    model: state.route,
  })
  if (admitted.stop || state.options.signal.aborted) throw new Error(admitted.stop && admitted.text ? admitted.text : 'Request denied')
  session.providerError = undefined
  session.partial = undefined
  return { ...session.context, messages: parsePiTranscript('context' in admitted ? (admitted.context ?? '') : '') as typeof session.context.messages }
}

const createPiFetch = (state: PiRunState, session: PiStreamSession, startAttempt: () => Promise<StreamContext>): typeof fetch => {
  let dispatched = false
  return async (input, init): Promise<Response> => {
    // Pi's bounded compatibility fallback is a separate billed attempt, without policy recovery.
    if (dispatched) {
      if (!session.providerError || session.partial) throw new Error('Unexpected implicit provider retry')
      await requestFromMain(state, {
        kind: 'request-error',
        requestId: state.requestId!,
        text: JSON.stringify(failureMessage(session, session.providerError.message)),
        failure: session.providerError,
        recover: false,
      })
      await startAttempt()
    }
    if (state.fatal || state.stopped || state.options.signal.aborted) throw new Error('Run stopped')
    dispatched = true
    const outgoing = fetch(input, { ...init, redirect: 'error' }).then(
      (response): Response => {
        if (!response.ok) session.providerError = providerFailure(`HTTP ${response.status}`, response.status, providerRetryAfter(response.headers))
        return response
      },
      (error: unknown): never => {
        const detail = error instanceof Error ? error.message : String(error)
        session.providerError = { ...providerFailure(detail), code: /timeout|timed out/i.test(detail) ? 'TIMEOUT' : 'TRANSPORT' }
        throw error
      },
    )
    const [response, sent] = await Promise.all([outgoing, requestFromMain(state, { kind: 'dispatch', requestId: state.requestId! })])
    if (sent.stop) throw new Error('Dispatch unconfirmed')
    return response
  }
}

const openPiFakeStream = async (state: PiRunState, session: PiStreamSession, prepared: StreamContext): Promise<AssistantMessageEventStream> => {
  const [source, sent] = await Promise.all([
    state.modelStream(piModel, prepared, { ...session.settings, maxTokens: piModel.maxTokens, maxRetries: 0 }),
    requestFromMain(state, { kind: 'dispatch', requestId: state.requestId! }),
  ])
  if (sent.stop) throw new Error('Dispatch unconfirmed')
  return source
}

const executePiStreamAttempt = async (session: PiStreamSession, prepared: StreamContext, startAttempt: () => Promise<StreamContext>): Promise<AssistantMessage> => {
  try {
    const { state } = session
    const credential = state.options.mode === 'real' ? parseDto(PiCredentialSchema, await requestFromMain(state, { kind: 'credentials' })) : undefined
    if (credential && (!credential.model || !credential.key)) throw new Error('Model provider unavailable')
    state.key = credential?.key
    session.providerSelected = true
    let source: AssistantMessageEventStream
    if (credential?.model) {
      const { reasoning: _inheritedReasoning, ...streamSettings } = session.settings ?? {}
      const reasoning = credential.reasoningEffort && credential.reasoningEffort !== 'off' ? credential.reasoningEffort : undefined
      source = modelApis[credential.model.api].streamSimple(runtimeStreamModel(credential.model, credential.reasoningEffort), prepared, {
        ...streamSettings,
        ...(state.key ? { apiKey: state.key } : {}),
        ...(reasoning ? { reasoning } : {}),
        env: {},
        maxTokens: credential.model.maxTokens,
        maxRetries: 0,
        timeoutMs: 60000,
        disableContinuation: true,
        fetch: createPiFetch(state, session, startAttempt),
      })
    } else {
      source = await openPiFakeStream(state, session, prepared)
    }
    for await (const event of source) {
      if (event.type === 'done' || event.type === 'error') continue
      session.partial = event.partial
      if (event.type === 'start') {
        if (!session.started) session.output.push(event)
        session.started = true
      } else session.output.push(event)
    }
    return await source.result()
  } catch (error: unknown) {
    return failureMessage(session, error)
  }
}

const normalizePiMessage = (state: PiRunState, session: PiStreamSession, message: AssistantMessage): AssistantMessage => {
  let normalized = message
  if (message.stopReason === 'pending' || message.stopReason === 'deferred') {
    normalized = failureMessage(session, 'Provider returned an unfinished response')
    session.providerError = { code: 'PROTOCOL', message: normalized.errorMessage! }
  }
  if (state.options.mode === 'real' && normalized.stopReason === 'stop' && !normalized.content.some((part) => (part.type === 'text' ? part.text.trim() : part.type === 'toolCall'))) {
    normalized = failureMessage(session, 'Provider returned a completed response with no content')
    session.providerError = { code: 'EMPTY_RESPONSE', message: normalized.errorMessage! }
  }
  if (state.options.signal.aborted) normalized = { ...normalized, content: session.partial?.content ?? normalized.content, stopReason: 'aborted', errorMessage: 'Cancelled' }
  return normalized
}

const requestPiRecovery = async (state: PiRunState, session: PiStreamSession, message: AssistantMessage): Promise<boolean> => {
  const reason = message.errorMessage ?? 'Model request failed'
  const normalized = providerFailure(reason, session.providerError?.status, session.providerError?.providerRetryAfterMs)
  const recovery = await requestFromMain(state, {
    kind: 'request-error',
    requestId: state.requestId!,
    text: JSON.stringify(message),
    ...(session.providerSelected ? { failure: session.providerError && normalized.code === 'UNKNOWN' ? { ...session.providerError, message: normalized.message } : normalized } : {}),
  })
  if ('retry' in recovery && recovery.retry && !state.options.signal.aborted) {
    session.partial = undefined
    return true
  }
  session.output.push({ type: 'error', reason: message.stopReason === 'aborted' ? 'aborted' : 'error', error: message })
  return false
}

const runPiRetryLoop = async (state: PiRunState, session: PiStreamSession, startAttempt: () => Promise<StreamContext>): Promise<void> => {
  for (;;) {
    const prepared = await startAttempt()
    session.providerSelected = false
    let message = await executePiStreamAttempt(session, prepared, startAttempt)
    message = normalizePiMessage(state, session, message)
    if (message.stopReason === 'error' || message.stopReason === 'aborted') {
      if (await requestPiRecovery(state, session, message)) continue
      return
    }
    session.output.push({
      type: 'done',
      reason: message.stopReason === 'toolUse' ? 'toolUse' : message.stopReason === 'length' ? 'length' : 'stop',
      message,
    })
    return
  }
}

/** Stream one provider attempt chain while keeping main ownership of outbound request accounting. */
export const runPiStream = async (state: PiRunState, context: StreamContext, settings: StreamSettings): Promise<AssistantMessageEventStream> => {
  await state.messagesCommitted
  if (state.stopped || state.options.signal.aborted) throw new Error('Run stopped')
  const output = createAssistantMessageEventStream()
  const session: PiStreamSession = { state, output, context, settings, started: false, providerSelected: false }
  const startAttempt = (): Promise<StreamContext> => startPiAttempt(state, session)
  void runPiRetryLoop(state, session, startAttempt).catch((error: unknown): void => {
    const message = failureMessage(session, error)
    output.push({ type: 'error', reason: message.stopReason === 'aborted' ? 'aborted' : 'error', error: message })
  })
  return output
}
