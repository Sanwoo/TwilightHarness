import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDto } from '@workspace/shared/common'
import { defaultPreferences, normalizePreferences, parsePreferences } from '@workspace/shared/shell'
import { PtcSettingsInputSchema, PtcUserSettingsSchema, defaultPtcSettings, isValidPtcSettingsInput, ptcDeploymentLimits, ptcUserSettings, resolvePtcSettings } from '@workspace/shared/capabilities'
import {
  automaticToolBatchLimit,
  boundedModelRetry,
  defaultExecutionSettings,
  normalizeExecutionSettings,
  retryableModelFailureCodes,
  ModelRetrySchema,
  RetryPolicySchema,
  isValidExecutionSettings,
} from '@workspace/shared/tasks'

test('PTC user controls separate from deployment limits while legacy full records stay readable', (): void => {
  const legacy = { ...defaultPtcSettings(), executionMode: 'vm-script' as const, scriptPersistence: true, timeoutMs: 1000, maxTimeoutMs: 2000, maxOutputBytes: 2048 }
  assert.equal(isValidPtcSettingsInput(legacy), true)
  assert.equal(isValidPtcSettingsInput({ executionMode: 'per-call', scriptPersistence: false }), true)
  assert.equal(isValidPtcSettingsInput({ executionMode: 'per-call', scriptPersistence: false, timeoutMs: 1000 }), false)
  assert.deepEqual(ptcUserSettings(legacy), { executionMode: 'vm-script', scriptPersistence: true })
  assert.deepEqual(resolvePtcSettings(legacy), { ...ptcDeploymentLimits, executionMode: 'vm-script', scriptPersistence: true })
  assert.throws(() => parseDto(PtcUserSettingsSchema, legacy))
  assert.doesNotThrow(() => parseDto(PtcSettingsInputSchema, legacy))
})

test('preferences drop retired layout density and reject it on current DTO', (): void => {
  assert.deepEqual(defaultPreferences(), { showRuntimeDetails: false, theme: 'system' })
  assert.equal('density' in defaultPreferences(), false)
  assert.throws(() => parsePreferences({ ...defaultPreferences(), density: 'compact' }), /Invalid preferences/)
  assert.deepEqual(normalizePreferences({ density: 'comfortable', showRuntimeDetails: true, theme: 'dark' }), { showRuntimeDetails: true, theme: 'dark' })
  assert.deepEqual(normalizePreferences(defaultPreferences()), defaultPreferences())
  assert.throws(() => normalizePreferences({ showRuntimeDetails: false, extra: true }), /Invalid preferences/)
  assert.throws(() => normalizePreferences(null), /Invalid preferences/)
})

test('execution settings normalization drops retired fields and applies fixed OpenCode-aligned subagent defaults', (): void => {
  const defaults = defaultExecutionSettings()
  const normalized = normalizeExecutionSettings({
    maxActiveSubagents: 8,
    maxDepth: 1,
    maxParallelToolCalls: 99,
    allowParallelInProgress: false,
    userQuestions: { mode: 'timed', timeout: 60 },
  })
  assert.deepEqual(normalized, { maxActiveSubagents: defaults.maxActiveSubagents, maxDepth: defaults.maxDepth })
  assert.equal(normalized.maxActiveSubagents, 64)
  assert.equal(normalized.maxDepth, 2)
  assert.equal('maxParallelToolCalls' in normalized, false)
  assert.equal('allowParallelInProgress' in normalized, false)
  assert.equal('userQuestions' in normalized, false)
  assert.equal(isValidExecutionSettings(normalized), true)
  assert.equal(isValidExecutionSettings({ maxActiveSubagents: 64, maxDepth: 2, maxParallelToolCalls: 2 }), false)
  assert.equal(isValidExecutionSettings({ maxActiveSubagents: 64, maxDepth: 2, allowParallelInProgress: true }), false)
  assert.equal(isValidExecutionSettings({ maxActiveSubagents: 64, maxDepth: 2, userQuestions: { mode: 'legacy' } }), false)
  assert.equal(isValidExecutionSettings({ maxActiveSubagents: 64, maxDepth: 5 }), true)
  assert.equal(isValidExecutionSettings({ maxActiveSubagents: 65, maxDepth: 1 }), false)
  assert.equal(isValidExecutionSettings({ maxActiveSubagents: 8, maxDepth: 6 }), false)
  assert.throws(() => normalizeExecutionSettings(null), /Invalid execution settings/)
  assert.deepEqual(normalizeExecutionSettings({ maxActiveSubagents: 0, maxDepth: -1 }), { maxActiveSubagents: 64, maxDepth: 2 })
  assert.deepEqual(normalizeExecutionSettings({ maxActiveSubagents: 100, maxDepth: 9 }), { maxActiveSubagents: 64, maxDepth: 2 })
  const legacyPtc = normalizeExecutionSettings({ maxActiveSubagents: 2, maxDepth: 0, ptc: defaultPtcSettings() })
  assert.equal(legacyPtc.maxActiveSubagents, 64)
  assert.equal(legacyPtc.maxDepth, 2)
  assert.equal(legacyPtc.ptc?.executionMode, 'per-call')
  assert.equal(automaticToolBatchLimit, 10)
})

test('bounded model retry keeps historical policies readable and excludes authority failures', (): void => {
  assert.deepEqual(boundedModelRetry, { baseDelayMs: 500, maxDelayMs: 10000, maxRetries: 5, jitter: 0.1 })
  assert.equal((retryableModelFailureCodes as readonly string[]).includes('AUTH'), false)
  assert.equal((retryableModelFailureCodes as readonly string[]).includes('INVALID_REQUEST'), false)
  assert.equal((retryableModelFailureCodes as readonly string[]).includes('RATE_LIMIT'), true)
  assert.doesNotThrow(() => parseDto(RetryPolicySchema, { mode: 'always' }))
  assert.doesNotThrow(() =>
    parseDto(ModelRetrySchema, {
      retryId: 'retry-1',
      provider: 'provider',
      policy: { mode: 'always' },
      policyKey: 'provider:always',
      retry: 2,
      delayMs: 100,
      failure: { code: 'AUTH', message: 'denied' },
    }),
  )
})
