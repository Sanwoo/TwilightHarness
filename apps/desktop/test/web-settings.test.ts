import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultOwnWebSearchConfig, defaultWebSearchConfig } from '@workspace/shared/capabilities'
import { requiresWebSettingsConfirmation, webSettingsConfirmation } from '../src/kernel/policy/index.ts'
import { normalizeWebSearchConfig, openWebSettings } from '../src/capabilities/web/web-settings.ts'

test('web search config normalization is idempotent so confirmed and saved endpoints match', (): void => {
  const base = { kind: 'anthropic-messages' as const, credentialRef: 'SEARCH_KEY', model: 'search-model', maxTokens: 4096, maxUses: 5 }
  const trailing = normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid//' })
  assert.equal(trailing.kind, 'anthropic-messages')
  if (trailing.kind !== 'anthropic-messages') throw new Error('expected anthropic provider')
  assert.equal(trailing.baseURL, 'https://search.invalid')
  assert.deepEqual(normalizeWebSearchConfig(trailing), trailing)
  const path = normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid/v1///' })
  assert.equal(path.kind, 'anthropic-messages')
  if (path.kind !== 'anthropic-messages') throw new Error('expected anthropic provider')
  assert.equal(path.baseURL, 'https://search.invalid/v1')
  assert.deepEqual(normalizeWebSearchConfig(path), path)
  assert.throws(() => normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid/?' }))
  assert.throws(() => normalizeWebSearchConfig({ ...base, baseURL: 'https://search.invalid/#' }))
  assert.deepEqual(defaultWebSearchConfig(), { kind: 'keyless' })
})

test('web settings confirmations show changed limits and distinguish budget-only changes from endpoint changes', (): void => {
  const previous = defaultOwnWebSearchConfig('anthropic-messages')
  assert.equal(requiresWebSettingsConfirmation(previous, previous, false), false)
  const limits = { ...previous, maxTokens: 2048, maxUses: 20 }
  assert.equal(requiresWebSettingsConfirmation(previous, limits, false), true)
  const budgetPrompt = webSettingsConfirmation(previous, limits, 'keep')
  assert.equal(budgetPrompt.title, '修改网页搜索限额')
  assert.match(budgetPrompt.detail, /最大输出 Token：4096 → 2048/)
  assert.match(budgetPrompt.detail, /单次最多搜索次数：5 → 20/)
  assert.match(budgetPrompt.detail, /按新的额度限制/)
  const endpoint = { ...previous, baseURL: 'https://other.invalid/v1' }
  const endpointPrompt = webSettingsConfirmation(previous, endpoint, 'clear-on-binding-change')
  assert.equal(endpointPrompt.title, '修改网页搜索服务端点')
  assert.match(endpointPrompt.detail, /https:\/\/api\.anthropic\.com\/v1 → https:\/\/other\.invalid\/v1/)
  assert.match(endpointPrompt.detail, /最大输出 Token：4096 → 4096/)
  const keylessPrompt = webSettingsConfirmation(previous, defaultWebSearchConfig(), 'clear-on-binding-change')
  assert.equal(keylessPrompt.title, '修改网页搜索服务')
  assert.match(keylessPrompt.detail, /免费搜索/)
  const custom = { kind: 'custom-http' as const, baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_KEY', auth: 'bearer' as const }
  const authPrompt = webSettingsConfirmation(custom, { ...custom, auth: 'none' }, 'clear-on-binding-change')
  assert.equal(authPrompt.title, '修改网页搜索服务端点')
  assert.match(authPrompt.detail, /认证方式：bearer → none/)
  const replacementPrompt = webSettingsConfirmation(previous, previous, 'replace')
  assert.equal(replacementPrompt.title, '替换网页搜索 API Key')
  assert.match(replacementPrompt.detail, /搜索端点与限额保持不变/)
})

test('web settings migrate legacy Messages config without losing its encrypted credential and switch defaults correctly', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-web-settings-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  const legacyConfig = {
    baseURL: 'https://legacy.invalid/v1',
    credentialRef: 'LEGACY_KEY',
    model: 'legacy-model',
    maxTokens: 4096,
    maxUses: 5,
  }
  const legacyState = { revision: 3, config: legacyConfig, encrypted: Buffer.from('legacy-key').toString('base64') }
  await writeFile(join(directory, 'web-search.json'), JSON.stringify({ snapshot: { state: legacyState, version: 1 } }))
  const crypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'keychain',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value),
    decryptStringAsync: async (value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => ({ result: value.toString('utf8'), shouldReEncrypt: false }),
  }
  const opened = await openWebSettings(directory, crypto, 'darwin', () => {})
  try {
    const migrated = opened.view()
    assert.equal(migrated.revision, 4)
    assert.equal(migrated.config.kind, 'anthropic-messages')
    assert.equal(migrated.activeMode, 'own')
    assert.equal(migrated.hasKey, true)
    assert.equal(migrated.reason, null)
    const resolved = await opened.resolve()
    assert.equal(resolved.key, 'legacy-key')
    assert.deepEqual(resolved.config, { kind: 'anthropic-messages', ...legacyConfig })

    const savedKeyless = await opened.save({
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: migrated.revision,
      config: defaultWebSearchConfig(),
      clearKey: true,
      persistence: 'memory',
    })
    assert.equal(savedKeyless.config.kind, 'keyless')
    assert.equal(savedKeyless.activeMode, 'keyless')
    assert.equal(savedKeyless.hasKey, false)
    assert.equal((await opened.resolve()).key, null)

    const savedOwn = await opened.save({
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: savedKeyless.revision,
      config: defaultOwnWebSearchConfig('tavily'),
      key: 'tavily-key',
      persistence: 'memory',
    })
    assert.equal(savedOwn.config.kind, 'tavily')
    assert.equal(savedOwn.activeMode, 'own')
    assert.equal(savedOwn.hasKey, true)
    assert.equal((await opened.resolve()).key, 'tavily-key')

    const savedNoAuth = await opened.save({
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: savedOwn.revision,
      config: { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_KEY', auth: 'none' },
      clearKey: true,
      persistence: 'memory',
    })
    assert.equal(savedNoAuth.config.kind, 'custom-http')
    assert.equal(savedNoAuth.hasKey, false)
    assert.equal(savedNoAuth.activeMode, 'own')
    assert.deepEqual(await opened.resolve(), {
      config: { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_KEY', auth: 'none' },
      key: null,
    })
  } finally {
    await opened.close()
  }
})
