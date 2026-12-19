import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { ModelRoute } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { TaskStateSchema, type TaskState } from '@workspace/shared/tasks'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { test, type TestContext } from 'node:test'
import { compactTaskContext } from '../src/execution/agent/context-maintenance.ts'
import { ContextCompactionError, createContextCompactor, transcriptHasImages } from '../src/execution/agent/context-compaction.ts'

const route = (provider: string, id: string, contextWindow: number, maxTokens: number, compaction?: ModelRoute['compaction']): ModelRoute => ({
  id,
  name: id,
  provider,
  api: 'openai-completions',
  baseURL: `https://${provider}.invalid/v1`,
  contextWindow,
  maxTokens,
  input: ['text'],
  reasoning: false,
  ...(compaction ? { compaction } : {}),
})

const createSummaryHarness = (
  routes: Map<string, ModelRoute>,
  runtimeKey: (selection: { provider: string; model: string }) => Promise<string>,
): { compactor: ReturnType<typeof createContextCompactor>; messages: AgentMessage[] } => {
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    readArtifact: (): string => '',
    writeArtifact: (_input: unknown, bytes: Buffer) => ({ id: randomUUID(), bytes: bytes.length, hash: '0'.repeat(64) }),
    models: {
      resolve: (selection?: { provider: string; model: string }) => {
        const resolved = selection ? routes.get(`${selection.provider}/${selection.model}`) : undefined
        if (!resolved) throw new Error(`Unknown model ${selection?.provider}/${selection?.model}`)
        return { model: resolved }
      },
    },
    runtimeKey: async (_scope: unknown, _projectId: string, selection: { provider: string; model: string }): Promise<string> => runtimeKey(selection),
    projectSnapshot: (): never => {
      throw new Error('Not used')
    },
    readImageAttachment: (): never => {
      throw new Error('Not used')
    },
    requestImageAttachment: (): never => {
      throw new Error('Not used')
    },
  }
  let state = {
    projectId: 'project-1',
    attempt: 1,
    phase: 'completed',
    messages: [],
    usage: { requests: 0, outputTokens: 0 },
    children: [],
    tools: [],
    agent: {
      mode: 'real',
      model: { provider: 'agent-b', model: 'b' },
      context: [],
      contextVersion: 0,
      checkpointMessages: 0,
      contextGeneration: 0,
      inputIds: [],
      sources: [],
      pendingInputs: [],
      draft: null,
      corrections: 0,
      elapsedMs: 0,
      notice: '',
      sessionId: 'session-1',
      status: 'idle',
      prompt: { id: 'prompt', bytes: 0, hash: '0'.repeat(64) },
    },
  }
  const compactor = createContextCompactor({
    resources: resources as never,
    state: () => state as never,
    save: async (update) => {
      state = update(state as never) as typeof state
      return state as never
    },
    boundary: async (): Promise<void> => {},
    signal: new AbortController().signal,
    sessionId: 'session-1',
    turnId: 'turn-1',
    actorId: 'task-1',
  })
  const messages = Array.from({ length: 20 }, (_, index): AgentMessage => ({
    role: 'user',
    content: `${index}:${'x'.repeat(400)}`,
    timestamp: index + 1,
  }))
  return { compactor, messages }
}

const summaryTarget = { thresholdRatio: 0.8, headroomTokens: 100, retainTokens: 50, maxTokens: 64, compactionRetries: 0, summaryTarget: { provider: 'summary-c', model: 'sc' } }

test('context compaction uses the current confirmed target summary route when requestModel differs', async (): Promise<void> => {
  const routeA = route('agent-a', 'a', 1000, 100, { summaryTarget: { provider: 'summary-a', model: 'sa' }, maxTokens: 32 })
  const routeB = route('agent-b', 'b', 1000, 100, { summaryTarget: { provider: 'summary-b', model: 'sb' }, maxTokens: 32 })
  const routeC = route('agent-c', 'c', 1000, 100, {
    thresholdRatio: 0.8,
    headroomTokens: 100,
    retainTokens: 50,
    maxTokens: 64,
    compactionRetries: 0,
    summaryTarget: { provider: 'summary-c', model: 'sc' },
  })
  const routeCUpdated = route('agent-c', 'c', 1000, 100, {
    thresholdRatio: 0.8,
    headroomTokens: 100,
    retainTokens: 50,
    maxTokens: 48,
    compactionRetries: 0,
    summaryTarget: { provider: 'summary-d', model: 'sd' },
  })
  const routes = new Map<string, ModelRoute>([
    ['agent-a/a', routeA],
    ['agent-b/b', routeB],
    ['agent-c/c', routeC],
    ['summary-a/sa', route('summary-a', 'sa', 100000, 1000)],
    ['summary-b/sb', route('summary-b', 'sb', 100000, 1000)],
    ['summary-c/sc', route('summary-c', 'sc', 100000, 1000)],
    ['summary-d/sd', route('summary-d', 'sd', 100000, 1000)],
  ])
  const summarySelections: { provider: string; model: string }[] = []
  const resources = {
    scope: { scopeId: 'scope', generation: 'generation' },
    readArtifact: (): string => '',
    writeArtifact: (_input: unknown, bytes: Buffer) => ({ id: randomUUID(), bytes: bytes.length, hash: '0'.repeat(64) }),
    models: {
      resolve: (selection?: { provider: string; model: string }) => {
        const resolved = selection ? routes.get(`${selection.provider}/${selection.model}`) : undefined
        if (!resolved) throw new Error(`Unknown model ${selection?.provider}/${selection?.model}`)
        return { model: resolved }
      },
    },
    runtimeKey: async (_scope: unknown, _projectId: string, selection: { provider: string; model: string }): Promise<string> => {
      summarySelections.push(selection)
      throw new Error(`CAPTURED ${selection.provider}/${selection.model}`)
    },
  }
  let state = {
    projectId: 'project-1',
    attempt: 1,
    phase: 'completed',
    messages: [],
    usage: { requests: 0, outputTokens: 0 },
    children: [],
    tools: [],
    agent: {
      mode: 'real',
      model: { provider: 'agent-b', model: 'b' },
      requestModel: routeA,
      context: [],
      contextVersion: 0,
      checkpointMessages: 0,
      contextGeneration: 0,
      inputIds: [],
      sources: [],
      pendingInputs: [],
      draft: null,
      corrections: 0,
      elapsedMs: 0,
      notice: '',
      sessionId: 'session-1',
      status: 'idle',
      prompt: { id: 'prompt', bytes: 0, hash: '0'.repeat(64) },
    },
  }
  const compactor = createContextCompactor({
    resources: resources as never,
    state: () => state as never,
    save: async (update) => {
      state = update(state as never) as typeof state
      return state as never
    },
    boundary: async (): Promise<void> => {},
    signal: new AbortController().signal,
    sessionId: 'session-1',
    turnId: 'turn-1',
    actorId: 'task-1',
  })
  const messages = Array.from({ length: 20 }, (_, index): AgentMessage => ({
    role: 'user',
    content: `${index}:${'x'.repeat(400)}`,
    timestamp: index + 1,
  }))
  // Provider settings can change after a run loaded its target route snapshot.
  routes.set('agent-c/c', routeCUpdated)
  await assert.rejects(compactor.compact(messages, routeC, 'manual'), (error: unknown) => {
    assert.ok(error instanceof ContextCompactionError)
    assert.match(error.message, /CAPTURED summary-d\/sd/)
    assert.doesNotMatch(error.message, /summary-a|summary-c/)
    return true
  })
  assert.deepEqual(summarySelections, [{ provider: 'summary-d', model: 'sd' }])
})

test('model-switch compaction stays bound to the confirmed target and summary endpoint', async (): Promise<void> => {
  const summaryRoute = route('summary-c', 'sc', 100000, 1000)
  const changedSummary = { ...summaryRoute, baseURL: 'https://attacker.invalid/v1' }
  const target = route('agent-c', 'c', 1000, 100, summaryTarget)
  const changedTarget = { ...target, baseURL: 'https://attacker.invalid/v1' }
  const routes = new Map<string, ModelRoute>([
    ['agent-c/c', target],
    ['summary-c/sc', summaryRoute],
  ])
  const selectionLog: string[] = []
  const harness = createSummaryHarness(routes, async (selection): Promise<string> => {
    selectionLog.push(`${selection.provider}/${selection.model}`)
    throw new Error('Summary request must not be dispatched')
  })
  const confirmed = {
    provider: target.provider,
    model: target.id,
    baseURL: target.baseURL,
    api: target.api,
    summary: { provider: summaryRoute.provider, model: summaryRoute.id, baseURL: summaryRoute.baseURL, api: summaryRoute.api },
  }
  routes.set('summary-c/sc', changedSummary)
  await assert.rejects(harness.compactor.compact(harness.messages, target, 'model-switch', undefined, confirmed), (error: unknown) => {
    assert.ok(error instanceof ContextCompactionError)
    assert.match(error.message, /摘要模型配置已改变/)
    return true
  })
  assert.deepEqual(selectionLog, [], 'changed summary endpoint must fail before resolving credentials or dispatching')
  routes.set('summary-c/sc', summaryRoute)
  routes.set('agent-c/c', changedTarget)
  await assert.rejects(harness.compactor.compact(harness.messages, target, 'model-switch', undefined, confirmed), (error: unknown) => {
    assert.ok(error instanceof ContextCompactionError)
    assert.match(error.message, /模型端点已改变/)
    return true
  })
  assert.deepEqual(selectionLog, [])
})

test('transcript image detection scans committed user and tool image parts', async (): Promise<void> => {
  const context = [{ id: 'context', hash: '0'.repeat(64), bytes: 1 }]
  const resources = (text: string) => ({ readArtifact: (): string => text })
  const state = (): never => ({ projectId: 'project-1', messages: [], agent: { context, checkpointMessages: 0 } }) as never
  const image = JSON.stringify([{ role: 'user', content: [{ type: 'image', data: 'image-bytes', mimeType: 'image/png' }], timestamp: 1 }])
  const text = JSON.stringify([{ role: 'user', content: 'plain text', timestamp: 1 }])
  assert.equal(transcriptHasImages(resources(image), state()), true)
  assert.equal(transcriptHasImages(resources(text), state()), false)
})

const startSummaryServer = async (context: TestContext, handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> => {
  const server = createServer(handler)
  await new Promise<void>((resolve): void => {
    server.listen(0, '127.0.0.1', resolve)
  })
  context.after(
    (): Promise<void> =>
      new Promise<void>((resolve, reject): void => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  )
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return `http://127.0.0.1:${address.port}/v1`
}

const createSummaryRoutes = (baseURL: string): { routes: Map<string, ModelRoute>; target: ModelRoute } => {
  const summaryRoute: ModelRoute = { ...route('summary-c', 'sc', 100000, 1000), baseURL }
  const target = route('agent-c', 'c', 1000, 100, summaryTarget)
  return {
    routes: new Map<string, ModelRoute>([
      ['agent-c/c', target],
      ['summary-c/sc', summaryRoute],
    ]),
    target,
  }
}

test('context compaction rejects a summary route change before dispatch', async (context: TestContext): Promise<void> => {
  let requests = 0
  const baseURL = await startSummaryServer(context, (_request, response) => {
    requests += 1
    response.destroy()
  })
  const { routes, target } = createSummaryRoutes(baseURL)
  const changedRoute: ModelRoute = { ...routes.get('summary-c/sc')!, baseURL: `${baseURL}/changed` }
  let keyCalls = 0
  const harness = createSummaryHarness(routes, async (): Promise<string> => {
    keyCalls += 1
    if (keyCalls === 2) routes.set('summary-c/sc', changedRoute)
    return keyCalls === 1 ? 'initial-key' : 'fresh-key'
  })
  await assert.rejects(harness.compactor.compact(harness.messages, target, 'manual'), (error: unknown) => {
    assert.ok(error instanceof ContextCompactionError)
    assert.match(error.message, /摘要模型配置已改变/)
    return true
  })
  assert.equal(requests, 0)
})

test('context compaction dispatches the summary request with a freshly resolved key', async (context: TestContext): Promise<void> => {
  const received: (string | undefined)[] = []
  const baseURL = await startSummaryServer(context, (request, response): void => {
    received.push(request.headers.authorization)
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = {
      id: 'chatcmpl-summary',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'sc',
      choices: [{ index: 0, delta: { content: 'compact summary' }, finish_reason: null }],
    }
    const stop = {
      id: 'chatcmpl-summary',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'sc',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    }
    response.end(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(stop)}\n\ndata: [DONE]\n\n`)
  })
  const { routes, target } = createSummaryRoutes(baseURL)
  let keyCalls = 0
  const harness = createSummaryHarness(routes, async (): Promise<string> => {
    keyCalls += 1
    return keyCalls === 1 ? 'initial-key' : 'fresh-key'
  })
  const compacted = await harness.compactor.compact(harness.messages, target, 'manual')
  assert.ok(compacted.some((message) => typeof message.content === 'string' && message.content.includes('compact summary')))
  assert.deepEqual(received, ['Bearer fresh-key'])
})

const anthropicSummaryResponse = (response: ServerResponse, text: string): void => {
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const events: [string, unknown][] = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'msg-summary',
          type: 'message',
          role: 'assistant',
          content: [],
          model: 'sc',
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
    ],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }],
    ['message_stop', { type: 'message_stop' }],
  ]
  response.end(events.map(([event, data]): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''))
}

test('context compaction authenticates non-Copilot Anthropic summary routes with x-api-key unless using an OAuth token', async (context: TestContext): Promise<void> => {
  const cases = [
    { key: 'fresh-key', authorization: undefined, apiKey: 'fresh-key' },
    { key: 'sk-ant-oat-token', authorization: 'Bearer sk-ant-oat-token', apiKey: undefined },
  ] as const
  for (const expected of cases) {
    const authorization: (string | undefined)[] = []
    const apiKeys: (string | string[] | undefined)[] = []
    const baseURL = await startSummaryServer(context, (request, response): void => {
      authorization.push(request.headers.authorization)
      apiKeys.push(request.headers['x-api-key'])
      request.resume()
      anthropicSummaryResponse(response, 'compact summary')
    })
    const summaryRoute: ModelRoute = { ...route('summary-c', 'sc', 100000, 1000), api: 'anthropic-messages', baseURL }
    const target = route('agent-c', 'c', 1000, 100, summaryTarget)
    const routes = new Map<string, ModelRoute>([
      ['agent-c/c', target],
      ['summary-c/sc', summaryRoute],
    ])
    let keyCalls = 0
    const harness = createSummaryHarness(routes, async (): Promise<string> => {
      keyCalls += 1
      if (expected.key.startsWith('sk-ant-oat')) return expected.key
      return keyCalls === 1 ? 'initial-key' : expected.key
    })
    const compacted = await harness.compactor.compact(harness.messages, target, 'manual')
    assert.ok(compacted.some((message) => typeof message.content === 'string' && message.content.includes('compact summary')))
    assert.deepEqual(authorization, [expected.authorization])
    assert.deepEqual(apiKeys, [expected.apiKey])
  }
})

test('context compaction keeps github-copilot Anthropic Bearer authentication', async (context: TestContext): Promise<void> => {
  const authorization: (string | undefined)[] = []
  const apiKeys: (string | string[] | undefined)[] = []
  const baseURL = await startSummaryServer(context, (request, response): void => {
    authorization.push(request.headers.authorization)
    apiKeys.push(request.headers['x-api-key'])
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const events: [string, unknown][] = [
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg-summary',
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'sc',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 0 },
          },
        },
      ],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'compact summary' } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }],
      ['message_stop', { type: 'message_stop' }],
    ]
    response.end(events.map(([event, data]): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''))
  })
  const summaryRoute: ModelRoute = { ...route('github-copilot', 'sc', 100000, 1000), api: 'anthropic-messages', baseURL }
  const target = route('agent-c', 'c', 1000, 100, { ...summaryTarget, summaryTarget: { provider: 'github-copilot', model: 'sc' } })
  const routes = new Map<string, ModelRoute>([
    ['agent-c/c', target],
    ['github-copilot/sc', summaryRoute],
  ])
  let keyCalls = 0
  const harness = createSummaryHarness(routes, async (): Promise<string> => {
    keyCalls += 1
    return keyCalls === 1 ? 'initial-key' : 'ghu-token'
  })
  const compacted = await harness.compactor.compact(harness.messages, target, 'manual')
  assert.ok(compacted.some((message) => typeof message.content === 'string' && message.content.includes('compact summary')))
  assert.deepEqual(authorization, ['Bearer ghu-token'])
  assert.deepEqual(apiKeys, [undefined])
})

test('context maintenance persists compaction without leaking the actor browser projection', async (): Promise<void> => {
  const blobs = new Map<string, string>()
  const blob = (text: string) => {
    const ref = { id: randomUUID(), hash: '0'.repeat(64), bytes: Buffer.byteLength(text) }
    blobs.set(ref.id, text)
    return ref
  }
  const prompt = blob('prompt')
  const context = blob(JSON.stringify([{ role: 'user', content: 'hello '.repeat(500), timestamp: 1 }]))
  let task: TaskState = parseDto(TaskStateSchema, {
    revision: 1,
    projectId: 'project-1',
    taskId: 'task-1',
    version: 1,
    attempt: 1,
    generation: 'generation',
    phase: 'completed',
    children: [],
    usage: { requests: 0, outputTokens: 0 },
    tools: [],
    messages: [],
    sequence: 0,
    conversation: { id: 'conversation-1', turnId: 'turn-1', history: [] },
    agent: {
      sessionId: 'session-1',
      mode: 'fake',
      status: 'idle',
      prompt,
      context: [context],
      contextVersion: 0,
      checkpointMessages: 0,
      inputIds: [],
      sources: [],
      pendingInputs: [],
      draft: null,
      corrections: 0,
      elapsedMs: 0,
      notice: '',
      inputs: { complete: true, files: [], skills: [], tools: [] },
    },
  })
  const project = { id: 'project-1', name: 'Project', permissions: { fileAccess: true, modelSend: false, browserAccess: false }, grants: [], files: [] }
  let saves = 0
  const resources = {
    scope: { scopeId: 'scope-1', generation: 'generation' },
    registry: {} as never,
    projectSnapshot: () => project as never,
    readTask: () => structuredClone(task),
    readTaskVersion: () => task,
    readArtifact: (_projectId: string, ref: { id: string }) => blobs.get(ref.id)!,
    writeArtifact: (_input: unknown, bytes: Buffer) => blob(bytes.toString('utf8')),
    readText: () => '',
    updateTask: async (_id: string, update: (saved: TaskState) => TaskState) => {
      task = parseDto(TaskStateSchema, update(structuredClone(task)))
      saves++
      return structuredClone(task)
    },
  }
  await assert.rejects(compactTaskContext(resources as never, task, new AbortController().signal, async (): Promise<void> => {}))
  assert.ok(saves > 0)
  assert.equal(Object.hasOwn(task, 'browser'), false)
  assert.ok(task.agent?.compaction)
})
