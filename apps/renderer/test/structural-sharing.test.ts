import assert from 'node:assert/strict'
import { test } from 'node:test'
import { replaceEqualDeep } from '@tanstack/react-query'

test('projection sharing preserves equal branches and optional property ownership without changing the received value', (): void => {
  const before = { rows: [{ id: 'row', values: [1, null] }], version: 1, optional: undefined }
  const next = { rows: [{ id: 'row', values: [1, null] }], version: 2, optional: undefined }
  const received = structuredClone(next)
  const shared = replaceEqualDeep(before, next)
  assert.notEqual(shared, before)
  assert.equal(shared.rows, before.rows)
  assert.notEqual(next.rows, before.rows)
  assert.deepEqual(next, received)
  assert.equal(replaceEqualDeep(before, structuredClone(before)), before)
  assert.deepEqual(Object.keys(replaceEqualDeep({ optional: undefined }, {})), [])
  assert.deepEqual(Object.keys(replaceEqualDeep({}, { optional: undefined })), ['optional'])
  assert.deepEqual(replaceEqualDeep([1], { '0': 1 }), { '0': 1 })
})
