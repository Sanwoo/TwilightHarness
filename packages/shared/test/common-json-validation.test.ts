import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Type } from 'typebox'
import { JsonValueSchema, ValidationError, canonicalJson, matchesSchema, parseDto, snapshotJsonValue } from '@workspace/shared/common'

test('canonical JSON sorts nested keys deterministically and maps non-JSON primitives to null', (): void => {
  assert.equal(canonicalJson({ b: 1, a: [{ y: true, x: null }], c: 'é' }), '{"a":[{"x":null,"y":true}],"b":1,"c":"é"}')
  assert.equal(canonicalJson({ a: 2, b: 1 }), canonicalJson({ b: 1, a: 2 }))
  assert.equal(canonicalJson([3, { z: 1, a: 2 }]), '[3,{"a":2,"z":1}]')
  assert.equal(canonicalJson(42), '42')
  assert.equal(canonicalJson(undefined), 'null')
  assert.equal(canonicalJson('quote"slash\\control\n'), '"quote\\"slash\\\\control\\n"')
  assert.equal(canonicalJson(''), '""')
  assert.equal(canonicalJson('plain'), '"plain"')
  assert.equal(canonicalJson(Number.NaN), 'null')
  assert.equal(canonicalJson(true), 'true')
  assert.equal(canonicalJson(false), 'false')
  assert.equal(canonicalJson({ 'bad"key': 1 }), '{"bad\\"key":1}')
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
  const symbolObject = { [Symbol('hidden')]: 1 }
  assert.throws(() => snapshotJsonValue(symbolObject), /non-JSON properties/)
  const symbolArray = [1] as unknown[] & Record<symbol, unknown>
  symbolArray[Symbol('decorated')] = 1
  assert.throws(() => snapshotJsonValue(symbolArray), /non-JSON properties/)
  const nonEnumerable = {}
  Object.defineProperty(nonEnumerable, 'hidden', { value: 1, enumerable: false })
  assert.throws(() => snapshotJsonValue(nonEnumerable), /non-JSON properties/)
  const nonEnumerableArray = [1]
  Object.defineProperty(nonEnumerableArray, 'hidden', { value: 1, enumerable: false })
  assert.throws(() => snapshotJsonValue(nonEnumerableArray), /non-JSON properties/)
  const accessorArray = [1]
  Object.defineProperty(accessorArray, '1', { get: () => 2, enumerable: true })
  assert.throws(() => snapshotJsonValue(accessorArray), /non-JSON properties/)
})

test('snapshotJsonValue preserves own __proto__ keys and rejects sparse or decorated arrays', (): void => {
  const parsed = JSON.parse('{"__proto__":{"admin":true},"name":"x"}')
  const snapshot = snapshotJsonValue(parsed) as Record<string, unknown>
  assert.equal(Object.hasOwn(snapshot, '__proto__'), true)
  assert.equal(Object.getPrototypeOf(snapshot), Object.prototype)
  assert.equal(JSON.stringify(snapshot), '{"__proto__":{"admin":true},"name":"x"}')
  assert.equal(Object.isFrozen(snapshot), true)
  assert.equal(Object.isFrozen(snapshot['__proto__']), true)
})

test('snapshotJsonValue does not invoke inherited array helpers and returns plain arrays', (): void => {
  let invoked = false
  class CustomArray extends Array<number> {}
  Object.defineProperty(CustomArray.prototype, 'map', {
    value: (): never => {
      invoked = true
      throw new Error('custom map must not be invoked')
    },
    configurable: true,
    writable: true,
  })
  const source = CustomArray.from([1, 2])
  const snapshot = snapshotJsonValue(source) as unknown[]
  assert.equal(invoked, false)
  assert.equal(Object.getPrototypeOf(snapshot), Array.prototype)
  assert.deepEqual(snapshot, [1, 2])
  assert.equal(Object.isFrozen(snapshot), true)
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

test('validation compiles schemas consistently for inherited, mutated and unserializable schemas', (): void => {
  const exact = Type.Object({ a: Type.Number() }, { additionalProperties: false })
  const inherited = Object.create({ a: 1 }) as Record<string, unknown>
  assert.equal(matchesSchema(exact, inherited), true)
  assert.equal(matchesSchema(exact, inherited), true)
  assert.equal(matchesSchema(exact, Object.assign(Object.create({ a: 1 }), { b: 2 })), false)
  const schema = Type.Object({ a: Type.Number() }, { additionalProperties: false })
  assert.equal(parseDto(schema, { a: 1 }).a, 1)
  assert.throws(() => parseDto(schema, { a: 1, b: 2 }), ValidationError)
  ;(schema.properties as Record<string, unknown>)['b'] = Type.String()
  ;(schema as { required?: string[] }).required = ['a', 'b']
  assert.throws(() => parseDto(schema, { a: 1 }), ValidationError)
  assert.equal(parseDto(schema, { a: 1, b: 'x' }).a, 1)
  const bigIntSchema = Type.Object({ a: Type.Literal(1n) })
  assert.equal(matchesSchema(bigIntSchema, { a: 1n }), true)
  const badSchema = Type.Unsafe({ type: 'not-a-real-type', required: ['a'] })
  assert.equal(matchesSchema(badSchema, { a: 1 }), true)
  const nested = Type.Object({ inner: Type.Object({ value: Type.Number() }, { additionalProperties: false }) }, { additionalProperties: false })
  assert.equal(matchesSchema(nested, { inner: { value: 1 } }), true)
  assert.equal(matchesSchema(nested, { inner: Object.create({ value: 1 }) }), true)
  assert.equal(matchesSchema(nested, { inner: Object.assign(Object.create({ value: 1 }), { extra: 2 }) }), false)
})

test('validation compiling preserves Temporal-like Value.Check semantics for literals, type arrays and boolean schemas', (): void => {
  const literal = { properties: { spec: { const: { type: 'object', additionalProperties: false } } } } as const
  assert.equal(matchesSchema(literal as never, { spec: { type: 'object', additionalProperties: false } }), true)
  assert.equal(matchesSchema(literal as never, { spec: { type: 'object', additionalProperties: { not: {} } } }), false)
  const typeArray = { type: ['object', 'null'], properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false }
  assert.equal(matchesSchema(typeArray, Object.create({ a: 'x' })), true)
  assert.equal(matchesSchema(typeArray, Object.assign(Object.create({ a: 'x' }), { c: 1 })), false)
  const noType = { properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false }
  assert.equal(matchesSchema(noType, Object.create({ a: 'x' })), true)
  assert.equal(matchesSchema(noType, Object.assign(Object.create({ a: 'x' }), { c: 1 })), false)
  assert.equal(matchesSchema(true as never, { a: 1 }), true)
  assert.equal(matchesSchema(false as never, { a: 1 }), false)
  const nested = Type.Object({ inner: Type.Object({ value: Type.Number() }, { additionalProperties: false }) }, { additionalProperties: false })
  ;(nested.properties.inner.properties as Record<string, unknown>)['extra'] = Type.String()
  ;(nested.properties.inner as { required?: string[] }).required = ['value', 'extra']
  assert.throws(() => parseDto(nested, { inner: { value: 1 } }), ValidationError)
  assert.equal(parseDto(nested, { inner: { value: 1, extra: 'x' } }).inner.value, 1)
})
