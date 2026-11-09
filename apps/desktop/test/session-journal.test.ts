import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, appendFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Type } from 'typebox'
import { parseDto, TaskStateSchema } from '@workspace/shared'
import { effectiveScheduleDepth } from '../src/schedules/schedule-host.ts'
import { openSessionJournal } from '../src/sessions/session-journal.ts'
import { openConversationStore } from '../src/sessions/conversation-store.ts'
import { openSessionTaskStore, ActorCheckpointSchema } from '../src/sessions/session-task-store.ts'

import { fixture } from './fixtures/pi.ts'

test('parent reads pin child revisions while direct revision reads do not hydrate children', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-parent-revision-'))
  const f = await fixture()
  await f.run([
    {
      calls: [
        {
          name: 'delegate_batch',
          args: { tasks: [{ key: 'child', role: 'agent', goal: 'Read', inputIds: ['file'], expectedOutput: 'Text', necessity: 'Independent', required: true, dependsOn: [] }] },
        },
      ],
    },
  ])
  const initial = f.current()
  const journal = openSessionJournal(directory)
  let validations = 0
  const store = openSessionTaskStore(journal, {
    session: initial.taskId,
    key: `task:${initial.taskId}`,
    initial,
    validate: (value) => {
      validations++
      return parseDto(TaskStateSchema, value)
    },
    metadata: () => ({}),
  })
  try {
    const saved = await store.commit(
      initial.revision,
      () => {},
      (task) => ({ ...task, revision: task.revision + 1 }),
    )
    const before = validations
    assert.equal(store.revision(), saved.revision)
    assert.equal(validations, before)
    await store.close()
    const entry = journal.entry(`actor:${saved.children[0]!.id}`)!
    const actor = journal.open({ session: entry.session, key: entry.key, validate: (value) => parseDto(ActorCheckpointSchema, value) })
    await actor.commit(
      actor.revision(),
      () => {},
      (value) => ({ ...value, revision: value.revision + 1, agent: { ...value.agent!, notice: 'orphan update' } }),
    )
    await actor.close()
    const cold = openSessionJournal(directory)
    const parent = cold.entry(`task:${initial.taskId}`)!
    const restored = openSessionTaskStore(cold, { session: parent.session, key: parent.key, entry: parent, validate: (value) => parseDto(TaskStateSchema, value), metadata: () => ({}) })
    try {
      assert.deepEqual(restored.read(), saved, 'unpublished child revisions cannot enter a committed parent')
      assert.equal(restored.revision(), saved.revision)
    } finally {
      await restored.close()
    }
  } finally {
    await store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

const Schema = Type.Object({ revision: Type.Integer(), input: Type.String(), receipt: Type.String() }, { additionalProperties: false })
const validate = (value: unknown) => parseDto(Schema, value)
const initial = { revision: 0, input: '', receipt: '' }

test('conversation cancellation before durable append preserves cwd and leaves the journal writable', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-journal-cancel-'))
  const journal = openSessionJournal(directory)
  const conversations = await openConversationStore(journal, (): void => {})
  try {
    const conversation = await conversations.ensure({
      taskId: 'task',
      projectId: 'project',
      owner_device_id: 'device',
      generation: 'generation',
      revision: 0,
      version: 1,
      attempt: 1,
      sequence: 0,
      phase: 'ready',
      children: [],
      messages: [],
      tools: [],
      usage: { requests: 0, outputTokens: 0 },
    })
    const original = await conversations.update(conversation.id, (saved) => ({ ...saved, cwd: directory }))
    const path = journal.files()[0]!
    const bytes = readFileSync(path)
    const abort = new AbortController()
    const cancelled = new Error('Cancelled before durable append')
    let notifications = 0
    const unsubscribe = conversations.subscribe(conversation.id, (): void => {
      notifications++
    })
    await assert.rejects(
      conversations.update(
        conversation.id,
        (saved) => {
          // Cancel at the async boundary after projection, without replacing the actual commit queue.
          queueMicrotask((): void => abort.abort(cancelled))
          return { ...saved, cwd: join(directory, 'checkout') }
        },
        (): void => abort.signal.throwIfAborted(),
      ),
      (error: unknown): boolean => error === cancelled,
    )
    assert.deepEqual(conversations.find('task'), original)
    assert.deepEqual(readFileSync(path), bytes)
    assert.equal(notifications, 0)
    unsubscribe()
    await conversations.drain()
    await conversations.close()

    const restored = await openConversationStore(openSessionJournal(directory), (): void => {})
    try {
      assert.deepEqual(restored.find('task'), original)
      const saved = await restored.update(conversation.id, (state) => ({ ...state, cwd: join(directory, 'accepted') }))
      assert.equal(saved.cwd, join(directory, 'accepted'))
      assert.equal(saved.revision, original.revision + 1)
    } finally {
      await restored.close()
    }
  } finally {
    await conversations.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('warm session commits yield to control callbacks between durable writes', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-journal-control-'))
  const journal = openSessionJournal(directory)
  const store = journal.open({ session: 'session', key: 'conversation:session', initial, validate })
  try {
    await store.commit(
      0,
      (): void => {},
      (saved) => ({ ...saved, revision: 1 }),
    )
    for (const revision of [1, 2]) {
      let controlServed = false
      setImmediate((): void => {
        controlServed = true
      })
      await store.commit(
        revision,
        (): void => {
          assert.ok(controlServed, 'queued writes must let the control channel run before checking authority')
        },
        (saved) => ({ ...saved, revision: saved.revision + 1 }),
      )
    }
    assert.equal(store.read().revision, 3)
  } finally {
    await store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('session transactions append, replay atomically and recover an unfinished final frame', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-journal-'))
  try {
    const journal = openSessionJournal(directory)
    const store = journal.open({ session: 'session', key: 'conversation:session', initial, validate })
    await store.commit(
      0,
      (): void => {},
      () => ({ revision: 1, input: 'accepted input', receipt: 'applied' }),
    )
    const path = journal.files()[0]!
    const prefix = readFileSync(path)
    await store.commit(
      1,
      (): void => {},
      (saved) => ({ ...saved, revision: 2, receipt: 'consumed' }),
    )
    assert.ok(readFileSync(path).subarray(0, prefix.length).equals(prefix), 'committed frames are immutable')
    await store.close()
    appendFileSync(path, Buffer.from([0x28, 0xb5]))
    const reopened = openSessionJournal(directory)
    const restored = reopened.open({ session: 'session', key: 'conversation:session', initial, validate })
    assert.deepEqual(restored.read(), { revision: 2, input: 'accepted input', receipt: 'consumed' })
    await restored.commit(
      2,
      (): void => {},
      (saved) => ({ ...saved, revision: 3 }),
    )
    await restored.close()
    const final = openSessionJournal(directory)
    assert.equal(final.read(final.entries('conversation:')[0]!, validate).revision, 3)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('cold header reads retain delegation depth through a cached journal index', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-journal-depth-'))
  const journal = openSessionJournal(directory)
  const store = journal.open({ session: 'child', key: 'conversation:child', projectId: 'project', parentSession: 'parent', delegationDepth: 2, initial, validate })
  try {
    await store.commit(
      0,
      (): void => {},
      (saved) => ({ ...saved, revision: 1 }),
    )
    await store.close()
    assert.ok(readFileSync(`${journal.files()[0]!}.index.json`).length)
    const restored = openSessionJournal(directory)
    assert.equal(effectiveScheduleDepth({ sessionHeader: restored.header }, 'child', 0), 2)
    assert.equal(effectiveScheduleDepth({ sessionHeader: restored.header }, 'child', 3), 3)
    assert.equal(restored.header('child').parentSession, 'parent')
  } finally {
    await store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
