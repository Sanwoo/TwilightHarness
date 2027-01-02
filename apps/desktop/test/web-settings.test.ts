import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { defaultOwnWebSearchConfig, defaultWebSearchConfig, type WebSearchConfig } from '@workspace/shared/capabilities'
import type { TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { requiresWebSettingsConfirmation, webSettingsConfirmation } from '../src/kernel/policy/index.ts'
import { normalizeWebSearchConfig, openWebSettings } from '../src/capabilities/web/web-settings.ts'
import { saveWebSettingsGuarded } from '../src/app/privileged-actions/capabilities.ts'

const scope = { scopeId: 'scope', generation: 'generation' }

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
  assert.match(budgetPrompt.detail, /将应用新的搜索限额。/)
  assert.doesNotMatch(budgetPrompt.detail, /完整新配置：/)
  const endpoint = { ...previous, baseURL: 'https://other.invalid/v1' }
  const endpointPrompt = webSettingsConfirmation(previous, endpoint, 'clear-on-binding-change', true)
  assert.equal(endpointPrompt.title, '修改网页搜索服务端点')
  assert.match(endpointPrompt.detail, /Base URL：https:\/\/api\.anthropic\.com\/v1 → https:\/\/other\.invalid\/v1/)
  assert.match(endpointPrompt.detail, /凭据：已保存 Key 将清除，需重新填写/)
  assert.match(endpointPrompt.detail, /后续搜索查询会发送到新端点。/)
  assert.doesNotMatch(endpointPrompt.detail, /最大输出 Token：/)
  const keylessPrompt = webSettingsConfirmation(previous, defaultWebSearchConfig(), 'clear-on-binding-change', true)
  assert.equal(keylessPrompt.title, '修改网页搜索服务')
  assert.match(keylessPrompt.detail, /搜索方式：自备搜索 · Anthropic Messages → 免费搜索/)
  assert.match(keylessPrompt.detail, /凭据：目标无需 Key，将清除旧 Key/)
  assert.match(keylessPrompt.detail, /搜索请求将发送到新服务。/)
  assert.doesNotMatch(keylessPrompt.detail, /需重新填写/)
  const custom = { kind: 'custom-http' as const, baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_KEY', auth: 'bearer' as const }
  const authPrompt = webSettingsConfirmation(custom, { ...custom, auth: 'none' }, 'clear-on-binding-change', true)
  assert.equal(authPrompt.title, '修改网页搜索服务端点')
  assert.match(authPrompt.detail, /认证方式：bearer → none/)
  assert.match(authPrompt.detail, /凭据：目标无需 Key，将清除旧 Key/)
  assert.match(authPrompt.detail, /后续搜索查询会发送到新端点。/)
  assert.doesNotMatch(authPrompt.detail, /需重新填写/)
  const noKeyPrompt = webSettingsConfirmation(defaultWebSearchConfig(), defaultOwnWebSearchConfig('exa'), 'clear-on-binding-change', false)
  assert.match(noKeyPrompt.detail, /凭据：无已保存 Key，保存后需填写/)
  assert.doesNotMatch(noKeyPrompt.detail, /清除旧 Key/)
  const noAuthToKeyPrompt = webSettingsConfirmation(custom, defaultOwnWebSearchConfig('exa'), 'clear-on-binding-change', false)
  assert.match(noAuthToKeyPrompt.detail, /凭据：无已保存 Key，保存后需填写/)
  const noKeyEitherPrompt = webSettingsConfirmation(defaultWebSearchConfig(), { ...custom, auth: 'none' }, 'clear-on-binding-change', false)
  assert.match(noKeyEitherPrompt.detail, /凭据：无已保存 Key，目标无需 Key/)
  const firstKeyPrompt = webSettingsConfirmation(previous, previous, 'replace', false)
  assert.equal(firstKeyPrompt.title, '设置网页搜索 API Key')
  assert.equal(firstKeyPrompt.message, '设置网页搜索 API Key？')
  assert.match(firstKeyPrompt.detail, /设置新的 Key/)
  const replacementPrompt = webSettingsConfirmation(previous, previous, 'replace', true)
  assert.equal(replacementPrompt.title, '替换网页搜索 API Key')
  assert.match(replacementPrompt.detail, /凭据：替换为新 Key/)
  assert.match(replacementPrompt.detail, /将使用新 Key 调用搜索。/)
  assert.doesNotMatch(replacementPrompt.detail, /Base URL：/)
})

test('web search keys persist as plaintext JSON, survive reopen, retain on blank update, clear on action and binding changes', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-web-settings-plaintext-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  const path = join(directory, 'web-search.json')
  const opened = await openWebSettings(directory, () => {})
  try {
    const initial = opened.view()
    assert.equal(initial.config.kind, 'keyless')
    assert.equal(initial.hasKey, false)
    assert.equal('persistence' in initial, false)
    assert.equal('protectedStorage' in initial, false)
    await assert.rejects(opened.save({ ...scope, expectedRevision: 0, config: defaultWebSearchConfig(), key: 'unused-key' }), /免费搜索不需要 API Key/)

    const ownConfig: WebSearchConfig = {
      kind: 'anthropic-messages',
      baseURL: 'https://search.invalid/v1',
      credentialRef: 'SEARCH_KEY',
      model: 'search-model',
      maxTokens: 4096,
      maxUses: 5,
    }
    const saved = await opened.save({ ...scope, expectedRevision: 0, config: ownConfig, key: 'anthropic-search-key' })
    assert.equal(saved.hasKey, true)
    assert.equal(saved.activeMode, 'own')
    assert.deepEqual(await opened.resolve(), { config: ownConfig, key: 'anthropic-search-key' })
    const raw = JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null; config: Record<string, unknown>; encrypted?: unknown } } }
    assert.equal(raw.snapshot.state.key, 'anthropic-search-key')
    assert.equal('encrypted' in raw.snapshot.state, false)
    assert.equal(JSON.stringify(raw).includes('anthropic-search-key'), true)
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)

    const retained = await opened.save({ ...scope, expectedRevision: saved.revision, config: { ...ownConfig, maxTokens: 2048 } })
    assert.equal(retained.hasKey, true)
    assert.equal((await opened.resolve()).key, 'anthropic-search-key')

    const replaced = await opened.save({ ...scope, expectedRevision: retained.revision, config: { ...ownConfig, maxTokens: 2048 }, key: 'replacement-key' })
    assert.equal(replaced.hasKey, true)
    assert.equal((await opened.resolve()).key, 'replacement-key')
    assert.equal((JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null } } }).snapshot.state.key, 'replacement-key')

    const endpointCleared = await opened.save({ ...scope, expectedRevision: replaced.revision, config: { ...ownConfig, maxTokens: 2048, baseURL: 'https://other.invalid/v1' } })
    assert.equal(endpointCleared.hasKey, false)
    assert.equal((JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null } } }).snapshot.state.key, null)
    await assert.rejects(opened.resolve(), /未配置可用搜索凭据/)

    const rekeyed = await opened.save({ ...scope, expectedRevision: endpointCleared.revision, config: { ...ownConfig, maxTokens: 2048, baseURL: 'https://other.invalid/v1' }, key: 'other-key' })
    assert.equal(rekeyed.hasKey, true)
    assert.equal((await opened.resolve()).key, 'other-key')
    await assert.rejects(opened.save({ ...scope, expectedRevision: rekeyed.revision, config: rekeyed.config, key: 'simultaneous-key', clearKey: true }), /不能同时保存和撤销凭据/)
    assert.equal(opened.view().revision, rekeyed.revision)
    const cleared = await opened.save({ ...scope, expectedRevision: rekeyed.revision, config: rekeyed.config, clearKey: true })
    assert.equal(cleared.hasKey, false)
    assert.equal((JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null } } }).snapshot.state.key, null)
    await assert.rejects(opened.resolve(), /未配置可用搜索凭据/)

    const providerConfigs: WebSearchConfig[] = [
      defaultOwnWebSearchConfig('exa'),
      defaultOwnWebSearchConfig('openai-responses'),
      defaultOwnWebSearchConfig('custom-http'),
      { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_API_KEY', auth: 'x-api-key' },
    ]
    for (const config of providerConfigs) {
      const key = `${config.kind}-plaintext-key`
      const current = opened.view()
      const next = await opened.save({ ...scope, expectedRevision: current.revision, config, key })
      assert.equal(next.hasKey, true)
      assert.deepEqual(await opened.resolve(), { config, key })
    }

    const current = opened.view()
    const noAuthConfig: WebSearchConfig = { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_KEY', auth: 'none' }
    const noAuth = await opened.save({
      ...scope,
      expectedRevision: current.revision,
      config: noAuthConfig,
    })
    assert.equal(noAuth.hasKey, false)
    assert.equal((await opened.resolve()).key, null)
    await assert.rejects(opened.save({ ...scope, expectedRevision: noAuth.revision, config: noAuthConfig, key: 'unused-key' }), /无认证的自定义搜索服务不需要 API Key/)
  } finally {
    await opened.close()
  }

  const reopened = await openWebSettings(directory, () => {})
  try {
    assert.equal(reopened.view().config.kind, 'custom-http')
    assert.equal(reopened.view().hasKey, false)
    const saved = await reopened.save({ ...scope, expectedRevision: reopened.view().revision, config: defaultOwnWebSearchConfig('tavily'), key: 'tavily-key' })
    assert.equal(saved.hasKey, true)
    assert.equal((await reopened.resolve()).key, 'tavily-key')
  } finally {
    await reopened.close()
  }
  const persisted = JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null; config: { kind: string } } } }
  assert.equal(persisted.snapshot.state.config.kind, 'tavily')
  assert.equal(persisted.snapshot.state.key, 'tavily-key')
})

test('web settings migrate legacy Messages config and discard old encrypted credentials without crypto', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-web-settings-legacy-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  const path = join(directory, 'web-search.json')
  const legacyConfig = {
    baseURL: 'https://legacy.invalid/v1',
    credentialRef: 'LEGACY_KEY',
    model: 'legacy-model',
    maxTokens: 4096,
    maxUses: 5,
  }
  const legacyState = { revision: 3, config: legacyConfig, encrypted: Buffer.from('legacy-key').toString('base64') }
  await writeFile(path, JSON.stringify({ snapshot: { state: legacyState, version: 1 } }))
  const opened = await openWebSettings(directory, () => {})
  try {
    const migrated = opened.view()
    assert.equal(migrated.revision, 4)
    assert.equal(migrated.config.kind, 'anthropic-messages')
    if (migrated.config.kind !== 'anthropic-messages') throw new Error('expected anthropic provider')
    assert.equal(migrated.config.baseURL, legacyConfig.baseURL)
    assert.equal(migrated.activeMode, 'keyless')
    assert.equal(migrated.hasKey, false)
    assert.match(migrated.reason ?? '', /未配置可用搜索凭据/)
    await assert.rejects(opened.resolve(), /未配置可用搜索凭据/)
    const migratedRaw = JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null; encrypted?: unknown; config: { kind?: string } } } }
    assert.equal(migratedRaw.snapshot.state.config.kind, 'anthropic-messages')
    assert.equal(migratedRaw.snapshot.state.key, null)
    assert.equal('encrypted' in migratedRaw.snapshot.state, false)

    const savedLegacy = await opened.save({ ...scope, expectedRevision: migrated.revision, config: migrated.config, key: 'legacy-plaintext-key' })
    assert.equal(savedLegacy.config.kind, 'anthropic-messages')
    if (savedLegacy.config.kind !== 'anthropic-messages') throw new Error('expected anthropic provider')
    assert.equal(savedLegacy.config.baseURL, legacyConfig.baseURL)
    assert.equal(savedLegacy.activeMode, 'own')
    assert.equal(savedLegacy.hasKey, true)
    assert.equal((await opened.resolve()).key, 'legacy-plaintext-key')

    const savedKeyless = await opened.save({ ...scope, expectedRevision: savedLegacy.revision, config: defaultWebSearchConfig(), clearKey: true })
    assert.equal(savedKeyless.config.kind, 'keyless')
    assert.equal(savedKeyless.activeMode, 'keyless')
    assert.equal(savedKeyless.hasKey, false)
    assert.equal((await opened.resolve()).key, null)

    const savedOwn = await opened.save({ ...scope, expectedRevision: savedKeyless.revision, config: defaultOwnWebSearchConfig('tavily'), key: 'tavily-key' })
    assert.equal(savedOwn.config.kind, 'tavily')
    assert.equal(savedOwn.activeMode, 'own')
    assert.equal(savedOwn.hasKey, true)
    assert.equal((await opened.resolve()).key, 'tavily-key')

    const savedNoAuth = await opened.save({
      ...scope,
      expectedRevision: savedOwn.revision,
      config: { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_KEY', auth: 'none' },
      clearKey: true,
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

test('web settings normalize non-legacy encrypted state to key null and clean it on first write', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-web-settings-encrypted-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  const path = join(directory, 'web-search.json')
  await writeFile(
    path,
    JSON.stringify({
      snapshot: {
        state: { revision: 2, config: { kind: 'exa', credentialRef: 'EXA_API_KEY' }, encrypted: 'legacy-os-encrypted-key' },
        version: 1,
      },
    }),
  )
  const opened = await openWebSettings(directory, () => {})
  try {
    const view = opened.view()
    assert.equal(view.revision, 2)
    assert.equal(view.config.kind, 'exa')
    assert.equal(view.hasKey, false)
    assert.equal(view.activeMode, 'keyless')
    assert.match(view.reason ?? '', /未配置可用搜索凭据/)
    const saved = await opened.save({ ...scope, expectedRevision: 2, config: { kind: 'exa', credentialRef: 'EXA_API_KEY' } })
    assert.equal(saved.revision, 3)
    assert.equal(saved.hasKey, false)
    const raw = JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null; encrypted?: unknown } } }
    assert.equal(raw.snapshot.state.key, null)
    assert.equal('encrypted' in raw.snapshot.state, false)
  } finally {
    await opened.close()
  }
})

test('web settings ignore and clear residual keys for no-auth custom HTTP', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-web-settings-noauth-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  const path = join(directory, 'web-search.json')
  const noAuthConfig: WebSearchConfig = { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_KEY', auth: 'none' }
  await writeFile(path, JSON.stringify({ snapshot: { state: { revision: 1, config: noAuthConfig, key: 'leftover-key' }, version: 1 } }))
  const opened = await openWebSettings(directory, () => {})
  try {
    const view = opened.view()
    assert.equal(view.hasKey, false)
    assert.equal(view.activeMode, 'own')
    assert.equal(view.reason, null)
    assert.deepEqual(await opened.resolve(), { config: noAuthConfig, key: null })
    const saved = await opened.save({ ...scope, expectedRevision: 1, config: noAuthConfig })
    assert.equal(saved.hasKey, false)
    const raw = JSON.parse(await readFile(path, 'utf8')) as { snapshot: { state: { key: string | null } } }
    assert.equal(raw.snapshot.state.key, null)
  } finally {
    await opened.close()
  }
})

test('guarded web settings reject keyless, no-auth and conflicting key actions before confirmation', async (): Promise<void> => {
  const currentConfig = defaultOwnWebSearchConfig('exa')
  let saves = 0
  const requests: TrustedConfirmationRequest[] = []
  const resources = {
    scope,
    assertScope: (): void => {},
    webSettings: {
      view: () => ({ revision: 1, config: currentConfig, hasKey: false, ready: true, activeMode: 'keyless' as const, reason: null }),
      save: async () => {
        saves++
        return { revision: 2, config: currentConfig, hasKey: false, ready: true, activeMode: 'keyless' as const, reason: null }
      },
    },
  }
  const controller = { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources) } as never
  const trusted = {
    confirm: async (request: TrustedConfirmationRequest): Promise<boolean> => {
      requests.push(request)
      return true
    },
  }
  const noAuthConfig: WebSearchConfig = { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_KEY', auth: 'none' }
  await assert.rejects(saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: 1, config: defaultWebSearchConfig(), key: 'unused-key' }), /免费搜索不需要 API Key/)
  await assert.rejects(saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: 1, config: noAuthConfig, key: 'unused-key' }), /无认证的自定义搜索服务不需要 API Key/)
  await assert.rejects(saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: 1, config: currentConfig, key: 'unused-key', clearKey: true }), /不能同时保存和撤销凭据/)
  assert.equal(requests.length, 0)
  assert.equal(saves, 0)
})

test('guarded web settings confirmations describe saved-key removal, missing-key setup and keyless targets consistently with persisted state', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-web-settings-guard-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  const opened = await openWebSettings(directory, () => {})
  try {
    const requests: TrustedConfirmationRequest[] = []
    const resources = {
      scope,
      assertScope: (): void => {},
      webSettings: {
        view: () => opened.view(),
        save: (input: Parameters<typeof opened.save>[0]) => opened.save(input),
      },
    }
    const controller = { use: async <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => operation(resources) } as never
    const trusted = {
      confirm: async (request: TrustedConfirmationRequest): Promise<boolean> => {
        requests.push(request)
        return true
      },
    }
    const exa = defaultOwnWebSearchConfig('exa')
    const noAuthConfig: WebSearchConfig = { kind: 'custom-http', baseURL: 'https://custom.invalid/search', credentialRef: 'CUSTOM_SEARCH_KEY', auth: 'none' }

    const noKeyExa = await saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: 0, config: exa })
    assert.equal(noKeyExa.hasKey, false)
    assert.match(requests.at(-1)?.detail ?? '', /无已保存 Key，保存后需填写/)
    assert.doesNotMatch(requests.at(-1)?.detail ?? '', /清除旧 Key/)
    await assert.rejects(opened.resolve(), /未配置可用搜索凭据/)

    const keyedExa = await saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: noKeyExa.revision, config: exa, key: 'exa-key' })
    assert.equal(keyedExa.hasKey, true)
    assert.match(requests.at(-1)?.detail ?? '', /设置新的 Key/)
    assert.equal((await opened.resolve()).key, 'exa-key')

    const noAuth = await saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: keyedExa.revision, config: noAuthConfig })
    assert.equal(noAuth.hasKey, false)
    assert.match(requests.at(-1)?.detail ?? '', /目标无需 Key，将清除旧 Key/)
    assert.doesNotMatch(requests.at(-1)?.detail ?? '', /重新填写/)
    assert.deepEqual(await opened.resolve(), { config: noAuthConfig, key: null })

    const fromNoAuth = await saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: noAuth.revision, config: exa })
    assert.equal(fromNoAuth.hasKey, false)
    assert.match(requests.at(-1)?.detail ?? '', /无已保存 Key，保存后需填写/)

    const keyedAgain = await saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: fromNoAuth.revision, config: exa, key: 'exa-key-2' })
    assert.equal(keyedAgain.hasKey, true)
    const keyless = await saveWebSettingsGuarded(controller, trusted, { ...scope, expectedRevision: keyedAgain.revision, config: defaultWebSearchConfig() })
    assert.equal(keyless.hasKey, false)
    assert.match(requests.at(-1)?.detail ?? '', /目标无需 Key，将清除旧 Key/)
    assert.doesNotMatch(requests.at(-1)?.detail ?? '', /重新填写/)
    assert.deepEqual(await opened.resolve(), { config: defaultWebSearchConfig(), key: null })
  } finally {
    await opened.close()
  }
})

test('web settings freeze callback stays wired to the durable store', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-web-settings-freeze-'))
  context.after(async (): Promise<void> => {
    await rm(directory, { recursive: true, force: true })
  })
  let freezes = 0
  const opened = await openWebSettings(directory, () => {
    freezes++
  })
  try {
    await writeFile(join(directory, 'web-search.json'), JSON.stringify({ snapshot: { state: { revision: 0, config: defaultWebSearchConfig(), key: 'external-change' }, version: 1 } }))
    await assert.rejects(opened.save({ ...scope, expectedRevision: 0, config: defaultWebSearchConfig() }), /本机存储内容已变化/)
    assert.equal(freezes, 1)
    await opened.recover()
    await opened.close()
  } finally {
    await opened.close().catch((): void => {})
  }
})
