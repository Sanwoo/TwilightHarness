import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseDto } from '@workspace/shared/common'
import {
  NETWORK_ALLOWLIST_MAX_ITEMS,
  NETWORK_ALLOWLIST_MAX_LENGTH,
  NetworkAllowlistSchema,
  effectiveNetworkAllowlist,
  isNetworkAllowlistExpansion,
  normalizeNetworkAllowlist,
} from '@workspace/shared/tasks'
import {
  ScheduleCommandTargetSchema,
  ScheduleExecutionPolicySchema,
  ScheduleGroupTargetWishSchema,
  ScheduleNewSessionTargetSchema,
  ScheduleNewSessionTargetWishSchema,
  ScheduleScriptTargetSchema,
  assertScheduleTarget,
  normalizeScheduleTarget,
  scheduleTargetNetworkAllowlist,
} from '@workspace/shared/schedules'

test('normalizeNetworkAllowlist trims, lowercases, dedupes and accepts domain/host/port syntax', () => {
  assert.deepEqual(normalizeNetworkAllowlist([]), [])
  assert.deepEqual(normalizeNetworkAllowlist([' Example.COM ', 'api.example.com', 'example.com', 'example.com']), ['example.com', 'api.example.com'])
  assert.deepEqual(normalizeNetworkAllowlist(['*.Example.com', 'localhost', 'api.example.com:8080', '127.0.0.1', '[::1]:443', '[2001:db8::1]']), [
    '*.example.com',
    'localhost',
    'api.example.com:8080',
    '127.0.0.1',
    '[::1]:443',
    '[2001:db8::1]',
  ])
  assert.deepEqual(normalizeNetworkAllowlist(['[::FFFF:127.0.0.1]', '[::ffff:127.0.0.1]', '[::FFFF:192.168.1.1]:8443', '[::127.0.0.1]', '[::ffff:0:192.0.2.1]']), [
    '[::ffff:127.0.0.1]',
    '[::ffff:192.168.1.1]:8443',
    '[::127.0.0.1]',
    '[::ffff:0:192.0.2.1]',
  ])
  assert.equal(NETWORK_ALLOWLIST_MAX_ITEMS, 100)
  assert.equal(NETWORK_ALLOWLIST_MAX_LENGTH, 253)
})

test('normalizeNetworkAllowlist rejects non-arrays, invalid entries, schemes, paths, controls and limits', () => {
  for (const value of [
    null,
    undefined,
    'example.com',
    {},
    [''],
    ['   '],
    ['https://example.com'],
    ['example.com/path'],
    ['example.com\\path'],
    ['example.com?q=1'],
    ['example.com#x'],
    ['user@example.com'],
    ['a b'],
    ['a\tb'],
    ['*.'],
    ['*'],
    ['foo.*.com'],
    ['-bad.example.com'],
    ['host:0'],
    ['host:70000'],
    ['host:abc'],
    ['[::1'],
    ['[::1]:'],
    ['intranet'],
    ['*.com'],
    ['2001:db8::1'],
    ['api.example.com:084'],
    ['a'.repeat(254)],
    ['[::ffff:256.1.1.1]'],
    ['[::ffff:127.0.0.01]'],
    ['[::ffff:127.0.0]'],
    ['[::ffff:127.0.0.1.1]'],
    ['::ffff:127.0.0.1'],
    ['[::ffff:127.0.0.1]:0'],
    ['[::ffff:127.0.0.1]:084'],
  ]) {
    assert.throws(() => normalizeNetworkAllowlist(value), /Invalid network allowlist/, JSON.stringify(value))
  }
  assert.equal(normalizeNetworkAllowlist(Array.from({ length: NETWORK_ALLOWLIST_MAX_ITEMS }, (_, index) => `h${index}.example.com`)).length, 100)
  assert.throws(() => normalizeNetworkAllowlist(Array.from({ length: NETWORK_ALLOWLIST_MAX_ITEMS + 1 }, (_, index) => `h${index}.example.com`)), /Invalid network allowlist/)
  assert.throws(() => normalizeNetworkAllowlist([123]), /Invalid network allowlist/)
})

test('effectiveNetworkAllowlist replaces project list only when an override is defined', () => {
  const project = ['api.example.com']
  assert.deepEqual(effectiveNetworkAllowlist(project), ['api.example.com'])
  assert.deepEqual(effectiveNetworkAllowlist(project, []), [])
  assert.deepEqual(effectiveNetworkAllowlist(project, ['Other.Example.com']), ['other.example.com'])
  assert.deepEqual(effectiveNetworkAllowlist([], ['cdn.example.com']), ['cdn.example.com'])
})

test('isNetworkAllowlistExpansion only treats new normalized entries as expansion', () => {
  assert.equal(isNetworkAllowlistExpansion([], []), false)
  assert.equal(isNetworkAllowlistExpansion([], ['example.com']), true)
  assert.equal(isNetworkAllowlistExpansion(['example.com'], []), false)
  assert.equal(isNetworkAllowlistExpansion(['example.com', 'api.example.com'], ['example.com']), false)
  assert.equal(isNetworkAllowlistExpansion(['api.example.com'], ['API.EXAMPLE.COM']), false)
  assert.equal(isNetworkAllowlistExpansion(['example.com'], ['example.com', 'api.example.com']), true)
})

test('NetworkAllowlistSchema enforces bounded string arrays', () => {
  assert.doesNotThrow(() => parseDto(NetworkAllowlistSchema, ['example.com']))
  assert.doesNotThrow(() => parseDto(NetworkAllowlistSchema, []))
  assert.throws(() => parseDto(NetworkAllowlistSchema, { allowlist: ['example.com'] }))
  assert.throws(() => parseDto(NetworkAllowlistSchema, ['']))
  assert.throws(() => parseDto(NetworkAllowlistSchema, ['x'.repeat(254)]))
  assert.throws(() =>
    parseDto(
      NetworkAllowlistSchema,
      Array.from({ length: 101 }, (_, index) => `h${index}.example.com`),
    ),
  )
})

test('schedule persisted targets require explicit allowlists while wish schemas keep them optional', () => {
  const route = {
    provider: 'p',
    model: 'm',
    baseURL: 'https://example.invalid/v1',
    api: 'openai-completions',
    summary: { provider: 'p', model: 'm', baseURL: 'https://example.invalid/v1', api: 'openai-completions' },
  }
  const command = { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only', networkAllowlist: ['API.example.com'] }
  const script = { kind: 'script', timeoutSeconds: 30, permissionPreset: 'workspace-write', networkAllowlist: [] }
  const executionPolicy = { permissionPreset: 'workspace-write', approvalPolicy: 'never', networkAllowlist: ['api.example.com'] }
  const target = { kind: 'new-session', model: { provider: 'p', model: 'm' }, route, executionPolicy, networkAllowlist: ['api.example.com'] }
  assert.doesNotThrow(() => parseDto(ScheduleCommandTargetSchema, command))
  assert.doesNotThrow(() => parseDto(ScheduleScriptTargetSchema, script))
  assert.doesNotThrow(() => parseDto(ScheduleNewSessionTargetSchema, target))
  assert.throws(() => parseDto(ScheduleCommandTargetSchema, { kind: 'command', timeoutSeconds: 30, permissionPreset: 'read-only' }))
  assert.throws(() => parseDto(ScheduleScriptTargetSchema, { kind: 'script', timeoutSeconds: 30, permissionPreset: 'workspace-write' }))
  assert.throws(() => parseDto(ScheduleNewSessionTargetSchema, { kind: 'new-session', model: { provider: 'p', model: 'm' }, route, executionPolicy }))
  assert.doesNotThrow(() => parseDto(ScheduleNewSessionTargetWishSchema, { kind: 'new-session', model: { provider: 'p', model: 'm' }, networkAllowlist: ['api.example.com'] }))
  assert.doesNotThrow(() => parseDto(ScheduleGroupTargetWishSchema, { kind: 'new-session', model: { provider: 'p', model: 'm' }, networkAllowlist: ['api.example.com'] }))
  assert.doesNotThrow(() => parseDto(ScheduleExecutionPolicySchema, { permissionPreset: 'read-only', approvalPolicy: 'never' }))
  assert.throws(() => parseDto(ScheduleExecutionPolicySchema, { permissionPreset: 'read-only', approvalPolicy: 'ask' }))
  assert.throws(() => parseDto(ScheduleCommandTargetSchema, { ...command, networkAllowlist: 'api.example.com' }))
  assert.doesNotThrow(() => assertScheduleTarget(normalizeScheduleTarget(command as never)))
  const normalized = normalizeScheduleTarget(target as never)
  assert.equal((normalized as typeof target).executionPolicy?.networkAllowlist?.[0], 'api.example.com')
  assert.deepEqual(scheduleTargetNetworkAllowlist(normalized as never), ['api.example.com'])
  assert.deepEqual(scheduleTargetNetworkAllowlist({ kind: 'new-session', networkAllowlist: ['CDN.example.com'], executionPolicy } as never), ['cdn.example.com'])
  assert.throws(() => assertScheduleTarget({ ...command, networkAllowlist: ['https://example.com'] } as never), /networkAllowlist/)
  assert.throws(
    () =>
      assertScheduleTarget({
        ...target,
        networkAllowlist: ['other.example.com'],
      } as never),
    /不一致/,
  )
})
