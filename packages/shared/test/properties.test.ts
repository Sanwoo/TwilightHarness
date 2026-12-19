import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { Type } from 'typebox'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { resolveRecurringOccurrence } from '@workspace/shared/schedules'

const jsonValue: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  node: fc.oneof(
    fc.constant(null),
    fc.boolean(),
    fc.integer({ min: -1_000_000, max: 1_000_000 }),
    fc.string(),
    fc.array(tie('node'), { maxLength: 4 }),
    fc.dictionary(fc.stringMatching(/^[a-z][a-z0-9_]{0,7}$/), tie('node'), { maxKeys: 4 }).map((record) => Object.fromEntries(Object.entries(record))),
  ),
})).node

test('property: canonicalJson is deterministic, reversible for JSON values and fixes key order', () => {
  fc.assert(
    fc.property(jsonValue, (value) => {
      const encoded = canonicalJson(value)
      const decoded: unknown = JSON.parse(encoded)
      assert.deepEqual(decoded, value)
      assert.equal(canonicalJson(decoded), encoded)
    }),
    { numRuns: 150 },
  )
})

test('property: parseDto accepts generated DTO values and rejects extra fields', () => {
  const schema = Type.Object(
    {
      id: Type.String({ minLength: 1, maxLength: 32 }),
      count: Type.Integer({ minimum: 1, maximum: 1000 }),
      tags: Type.Array(Type.String({ maxLength: 16 }), { maxItems: 4 }),
    },
    { additionalProperties: false },
  )
  const dto = fc.record({
    id: fc.string({ minLength: 1, maxLength: 32 }),
    count: fc.integer({ min: 1, max: 1000 }),
    tags: fc.array(fc.string({ maxLength: 16 }), { maxLength: 4 }),
  })
  fc.assert(
    fc.property(dto, (value) => {
      assert.deepEqual(parseDto(schema, value), value)
      assert.throws(() => parseDto(schema, { ...value, extra: true }), /Invalid request or response/)
    }),
    { numRuns: 100 },
  )
})

test('property: recurring occurrence resolution keeps the step grid and advances strictly', () => {
  const start = Date.UTC(2026, 0, 1, 0, 0, 0)
  fc.assert(
    fc.property(fc.integer({ min: 30, max: 86_400 }), fc.integer({ min: 0, max: 20_000 }), (everySeconds, offset) => {
      const now = start + offset * 1000
      const record = { id: 'schedule', kind: 'every' as const, title: 'reminder', prompt: 'check', everySeconds, scheduledAt: new Date(start).toISOString() }
      const occurrence = resolveRecurringOccurrence(record, now)
      const at = Date.parse(occurrence.occurrenceAt)
      assert.ok(at <= now)
      assert.ok(at >= start)
      assert.equal((at - start) % (everySeconds * 1000), 0)
      assert.ok(now - at < everySeconds * 1000)
    }),
    { numRuns: 100 },
  )
})
