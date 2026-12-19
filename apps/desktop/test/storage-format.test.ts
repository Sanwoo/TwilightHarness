import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Type } from 'typebox'
import { parseEnvelopeState, parseSnapshotState, snapshotEnvelope } from '../src/storage/envelope.ts'
import { BACKUP_FORMAT, DURABLE_STORE_VERSION, PROFILE_FORMAT, RETIRED_PROFILE_FORMATS } from '../src/storage/storage-format.ts'

const StateSchema = Type.Object({ revision: Type.Integer({ minimum: 0 }), label: Type.String() }, { additionalProperties: false })

test('storage format constants are a stable golden contract', () => {
  assert.equal(PROFILE_FORMAT, 'conversation-v2\n')
  assert.equal(BACKUP_FORMAT, 5)
  assert.equal(DURABLE_STORE_VERSION, 1)
  assert.deepEqual([...RETIRED_PROFILE_FORMATS], ['conversation-v1\n'])
})

test('snapshot envelope keeps version/state key order and decodes only matching versions', () => {
  const envelope = snapshotEnvelope(1, { revision: 3, label: '保存' })
  assert.equal(JSON.stringify(envelope), '{"snapshot":{"state":{"revision":3,"label":"保存"},"version":1}}')
  assert.deepEqual(
    parseSnapshotState(envelope, 1, (raw) => raw),
    { revision: 3, label: '保存' },
  )
  assert.deepEqual(parseEnvelopeState(envelope, 1, StateSchema), { revision: 3, label: '保存' })
  assert.throws(() => parseEnvelopeState(envelope, 2, StateSchema), /Invalid request or response/)
  assert.throws(() => parseEnvelopeState({ snapshot: { ...envelope.snapshot, extra: true } }, 1, StateSchema), /Invalid request or response/)
  assert.throws(() => parseEnvelopeState(envelope, 1, Type.Object({ revision: Type.Integer(), label: Type.String(), required: Type.String() })), /Invalid request or response/)
  const corrupt = { snapshot: { state: { revision: -1, label: 'x' }, version: 1 } }
  assert.throws(() => parseEnvelopeState(corrupt, 1, StateSchema), /Invalid request or response/)
})

test('snapshot envelope leaves raw state validation to the domain boundary exactly once', () => {
  let calls = 0
  const value = parseSnapshotState(snapshotEnvelope(1, { nested: [1, 2] }), 1, (raw) => {
    calls++
    assert.deepEqual(raw, { nested: [1, 2] })
    return 'decoded'
  })
  assert.equal(value, 'decoded')
  assert.equal(calls, 1)
})
