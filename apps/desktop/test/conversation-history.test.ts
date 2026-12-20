import { emptyDependencies, type TaskState } from '@workspace/shared/tasks'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createConversationHistory } from '../src/sessions/conversation-history.ts'
import { createPiFixture } from './fixtures/pi.ts'

const lines = (...records: unknown[]): string => records.map((record) => `${JSON.stringify(record)}\n`).join('')

const historyInput = (resources: { scope: { scopeId: string; generation: string } }, task: TaskState) => ({
  ...resources.scope,
  projectId: task.projectId,
  taskId: task.taskId,
  taskVersion: task.version,
  conversationId: task.conversation!.id,
})

test('history projects prompted, steered, inbox and assistant messages with stable order', async (): Promise<void> => {
  const f = await createPiFixture()
  const original = f.current()
  const log = f.resources.writeArtifact(
    { ...f.resources.scope, projectId: original.projectId },
    Buffer.from(
      lines(
        { role: 'user', steeringId: 'steer-1', content: 'Hello from user', timestamp: 100 },
        { role: 'assistant', content: [{ type: 'text', text: 'Hello from assistant' }], timestamp: 200 },
        { role: 'user', inboxId: 'inbox-1', source: { kind: 'user' }, content: [{ type: 'text', text: 'Queued prompt' }], timestamp: 300 },
      ),
    ),
  )
  await f.resources.updateTask(original.taskId, (task) => ({
    ...task,
    messages: [log],
    agent: { ...task.agent!, inputs: emptyDependencies() },
  }))
  const task = f.current()
  const resources = { ...f.resources }
  const history = createConversationHistory()
  try {
    const view = history.page(resources, historyInput(resources, task))
    assert.equal(view.unavailable, false)
    assert.equal(view.truncated, false)
    assert.equal(view.turns?.length, 1)
    assert.equal(view.turns?.[0]?.id, task.conversation!.turnId)
    assert.equal(view.turns?.[0]?.preview, 'Summarize project')
    assert.equal(view.turns?.[0]?.completedTools, 0)
    assert.deepEqual(
      view.messages.map((message) => ({ id: message.id, role: message.role, text: message.text, at: message.at, source: message.source })),
      [
        { id: 'prompt', role: 'user', text: 'Summarize project', at: 0, source: undefined },
        { id: 'command-steer-1', role: 'user', text: 'Hello from user', at: 100, source: undefined },
        { id: view.messages[2]!.id, role: 'assistant', text: 'Hello from assistant', at: 200, source: undefined },
        { id: 'command-inbox-1', role: 'user', text: 'Queued prompt', at: 300, source: { kind: 'user' } },
      ],
    )
    assert.match(view.messages[2]!.id, /^assistant-[0-9a-f]{32}$/)
    assert.deepEqual(
      view.messages.map((message) => message.order),
      [0, 1, 2, 3],
    )
    assert.ok(view.messages.every((message) => message.taskId === task.taskId && message.turnId === task.conversation!.turnId))
    assert.deepEqual(view.page && { ...view.page, nextCursor: null, newerCursor: null, version: '' }, {
      version: '',
      start: 0,
      end: 4,
      total: 4,
      hasEarlier: false,
      hasLater: false,
      nextCursor: null,
      newerCursor: null,
      indexing: false,
    })
    assert.equal(view.page?.nextCursor, null)
    assert.equal(typeof view.page?.newerCursor, 'string')
  } finally {
    history.dispose()
  }
})

test('history pages older and newer cursors without moving committed seats', async (): Promise<void> => {
  const f = await createPiFixture()
  const original = f.current()
  const log = f.resources.writeArtifact(
    { ...f.resources.scope, projectId: original.projectId },
    Buffer.from(
      lines(
        ...Array.from({ length: 45 }, (_, index) => ({
          role: 'assistant',
          content: [{ type: 'text', text: `message ${index}` }],
          timestamp: index + 1,
        })),
      ),
    ),
  )
  await f.resources.updateTask(original.taskId, (task) => ({
    ...task,
    messages: [log],
    agent: { ...task.agent!, inputs: emptyDependencies() },
  }))
  const task = f.current()
  const resources = { ...f.resources }
  const input = historyInput(resources, task)
  const history = createConversationHistory()
  try {
    const latest = history.page(resources, input)
    assert.equal(latest.page?.total, 46)
    assert.equal(latest.page?.start, 6)
    assert.equal(latest.page?.end, 46)
    assert.equal(latest.page?.hasEarlier, true)
    assert.equal(latest.page?.hasLater, false)
    assert.deepEqual(
      latest.messages.map((message) => message.text),
      Array.from({ length: 40 }, (_, index) => `message ${index + 5}`),
    )
    assert.equal(latest.messages[0]?.order, 6)

    const earlier = history.page(resources, { ...input, cursor: latest.page!.nextCursor! })
    assert.equal(earlier.page?.total, 46)
    assert.equal(earlier.page?.start, 0)
    assert.equal(earlier.page?.end, 6)
    assert.equal(earlier.page?.hasEarlier, false)
    assert.equal(earlier.page?.hasLater, true)
    assert.equal(earlier.page?.nextCursor, null)
    assert.deepEqual(
      earlier.messages.map((message) => message.text),
      ['Summarize project', ...Array.from({ length: 5 }, (_, index) => `message ${index}`)],
    )

    const newer = history.page(resources, { ...input, cursor: earlier.page!.newerCursor! })
    assert.deepEqual(newer.messages, latest.messages)
    assert.equal(newer.page?.start, 6)
    assert.equal(newer.page?.end, 46)
    assert.throws(() => history.page(resources, { ...input, cursor: `${latest.page!.nextCursor!}x` }), /Invalid history cursor/)
  } finally {
    history.dispose()
  }
})

test('history truncates previews at UTF-8 boundaries and streams content chunks', async (): Promise<void> => {
  const f = await createPiFixture()
  const original = f.current()
  const text = '你'.repeat(6000)
  const log = f.resources.writeArtifact({ ...f.resources.scope, projectId: original.projectId }, Buffer.from(lines({ role: 'assistant', content: [{ type: 'text', text }], timestamp: 50 })))
  await f.resources.updateTask(original.taskId, (task) => ({
    ...task,
    messages: [log],
    agent: { ...task.agent!, inputs: emptyDependencies() },
  }))
  const task = f.current()
  const resources = { ...f.resources }
  const input = historyInput(resources, task)
  const history = createConversationHistory()
  try {
    const view = history.page(resources, input)
    const message = view.messages.find((row) => row.role === 'assistant')!
    assert.equal(view.truncated, true)
    assert.equal(message.truncated, true)
    assert.equal(message.contentBytes, Buffer.byteLength(text))
    assert.ok(Buffer.byteLength(message.text) <= 4000)
    assert.ok(!message.text.includes('\ufffd'))
    assert.equal(typeof message.contentVersion, 'string')
    assert.equal(typeof message.contentCursor, 'string')

    const first = history.content(resources, { ...input, messageId: message.id, contentCursor: message.contentCursor! })
    assert.equal(first.offset, 0)
    assert.equal(first.totalBytes, Buffer.byteLength(text))
    assert.ok(Buffer.byteLength(first.text) <= 16000)
    assert.ok(!first.text.includes('\ufffd'))
    assert.equal(typeof first.nextCursor, 'string')
    assert.deepEqual(history.content(resources, { ...input, messageId: message.id, contentCursor: message.contentCursor! }), first)

    const second = history.content(resources, { ...input, messageId: message.id, contentCursor: first.nextCursor! })
    assert.equal(second.offset, Buffer.byteLength(first.text))
    assert.equal(second.nextCursor, null)
    assert.equal(first.text + second.text, text)
  } finally {
    history.dispose()
  }
})

test('history search finds public text and reports missing queries', async (): Promise<void> => {
  const f = await createPiFixture()
  const original = f.current()
  const log = f.resources.writeArtifact(
    { ...f.resources.scope, projectId: original.projectId },
    Buffer.from(lines({ role: 'assistant', content: [{ type: 'text', text: 'alpha\n\nbeta needle gamma' }], timestamp: 10 })),
  )
  await f.resources.updateTask(original.taskId, (task) => ({
    ...task,
    messages: [log],
    agent: { ...task.agent!, inputs: emptyDependencies() },
  }))
  const task = f.current()
  const resources = { ...f.resources }
  const input = historyInput(resources, task)
  const history = createConversationHistory()
  try {
    assert.deepEqual(history.search(resources, input, 'needle', 0), { snippet: 'alpha beta needle gamma', next: null, unavailable: false })
    assert.deepEqual(history.search(resources, input, 'missing', 0), { snippet: null, next: null, unavailable: false })
  } finally {
    history.dispose()
  }
})

test('history rejects changed pin identity while overview degrades to unavailable', async (): Promise<void> => {
  const f = await createPiFixture()
  const original = f.current()
  const saved: TaskState = {
    ...original,
    taskId: 'ancestor',
    conversation: { id: 'ancestor-conversation', turnId: 'ancestor-turn', history: [] },
    agent: { ...original.agent!, inputs: emptyDependencies() },
  }
  const snapshot = f.resources.writeArtifact({ ...f.resources.scope, projectId: saved.projectId }, Buffer.from(JSON.stringify({ ...saved, taskId: 'changed-ancestor' })))
  await f.resources.updateTask(original.taskId, (task) => ({
    ...task,
    agent: { ...task.agent!, inputs: emptyDependencies() },
    conversation: { ...task.conversation!, history: [{ taskId: saved.taskId, version: saved.version, snapshot }] },
  }))
  const task = f.current()
  const resources = { ...f.resources }
  const history = createConversationHistory()
  try {
    assert.throws(() => history.page(resources, historyInput(resources, task)), /History pin identity changed/)
    const overview = history.overview(resources, task)
    assert.equal(overview.unavailable, true)
    assert.equal(overview.turns?.length, 1)
    assert.equal(overview.turns?.[0]?.taskId, task.taskId)
  } finally {
    history.dispose()
  }
})

test('history reads log lines split across multiple message blobs', async (): Promise<void> => {
  const f = await createPiFixture()
  const original = f.current()
  const text = 'a'.repeat(70_000)
  const line = `${JSON.stringify({ role: 'assistant', content: [{ type: 'text', text }], timestamp: 60 })}\n`
  const bytes = Buffer.from(line)
  const first = f.resources.writeArtifact({ ...f.resources.scope, projectId: original.projectId }, bytes.subarray(0, 64_000))
  const second = f.resources.writeArtifact({ ...f.resources.scope, projectId: original.projectId }, bytes.subarray(64_000))
  await f.resources.updateTask(original.taskId, (task) => ({
    ...task,
    messages: [second, first],
    agent: { ...task.agent!, inputs: emptyDependencies() },
  }))
  await f.resources.updateTask(original.taskId, (task) => ({ ...task, messages: [first, second] }))
  const task = f.current()
  const resources = { ...f.resources }
  const input = historyInput(resources, task)
  const history = createConversationHistory()
  try {
    const view = history.page(resources, input)
    const message = view.messages.find((row) => row.role === 'assistant')
    assert.ok(message)
    assert.equal(message.truncated, true)
    assert.equal(message.contentBytes, Buffer.byteLength(text))
    assert.equal(history.search(resources, input, 'aaa', 0).unavailable, false)
    assert.equal(history.search(resources, input, 'missing', 0).snippet, null)
    const content = history.content(resources, { ...input, messageId: message.id, contentCursor: message.contentCursor! })
    assert.equal(content.totalBytes, Buffer.byteLength(text))
    assert.ok(content.text.startsWith('aaaa'))
  } finally {
    history.dispose()
  }
})
