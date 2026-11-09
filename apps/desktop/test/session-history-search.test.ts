import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyDependencies, parseDto, TaskStateSchema, type SessionSearchResult, type TaskState } from '@workspace/shared'
import { createSessionSearch } from '../src/sessions/session-search.ts'
import { createConversationHistory } from '../src/sessions/conversation-history.ts'
import { projectConversationHistory } from '../src/sessions/task-conversation-view.ts'
import type { ProfileResources } from '../src/app/profile-services.ts'
import { openConversationStore } from '../src/sessions/conversation-store.ts'
import { openSessionJournal } from '../src/sessions/session-journal.ts'

const fixture = async () => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-history-search-'))
  const conversations = await openConversationStore(openSessionJournal(directory), (): void => {})
  after(async (): Promise<void> => {
    await conversations.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const blobs = new Map<string, string>()
  const writeArtifact: ProfileResources['writeArtifact'] = (_input, bytes) => {
    const ref = { id: randomUUID(), hash: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }
    blobs.set(ref.id, bytes.toString())
    return ref
  }
  const scope = { scopeId: 'scope', generation: 'generation' }
  let task: TaskState = {
    taskId: randomUUID(),
    projectId: 'project',
    revision: 1,
    version: 1,
    attempt: 1,
    generation: scope.generation,
    owner_device_id: 'device',
    phase: 'running',
    children: [],
    usage: { requests: 0, outputTokens: 0 },
    sequence: 0,
    tools: [],
    messages: [],
    agent: {
      mode: 'fake',
      status: 'idle',
      prompt: writeArtifact({ ...scope, projectId: 'project' }, Buffer.from('Public prompt')),
      sessionId: 'session',
      inputIds: [],
      inputs: emptyDependencies(),
      checkpointMessages: 0,
      context: [],
      contextVersion: 0,
      sources: [],
      pendingInputs: [],
      draft: null,
      corrections: 0,
      elapsedMs: 0,
      notice: '',
    },
  }
  const conversation = await conversations.ensure(task)
  task.conversation = { id: conversation.id, turnId: conversation.firstTurnId, history: [] }
  const resources: Pick<ProfileResources, 'scope' | 'conversations' | 'readTask' | 'findTask' | 'readTaskVersion' | 'projectSnapshot' | 'readArtifact' | 'writeArtifact' | 'updateTask'> = {
    scope,
    conversations,
    writeArtifact,
    readTask: () => structuredClone(task),
    findTask: (id) => (id === task.taskId ? structuredClone(task) : undefined),
    readTaskVersion: (id, version) => {
      if (id !== task.taskId || version !== task.version) throw new Error('History unavailable')
      return structuredClone(task)
    },
    updateTask: async (_id, update) => {
      task = parseDto(TaskStateSchema, { ...update(structuredClone(task)), revision: task.revision + 1 })
      return structuredClone(task)
    },
    readArtifact: (_project, ref) => {
      const text = blobs.get(ref.id)
      if (text === undefined) throw new Error('History blob unavailable')
      return text
    },
    projectSnapshot: (id) =>
      id !== task.projectId
        ? undefined
        : {
            id,
            name: 'Project',
            draftId: null,
            permissions: { fileAccess: true, modelSend: false, browserAccess: false },
            grants: [{ id: 'grant', name: 'grant', active: true }],
            files: [{ id: 'file', name: 'text.txt', bytes: 10, hash: 'a'.repeat(64), grantId: 'grant', version: 1, source: 'directory-import', readable: true }],
          },
  }
  return { resources, current: (): TaskState => structuredClone(task) }
}

const searchFixture = async (count: number) => {
  const f = await fixture()
  const first = f.current()
  const tasks = Array.from({ length: count }, (_, index): TaskState => ({ ...first, taskId: index === 0 ? first.taskId : `task-${index}` }))
  await f.resources.conversations.editCatalog((saved) => ({
    ...saved,
    entries: tasks.map((task, index) => ({
      id: index === 0 ? first.conversation!.id : task.taskId,
      projectId: task.projectId,
      rootTaskId: task.taskId,
      title: 'History',
      titleSource: 'manual',
      pinned: false,
      archived: false,
      order: index,
      updatedAt: count - index,
      observed: `${task.taskId}:${task.version}:执行中:`,
      seen: '',
    })),
  }))
  const resources: Parameters<ReturnType<typeof createSessionSearch>>[0] = {
    ...f.resources,
    readTask: (id) => {
      const task = tasks.find((task) => task.taskId === id)
      if (!task) throw new Error('History unavailable')
      return task
    },
    taskSummaries: () => tasks.map((task) => ({ ...task, owner: 'device' })),
  }
  return { resources, input: { ...resources.scope, query: 'needle' } }
}

test('history content promotes partial reads, evicts the oldest body and releases completed or replaced scopes', async (): Promise<void> => {
  const f = await fixture()
  const task = await f.resources.updateTask(f.current().taskId, (task) => ({
    ...task,
    agent: { ...task.agent!, prompt: f.resources.writeArtifact({ ...f.resources.scope, projectId: task.projectId }, Buffer.from('prompt '.repeat(6000))) },
    messages: Array.from({ length: 4 }, (_, index) =>
      f.resources.writeArtifact(
        { ...f.resources.scope, projectId: task.projectId },
        Buffer.from(
          JSON.stringify({
            role: 'assistant',
            content: [{ type: 'text', text: `answer-${index} `.repeat(6000) }],
            timestamp: index,
          }) + '\n',
        ),
      ),
    ),
  }))
  let reads = 0
  const resources = {
    ...f.resources,
    readArtifact: (projectId: string, ref: Parameters<ProfileResources['readArtifact']>[1]): string => {
      reads++
      return f.resources.readArtifact(projectId, ref)
    },
  }
  const input = { ...resources.scope, projectId: task.projectId, conversationId: task.conversation!.id, taskId: task.taskId, taskVersion: task.version }
  const history = createConversationHistory()
  try {
    const messages = history.page(resources, input).messages
    assert.equal(messages.length, 5)
    const read = (index: number, cursor = messages[index]!.contentCursor!): ReturnType<typeof history.content> =>
      history.content(resources, { ...input, messageId: messages[index]!.id, contentCursor: cursor })
    for (const index of [0, 1, 2, 3]) assert.ok(read(index).nextCursor)
    const before = reads
    read(0)
    assert.equal(reads, before, 'a partial read reuses and promotes the cached body')
    read(4)
    read(0)
    assert.equal(reads, before + 1)
    read(1)
    assert.equal(reads, before + 2, 'a fifth body evicts the least recently read body')
    let part = read(0)
    while (part.nextCursor) part = read(0, part.nextCursor)
    const completed = reads
    read(0)
    assert.equal(reads, completed + 1, 'reaching the end deletes the retained full body')
    history.dispose()
    const cleared = reads
    read(0)
    assert.ok(reads > cleared, 'disposal requires a fresh authorized source read')
    resources.scope = { ...resources.scope, generation: 'replacement' }
    assert.throws(() => read(0), /Stale history scope/)
  } finally {
    history.dispose()
  }
})

test('search exhausts exactly 100 provider calls without returning partial matches or a cursor', async (): Promise<void> => {
  const { resources, input } = await searchFixture(2)
  let calls = 0
  const search = createSessionSearch((_resources, _input, _query, offset) => {
    calls++
    return calls === 1 ? { snippet: 'partial match', next: null, unavailable: false } : { snippet: null, next: offset + 1, unavailable: false }
  })
  await assert.rejects(search(resources, input), /exceeded the 100-call work budget/)
  assert.equal(calls, 100)
})

test('search may finish on the hundredth call and hasMore only reflects a twenty-first match', async (): Promise<void> => {
  const { resources, input } = await searchFixture(1)
  let calls = 0
  const search = createSessionSearch((_resources, _input, _query, offset) => ({ snippet: null, next: ++calls === 100 ? null : offset + 1, unavailable: false }))
  assert.deepEqual(await search(resources, input), { ...resources.scope, query: input.query, results: [], hasMore: false, unavailable: 0 })
  assert.equal(calls, 100)
  for (const count of [20, 21]) {
    const f = await searchFixture(count)
    let matches = 0
    const result = await createSessionSearch(() => {
      matches++
      return { snippet: '😀'.repeat(241), next: null, unavailable: false }
    })(f.resources, f.input)
    assert.equal(result.results.length, 20)
    assert.equal(result.hasMore, count > 20)
    assert.equal(matches, count)
    assert.equal([...result.results[0]!.snippet].length, 240)
    assert.equal('cursor' in result, false)
  }
})

test('unavailable task snapshots do not consume the provider call budget', async (): Promise<void> => {
  const { resources, input } = await searchFixture(101)
  resources.readTask = () => {
    throw new Error('History unavailable')
  }
  let calls = 0
  const result = await createSessionSearch(() => {
    calls++
    return { snippet: null, next: null, unavailable: false }
  })(resources, input)
  assert.equal(calls, 0)
  assert.equal(result.unavailable, 101)
  assert.equal(result.hasMore, false)
  assert.deepEqual(result.results, [])
})

test('unavailable provider history remains unavailable rather than budget exhaustion', async (): Promise<void> => {
  const { resources, input } = await searchFixture(2)
  let calls = 0
  const result = await createSessionSearch(() => {
    if (++calls === 1) throw new Error('History permission revoked')
    return { snippet: null, next: null, unavailable: true }
  })(resources, input)
  assert.equal(calls, 2)
  assert.equal(result.unavailable, 2)
  assert.equal(result.hasMore, false)
})

test('superseding search cancels at the budget boundary without reporting exhaustion', async (): Promise<void> => {
  const { resources, input } = await searchFixture(1)
  let calls = 0
  let replacement: Promise<SessionSearchResult> | undefined
  const search = createSessionSearch((_resources, _input, query, offset) => {
    if (query === 'replacement') return { snippet: null, next: null, unavailable: false }
    if (++calls === 100) {
      replacement = search(resources, { ...input, query: 'replacement' })
      throw new Error('History became unavailable during cancellation')
    }
    return { snippet: null, next: offset + 1, unavailable: false }
  })
  await assert.rejects(search(resources, input), { name: 'AbortError' })
  assert.equal(calls, 100)
  assert.ok(replacement)
  assert.equal((await replacement).query, 'replacement')
})

test('history pages resolve each snapshot once and preserve inherited identity and boundaries', async (): Promise<void> => {
  const f = await fixture()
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
  let snapshots = 0,
    grants = 0
  const resources = {
    ...f.resources,
    taskBoundary: (): number => 19,
    readArtifact: (projectId: string, ref: Parameters<typeof f.resources.readArtifact>[1]): string => {
      if (ref.id === snapshot.id) snapshots++
      return f.resources.readArtifact(projectId, ref)
    },
    projectSnapshot: (projectId: string) => {
      grants++
      return f.resources.projectSnapshot(projectId)
    },
  }
  const task = f.current()
  const input = { ...resources.scope, projectId: task.projectId, taskId: task.taskId, taskVersion: task.version, conversationId: task.conversation!.id }
  const history = createConversationHistory()
  try {
    const page = history.page(resources, input)
    assert.equal(snapshots, 1)
    assert.equal(grants, 1)
    assert.equal(page.turns?.[0]?.id, 'ancestor-turn')
    assert.equal(page.turns?.[0]?.inherited, true)
    assert.equal(page.turns?.[0]?.forkBoundary, 7)
    assert.equal(page.turns?.[1]?.forkBoundary, 19)
    assert.equal(page.messages[0]?.taskId, saved.taskId)
    assert.equal(page.messages[0]?.turnId, 'ancestor-turn')
    assert.equal(page.messages[1]?.id, `prompt-${task.taskId}`)
    history.page(resources, input)
    assert.equal(snapshots, 2, 'a warm index still resolves and reauthorizes the current request')
    assert.equal(grants, 2)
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

test('history metadata indexes stay bounded and evicted pages retain stable message identity', async (): Promise<void> => {
  const f = await fixture()
  const first = f.current()
  const tasks = [first]
  for (let index = 1; index < 5; index++) {
    const task: TaskState = { ...first, taskId: `task-${index}`, conversation: undefined }
    const conversation = await f.resources.conversations.ensure(task)
    task.conversation = { id: conversation.id, turnId: conversation.firstTurnId, history: [] }
    tasks.push(task)
  }
  let replays = 0
  const resources: Parameters<ReturnType<typeof createConversationHistory>['page']>[0] = {
    ...f.resources,
    findTask: (id) => tasks.find((task) => task.taskId === id),
    readTaskVersion: (id, version) => {
      const task = tasks.find((task) => task.taskId === id && task.version === version)
      if (!task) throw new Error('History unavailable')
      return task
    },
    sessionEvents: () => {
      replays++
      return []
    },
  }
  const input = (task: TaskState) => ({ ...resources.scope, projectId: task.projectId, conversationId: task.conversation!.id, taskId: task.taskId, taskVersion: task.version })
  const history = createConversationHistory()
  try {
    const initial = history.page(resources, input(first))
    assert.deepEqual(history.page(resources, input(first)), initial)
    assert.equal(replays, 1)
    tasks.slice(1).forEach((task) => history.page(resources, input(task)))
    assert.equal(replays, 5)
    assert.deepEqual(history.page(resources, input(first)), initial)
    assert.equal(replays, 6, 'the fifth distinct conversation evicts the oldest of four indexes')
  } finally {
    history.dispose()
  }
})

test('standalone history outline independently authorizes current file and grant access', async (): Promise<void> => {
  const f = await fixture()
  const original = f.current()
  const task: TaskState = {
    ...original,
    agent: {
      ...original.agent!,
      inputs: { ...emptyDependencies(), files: [{ fileId: 'file', version: 1, hash: 'a'.repeat(64) }] },
      todos: [{ content: 'Private outline', status: 'pending' }],
    },
  }
  const project = f.resources.projectSnapshot(task.projectId)!
  const resources = { ...f.resources, projectSnapshot: (): typeof project | undefined => structuredClone(project) }
  const outline = (): ReturnType<typeof projectConversationHistory> => projectConversationHistory(task, resources, true, undefined, true)
  assert.deepEqual(outline().turns?.[0]?.todos, task.agent!.todos)
  for (const change of [
    (): typeof project => ({ ...project, permissions: { ...project.permissions, fileAccess: false } }),
    (): typeof project => ({ ...project, grants: project.grants.map((grant) => ({ ...grant, active: false })) }),
    (): typeof project => ({ ...project, files: project.files.map((file) => ({ ...file, hash: 'b'.repeat(64) })) }),
    (): undefined => undefined,
  ]) {
    resources.projectSnapshot = change
    const view = outline()
    assert.equal(view.unavailable, true)
    assert.equal(view.turns?.[0]?.todos, null)
  }
})
