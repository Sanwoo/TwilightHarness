import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPreferences, parsePreferences, parseStoredSnapshot } from '../src/index.ts'

test('stored snapshots validate the complete envelope and retain independent preference/checkpoint objects', (): void => {
  const input = { version: 1, state: { preferences: defaultPreferences(), checkpoint: { completedProbes: 3 } } }
  const parsed = parseStoredSnapshot(input)
  assert.deepEqual(parsed, input)
  assert.notEqual(parsed.state, input.state)
  assert.notEqual(parsed.state.preferences, input.state.preferences)
  assert.notEqual(parsed.state.checkpoint, input.state.checkpoint)
  assert.deepEqual(parsePreferences(input.state.preferences), parsed.state.preferences)
  assert.throws(() => parseStoredSnapshot({ ...input, version: 2 }), /Invalid stored snapshot/)
  assert.throws(() => parseStoredSnapshot({ ...input, state: { ...input.state, preferences: { ...input.state.preferences, unknown: true } } }), /Invalid stored snapshot/)
  assert.throws(() => parsePreferences({ ...input.state.preferences, unknown: true }), /Invalid preferences/)
})
