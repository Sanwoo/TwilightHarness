import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Type } from 'typebox'
import { JsonValueSchema, ValidationError, canonicalJson, parseDto, snapshotJsonValue } from '@workspace/shared/common'

test('canonical JSON sorts nested keys deterministically and maps non-JSON primitives to null', (): void => {
  assert.equal(canonicalJson({ b: 1, a: [{ y: true, x: null }], c: 'é' }), '{"a":[{"x":null,"y":true}],"b":1,"c":"é"}')
  assert.equal(canonicalJson({ a: 2, b: 1 }), canonicalJson({ b: 1, a: 2 }))
  assert.equal(canonicalJson([3, { z: 1, a: 2 }]), '[3,{"a":2,"z":1}]')
  assert.equal(canonicalJson(42), '42')
  assert.equal(canonicalJson(undefined), 'null')
})

test('snapshotJsonValue copies plain JSON deeply, accepts null-prototype records and freezes every container', (): void => {
  const protoFree = Object.create(null) as Record<string, unknown>
  protoFree['kind'] = 'plain'
  const snapshot = snapshotJsonValue({ nested: { list: [1, 'two', null, true] }, protoFree })
  assert.deepEqual(snapshot, { nested: { list: [1, 'two', null, true] }, protoFree: { kind: 'plain' } })
  assert.equal(Object.isFrozen(snapshot), true)
  assert.equal(Object.isFrozen((snapshot as { nested: { list: unknown[] } }).nested), true)
  assert.equal(Object.isFrozen((snapshot as { nested: { list: unknown[] } }).nested.list), true)
})

test('snapshotJsonValue rejects cycles, non-finite numbers, accessors, non-plain instances and sparse arrays', (): void => {
  const cyclic: { self?: unknown } = {}
  cyclic.self = cyclic
  assert.throws(() => snapshotJsonValue(undefined), /lossless JSON/)
  assert.throws(() => snapshotJsonValue(Number.NaN), /lossless JSON/)
  assert.throws(() => snapshotJsonValue(Number.POSITIVE_INFINITY), /lossless JSON/)
  assert.throws(() => snapshotJsonValue(-0), /lossless JSON/)
  assert.throws(() => snapshotJsonValue(cyclic), /lossless JSON/)
  assert.throws(() => snapshotJsonValue(new Map()), /plain JSON/)
  assert.throws(
    () =>
      snapshotJsonValue({
        get computed(): number {
          return 1
        },
      }),
    /non-JSON properties/,
  )
  const sparse: unknown[] = [1]
  sparse[2] = 3
  assert.throws(() => snapshotJsonValue(sparse), /sparse or decorated array/)
})

test('parseDto returns exact DTOs and rejects extra or invalid fields with ValidationError', (): void => {
  const schema = Type.Object({ id: Type.String(), count: Type.Optional(Type.Integer({ minimum: 1 })) }, { additionalProperties: false })
  assert.deepEqual(parseDto(schema, { id: 'a', count: 2 }), { id: 'a', count: 2 })
  assert.deepEqual(parseDto(JsonValueSchema, { nested: [true, null, 'x'] }), { nested: [true, null, 'x'] })
  const validationError = (error: unknown): boolean => {
    assert.ok(error instanceof ValidationError)
    assert.equal(error.message, 'Invalid request or response')
    return true
  }
  assert.throws(() => parseDto(schema, { id: 'a', extra: true }), validationError)
  assert.throws(() => parseDto(schema, { id: 'a', count: 0 }), validationError)
  assert.throws(() => parseDto(schema, { count: 1 }), validationError)
})
