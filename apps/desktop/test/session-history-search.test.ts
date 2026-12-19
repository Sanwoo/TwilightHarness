import { emptyDependencies, type TaskState } from '@workspace/shared/tasks'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createConversationHistory } from '../src/sessions/conversation-history.ts'
import { createSessionSearch } from '../src/sessions/session-search.ts'
import { sessionDirectory } from '../src/sessions/session-manager.ts'
import { presentedResource } from '../src/resources/presented-files.ts'
import { listPresentedTurns } from '../src/resources/resource-service.ts'
import { createPiFixture } from './fixtures/pi.ts'

test('history preserves inherited identity, fork boundaries and live authorization', async (): Promise<void> => {
  const f = await createPiFixture()
  const original = f.current()
  const saved: TaskState = {
    ...original,
    taskId: 'ancestor',
    conversation: { id: 'ancestor-conversation', turnId: 'ancestor-turn', history: [] },
    agent: { ...original.agent!, inputs: emptyDependencies() },
  }
  const snapshot = f.resources.writeArtifact({ ...f.resources.scope, projectId: saved.projectId }, Buffer.from(JSON.stringify(saved)))
  await f.resources.updateTask(original.taskId, (task) => ({
    ...task,
    agent: { ...task.agent!, inputs: emptyDependencies() },
    conversation: { ...task.conversation!, history: [{ taskId: saved.taskId, version: saved.version, snapshot, boundary: 7 }] },
  }))
  const resources = { ...f.resources, taskBoundary: (): number => 19 }
  const task = f.current()
  const input = { ...resources.scope, projectId: task.projectId, taskId: task.taskId, taskVersion: task.version, conversationId: task.conversation!.id }
  const history = createConversationHistory()
  try {
    const page = history.page(resources, input)
    assert.equal(page.turns?.[0]?.id, 'ancestor-turn')
    assert.equal(page.turns?.[0]?.inherited, true)
    assert.equal(page.turns?.[0]?.forkBoundary, 7)
    assert.equal(page.turns?.[1]?.forkBoundary, 19)
    assert.equal(page.messages[0]?.taskId, saved.taskId)
    assert.equal(page.messages[0]?.turnId, 'ancestor-turn')
    assert.equal(page.messages[1]?.id, `prompt-${task.taskId}`)
    const inherited = history.page(resources, { ...input, taskId: saved.taskId, taskVersion: saved.version })
    assert.equal(inherited.turns?.[0]?.inherited, true)
    assert.equal(inherited.turns?.[0]?.forkBoundary, 7)
    assert.throws(() => history.page(resources, { ...input, conversationId: 'another-conversation' }), /Conversation unavailable/)
    resources.projectSnapshot = () => undefined
    assert.throws(() => history.page(resources, input), /History permission revoked/)
  } finally {
    history.dispose()
  }
})

test('a file batch keeps declarations for the same path in distinct turns and rechecks session membership', async () => {
  const { current, resources } = await createPiFixture()
  const task = current()
  const scope = { ...resources.scope, projectId: task.projectId, taskId: task.taskId, conversationId: task.conversation!.id }
  await resources.updateTask(task.taskId, (value) => ({
    ...value,
    agent: {
      ...value.agent!,
      presented: ['first', 'second'].map((turnId) => ({
        namespace: 'harness.deliverables',
        type: 'deliverables/presented',
        id: turnId,
        callId: turnId,
        turnId,
        sessionId: scope.conversationId,
        files: [{ path: '/tmp/report.txt', description: turnId }],
      })),
    },
  }))
  const turnIds = ['second', 'empty', 'first']
  const groups = listPresentedTurns(resources, { ...scope, turnIds })
  const row = (turnId: string): { resource: ReturnType<typeof presentedResource>; title: string; presented: { path: string; description: string; turnId: string } } => ({
    resource: presentedResource(scope.conversationId, '/tmp/report.txt'),
    title: 'report.txt',
    presented: { path: '/tmp/report.txt', description: turnId, turnId },
  })
  assert.deepEqual(groups, [
    { turnId: 'second', files: [row('second')] },
    { turnId: 'empty', files: [] },
    { turnId: 'first', files: [row('first')] },
  ])
  assert.throws(() => listPresentedTurns(resources, { ...scope, generation: 'outdated', turnIds }), /scope expired/)
  assert.throws(() => listPresentedTurns(resources, { ...scope, conversationId: 'other', turnIds }), /Conversation unavailable/)
})

test('search applies the archive range before consuming the twenty-result budget', async () => {
  const f = await createPiFixture()
  const original = f.current()
  const tasks = new Map([[original.taskId, original]])
  const { conversation: _conversation, ...archived } = original
  for (let n = 0; n < 22; n++) {
    const task = { ...archived, taskId: 'archived-' + n, agent: { ...original.agent!, sessionId: 'session-' + n } }
    await f.resources.conversations.ensure(task)
    tasks.set(task.taskId, task)
  }
  const resources = {
    ...f.resources,
    findTask: (id: string) => tasks.get(id),
    readTask: (id: string) => tasks.get(id)!,
    taskSummaries: () => [...tasks.values()].map((task) => ({ ...task, owner: 'device' })),
  }
  await sessionDirectory(resources)
  await resources.conversations.editCatalog((catalog) => ({
    ...catalog,
    entries: catalog.entries.map((entry, i) => ({ ...entry, archived: entry.rootTaskId !== original.taskId, updatedAt: entry.rootTaskId === original.taskId ? 1 : 100 + i })),
  }))
  const queried: string[] = []
  const search = createSessionSearch((_resources, input) => {
    queried.push(input.taskId)
    return { snippet: 'match', unavailable: false, next: null }
  })
  const input = { ...resources.scope, query: 'match' }
  try {
    const all = await search.search(resources, input)
    assert.equal(all.results.length, 20)
    assert.equal(all.hasMore, true)
    assert.ok(all.results.every((row) => row.taskId !== original.taskId))
    queried.length = 0
    const active = await search.search(resources, { ...input, range: 'active' })
    assert.deepEqual(
      active.results.map((row) => row.taskId),
      [original.taskId],
    )
    assert.deepEqual(queried, [original.taskId])
    const archived = await search.search(resources, { ...input, range: 'archived' })
    assert.deepEqual(archived.results, all.results)
  } finally {
    search.dispose()
  }
})
