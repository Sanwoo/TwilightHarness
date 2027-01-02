import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDto } from '@workspace/shared/common'
import { defaultPreferences, parsePreferences } from '@workspace/shared/shell'
import {
  PtcSettingsInputSchema,
  PtcUserSettingsSchema,
  defaultPtcSettings,
  defaultPtcUserSettings,
  isValidPtcSettingsInput,
  ptcDeploymentLimits,
  ptcUserSettings,
  resolvePtcSettings,
} from '@workspace/shared/capabilities'
import {
  automaticToolBatchLimit,
  boundedModelRetry,
  defaultExecutionSettings,
  parseExecutionSettings,
  retryableModelFailureCodes,
  subagentDeploymentLimits,
  ModelRetrySchema,
  RetryPolicySchema,
  isValidExecutionSettings,
} from '@workspace/shared/tasks'

test('PTC user settings use the exact schema while deployment limits stay fixed', (): void => {
  const full = { ...defaultPtcSettings(), executionMode: 'vm-script' as const, scriptPersistence: true, timeoutMs: 1000, maxTimeoutMs: 2000, maxOutputBytes: 2048 }
  assert.equal(isValidPtcSettingsInput(full), false)
  assert.equal(isValidPtcSettingsInput({ executionMode: 'per-call', scriptPersistence: false }), true)
  assert.equal(isValidPtcSettingsInput({ executionMode: 'per-call', scriptPersistence: false, timeoutMs: 1000 }), false)
  assert.deepEqual(ptcUserSettings({ executionMode: 'vm-script', scriptPersistence: true }), { executionMode: 'vm-script', scriptPersistence: true })
  assert.deepEqual(resolvePtcSettings({ executionMode: 'vm-script', scriptPersistence: true }), { ...ptcDeploymentLimits, executionMode: 'vm-script', scriptPersistence: true })
  assert.throws(() => parseDto(PtcUserSettingsSchema, full), /Invalid request or response/)
  assert.throws(() => parseDto(PtcSettingsInputSchema, full), /Invalid request or response/)
})

test('preferences reject retired layout density on current DTO', (): void => {
  assert.deepEqual(defaultPreferences(), { showRuntimeDetails: false, theme: 'system' })
  assert.equal('density' in defaultPreferences(), false)
  assert.throws(() => parsePreferences({ ...defaultPreferences(), density: 'compact' }), /Invalid preferences/)
  assert.throws(() => parsePreferences({ density: 'comfortable', showRuntimeDetails: true, theme: 'dark' }), /Invalid preferences/)
  assert.deepEqual(parsePreferences(defaultPreferences()), defaultPreferences())
  assert.throws(() => parsePreferences({ showRuntimeDetails: false, extra: true }), /Invalid preferences/)
  assert.throws(() => parsePreferences(null), /Invalid preferences/)
})

test('execution settings reject persisted subagent fields while deployment limits stay fixed', (): void => {
  const defaults = defaultExecutionSettings()
  assert.deepEqual(defaults, {})
  assert.deepEqual(subagentDeploymentLimits, { maxActiveSubagents: 64, maxDepth: 2 })
  assert.throws(
    () =>
      parseExecutionSettings({
        maxActiveSubagents: 8,
        maxDepth: 1,
        maxParallelToolCalls: 99,
        allowParallelInProgress: false,
        userQuestions: { mode: 'timed', timeout: 60 },
      }),
    /Invalid execution settings/,
  )
  assert.throws(() => parseExecutionSettings({ maxActiveSubagents: 8, maxDepth: 1 }), /Invalid execution settings/)
  assert.throws(() => parseExecutionSettings({ maxActiveSubagents: 64, maxDepth: 2 }), /Invalid execution settings/)
  assert.throws(() => parseExecutionSettings({ maxDepth: 2 }), /Invalid execution settings/)
  assert.throws(() => parseExecutionSettings({ maxActiveSubagents: 64 }), /Invalid execution settings/)
  assert.throws(() => parseExecutionSettings({ ...defaults, ptc: defaultPtcSettings() }), /Invalid execution settings/)
  assert.deepEqual(parseExecutionSettings({ ...defaults, ptc: { executionMode: 'vm-script', scriptPersistence: true } }), { ...defaults, ptc: { executionMode: 'vm-script', scriptPersistence: true } })
  assert.equal(isValidExecutionSettings({ ...defaults, ptc: defaultPtcUserSettings() }), true)
  assert.equal(isValidExecutionSettings({ maxParallelToolCalls: 2 }), false)
  assert.equal(isValidExecutionSettings({ allowParallelInProgress: true }), false)
  assert.equal(isValidExecutionSettings({ userQuestions: { mode: 'legacy' } }), false)
  assert.equal(isValidExecutionSettings({ maxActiveSubagents: 64 }), false)
  assert.equal(isValidExecutionSettings({ maxDepth: 2 }), false)
  assert.throws(() => parseExecutionSettings(null), /Invalid execution settings/)
  assert.equal(automaticToolBatchLimit, 10)
})

test('bounded model retry rejects retired always policy and excludes authority failures', (): void => {
  assert.deepEqual(boundedModelRetry, { baseDelayMs: 500, maxDelayMs: 10000, maxRetries: 5, jitter: 0.1 })
  assert.equal((retryableModelFailureCodes as readonly string[]).includes('AUTH'), false)
  assert.equal((retryableModelFailureCodes as readonly string[]).includes('INVALID_REQUEST'), false)
  assert.equal((retryableModelFailureCodes as readonly string[]).includes('RATE_LIMIT'), true)
  assert.doesNotThrow(() => parseDto(RetryPolicySchema, { mode: 'normal' }))
  assert.throws(() => parseDto(RetryPolicySchema, { mode: 'always' }), /Invalid request or response/)
  assert.throws(
    () =>
      parseDto(ModelRetrySchema, {
        retryId: 'retry-1',
        provider: 'provider',
        policy: { mode: 'always' },
        policyKey: 'provider:always',
        retry: 2,
        delayMs: 100,
        failure: { code: 'AUTH', message: 'denied' },
      }),
    /Invalid request or response/,
  )
})
