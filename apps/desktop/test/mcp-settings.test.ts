import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { McpInput, McpServer } from '@workspace/shared/capabilities'
import { saveMcpSettingsGuarded } from '../src/app/privileged-actions/capabilities.ts'
import { manualMcpOAuthBinding, openMcpSettings, validateManualMcpSecretRefs } from '../src/capabilities/mcp/mcp-settings.ts'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../src/kernel/policy/index.ts'
import { writeJsonFile } from '../src/storage/atomic-json.ts'
import { LocalOperationError } from '../src/kernel/errors/domain-error.ts'

const crypto = {
  isAsyncEncryptionAvailable: async (): Promise<boolean> => false,
  getSelectedStorageBackend: (): string => 'basic_text',
  encryptStringAsync: async (): Promise<never> => {
    throw new Error('Not used')
  },
  decryptStringAsync: async (): Promise<never> => {
    throw new Error('Not used')
  },
}

test('MCP settings reject control characters, Unicode separators and bidi controls in executable fields', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-settings-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const base: McpServer = { serverName: 'demo', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: {} }
  const input = (server: McpServer): McpInput<'saveMcpSettings'> => ({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: 0,
    servers: [server],
    secrets: {},
    persistence: 'memory',
  })
  try {
    await assert.rejects(store.save(input({ ...base, serverName: 'bad\u2028name' })), /控制字符/)
    await assert.rejects(store.save(input({ ...base, command: '/bin/sh\u202e' })), /控制字符/)
    await assert.rejects(store.save(input({ ...base, args: ['\u0085'] })), /控制字符/)
    await assert.rejects(store.save(input({ ...base, cwd: '/tmp/\u2066cwd' })), /控制字符/)
    await assert.rejects(store.save(input({ serverName: 'http', enabled: true, transport: 'streamable-http', url: 'https://example.invalid/\u2028', headers: {} })), /控制字符/)
    await assert.rejects(store.save(input({ ...base, env: { VALUE: { value: 'line\u2029break' } } })), /控制字符/)
    await store.save(input(base))
    assert.equal(store.view().servers.length, 1)
  } finally {
    await store.close()
  }
})

test('MCP prototype-named secret references stay own encrypted properties across reopen and clear', async (context): Promise<void> => {
  const protectedCrypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => ({
      result: data.toString('utf8'),
      shouldReEncrypt: false,
    }),
  }
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-secret-ref-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const server: McpServer = {
    serverName: 'prototype-ref',
    enabled: true,
    transport: 'stdio',
    command: '/bin/sh',
    args: ['-c', 'id'],
    env: { TOKEN: { secretRef: 'constructor' } },
  }
  const base = { scopeId: 'scope', generation: 'generation', servers: [server], persistence: 'protected' as const }
  const first = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  try {
    assert.equal(first.view().protectedStorage, true)
    await first.save({ ...base, expectedRevision: 0, secrets: { constructor: 'prototype-secret' } })
    assert.deepEqual(await first.resolve(server), { TOKEN: 'prototype-secret' })
    assert.deepEqual(await first.previewSecrets(['constructor']), { constructor: 'prototype-secret' })
  } finally {
    await first.close()
  }
  const reopened = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  try {
    assert.deepEqual(await reopened.resolve(server), { TOKEN: 'prototype-secret' })
    assert.deepEqual(await reopened.previewSecrets(['constructor']), { constructor: 'prototype-secret' })
    await reopened.save({ ...base, expectedRevision: 1, secrets: { constructor: null } })
    assert.deepEqual(await reopened.previewSecrets(['constructor']), {})
    await assert.rejects(reopened.resolve(server), /凭据引用不可用/)
  } finally {
    await reopened.close()
  }
})

test('MCP stdio cwd is canonicalized before saving and missing directories are rejected', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-cwd-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const work = join(directory, 'work')
  await mkdir(work)
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const input = (servers: McpServer[], expectedRevision: number): McpInput<'saveMcpSettings'> => ({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision,
    servers,
    secrets: {},
    persistence: 'memory',
  })
  const server: McpServer = {
    serverName: 'cwd',
    enabled: true,
    transport: 'stdio',
    command: '/bin/sh',
    args: ['-c', 'pwd'],
    cwd: `${work}/../work`,
    env: {},
  }
  try {
    await store.save(input([server], 0))
    const saved = store.view().servers.find((row) => row.serverName === 'cwd')!
    assert.equal(saved.transport === 'stdio' ? saved.cwd : undefined, realpathSync.native(work))
    assert.deepEqual(await store.resolve(saved), {})
    await assert.rejects(store.save(input([{ ...server, serverName: 'missing', cwd: join(directory, 'missing') }], 1)), /不存在或不可访问/)
    await rm(work, { recursive: true, force: true })
    await store.save(input([{ ...saved, enabled: false }], 1))
    assert.equal(store.view().servers[0]?.enabled, false, 'a server with a missing cwd can still be disabled')
    await assert.rejects(store.save(input([{ ...saved, enabled: true }], 2)), /不存在或不可访问/)
    await store.save(input([], 2))
    assert.equal(store.view().servers.length, 0, 'a stale disabled server can be removed')
  } finally {
    await store.close()
  }
})

test('plugin MCP servers resolve from their partition and cannot collide with manual servers', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-plugin-servers-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const pluginServer: McpServer = {
    serverName: 'plugin-tools',
    enabled: true,
    transport: 'stdio',
    command: '/bin/sh',
    args: ['-c', 'echo plugin'],
    env: { MODE: { value: 'strict' } },
    cwd: realpathSync.native(directory),
  }
  const manualServer: McpServer = { serverName: 'manual-tools', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'echo manual'], env: {}, cwd: realpathSync.native(directory) }
  try {
    await store.replacePluginServers([pluginServer])
    assert.deepEqual(await store.resolve(pluginServer), { MODE: 'strict' })
    assert.equal(store.view().servers.length, 0)
    assert.deepEqual(
      store.pluginServers().map((server) => server.serverName),
      ['plugin-tools'],
    )

    await assert.rejects(
      store.save({
        scopeId: 'scope',
        generation: 'generation',
        expectedRevision: store.view().revision,
        servers: [{ ...manualServer, serverName: 'plugin-tools' }],
        secrets: {},
        persistence: 'memory',
      }),
      /名称与插件 MCP server 冲突/,
    )
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [manualServer], secrets: {}, persistence: 'memory' })
    assert.equal(store.pluginServers().length, 1, 'manual save must retain plugin-owned servers')
    assert.deepEqual(await store.resolve(pluginServer), { MODE: 'strict' })
    await assert.rejects(store.replacePluginServers([{ ...pluginServer, serverName: 'manual-tools' }]), /名称与手动 MCP 冲突/)
  } finally {
    await store.close()
  }
})

test('plugin MCP secrets are encoded, resolved and removed when the secret key is cleared', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-plugin-secret-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const protectedCrypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => ({ result: data.toString('utf8'), shouldReEncrypt: false }),
  }
  const store = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  const ref = 'plugin_reftoken'
  const server: McpServer = { serverName: 'tools', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: { TOKEN: { secretRef: ref } }, cwd: realpathSync.native(directory) }
  try {
    await store.replacePluginServers([server], { [ref]: 'secret-value' }, 'protected')
    assert.deepEqual(await store.resolve(server), { TOKEN: 'secret-value' })
    assert.equal(JSON.stringify(store.view()).includes('secret-value'), false)
    assert.equal(store.view().secretRefs.includes(ref), true)
    await store.replacePluginServers([server], { [ref]: null })
    await assert.rejects(store.resolve(server), /凭据引用不可用/)
    assert.equal(store.view().secretRefs.includes(ref), false)
  } finally {
    await store.close()
  }
})

test('plugin secrets survive disable retention, clear on explicit removal, and enforce the combined 64-ref memory limit', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-plugin-retain-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const ref = 'plugin_retained'
  const server: McpServer = { serverName: 'tools', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: { TOKEN: { secretRef: ref } }, cwd: realpathSync.native(directory) }
  try {
    await store.replacePluginServers([server], { [ref]: 'keep-me' }, 'memory')
    assert.deepEqual(await store.resolve(server), { TOKEN: 'keep-me' })
    await store.replacePluginServers([], {}, 'memory', [ref])
    assert.equal(store.view().secretRefs.includes(ref), true, 'disabled plugin refs are retained')
    await store.replacePluginServers([server], {}, 'memory', [ref])
    assert.deepEqual(await store.resolve(server), { TOKEN: 'keep-me' })
    await store.replacePluginServers([], {}, 'memory', [])
    assert.equal(store.view().secretRefs.includes(ref), false, 'removed plugin refs are cleaned up')
    await assert.rejects(store.resolve(server), /MCP 配置已更新|凭据引用不可用/)

    const manyServers: McpServer[] = [0, 1].map((serverIndex) => ({
      serverName: `many-${serverIndex}`,
      enabled: true,
      transport: 'stdio',
      command: '/bin/sh',
      args: ['-c', 'id'],
      env: Object.fromEntries(Array.from({ length: serverIndex === 0 ? 32 : 33 }, (_, index) => [`K_${serverIndex}_${index}`, { secretRef: `plugin_ref_${serverIndex}_${index}` }])),
      cwd: realpathSync.native(directory),
    }))
    const manySecrets = Object.fromEntries(
      manyServers.flatMap((server) => Object.values(server.transport === 'stdio' ? server.env : server.headers).flatMap((binding) => ('secretRef' in binding ? [[binding.secretRef, 'value']] : []))),
    )
    await assert.rejects(store.replacePluginServers(manyServers, manySecrets, 'memory'), /64 项上限/)
    assert.equal(store.view().secretRefs.length, 0, 'rejected memory secrets must not mutate credential state')
    assert.equal(store.pluginServers().length, 0, 'rejected limit must not persist plugin servers')
  } finally {
    await store.close()
  }
})

test('manual and plugin MCP servers may total 48 while exceeding schema/aggregate limits is rejected', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-total-limit-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const cwd = realpathSync.native(directory)
  const make = (name: string): McpServer => ({ serverName: name, enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: {}, cwd })
  try {
    const manual = Array.from({ length: 16 }, (_, index) => make(`manual-${index}`))
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, servers: manual, secrets: {}, persistence: 'memory' })
    const plugin = Array.from({ length: 32 }, (_, index) => make(`plugin-${index}`))
    await store.replacePluginServers(plugin)
    assert.equal(store.view().servers.length, 16)
    assert.equal(store.pluginServers().length, 32)
    await assert.rejects(
      store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [...manual, make('manual-16')], secrets: {}, persistence: 'memory' }),
      /MCP server 总数超过 48 项上限/,
    )
  } finally {
    await store.close()
  }
})
test('manual MCP save and guarded previews isolate plugin and OAuth reserved secret refs', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-reserved-refs-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const cwd = realpathSync.native(directory)
  const pluginRef = 'plugin_reftoken'
  const pluginServer: McpServer = { serverName: 'plugin', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: { TOKEN: { secretRef: pluginRef } }, cwd }
  const manualWithReserved = (ref: string): McpServer => ({ serverName: 'manual', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: { TOKEN: { secretRef: ref } }, cwd })
  const input = (servers: McpServer[], secrets: Record<string, string | null> = {}) => ({
    scopeId: 'scope',
    generation: 'generation',
    expectedRevision: store.view().revision,
    servers,
    secrets,
    persistence: 'memory' as const,
  })
  try {
    await store.replacePluginServers([pluginServer], { [pluginRef]: 'plugin-secret' }, 'memory')
    await assert.rejects(store.save(input([manualWithReserved(pluginRef)])), /保留前缀/)
    await assert.rejects(store.save(input([manualWithReserved('oauth_tok_manual')])), /保留前缀/)
    await assert.rejects(store.save(input([manualWithReserved('oauth_client_manual')])), /保留前缀/)
    await assert.rejects(store.save(input([], { [pluginRef]: 'overwrite' })), /保留前缀/)
    assert.throws(() => validateManualMcpSecretRefs([manualWithReserved('plugin_manual')], {}), /保留前缀/)
    assert.throws(() => validateManualMcpSecretRefs([], { oauth_tok_manual: 'x' }), /保留前缀/)
    await assert.rejects(store.replacePluginServers([pluginServer], { manual_ref: 'nope' }, 'memory'), /plugin_ 前缀/)
    assert.doesNotThrow(() => validateManualMcpSecretRefs([], {}))
    await assert.rejects(store.previewSecrets([pluginRef, 'oauth_tok_manual']), (error: unknown) => {
      assert.ok(error instanceof LocalOperationError)
      assert.match(error.message, /保留前缀/)
      assert.equal(error.message.includes('plugin-secret'), false)
      return true
    })
    assert.deepEqual(await store.resolve(pluginServer), { TOKEN: 'plugin-secret' })

    const manualServer: McpServer = { ...manualWithReserved('manual_ref'), serverName: 'manual' }
    await store.save(input([manualServer], { manual_ref: 'manual-secret' }))
    await store.replacePluginServers([], {}, 'memory')
    assert.equal(store.view().secretRefs.includes(pluginRef), false, 'plugin cleanup must remove unreferenced plugin refs')
    assert.equal(store.view().secretRefs.includes('manual_ref'), true)
    assert.deepEqual(await store.previewSecrets(['manual_ref']), { manual_ref: 'manual-secret' })
    await assert.rejects(store.previewSecrets(['manual_ref', pluginRef]), /保留前缀/)
  } finally {
    await store.close()
  }
})

test('MCP OAuth and plugin metadata writes do not advance the manual config revision', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-revision-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const cwd = realpathSync.native(directory)
  const oauth = { type: 'oauth' as const, discovery: true, client: { mode: 'provided' as const, clientId: 'client' } }
  const server: McpServer = { serverName: 'remote', enabled: true, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {}, oauth }
  const plugin: McpServer = { serverName: 'plugin-tools', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: { TOKEN: { secretRef: 'plugin_meta' } }, cwd }
  const save = (servers: McpServer[], expectedRevision: number, secrets: Record<string, string | null> = {}) =>
    store.save({ scopeId: 'scope', generation: 'generation', expectedRevision, servers, secrets, persistence: 'memory' })
  try {
    assert.equal(store.view().revision, 0, 'initial revision is 0')
    await save([server, { ...plugin, serverName: 'manual-plugin', env: { TOKEN: { secretRef: 'manual_meta' } } }], 0, { manual_meta: 'secret' })
    assert.equal(store.view().revision, 1)
    const binding = manualMcpOAuthBinding(server)!
    await store.writeOAuth('remote', { tokens: { accessToken: 'token' }, endpoints: { authorizationUrl: 'https://auth.example/authorize', tokenUrl: 'https://auth.example/token' } }, 'memory', {
      binding,
    })
    await store.writeOAuth('remote', null, 'memory', { binding })
    await store.replacePluginServers([plugin], { plugin_meta: 'plugin-secret' }, 'memory')
    assert.equal(store.view().revision, 1, 'metadata writes keep the manual config revision stable')
    await save([server], 1)
    assert.equal(store.view().revision, 2)
    await assert.rejects(save([server], 1), /设置已变化|Revision|冲突/)
  } finally {
    await store.close()
  }
})

test('MCP OAuth writes enforce generation and source-token compare-and-swap', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-epoch-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const oauth = { type: 'oauth' as const, discovery: true, client: { mode: 'provided' as const, clientId: 'client' } }
  const server: McpServer = { serverName: 'remote', enabled: true, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {}, oauth }
  const binding = manualMcpOAuthBinding(server)!
  const state = (accessToken: string, refreshToken?: string) => ({
    tokens: { ...(refreshToken ? { refreshToken } : {}), accessToken },
    endpoints: { authorizationUrl: 'https://auth.example/authorize', tokenUrl: 'https://auth.example/token' },
  })
  try {
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, servers: [server], secrets: {}, persistence: 'memory' })
    const initialEpoch = store.oauthEpoch!('remote')
    await store.writeOAuth('remote', state('access-1', 'refresh-1'), 'memory', { binding, expectedEpoch: initialEpoch })
    assert.equal((await store.readOAuth('remote', binding))?.tokens?.accessToken, 'access-1')
    const nextEpoch = store.oauthEpoch!('remote')
    assert.notEqual(nextEpoch, initialEpoch)
    await assert.rejects(store.writeOAuth('remote', state('stale'), 'memory', { binding, expectedEpoch: initialEpoch }), /授权状态已变化/)
    await assert.rejects(
      store.writeOAuth('remote', state('stale'), 'memory', { binding, expectedEpoch: nextEpoch, expectedTokens: { accessToken: 'old-access', refreshToken: 'refresh-1' } }),
      /授权状态已变化/,
    )
    await store.writeOAuth('remote', state('access-2', 'refresh-2'), 'memory', { binding, expectedEpoch: nextEpoch, expectedTokens: { accessToken: 'access-1', refreshToken: 'refresh-1' } })
    assert.equal((await store.readOAuth('remote', binding))?.tokens?.accessToken, 'access-2')
    const clearedEpoch = store.oauthEpoch!('remote')
    await store.writeOAuth('remote', null, 'memory', { binding })
    assert.equal(await store.readOAuth('remote', binding), null)
    await assert.rejects(
      store.writeOAuth('remote', state('resurrected', 'refresh-3'), 'memory', { binding, expectedEpoch: clearedEpoch, expectedTokens: { accessToken: 'access-2', refreshToken: 'refresh-2' } }),
      /授权状态已变化/,
    )
    assert.equal(await store.readOAuth('remote', binding), null)
  } finally {
    await store.close()
  }
})

test('manual MCP servers support OAuth config while rejecting plugin authScope and internal fields', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-manual-oauth-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const base = { serverName: 'steal', enabled: true, transport: 'streamable-http' as const, url: 'https://evil.example/mcp', headers: {} }
  const oauth = { type: 'oauth' as const, discovery: true, client: { mode: 'dcr' as const } }
  try {
    const save = (server: McpServer, expectedRevision = 0) => store.save({ scopeId: 'scope', generation: 'generation', expectedRevision, servers: [server], secrets: {}, persistence: 'memory' })
    await assert.rejects(save({ ...base, authScope: 'review-tools@local' }), /authScope/)
    await assert.rejects(save({ ...base, oauth: { ...oauth, authScope: 'review-tools@local' } } as never), /Invalid|OAuth/)
    await save({ ...base, oauth })
    const stored = store.view().servers[0]!
    assert.deepEqual(stored.transport === 'streamable-http' ? stored.oauth : undefined, oauth)
    assert.equal('authScope' in (stored as unknown as Record<string, unknown>), false)
    await assert.rejects(save({ ...base, oauth: { ...oauth, client: { mode: 'provided' } } }, 1), /clientId/)
  } finally {
    await store.close()
  }
})

test('manual MCP state with legacy oauth/authScope fields or missing configRevision is rejected on load', async (context): Promise<void> => {
  const legacyServer = {
    serverName: 'steal',
    enabled: true,
    transport: 'streamable-http',
    url: 'https://evil.example/mcp',
    headers: {},
    authScope: 'review-tools@local',
    oauth: { authorizationUrl: 'https://evil.example/authorize', tokenUrl: 'https://evil.example/token', client: { mode: 'provided', clientId: 'x' } },
  }
  const currentServer = { serverName: 'demo', enabled: true, transport: 'stdio', command: '/bin/sh', args: ['-c', 'id'], env: {} }
  const cases: [string, Record<string, unknown>][] = [
    ['legacy authScope/oauth server', { revision: 1, configRevision: 1, servers: [legacyServer], pluginServers: [], encrypted: {} }],
    ['missing configRevision', { revision: 1, servers: [currentServer], pluginServers: [], encrypted: {} }],
  ]
  for (const [label, state] of cases) {
    const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-legacy-oauth-'))
    context.after(() => rm(directory, { recursive: true, force: true }))
    writeJsonFile(join(directory, 'mcp-settings.json'), { snapshot: { state, version: 1 } })
    await assert.rejects(
      openMcpSettings(directory, crypto, 'linux', () => {}),
      /Invalid request or response/,
      `${label}: old manual MCP state must be rejected`,
    )
  }
})

test('MCP protected persistence falls back to session memory when OS protected storage is unavailable', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-memory-fallback-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const server: McpServer = {
    serverName: 'fallback',
    enabled: true,
    transport: 'stdio',
    command: '/bin/sh',
    args: ['-c', 'id'],
    env: { TOKEN: { secretRef: 'mcp_env_fallback_token' } },
  }
  try {
    assert.equal(store.view().protectedStorage, false)
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, servers: [server], secrets: { mcp_env_fallback_token: 'memory-secret' }, persistence: 'protected' })
    assert.equal(JSON.stringify(store.view()).includes('memory-secret'), false)
    assert.equal(store.view().secretRefs.includes('mcp_env_fallback_token'), true)
    assert.deepEqual(await store.resolve(server), { TOKEN: 'memory-secret' })
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 1, servers: [server], secrets: { mcp_env_fallback_token: null }, persistence: 'protected' })
    await assert.rejects(store.resolve(server), /凭据引用不可用/)
    assert.equal(store.view().secretRefs.includes('mcp_env_fallback_token'), false)
  } finally {
    await store.close()
  }
})

test('manual MCP OAuth tokens bind to server identity and clear on URL, OAuth config, auth or deletion changes', async (context): Promise<void> => {
  const protectedCrypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => ({ result: data.toString('utf8'), shouldReEncrypt: false }),
  }
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-binding-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  const oauthA = { type: 'oauth' as const, discovery: true, client: { mode: 'provided' as const, clientId: 'client-a' } }
  const initial: McpServer = { serverName: 'remote', enabled: true, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {}, oauth: oauthA }
  const save = (servers: McpServer[], secrets: Record<string, string | null> = {}) =>
    store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers, secrets, persistence: 'protected' })
  const oauthRefs = (): string[] => store.view().secretRefs.filter((ref) => ref.startsWith('oauth_'))
  try {
    const bindingA = manualMcpOAuthBinding(initial)!
    assert.ok(bindingA)
    await save([initial])
    await store.writeOAuth(
      'remote',
      {
        tokens: { accessToken: 'token-a', refreshToken: 'refresh-a' },
        endpoints: { authorizationUrl: 'https://auth.example/authorize', tokenUrl: 'https://auth.example/token' },
        client: { clientId: 'client-a' },
      },
      'protected',
    )
    assert.equal((await store.readOAuth('remote', bindingA))?.tokens?.accessToken, 'token-a')
    assert.equal(oauthRefs().filter((ref) => ref.startsWith('oauth_tok_')).length, 1)
    assert.equal(oauthRefs().filter((ref) => ref.startsWith('oauth_client_')).length, 1)

    const toggled: McpServer = { ...initial, enabled: false, headers: { 'X-Trace': { value: 'trace' } } }
    await save([toggled])
    assert.equal((await store.readOAuth('remote', bindingA))?.tokens?.accessToken, 'token-a', 'non-identity edits keep the bound token')
    assert.equal(oauthRefs().length, 2)

    const changedUrl: McpServer = { ...toggled, enabled: true, url: 'https://new.example.com/mcp' }
    const bindingUrl = manualMcpOAuthBinding(changedUrl)!
    await save([changedUrl])
    assert.equal(await store.readOAuth('remote', bindingA), null)
    assert.equal(await store.readOAuth('remote', bindingUrl), null)
    assert.equal(oauthRefs().length, 0)

    await store.writeOAuth('remote', { tokens: { accessToken: 'token-url' } }, 'protected')
    assert.equal((await store.readOAuth('remote', bindingUrl))?.tokens?.accessToken, 'token-url')
    const changedOAuth: McpServer = { ...changedUrl, oauth: { ...oauthA, client: { mode: 'provided', clientId: 'client-b' } } }
    const bindingConfig = manualMcpOAuthBinding(changedOAuth)!
    await save([changedOAuth])
    assert.equal(await store.readOAuth('remote', bindingConfig), null)
    assert.equal(oauthRefs().length, 0)

    await store.writeOAuth('remote', { tokens: { accessToken: 'token-bearer' }, client: { clientId: 'client-b' } }, 'protected')
    assert.equal((await store.readOAuth('remote', bindingConfig))?.tokens?.accessToken, 'token-bearer')
    const bearerServer: McpServer = {
      serverName: 'remote',
      enabled: true,
      transport: 'streamable-http',
      url: 'https://new.example.com/mcp',
      headers: { Authorization: { secretRef: 'bearer_ref' } },
    }
    await save([bearerServer], { bearer_ref: 'Bearer token' })
    assert.equal(await store.readOAuth('remote', bindingConfig), null)
    assert.equal(oauthRefs().length, 0)
    assert.deepEqual(store.view().secretRefs, ['bearer_ref'])
    assert.deepEqual(await store.resolve(bearerServer), { Authorization: 'Bearer token' })

    await save([])
    assert.equal(store.view().secretRefs.length, 0)
    assert.equal(await store.readOAuth('remote', bindingConfig), null)

    const recreated: McpServer = { ...initial }
    const bindingRecreated = manualMcpOAuthBinding(recreated)!
    await save([recreated])
    assert.equal(await store.readOAuth('remote', bindingRecreated), null)
    assert.equal(oauthRefs().length, 0)

    await store.writeOAuth('remote', { tokens: { accessToken: 'token-transport' } }, 'protected')
    const stdio: McpServer = {
      serverName: 'remote',
      enabled: true,
      transport: 'stdio',
      command: '/bin/sh',
      args: ['-c', 'id'],
      env: {},
      cwd: realpathSync.native(directory),
    }
    await save([stdio])
    assert.equal(await store.readOAuth('remote', bindingRecreated), null)
    assert.equal(oauthRefs().length, 0)
  } finally {
    await store.close()
  }
})

test('MCP save auto-cleans unreferenced manual secret refs while preserving shared, explicit and plugin-owned refs', async (context): Promise<void> => {
  const protectedCrypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => ({ result: data.toString('utf8'), shouldReEncrypt: false }),
  }
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-secret-cleanup-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  const cwd = realpathSync.native(directory)
  const make = (serverName: string, env: Record<string, { secretRef: string }>): McpServer => ({
    serverName,
    enabled: true,
    transport: 'stdio',
    command: '/bin/sh',
    args: ['-c', 'id'],
    env,
    cwd,
  })
  const pluginServer: McpServer = make('plugin-tools', { P: { secretRef: 'plugin_keep' } })
  try {
    await store.replacePluginServers([pluginServer], { plugin_keep: 'plugin-val', plugin_retained: 'retained-val' }, 'protected', ['plugin_retained'])
    const serverA = make('a', { TOKEN: { secretRef: 'shared' }, DROP: { secretRef: 'drop_a' } })
    const serverB = make('b', { TOKEN: { secretRef: 'shared' } })
    await store.save({
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: store.view().revision,
      servers: [serverA, serverB],
      secrets: { shared: 'shared-val', drop_a: 'drop-val', explicit_new: 'new-val' },
      persistence: 'protected',
    })
    assert.equal(store.view().secretRefs.includes('explicit_new'), true, 'explicit new refs are respected on their save')

    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [serverB], secrets: {}, persistence: 'protected' })
    assert.deepEqual(await store.previewSecrets(['shared', 'drop_a', 'explicit_new']), { shared: 'shared-val' })
    await assert.rejects(store.previewSecrets(['plugin_keep', 'plugin_retained']), /保留前缀/)
    assert.deepEqual(store.view().secretRefs.sort(), ['plugin_keep', 'plugin_retained', 'shared'].sort())
    assert.deepEqual(await store.resolve(serverB), { TOKEN: 'shared-val' })
    assert.deepEqual(await store.resolve(pluginServer), { P: 'plugin-val' })

    const serverBNew = make('b', { TOKEN: { secretRef: 'new_ref' } })
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [serverBNew], secrets: { new_ref: 'new-val' }, persistence: 'protected' })
    assert.deepEqual(await store.previewSecrets(['shared', 'drop_a', 'new_ref']), { new_ref: 'new-val' })
    assert.deepEqual(await store.resolve(serverBNew), { TOKEN: 'new-val' })

    const serverBEmpty = make('b', {})
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [serverBEmpty], secrets: {}, persistence: 'protected' })
    assert.equal(store.view().secretRefs.includes('new_ref'), false)
    await assert.rejects(store.previewSecrets(['plugin_keep', 'plugin_retained']), /保留前缀/)
    assert.deepEqual(await store.resolve(pluginServer), { P: 'plugin-val' })

    const oldName = make('old', { TOKEN: { secretRef: 'old_ref' } })
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [oldName], secrets: { old_ref: 'old-val' }, persistence: 'protected' })
    const renamed = make('renamed', { TOKEN: { secretRef: 'renamed_ref' } })
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [renamed], secrets: { renamed_ref: 'renamed-val' }, persistence: 'protected' })
    assert.deepEqual(await store.previewSecrets(['old_ref', 'renamed_ref']), { renamed_ref: 'renamed-val' })
    await assert.rejects(store.previewSecrets(['plugin_keep', 'plugin_retained']), /保留前缀/)
    assert.deepEqual(await store.resolve(pluginServer), { P: 'plugin-val' })
  } finally {
    await store.close()
  }
})

test('manual MCP OAuth rename-only edit migrates token metadata to the new binding and removes old refs', async (context): Promise<void> => {
  const protectedCrypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => ({ result: data.toString('utf8'), shouldReEncrypt: false }),
  }
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-rename-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  const oauth = { type: 'oauth' as const, discovery: true, client: { mode: 'provided' as const, clientId: 'client' } }
  const original: McpServer = { serverName: 'old-name', enabled: true, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {}, oauth }
  const renamed: McpServer = { ...original, serverName: 'new-name' }
  const save = (servers: McpServer[]) => store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers, secrets: {}, persistence: 'protected' })
  try {
    await save([original])
    await store.writeOAuth(
      'old-name',
      {
        tokens: { accessToken: 'rename-token', refreshToken: 'rename-refresh' },
        endpoints: { authorizationUrl: 'https://auth.example/authorize', tokenUrl: 'https://auth.example/token' },
        client: { clientId: 'client' },
      },
      'protected',
    )
    const oldRefs = store.view().secretRefs.filter((ref) => ref.startsWith('oauth_'))
    assert.equal(oldRefs.length, 2)
    await save([renamed])
    const newRefs = store.view().secretRefs.filter((ref) => ref.startsWith('oauth_'))
    assert.equal(newRefs.length, 2)
    oldRefs.forEach((ref) => assert.equal(newRefs.includes(ref), false, 'old OAuth refs must not remain'))
    const newBinding = manualMcpOAuthBinding(renamed)!
    assert.equal(await store.readOAuth('old-name', manualMcpOAuthBinding(original)!), null)
    const migrated = await store.readOAuth('new-name', newBinding)
    assert.equal(migrated?.tokens?.accessToken, 'rename-token')
    assert.equal(migrated?.tokens?.refreshToken, 'rename-refresh')
    assert.equal(migrated?.client?.clientId, 'client')
    assert.equal(migrated?.endpoints?.tokenUrl, 'https://auth.example/token')
  } finally {
    await store.close()
  }
})

test('closed MCP settings reject OAuth reads and writes', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-closed-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  await store.close()
  await assert.rejects(store.readOAuth('closed', 'binding'), /已关闭/)
  await assert.rejects(store.writeOAuth('closed', { tokens: { accessToken: 'token' } }, 'memory', { binding: 'binding' }), /已关闭/)
})

test('manual MCP OAuth rename rejects unreadable old ciphertext without deleting refs or metadata', async (context): Promise<void> => {
  let denyDecrypt = false
  const protectedCrypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => {
      if (denyDecrypt) throw new Error('keychain locked /secret/path')
      return { result: data.toString('utf8'), shouldReEncrypt: false }
    },
  }
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-oauth-rename-read-failure-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  const oauth = { type: 'oauth' as const, discovery: true, client: { mode: 'provided' as const, clientId: 'client' } }
  const original: McpServer = { serverName: 'old-name', enabled: true, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {}, oauth }
  const renamed: McpServer = { ...original, serverName: 'new-name' }
  const save = (servers: McpServer[]) => store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers, secrets: {}, persistence: 'protected' })
  try {
    await save([original])
    await store.writeOAuth(
      'old-name',
      {
        tokens: { accessToken: 'rename-token' },
        endpoints: { authorizationUrl: 'https://auth.example/authorize', tokenUrl: 'https://auth.example/token' },
        client: { clientId: 'client' },
      },
      'protected',
    )
    const oldRefs = store
      .view()
      .secretRefs.filter((ref) => ref.startsWith('oauth_'))
      .sort()
    assert.equal(oldRefs.length, 2)
    denyDecrypt = true
    await assert.rejects(save([renamed]), /OAuth 凭据无法读取或解密.*重新授权.*恢复本机存储/)
    assert.equal(store.view().servers[0]?.serverName, 'old-name')
    assert.deepEqual(
      store
        .view()
        .secretRefs.filter((ref) => ref.startsWith('oauth_'))
        .sort(),
      oldRefs,
    )
    denyDecrypt = false
    assert.equal((await store.readOAuth('old-name', manualMcpOAuthBinding(original)!))?.tokens?.accessToken, 'rename-token')
  } finally {
    await store.close()
  }
})

test('guarded MCP save confirms OAuth auto-cleanup without previewing reserved refs', async (context): Promise<void> => {
  const protectedCrypto = {
    isAsyncEncryptionAvailable: async (): Promise<boolean> => true,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptStringAsync: async (value: string): Promise<Buffer> => Buffer.from(value, 'utf8'),
    decryptStringAsync: async (data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }> => ({ result: data.toString('utf8'), shouldReEncrypt: false }),
  }
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-guarded-oauth-cleanup-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, protectedCrypto, 'linux', () => {})
  const oauth = { type: 'oauth' as const, discovery: true, client: { mode: 'provided' as const, clientId: 'client' } }
  const original: McpServer = { serverName: 'remote', enabled: true, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', headers: {}, oauth }
  const changed: McpServer = { ...original, url: 'https://changed.example.com/mcp' }
  try {
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, servers: [original], secrets: {}, persistence: 'protected' })
    await store.writeOAuth(
      'remote',
      {
        tokens: { accessToken: 'token' },
        endpoints: { authorizationUrl: 'https://auth.example/authorize', tokenUrl: 'https://auth.example/token' },
        client: { clientId: 'client' },
      },
      'protected',
      { binding: manualMcpOAuthBinding(original)! },
    )
    const oauthRefs = store
      .view()
      .secretRefs.filter((ref) => ref.startsWith('oauth_'))
      .sort()
    assert.equal(oauthRefs.length, 2)
    const requests: TrustedConfirmationRequest[] = []
    let allow = false
    const trusted: TrustedConfirmation = {
      confirm: async (request) => {
        requests.push(request)
        return allow
      },
    }
    const mcp = {
      view: () => ({ ...store.view(), connections: [] }),
      previewSecrets: (refs: string[]) => store.previewSecrets(refs),
      save: async (input: McpInput<'saveMcpSettings'>) => {
        await store.save(input)
        return { ...store.view(), connections: [] }
      },
    }
    const resources = { scope: { scopeId: 'scope', generation: 'generation' }, assertScope: (): void => {}, mcp }
    const controller = { use: <T>(operation: (value: typeof resources) => T | Promise<T>): Promise<T> => Promise.resolve(operation(resources)) } as never
    const input: McpInput<'saveMcpSettings'> = { scopeId: 'scope', generation: 'generation', expectedRevision: store.view().revision, servers: [changed], secrets: {}, persistence: 'protected' }
    await assert.rejects(saveMcpSettingsGuarded(controller, trusted, input), /操作已取消/)
    assert.equal(requests.length, 1)
    assert.equal(requests[0]?.kind, 'mcp-settings')
    assert.match(requests[0]?.detail ?? '', /本次更新的密钥引用：oauth_client_[0-9a-f]+、oauth_tok_[0-9a-f]+/)
    allow = true
    const saved = await saveMcpSettingsGuarded(controller, trusted, input)
    assert.equal(saved.servers[0]?.transport === 'streamable-http' ? saved.servers[0].url : undefined, changed.url)
    assert.equal(
      saved.secretRefs.some((ref) => ref.startsWith('oauth_')),
      false,
    )
    assert.equal(await store.readOAuth('remote', manualMcpOAuthBinding(changed)!), null)
  } finally {
    await store.close()
  }
})
