import assert from 'node:assert/strict'
import { normalizeContext, type AssistantMessageEventStream, type SimpleStreamOptions, type Tool } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import type { ModelRoute } from '@workspace/shared/capabilities'
import { runtimeModel } from '../src/execution/models/pi-model.ts'

const baseUrl = process.env.PI_LIVE_BASE_URL
const modelId = process.env.PI_LIVE_MODEL
const apiKey = process.env.PI_LIVE_API_KEY
if (process.env.PI_LIVE !== '1' || !baseUrl || !modelId || !apiKey) {
  console.log('Live provider smoke skipped: set PI_LIVE=1, PI_LIVE_BASE_URL, PI_LIVE_MODEL and PI_LIVE_API_KEY.')
  process.exit(0)
}

const apis = { 'openai-completions': openAICompletionsApi, 'openai-responses': openAIResponsesApi, 'anthropic-messages': anthropicMessagesApi }
const isApi = (value: string): value is keyof typeof apis => Object.hasOwn(apis, value)
const apiName = process.env.PI_LIVE_API ?? 'openai-completions'
if (!isApi(apiName)) throw new Error(`PI_LIVE_API must be one of ${Object.keys(apis).join(', ')}`)
const api = apis[apiName]()
const route: ModelRoute = {
  id: modelId,
  name: modelId,
  provider: process.env.PI_LIVE_PROVIDER ?? 'live-smoke',
  api: apiName,
  baseURL: baseUrl,
  reasoning: false,
  input: ['text'],
  contextWindow: 128000,
  maxTokens: 256,
}
const model = runtimeModel(route)
const options: SimpleStreamOptions = { apiKey, maxTokens: 256, temperature: 0, maxRetries: 0, timeoutMs: 60000, disableContinuation: true }
const prompt = (text: string) => normalizeContext({ messages: [{ role: 'user', content: text, timestamp: Date.now() }] })

const complete = async (stream: AssistantMessageEventStream) => {
  for await (const event of stream) {
    if (event.type === 'error') throw new Error(event.error.errorMessage ?? event.reason)
  }
  const message = await stream.result()
  if (message.stopReason === 'error') throw new Error(message.errorMessage ?? 'Provider returned an error')
  return message
}

const echo: Tool = {
  name: 'echo',
  description: 'Echo one string value.',
  parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
}

const text = await complete(api.streamSimple(model, prompt('Reply with exactly: live ok'), options))
assert.equal(text.stopReason, 'stop')
assert.ok(
  text.content
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('')
    .trim(),
)
console.log('live text ok')

const context = normalizeContext({
  messages: [{ role: 'user', content: 'Call the echo tool exactly once with value "ok". Do not reply with text.', timestamp: Date.now() }],
  tools: [echo],
})
const toolMessage = await complete(api.streamSimple(model, context, options))
const call = toolMessage.content.find((part) => part.type === 'toolCall')
if (!call || call.type !== 'toolCall') throw new Error('Provider did not return the expected tool call')
assert.equal(call.name, 'echo')
console.log('live tool call ok:', JSON.stringify(call.arguments))

const controller = new AbortController()
const cancelled = api.streamSimple(model, prompt('Write a long detailed essay about lighthouses.'), { ...options, signal: controller.signal })
let cancelledMessage: Awaited<ReturnType<typeof cancelled.result>> | undefined
let streamError: unknown
try {
  for await (const event of cancelled) {
    if (event.type === 'start' && !controller.signal.aborted) controller.abort()
  }
  cancelledMessage = await cancelled.result()
} catch (error: unknown) {
  streamError = error
}
const isAbortError = (error: unknown): boolean => typeof error === 'object' && error !== null && Reflect.get(error, 'name') === 'AbortError'
if (cancelledMessage) {
  assert.equal(controller.signal.aborted, true)
  assert.equal(cancelledMessage.stopReason, 'aborted')
} else if (!controller.signal.aborted || !isAbortError(streamError)) {
  throw streamError
}
console.log('live cancellation ok')
