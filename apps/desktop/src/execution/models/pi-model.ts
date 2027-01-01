import { randomUUID } from 'node:crypto'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { AssistantMessage, AssistantMessageEventStream, JsonObject, ToolCall, TranscriptContext, SimpleStreamOptions, Model, Api } from '@earendil-works/pi-ai'

import type { ModelRoute, PiThinkingLevel } from '@workspace/shared/capabilities'
import type { StreamFn } from '@earendil-works/pi-agent-core'
import { builtinCompat, listingProvider } from './model-listing-catalogs.ts'

export const runtimeModel = (route: ModelRoute): Model<Api> => {
  const compat = builtinCompat(listingProvider({ id: route.provider, baseURL: route.baseURL }), route.id, route.api)
  return {
    id: route.id,
    name: route.name,
    provider: route.provider,
    api: route.api,
    baseUrl: route.baseURL,
    reasoning: route.reasoning,
    ...(route.reasoningCapability ? { thinkingLevelMap: route.reasoningCapability.map } : {}),
    ...(compat ? { compat } : {}),
    input: route.input,
    contextWindow: route.contextWindow,
    maxTokens: route.maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
}

/** Formats whose Pi adapter can emit a disable field even when `thinkingLevelMap.off` is null. */
const implicitOffThinkingFormats = new Set(['zai', 'together', 'qwen', 'qwen-chat-template', 'baseten', 'chat-template'])

/** Mirror Pi's openai-completions URL/provider auto-detection for models without explicit compat. */
const detectedThinkingFormat = (route: ModelRoute): string => {
  const baseURL = route.baseURL
  const isZai = route.provider === 'zai' || route.provider === 'zai-coding-cn' || baseURL.includes('api.z.ai') || baseURL.includes('open.bigmodel.cn')
  const isTogether = route.provider === 'together' || baseURL.includes('api.together.ai') || baseURL.includes('api.together.xyz')
  const isOpenRouter = route.provider === 'openrouter' || baseURL.includes('openrouter.ai')
  const isDeepSeek = route.provider === 'deepseek' || baseURL.toLowerCase().includes('deepseek.com')
  const isAntLing = route.provider === 'ant-ling' || baseURL.includes('api.ant-ling.com')
  return isDeepSeek || isAntLing ? 'deepseek' : isZai ? 'zai' : isTogether ? 'together' : isOpenRouter ? 'openrouter' : 'openai'
}

const forcedOffThinkingFormat = (route: ModelRoute, model: Model<Api>): boolean => {
  if (route.api !== 'openai-completions') return false
  const compat = model.compat as { thinkingFormat?: unknown } | undefined
  const explicit = typeof compat?.thinkingFormat === 'string' ? compat.thinkingFormat : undefined
  const format = explicit === undefined ? detectedThinkingFormat(route) : explicit === 'ant-ling' ? 'deepseek' : explicit
  return implicitOffThinkingFormats.has(format)
}

/**
 * Pi adapters interpret an absent reasoning option as `off` and may emit a provider disable field.
 * When Twilight leaves the choice to the provider default, suppress that implicit off semantics.
 */
export const runtimeStreamModel = (route: ModelRoute, reasoningEffort: PiThinkingLevel | undefined): Model<Api> => {
  const model = runtimeModel(route)
  if (reasoningEffort === 'off') {
    if (route.api === 'openai-completions' && model.reasoning && model.thinkingLevelMap?.off === undefined) {
      return { ...model, thinkingLevelMap: { ...(model.thinkingLevelMap ?? {}), off: 'none' } }
    }
    return model
  }
  if (reasoningEffort !== undefined) return model
  if (forcedOffThinkingFormat(route, model)) return { ...model, reasoning: false }
  return { ...model, thinkingLevelMap: { ...(model.thinkingLevelMap ?? {}), off: null } }
}
export const piModelRoute: ModelRoute = {
  id: 'fake',
  name: 'FakeModel',
  provider: 'fake',
  api: 'openai-completions',
  baseURL: 'http://127.0.0.1',
  reasoning: false,
  input: ['text', 'image'],
  contextWindow: 1000000,
  maxTokens: 128000,
}
export const piModel = runtimeModel(piModelRoute)
export interface FakeStep {
  calls?: { name: string; args: JsonObject }[]
  text?: string
  error?: string
  outputTokens?: number
  waitForAbort?: boolean
  inspect?: (context: TranscriptContext, options?: SimpleStreamOptions) => void
}

/** Script only the model stream; the real Agent still validates, executes, feeds back and schedules tools. */
export const createFakeModel = (steps: FakeStep[]): StreamFn => {
  let request = 0
  const runId = randomUUID()
  return (_model, context, options): AssistantMessageEventStream => {
    const step = steps[request++] ?? { text: '' }
    step.inspect?.(context, options)
    const stream = createAssistantMessageEventStream()
    const calls: ToolCall[] = (step.calls ?? []).map((call, index): ToolCall => ({ type: 'toolCall', id: `fake-${runId}-${request}-${index}`, name: call.name, arguments: call.args }))
    const message: AssistantMessage = {
      role: 'assistant',
      content: calls.length ? calls : step.text ? [{ type: 'text', text: step.text }] : [],
      api: piModel.api,
      provider: piModel.provider,
      model: piModel.id,
      usage: { input: 1, output: step.outputTokens ?? 1, cacheRead: 0, cacheWrite: 0, totalTokens: 1 + (step.outputTokens ?? 1), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: step.error ? 'error' : calls.length ? 'toolUse' : 'stop',
      timestamp: Date.now(),
      ...(step.error ? { errorMessage: step.error } : {}),
    }
    stream.push({ type: 'start', partial: { ...message, content: [] } })
    if (step.text && !calls.length && !step.error) {
      stream.push({ type: 'text_start', contentIndex: 0, partial: { ...message, content: [{ type: 'text', text: '' }] } })
      stream.push({ type: 'text_delta', contentIndex: 0, delta: step.text, partial: message })
      stream.push({ type: 'text_end', contentIndex: 0, content: step.text, partial: message })
    }
    /** End an in-flight fake provider on the actual Pi abort signal. */
    const abort = (): void => {
      const cancelled: AssistantMessage = { ...message, content: [], stopReason: 'aborted', errorMessage: 'Cancelled' }
      stream.push({ type: 'error', reason: 'aborted', error: cancelled })
    }
    if (step.waitForAbort) {
      if (options?.signal?.aborted) abort()
      else options?.signal?.addEventListener('abort', abort, { once: true })
    } else if (step.error) stream.push({ type: 'error', reason: 'error', error: message })
    else stream.push({ type: 'done', reason: message.stopReason === 'toolUse' ? 'toolUse' : 'stop', message })
    return stream
  }
}

/** Build a clearly labeled offline demonstration that asks once and finishes after a saved answer. */
export const demoFakeModel = (answer: boolean, fileId?: string): StreamFn =>
  createFakeModel(
    answer
      ? [{ calls: [{ name: 'submit_text_draft', args: { text: 'FakeModel 文本草稿：已收到用户回答，真实 Pi 多步工具循环验收完成。' } }] }]
      : [
          ...(fileId ? [{ calls: [{ name: 'read_text', args: { fileId, offset: 0, length: 1000 } }] }] : []),
          { calls: [{ name: 'ask_user_question', args: { questions: [{ id: 'style', question: 'FakeModel 演示：请说明希望文本草稿采用的风格。' }] } }] },
          { calls: [{ name: 'submit_text_draft', args: { text: 'FakeModel 文本草稿：已收到用户回答，真实 Pi 多步工具循环验收完成。' } }] },
        ],
  )

/** Read a child-authorized file, then save the same generic reply used by the root. */
export const childFakeModel = (files: { id: string; name: string }[]): StreamFn =>
  createFakeModel([...(files[0] ? [{ calls: [{ name: 'read_text', args: { fileId: files[0].id, offset: 0, length: 1000 } }] }] : []), { text: 'FakeModel 子会话回复：已完成本次授权范围内的工作。' }])
