import { parseDto } from '@workspace/shared/common'
import { SessionEventSchema } from '@workspace/shared/sessions'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Type } from 'typebox'
import { openSessionJournal } from '../src/sessions/session-journal.ts'
import { replaySessionOperations, sessionOperations } from '../src/sessions/session-events.ts'
import { openDurableStore } from '../src/storage/durable-store.ts'

const Schema = Type.Object({ revision: Type.Integer(), input: Type.String(), receipt: Type.String() }, { additionalProperties: false })
const validate = (value: unknown) => parseDto(Schema, value)
const initial = { revision: 0, input: '', receipt: '' }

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

test('session events reject retired delivery operations at the schema boundary', (): void => {
  const event = (operation: { type: string; data: unknown }) => ({
    type: 'session/commit',
    seq: 1,
    time: 1,
    key: 'conversation:session',
    revision: 1,
    operations: [operation],
    metadata: {},
  })
  assert.throws(() => parseDto(SessionEventSchema, event({ type: 'delivery/record', data: {} })), /Invalid request or response/)
  assert.doesNotThrow(() => parseDto(SessionEventSchema, event({ type: 'record/created', data: {} })))
})

test('session operations replay messages resets/appends and preserve own __proto__ properties', (): void => {
  const created = replaySessionOperations(undefined, [{ type: 'record/created', data: { revision: 1, messages: [], flag: true } }]) as Record<string, unknown>
  assert.deepEqual(created, { revision: 1, messages: [], flag: true })
  const appended = replaySessionOperations(created, sessionOperations(created, { revision: 2, messages: [{ id: 'a' }], flag: true })) as Record<string, unknown>
  assert.deepEqual(appended.messages, [{ id: 'a' }])
  const reset = replaySessionOperations(appended, sessionOperations(appended, { revision: 3, messages: [{ id: 'b' }], flag: true })) as Record<string, unknown>
  assert.deepEqual(reset.messages, [{ id: 'b' }])
  const removed = replaySessionOperations(reset, sessionOperations(reset, { revision: 4, messages: [], flag: true })) as Record<string, unknown>
  assert.deepEqual(removed.messages, [])
  const diff = sessionOperations({ revision: 1, messages: [{ id: 'a' }] }, { revision: 2, messages: [{ id: 'a' }] })
  assert.equal(
    diff.some((operation) => operation.type === 'message/append' || operation.type === 'message/reset'),
    false,
  )
  const protoDoc = JSON.parse('{"__proto__":{"polluted":true},"revision":1}')
  const replayed = replaySessionOperations(protoDoc, [{ type: 'state/transition', data: { values: { count: 1 }, removed: [] } }]) as Record<string, unknown>
  assert.equal(Object.hasOwn(replayed, '__proto__'), true)
  assert.equal(Object.getPrototypeOf(replayed), Object.prototype)
  assert.equal(JSON.stringify(replayed).includes('"__proto__"'), true)
})

test('durable store isolates returned projections and verifies committed state', async (): Promise<void> => {
  const directory = mkdtempSync(join(tmpdir(), 'TwilightHarness-durable-'))
  const initial = { revision: 0, value: 1, items: [{ id: 'a', nested: { flag: true } }] }
  try {
    const store = await openDurableStore({ directory, name: 'test', limit: 1_000_000, initial, validate: (value) => value as typeof initial })
    await store.commit(
      0,
      () => {},
      (state) => ({ ...state, revision: state.revision + 1 }),
    )
    assert.equal(
      store.select((state) => state.value),
      1,
    )
    const mutated = store.select((state) => state)
    mutated.revision = 99
    assert.equal(store.revision(), 1)
    const committed = await store.commit(
      1,
      () => {},
      (state) => ({ ...state, revision: state.revision + 1 }),
    )
    assert.equal(committed.revision, 2)
    assert.equal(store.read().revision, 2)
    await store.close()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
