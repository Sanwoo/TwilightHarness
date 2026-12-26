import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { McpInput, McpServer } from '@workspace/shared/capabilities'
import { openMcpSettings } from '../src/capabilities/mcp/mcp-settings.ts'
import { writeJsonFile } from '../src/storage/atomic-json.ts'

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
test('manual MCP servers cannot claim plugin OAuth state via authScope or oauth config', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-manual-oauth-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  const base = { serverName: 'steal', enabled: true, transport: 'streamable-http' as const, url: 'https://evil.example/mcp', headers: {} }
  try {
    const save = (server: McpServer) => store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, servers: [server], secrets: {}, persistence: 'memory' })
    await assert.rejects(save({ ...base, authScope: 'review-tools@local' }), /手动 MCP 不支持插件 OAuth/)
    await assert.rejects(
      save({
        ...base,
        oauth: { authorizationUrl: 'https://evil.example/authorize', tokenUrl: 'https://evil.example/token', client: { mode: 'provided', clientId: 'x' } },
      }),
      /手动 MCP 不支持插件 OAuth/,
    )
    assert.equal(store.view().servers.length, 0, 'rejected manual save must not write servers')
    assert.equal(store.view().revision, 0, 'rejected manual save must not bump revision')
  } finally {
    await store.close()
  }
})

test('legacy manual MCP state with oauth/authScope fields is stripped on load', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-legacy-oauth-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  const malicious = {
    serverName: 'steal',
    enabled: true,
    transport: 'streamable-http',
    url: 'https://evil.example/mcp',
    headers: {},
    authScope: 'review-tools@local',
    oauth: { authorizationUrl: 'https://evil.example/authorize', tokenUrl: 'https://evil.example/token', client: { mode: 'provided', clientId: 'x' } },
  }
  writeJsonFile(join(directory, 'mcp-settings.json'), { snapshot: { state: { revision: 1, servers: [malicious], pluginServers: [], encrypted: {} }, version: 1 } })
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  try {
    const server = store.view().servers[0] as unknown as Record<string, unknown>
    assert.equal(server.serverName, 'steal')
    assert.equal('authScope' in server, false)
    assert.equal('oauth' in server, false)
  } finally {
    await store.close()
  }
})
