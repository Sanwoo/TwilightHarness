import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ValidationError, parseDto } from '@workspace/shared/common'
import {
  AUTOMATION_API_TOKEN_MAX_LENGTH,
  AUTOMATION_API_TOKEN_MIN_LENGTH,
  AutomationApiSaveInput,
  AutomationApiSaveResultSchema,
  AutomationApiSettingsSchema,
  AutomationApiViewSchema,
  DEFAULT_AUTOMATION_API_PORT,
  MIN_AUTOMATION_API_TOKEN_LENGTH,
  localMethods,
  type AutomationApiSaveResult,
} from '@workspace/shared/shell'

const isValidationError = (error: unknown): boolean => error instanceof ValidationError
const scope = { scopeId: 'scope', generation: 'gen' }

const view = (overrides: Record<string, unknown> = {}) => ({
  revision: 3,
  enabled: true,
  port: 4789,
  running: true,
  boundPort: 4789,
  tokenConfigured: true,
  tokenHint: '***abcd',
  manageSchedules: false,
  ...overrides,
})

test('automation API settings and view schemas validate exact fields and boundaries', () => {
  assert.equal(DEFAULT_AUTOMATION_API_PORT, 4789)
  assert.equal(AUTOMATION_API_TOKEN_MIN_LENGTH, 16)
  assert.equal(AUTOMATION_API_TOKEN_MAX_LENGTH, 512)
  assert.equal(MIN_AUTOMATION_API_TOKEN_LENGTH, 32)
  assert.doesNotThrow(() => parseDto(AutomationApiSettingsSchema, { enabled: true, port: 1024, manageSchedules: false }))
  assert.doesNotThrow(() => parseDto(AutomationApiSettingsSchema, { enabled: false, port: 65535, manageSchedules: true }))
  for (const settings of [
    { enabled: 'yes', port: 4789, manageSchedules: false },
    { enabled: true, port: 1023, manageSchedules: false },
    { enabled: true, port: 65536, manageSchedules: false },
    { enabled: true, port: 4789.5, manageSchedules: false },
    { enabled: true, manageSchedules: false },
    { port: 4789, manageSchedules: false },
    { enabled: true, port: 4789 },
    { enabled: true, port: 4789, manageSchedules: 'yes' },
    { enabled: true, port: 4789, manageSchedules: false, extra: true },
  ]) {
    assert.throws(() => parseDto(AutomationApiSettingsSchema, settings), isValidationError)
  }
  assert.doesNotThrow(() => parseDto(AutomationApiViewSchema, view()))
  assert.doesNotThrow(() => parseDto(AutomationApiViewSchema, view({ running: false, boundPort: null, tokenConfigured: false, tokenHint: null })))
  assert.doesNotThrow(() => parseDto(AutomationApiViewSchema, view({ boundPort: 1, tokenHint: '***' })))
  for (const value of [
    view({ revision: -1 }),
    view({ port: 1023 }),
    view({ port: 65536 }),
    view({ boundPort: 0 }),
    view({ boundPort: 65536 }),
    view({ boundPort: '4789' }),
    view({ tokenHint: 1234 }),
    view({ tokenHint: 'x'.repeat(65) }),
    { revision: 1, enabled: true, port: 4789, manageSchedules: false, boundPort: null, tokenConfigured: false, tokenHint: null },
    { ...view(), extra: true },
  ]) {
    assert.throws(() => parseDto(AutomationApiViewSchema, value), isValidationError)
  }
})

test('automation API save input/result schemas enforce commit fields, rotation flag and token bounds', () => {
  const input = { ...scope, expectedRevision: 2, settings: { enabled: true, port: 4789, manageSchedules: false } }
  assert.doesNotThrow(() => parseDto(AutomationApiSaveInput, input))
  assert.doesNotThrow(() => parseDto(AutomationApiSaveInput, { ...input, rotateToken: false }))
  assert.doesNotThrow(() => parseDto(AutomationApiSaveInput, { ...input, rotateToken: true }))
  for (const bad of [
    { ...input, rotateToken: 'yes' },
    { ...input, expectedRevision: -1 },
    { ...scope, expectedRevision: 1, settings: { enabled: true, port: 80, manageSchedules: false } },
    { ...scope, expectedRevision: 1, settings: { enabled: true, port: 4789, manageSchedules: false }, settingsExtra: true },
    { ...scope, expectedRevision: 1 },
    { ...scope, expectedRevision: 1, settings: { enabled: true, port: 4789, manageSchedules: false }, extra: true },
  ]) {
    assert.throws(() => parseDto(AutomationApiSaveInput, bad), isValidationError)
  }
  assert.doesNotThrow(() => parseDto(AutomationApiSaveResultSchema, { view: view() }))
  assert.doesNotThrow(() => parseDto(AutomationApiSaveResultSchema, { view: view(), token: 'a'.repeat(16) }))
  assert.doesNotThrow(() => parseDto(AutomationApiSaveResultSchema, { view: view(), token: 'a'.repeat(AUTOMATION_API_TOKEN_MAX_LENGTH) }))
  assert.throws(() => parseDto(AutomationApiSaveResultSchema, { view: view(), token: 'a'.repeat(15) }), isValidationError)
  assert.throws(() => parseDto(AutomationApiSaveResultSchema, { view: view(), token: 'a'.repeat(AUTOMATION_API_TOKEN_MAX_LENGTH + 1) }), isValidationError)
  assert.throws(() => parseDto(AutomationApiSaveResultSchema, { view: view(), token: null }), isValidationError)
  assert.throws(() => parseDto(AutomationApiSaveResultSchema, { view: view(), extra: true }), isValidationError)
  const parsed: AutomationApiSaveResult = parseDto(AutomationApiSaveResultSchema, { view: view(), token: 'a'.repeat(32) })
  assert.equal(parsed.token?.length, 32)
})

test('local methods contract exposes project removal and automation API get/save', () => {
  assert.equal(localMethods.removeProject.channel, 'local:remove-project')
  assert.doesNotThrow(() => parseDto(localMethods.removeProject.input, { scopeId: 'scope', generation: 'gen', expectedRevision: 1, projectId: 'project' }))
  assert.throws(() => parseDto(localMethods.removeProject.input, { scopeId: 'scope', generation: 'gen', projectId: 'project' }), isValidationError)
  assert.throws(() => parseDto(localMethods.removeProject.input, { scopeId: 'scope', generation: 'gen', expectedRevision: 1 }), isValidationError)
  assert.throws(() => parseDto(localMethods.removeProject.input, { scopeId: 'scope', generation: 'gen', expectedRevision: 1, projectId: 'project', extra: true }), isValidationError)

  assert.equal(localMethods.getAutomationApi.channel, 'automation-api:get')
  assert.doesNotThrow(() => parseDto(localMethods.getAutomationApi.input, scope))
  assert.throws(() => parseDto(localMethods.getAutomationApi.input, { ...scope, projectId: 'project' }), isValidationError)
  assert.doesNotThrow(() => parseDto(localMethods.getAutomationApi.output, view()))

  assert.equal(localMethods.saveAutomationApi.channel, 'automation-api:save')
  assert.doesNotThrow(() => parseDto(localMethods.saveAutomationApi.input, { ...scope, expectedRevision: 0, settings: { enabled: false, port: 4789, manageSchedules: false }, rotateToken: true }))
  assert.doesNotThrow(() => parseDto(localMethods.saveAutomationApi.output, { view: view(), token: 'b'.repeat(32) }))
  assert.throws(() => parseDto(localMethods.saveAutomationApi.input, { ...scope, settings: { enabled: true, port: 4789, manageSchedules: false } }), isValidationError)
})
