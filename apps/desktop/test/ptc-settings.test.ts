import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Type } from 'typebox'
import { defaultPtcSettings, isValidPtcSettings, PtcSettingsSchema, validatePtcSettings } from '@workspace/shared'

test('PTC editors share typed schema limits and the runtime cross-field rules', (): void => {
  const settings = defaultPtcSettings()
  assert.equal(Type.IsInteger(PtcSettingsSchema.properties.timeoutMs), true)
  assert.equal(PtcSettingsSchema.properties.timeoutMs.minimum, 1)
  assert.equal(isValidPtcSettings(settings), true)
  assert.equal(isValidPtcSettings({ ...settings, timeoutMs: NaN }), false)
  assert.equal(isValidPtcSettings({ ...settings, maxOutputBytes: PtcSettingsSchema.properties.maxOutputBytes.maximum + 1 }), false)
  for (const invalid of [
    { ...settings, timeoutMs: settings.maxTimeoutMs + 1 },
    { ...settings, maxMessageBytes: settings.maxOutputBytes + 16383 },
    { ...settings, scriptPersistence: true },
  ]) {
    assert.equal(isValidPtcSettings(invalid), false)
    assert.throws(() => validatePtcSettings(invalid))
  }
  assert.equal(isValidPtcSettings({ ...settings, maxMessageBytes: settings.maxOutputBytes + 16384 }), true)
  assert.equal(isValidPtcSettings({ ...settings, executionMode: 'vm-script', scriptPersistence: true }), true)
})
