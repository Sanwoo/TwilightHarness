import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultPtcSettings, isValidPtcSettings, ptcSettingsIssues, validatePtcSettings, type PtcSettings } from '@workspace/shared/capabilities'

test('PTC cross-field results identify every invalid field while preserving rejection messages and order', (): void => {
  const invalid: PtcSettings = { ...defaultPtcSettings(), scriptPersistence: true, timeoutMs: 700000, maxMessageBytes: 65536 }
  assert.deepEqual(ptcSettingsIssues(invalid), [
    { field: 'scriptPersistence', code: 'script-mode' },
    { field: 'timeoutMs', code: 'timeout-limit' },
    { field: 'maxMessageBytes', code: 'message-envelope' },
  ])
  assert.equal(isValidPtcSettings(invalid), false)
  assert.throws(() => validatePtcSettings(invalid), { message: 'scriptPersistence requires vm-script' })
  const modeFixed = { ...invalid, executionMode: 'vm-script' as const }
  assert.throws(() => validatePtcSettings(modeFixed), { message: 'timeoutMs exceeds maxTimeoutMs' })
  assert.throws(() => validatePtcSettings({ ...modeFixed, timeoutMs: 600000 }), { message: 'maxMessageBytes must cover maxOutputBytes plus 16384 envelope bytes' })
})

test('PTC accepts exact cross-field boundaries and separately rejects invalid numeric fields', (): void => {
  const valid = { ...defaultPtcSettings(), timeoutMs: 600000, maxMessageBytes: 131072 + 16384 }
  assert.deepEqual(ptcSettingsIssues(valid), [])
  assert.equal(isValidPtcSettings(valid), true)
  assert.doesNotThrow(() => validatePtcSettings(valid))
  assert.equal(isValidPtcSettings({ ...valid, maxPendingCalls: 129 }), false)
  assert.equal(isValidPtcSettings({ ...valid, timeoutMs: NaN }), false)
  assert.equal(isValidPtcSettings({ ...valid, timeoutMs: 1.5 }), false)
})
