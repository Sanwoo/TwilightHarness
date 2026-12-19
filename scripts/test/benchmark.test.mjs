import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measure } from '../perf/measure.mjs'

test('shared benchmark helper warms up, samples and returns finite median timings', () => {
  let calls = 0
  const result = measure(() => {
    calls++
  }, { samples: 3, warmup: 1 })
  assert.equal(calls, 4)
  assert.equal(result.samples, 3)
  assert.ok(result.medianMs >= 0)
  assert.ok(result.minMs <= result.maxMs)
})
