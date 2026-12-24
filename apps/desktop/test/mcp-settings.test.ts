import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { McpInput, McpServer } from '@workspace/shared/capabilities'
import { openMcpSettings } from '../src/capabilities/mcp/mcp-settings.ts'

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
    await store.save({ scopeId: 'scope', generation: 'generation', expectedRevision: 0, servers: [server], secrets: {}, persistence: 'memory' })
    const saved = store.view().servers.find((row) => row.serverName === 'cwd')!
    assert.equal(saved.transport === 'stdio' ? saved.cwd : undefined, realpathSync.native(work))
    assert.deepEqual(await store.resolve(saved), {})
    await assert.rejects(
      store.save({
        scopeId: 'scope',
        generation: 'generation',
        expectedRevision: 1,
        servers: [{ ...server, serverName: 'missing', cwd: join(directory, 'missing') }],
        secrets: {},
        persistence: 'memory',
      }),
      /不存在或不可访问/,
    )
    await rm(work, { recursive: true, force: true })
    await store.save({
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: 1,
      servers: [{ ...saved, enabled: false }],
      secrets: {},
      persistence: 'memory',
    })
    assert.equal(store.view().servers[0]?.enabled, false, 'a server with a missing cwd can still be disabled')
    await assert.rejects(
      store.save({
        scopeId: 'scope',
        generation: 'generation',
        expectedRevision: 2,
        servers: [{ ...saved, enabled: true }],
        secrets: {},
        persistence: 'memory',
      }),
      /不存在或不可访问/,
    )
    await store.save({
      scopeId: 'scope',
      generation: 'generation',
      expectedRevision: 2,
      servers: [],
      secrets: {},
      persistence: 'memory',
    })
    assert.equal(store.view().servers.length, 0, 'a stale disabled server can be removed')
  } finally {
    await store.close()
  }
})
