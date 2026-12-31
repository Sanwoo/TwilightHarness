import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { refreshCapabilityCatalog, initialCapabilities } from '../src/execution/agent/pi-capabilities.ts'
import { createToolRegistry, registryToolPin } from '../src/execution/tools/tool-registry.ts'
import { prepareSkillContext } from '../src/extensions/skills/skill-context.ts'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import {
  PluginActionSchema,
  PluginCatalogSchema,
  PluginManifestSchema,
  PluginReceiptSchema,
  PluginRecordSchema,
  ToolSummarySchema,
  type McpServer,
  type McpSettings,
  type PluginInspection,
} from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import { openPluginManager } from '../src/extensions/plugins/plugin-manager.ts'
import { bindPluginMcpServer, pluginCacheTarget, pluginDataDirectory } from '../src/extensions/plugins/agent-plugin-package.ts'
import { parseGitMarketplaceSource } from '../src/extensions/plugins/agent-plugin-marketplace.ts'
import { registerPluginManagerTool } from '../src/extensions/plugins/plugin-tools.ts'
import { pluginActionConfirmation, pluginMcpSecretConfirmation, requiresPluginActionConfirmation } from '../src/kernel/policy/plugins.ts'
import { createTrustedSkills } from '../src/extensions/skills/trusted-skills.ts'
import { openMcpSettings } from '../src/capabilities/mcp/mcp-settings.ts'
import { writeJsonFile } from '../src/storage/atomic-json.ts'
import type { PluginOperationAuthority } from '../src/extensions/plugins/plugin-manager-types.ts'

const portableSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json'
const normalizedPath = (value: string): string => value.replaceAll('\\', '/')
const mcpSchema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'

const authority = (extra: Partial<PluginOperationAuthority> = {}): PluginOperationAuthority => ({
  signal: new AbortController().signal,
  guard: async (): Promise<void> => {},
  ...extra,
})

const skill = (name: string, description = 'Review changed files') => `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  version: "1.0.0"\n---\n\nFollow the ${name} instructions.\n`

const writePlugin = async (root: string, options: { name?: string; mcp?: unknown; hooks?: unknown; fallback?: unknown; skillName?: string } = {}): Promise<void> => {
  await mkdir(root, { recursive: true })
  await writeFile(
    join(root, 'plugin.json'),
    JSON.stringify({
      $schema: portableSchema,
      name: options.name ?? 'review-tools',
      version: '1.2.0',
      description: 'Review helpers',
      extensions: options.hooks || options.fallback ? { 'com.openai': { ...(options.hooks ? { hooks: options.hooks } : {}), interface: { displayName: 'Review Tools' } } } : undefined,
    }),
  )
  const skillName = options.skillName ?? 'review'
  await mkdir(join(root, 'skills', skillName), { recursive: true })
  await writeFile(join(root, 'skills', skillName, 'SKILL.md'), skill(skillName))
  if (options.mcp) await writeFile(join(root, 'mcp.json'), JSON.stringify(options.mcp))
  if (options.fallback)
    await writeFile(join(root, '.codex-plugin', 'plugin.json').replace(/\/\.codex-plugin\/plugin\.json$/, '/.codex-plugin/plugin.json'), JSON.stringify(options.fallback)).catch(async () => {
      await mkdir(join(root, '.codex-plugin'), { recursive: true })
      await writeFile(join(root, '.codex-plugin', 'plugin.json'), JSON.stringify(options.fallback))
    })
}

const mcpDocument = (servers: Record<string, unknown>) => ({ $schema: mcpSchema, mcpServers: servers })

const fakeMcp = () => {
  const applied: McpServer[][] = []
  const secretWrites: { secrets?: Record<string, string | null>; persistence?: 'protected' | 'memory' }[] = []
  const retainedCalls: (readonly string[] | undefined)[] = []
  const oauthWrites: { serverName: string; state: unknown }[] = []
  const withdrawnToolsCalls: string[][] = []
  const toolPin = { name: 'mcp__tools__echo', version: '1', hash: 'a'.repeat(64) } as never
  let manual: McpServer[] = []
  const view = (): McpSettings => ({
    revision: 1,
    servers: manual,
    secretRefs: [],
    protectedStorage: false,
    connections: manual.map((server) => ({ serverName: server.serverName, phase: 'connected', attempt: 0, retryAt: null, diagnostic: null, tools: [] })),
  })
  return {
    applied,
    secretWrites,
    retainedCalls,
    oauthWrites,
    withdrawnToolsCalls,
    setManual: (servers: McpServer[]): void => {
      manual = servers
    },
    runtime: {
      view,
      writeOAuth: async (serverName: string, state: unknown): Promise<void> => {
        oauthWrites.push({ serverName, state })
      },
      pluginToolPins: (serverNames: readonly string[]) => (serverNames.includes('tools') ? [toolPin] : []),
      setWithdrawnTools: (pins: readonly { name: string }[]) => {
        withdrawnToolsCalls.push(pins.map((pin) => String(pin.name)))
      },
      setPluginServers: async (servers: McpServer[], secrets?: Record<string, string | null>, persistence?: 'protected' | 'memory', retained?: readonly string[]): Promise<void> => {
        applied.push(servers)
        retainedCalls.push(retained)
        if (secrets) secretWrites.push({ secrets, ...(persistence ? { persistence } : {}) })
      },
    },
  }
}

test('portable manifest discovers fixed components, parses hooks and OAuth, and reports unsupported sse', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-parse-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(root, { recursive: true })
  await writePlugin(root, {
    mcp: mcpDocument({
      notes: { type: 'streamable-http', url: 'https://example.com/mcp', headers: { 'X-Source': 'plugin' } },
      tools: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/server.js'], env: { MODE: 'strict' }, cwd: '${PLUGIN_ROOT}' },
      legacy: { type: 'sse', url: 'https://example.com/sse' },
      secure: {
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        extensions: {
          'com.openai': {
            auth: { type: 'oauth', authorizationUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', client: { mode: 'provided', clientId: 'docs-client' } },
          },
        },
      },
    }),
  })
  await writeFile(join(root, 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [] } }))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), `file:${realpathSync.native(root)}`, authority())
    assert.equal(inspection.kind, 'local')
    assert.equal(inspection.id, 'review-tools@local')
    assert.equal(inspection.manifest.format, 'portable')
    assert.deepEqual(inspection.manifest.skills, ['review'])
    assert.deepEqual(
      inspection.manifest.mcpServers?.map((server) => server.serverName),
      ['notes', 'tools', 'secure'],
    )
    assert.equal(inspection.manifest.mcpServers?.find((server) => server.serverName === 'secure')?.oauth?.client.mode, 'provided')
    assert.equal(inspection.manifest.hooks?.present, true)
    assert.deepEqual(inspection.manifest.hooks?.events, ['PreToolUse'])
    assert.match(inspection.manifest.hooks?.configHash ?? '', /^[0-9a-f]{64}$/)
    const issues = inspection.compatibility ?? []
    assert.equal(
      issues.some((item) => item.component === 'hooks' && item.status === 'unsupported'),
      false,
    )
    assert.ok(issues.some((item) => item.component === 'mcp:legacy' && item.status === 'unsupported'))
  } finally {
    await manager.close()
  }
})

test('portable package uses .codex-plugin only as overlay fallback when extensions.com.openai is absent', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-fallback-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'fallback-demo', version: '1.0.0' }))
  await mkdir(join(root, '.codex-plugin'), { recursive: true })
  await writeFile(join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ interface: { displayName: 'Fallback Display' }, hooks: './hooks/hooks.json' }))
  await mkdir(join(root, 'hooks'), { recursive: true })
  await writeFile(join(root, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [] } }))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal(inspection.manifest.format, 'portable')
    assert.equal(inspection.manifest.interface?.displayName, 'Fallback Display')
    assert.deepEqual(inspection.manifest.hooks?.events, ['SessionStart'])
    assert.equal(inspection.manifest.legacy, true)
    assert.equal(
      (inspection.compatibility ?? []).some((item) => item.component === 'hooks'),
      false,
    )
  } finally {
    await manager.close()
  }
})

test('legacy .codex-plugin package installs skills and .mcp.json with normalization', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-legacy-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, '.codex-plugin'), { recursive: true })
  await mkdir(join(root, 'skills', 'legacy-review'), { recursive: true })
  await writeFile(join(root, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'legacy-demo', version: '2.0.0', skills: './skills/', mcpServers: './.mcp.json' }))
  await writeFile(join(root, 'skills', 'legacy-review', 'SKILL.md'), skill('legacy-review'))
  await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcp_servers: { docs: { type: 'http', url: 'https://example.com/mcp' } } }))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal(inspection.manifest.format, 'legacy-codex')
    assert.deepEqual(inspection.manifest.skills, ['legacy-review'])
    assert.equal(inspection.manifest.mcpServers?.[0]?.transport, 'streamable-http')
    const receipt = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(receipt.error, null)
    assert.equal(manager.view().plugins[0]?.id, 'legacy-demo@local')
  } finally {
    await manager.close()
  }
})

test('install registers skills, applies MCP servers, and disable/remove withdraw both', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-install-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, {
    mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/server.js', '${PLUGIN_DATA}/state'], env: { MODE: 'strict' } } }),
  })
  const trusted = createTrustedSkills()
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]
    assert.equal(record?.id, 'review-tools@local')
    assert.equal(record?.enabled, true)
    assert.deepEqual(
      trusted.summaries('main').map((entry) => entry.name),
      ['review'],
    )
    const servers = mcp.applied.at(-1) ?? []
    assert.equal(servers.length, 1)
    assert.equal(servers[0]?.serverName, 'tools')
    assert.equal(servers[0]?.transport, 'stdio')
    if (servers[0]?.transport !== 'stdio') throw new Error('expected stdio')
    const mode = servers[0].env.MODE
    assert.ok(mode && 'value' in mode)
    assert.equal(mode.value, 'strict')
    const pluginRoot = servers[0].env.PLUGIN_ROOT
    assert.ok(pluginRoot && 'value' in pluginRoot)
    assert.equal(normalizedPath(pluginRoot.value).includes('/plugins/cache/local/review-tools/1.2.0/'), true)
    const pluginData = servers[0].env.PLUGIN_DATA
    assert.ok(pluginData && 'value' in pluginData)
    assert.equal(normalizedPath(servers[0].args[1] ?? '').endsWith('plugins/data/' + pluginData.value.split(/[\\/]/).at(-1) + '/state'), true)

    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: record!.id! }, authority({ expectedRecord: record }))
    assert.equal(disabled.error, null)
    assert.deepEqual(trusted.summaries('main'), [])
    assert.deepEqual(mcp.applied.at(-1), [])
    assert.equal(manager.view().plugins[0]?.enabled, false)
    assert.equal(manager.view().withdrawnCapabilities?.[0]?.tools[0]?.name, 'mcp__tools__echo')
    assert.deepEqual(mcp.withdrawnToolsCalls.at(-1), ['mcp__tools__echo'])

    const enabled = await manager.operate(randomUUID(), { action: 'enable', pluginId: record!.id! }, authority({ expectedRecord: manager.view().plugins[0]! }))
    assert.equal(enabled.error, null)
    assert.deepEqual(
      trusted.summaries('main').map((entry) => entry.name),
      ['review'],
    )

    const removed = await manager.operate(randomUUID(), { action: 'remove', pluginId: record!.id! }, authority({ expectedRecord: manager.view().plugins[0]! }))
    assert.equal(removed.error, null)
    assert.deepEqual(manager.view().plugins, [])
    assert.deepEqual(trusted.summaries('main'), [])
    assert.deepEqual(mcp.applied.at(-1), [])
  } finally {
    await manager.close()
  }
})

test('MCP server name conflict with manual configuration blocks enable', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-conflict-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, { mcp: mcpDocument({ shared: { type: 'streamable-http', url: 'https://example.com/mcp' } }) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    mcp.setManual([{ serverName: 'shared', enabled: true, transport: 'streamable-http', url: 'https://manual.example/mcp', headers: {} }])
    const install = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.match(install.error?.message ?? '', /MCP server 名称冲突/)
    assert.equal(manager.view().plugins.length, 0)
    assert.deepEqual(mcp.applied.at(-1), [])
  } finally {
    await manager.close()
  }
})

test('installing rejects changed package content and symlink escapes', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-integrity-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root)
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review', 'Changed after inspection'))
    const receipt = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.match(receipt.error?.message ?? '', /Plugin package changed during confirmation|内容摘要/)
    assert.equal(manager.view().plugins.length, 0)

    const linked = join(base, 'linked')
    await mkdir(linked, { recursive: true })
    await mkdir(join(linked, 'skills'), { recursive: true })
    await writeFile(join(linked, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'linked-demo' }))
    await symlink(join(root, 'skills'), join(linked, 'skills', 'escape'))
    await assert.rejects(manager.inspectSource(randomUUID(), linked, authority()), /symbolic link|符号链接/)
  } finally {
    await manager.close()
  }
})

test('legacy Twilight v1 records and receipts are discarded on v2 open', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-migration-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const legacyRecord = {
    packageName: 'twilight-demo',
    source: 'file:/tmp/demo',
    manifest: { manifestVersion: 1, abiVersion: 1, id: 'demo', version: '1.0.0', platforms: ['darwin'], hostEntry: 'host.js', tools: [], skills: [], settings: [], resources: [] },
    enabled: true,
    compatible: true,
    reason: null,
  }
  const legacyInspection = {
    source: 'file:/tmp/demo',
    kind: 'local',
    packageName: 'demo',
    manifest: legacyRecord.manifest,
    compatible: true,
    reason: null,
  }
  const legacyBuildRecord = {
    packageName: 'twilight-build-demo',
    source: 'file:/tmp/build-demo',
    manifest: { manifestVersion: 2, id: 'build-demo', version: '1.0.0', format: 'portable', skills: [] },
    enabled: false,
    compatible: true,
    reason: null,
    pendingBuilds: ['esbuild@0.25.1'],
  }
  writeJsonFile(join(base, 'plugins', 'manager.json'), {
    snapshot: {
      state: {
        revision: 3,
        plugins: [legacyRecord, legacyBuildRecord],
        operations: [
          {
            operationId: randomUUID(),
            request: { action: 'inspect', source: 'file:/tmp/demo' },
            phase: 'settled',
            startedAt: 1,
            changed: false,
            application: 'unchanged',
            stage: 'inspect',
            error: null,
            inspection: legacyInspection,
            plugins: [legacyRecord],
          },
          {
            operationId: randomUUID(),
            request: { action: 'approve-builds', pluginId: 'build-demo', builds: ['esbuild@0.25.1'] },
            phase: 'settled',
            startedAt: 2,
            finishedAt: 3,
            changed: true,
            application: 'applied',
            stage: 'build',
            error: null,
            packageResult: { exitCode: 0, status: 'completed', output: 'built', truncated: false },
            pendingBuilds: [],
          },
          {
            operationId: randomUUID(),
            request: { action: 'list' },
            phase: 'settled',
            startedAt: 2,
            finishedAt: 3,
            changed: false,
            application: 'unchanged',
            stage: 'list',
            error: null,
            active: [{ id: 'demo', version: '1.0.0', clientEntry: 'client.js', settings: ['config'], resources: ['panel'] }],
          },
        ],
      },
      version: 1,
    },
  })
  const legacyCache = pluginCacheTarget(base, 'legacy', 'demo', '1.0.0', 'a'.repeat(64))
  await mkdir(legacyCache, { recursive: true })
  await writeFile(join(legacyCache, 'SKILL.md'), 'legacy cache')
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    assert.deepEqual(manager.view().plugins, [], 'v1 plugin records must not be migrated into the v2 store')
    assert.deepEqual(manager.view().operations, [], 'v1 receipts must not be exposed by the v2 manager')
    assert.equal(existsSync(legacyCache), false, 'orphan caches of discarded v1 records must be pruned on open')
    await manager.operate(randomUUID(), { action: 'list' }, authority())
    const saved = JSON.parse(await readFile(join(base, 'plugins', 'manager.json'), 'utf8')) as {
      snapshot: { state: { plugins: unknown[]; operations: { request: { action: string } }[] } }
    }
    assert.deepEqual(saved.snapshot.state.plugins, [], 'discarded v1 records must not be written back on commit')
    assert.deepEqual(
      saved.snapshot.state.operations.map((operation) => operation.request.action),
      ['list'],
      'discarded v1 receipts must not be written back on commit',
    )
  } finally {
    await manager.close()
  }
})

test('each retired Twilight v1 record and receipt marker is discarded independently', async (context): Promise<void> => {
  const portableManifest = { manifestVersion: 2, id: 'demo', name: 'demo', version: '1.0.0', format: 'portable', skills: [] }
  const baseRecord = {
    id: 'demo@local',
    marketplace: 'local',
    packageName: 'demo',
    source: 'file:/tmp/demo',
    manifest: portableManifest,
    enabled: false,
    compatible: true,
    reason: null,
  }
  const baseOperation = {
    operationId: randomUUID(),
    request: { action: 'list' },
    phase: 'settled',
    startedAt: 1,
    changed: false,
    application: 'unchanged',
    stage: 'list',
    error: null,
  }
  const retiredManifestFields = ['abiVersion', 'hostEntry', 'clientEntry', 'hotReload', 'tools', 'settings', 'resources', 'platforms'] as const
  const recordCases: [string, Record<string, unknown>][] = [
    ['top-level legacy marker', { ...baseRecord, legacy: true }],
    ['legacy marketplace', { ...baseRecord, marketplace: 'legacy' }],
    ['record pendingBuilds', { ...baseRecord, pendingBuilds: [] }],
    ['manifestVersion 1', { ...baseRecord, manifest: { ...portableManifest, manifestVersion: 1 } }],
    ['legacy-twilight format', { ...baseRecord, manifest: { ...portableManifest, format: 'legacy-twilight' } }],
    ...retiredManifestFields.map((field): [string, Record<string, unknown>] => [
      `manifest.${field}`,
      { ...baseRecord, manifest: { ...portableManifest, [field]: field === 'hotReload' ? true : field === 'platforms' ? ['darwin'] : [] } },
    ]),
  ]
  const operationCases: [string, Record<string, unknown>][] = [
    ['approve-builds action', { ...baseOperation, request: { action: 'approve-builds' } }],
    ['request builds field', { ...baseOperation, request: { action: 'list', builds: ['dep@1.0.0'] } }],
    ['build stage', { ...baseOperation, stage: 'build' }],
    ['packageResult field', { ...baseOperation, packageResult: null }],
    ['receipt pendingBuilds', { ...baseOperation, pendingBuilds: [] }],
    [
      'legacy inspection',
      { ...baseOperation, inspection: { source: 'file:/tmp/demo', kind: 'local', packageName: 'demo', manifest: { ...portableManifest, manifestVersion: 1 }, compatible: true, reason: null } },
    ],
    ['legacy plugin list', { ...baseOperation, plugins: [{ ...baseRecord, legacy: true }] }],
    ['legacy catalog active', { ...baseOperation, active: [{ id: 'demo', version: '1.0.0', clientEntry: 'client.js', settings: ['config'], resources: ['panel'] }] }],
  ]
  const cases: [string, Record<string, unknown>][] = [
    ...recordCases.map(([label, record]): [string, Record<string, unknown>] => [label, { plugins: [record], operations: [] }]),
    ...operationCases.map(([label, operation]): [string, Record<string, unknown>] => [label, { plugins: [], operations: [operation] }]),
  ]
  for (const [label, state] of cases) {
    const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-v1-marker-'))
    context.after(() => rm(base, { recursive: true, force: true }))
    writeJsonFile(join(base, 'plugins', 'manager.json'), { snapshot: { state: { revision: 1, ...state }, version: 1 } })
    const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
    try {
      assert.deepEqual(manager.view().plugins, [], `${label}: retired record must be discarded`)
      assert.deepEqual(manager.view().operations, [], `${label}: retired receipt must be discarded`)
    } finally {
      await manager.close()
    }
  }
})

test('v2 records and receipt inspections without id are normalized to canonical identity', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-identity-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const manifest = { manifestVersion: 2, id: 'demo', name: 'demo', version: '1.0.0', format: 'portable', skills: [] }
  const record = {
    marketplace: 'local',
    packageName: 'demo',
    source: 'file:/tmp/demo',
    manifest,
    enabled: false,
    compatible: true,
    reason: null,
  }
  const operationId = randomUUID()
  writeJsonFile(join(base, 'plugins', 'manager.json'), {
    snapshot: {
      state: {
        revision: 1,
        plugins: [record],
        operations: [
          {
            operationId,
            request: { action: 'inspect', source: 'file:/tmp/demo' },
            phase: 'settled',
            startedAt: 1,
            finishedAt: 2,
            changed: false,
            application: 'unchanged',
            stage: 'inspect',
            error: null,
            inspection: { marketplace: 'local', source: 'file:/tmp/demo', kind: 'local', packageName: 'demo', manifest, compatible: true, reason: null },
            plugins: [record],
          },
        ],
      },
      version: 1,
    },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const view = manager.view()
    assert.equal(view.plugins[0]?.id, 'demo@local')
    assert.equal(view.operations[0]?.inspection?.id, 'demo@local')
    assert.equal(view.operations[0]?.plugins?.[0]?.id, 'demo@local')
  } finally {
    await manager.close()
  }
})

test('plugin_manager tool declaration fits persisted capability summary limits', (): void => {
  const registry = createToolRegistry()
  const release = registerPluginManagerTool(registry)
  try {
    const tool = registry.get('plugin_manager')!
    assert.ok(tool.description.length <= 500)
    assert.doesNotThrow(() => parseDto(ToolSummarySchema, registryToolPin(tool)))
  } finally {
    release()
  }
})

test('v2 plugin DTOs reject retired Twilight v1 contracts and extra manifest fields', (): void => {
  assert.throws(() => parseDto(PluginActionSchema, { action: 'approve-builds', pluginId: 'demo', builds: ['dep@1.0.0'] }))
  assert.throws(() => parseDto(PluginManifestSchema, { manifestVersion: 1, id: 'demo', version: '1.0.0', format: 'portable', skills: [] }))
  assert.throws(() => parseDto(PluginManifestSchema, { manifestVersion: 2, id: 'demo', version: '1.0.0', skills: [] }))
  assert.throws(() => parseDto(PluginManifestSchema, { manifestVersion: 2, id: 'demo', version: '1.0.0', format: 'legacy-twilight', skills: [] }))
  assert.throws(() => parseDto(PluginManifestSchema, { manifestVersion: 2, id: 'demo', version: '1.0.0', format: 'portable', skills: [], hostEntry: 'host.js' }))
  assert.throws(() => parseDto(PluginManifestSchema, { manifestVersion: 2, id: 'demo', version: '1.0.0', format: 'portable', skills: [], abiVersion: 1, hotReload: true }))
  assert.doesNotThrow(() => parseDto(PluginManifestSchema, { manifestVersion: 2, id: 'demo', version: '1.0.0', format: 'portable', skills: [] }))
  assert.throws(() =>
    parseDto(PluginRecordSchema, {
      marketplace: 'local',
      packageName: 'demo',
      source: 'file:/tmp/demo',
      manifest: { manifestVersion: 2, id: 'demo', version: '1.0.0', format: 'portable', skills: [] },
      enabled: false,
      compatible: true,
      reason: null,
    }),
  )
  assert.throws(() => parseDto(PluginCatalogSchema, [{ id: 'demo', version: '1.0.0', clientEntry: 'client.js', settings: [], resources: [] }]))
  assert.throws(() =>
    parseDto(PluginReceiptSchema, {
      operationId: randomUUID(),
      request: { action: 'list' },
      phase: 'settled',
      startedAt: 1,
      changed: false,
      application: 'unchanged',
      stage: 'build',
      error: null,
      packageResult: { exitCode: 0, status: 'completed', output: '', truncated: false },
      pendingBuilds: [],
    }),
  )
})

test('v1 Twilight package manifests are rejected with migration guidance', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-v1-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'twilight-demo', version: '1.0.0', twilight: { manifestVersion: 1, id: 'demo' } }))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await assert.rejects(manager.inspectSource(randomUUID(), root, authority()), /旧版 Twilight 插件不再支持/)
  } finally {
    await manager.close()
  }
})

test('parser reports or rejects ambiguous hooks, legacy OAuth, inline MCP and unknown transports', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-edge-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const hookConflict = join(base, 'hook-conflict')
  await mkdir(join(hookConflict, 'hooks'), { recursive: true })
  await writeFile(join(hookConflict, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'hook-conflict', version: '1.0.0' }))
  await writeFile(join(hookConflict, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [] } }))
  await writeFile(join(hookConflict, 'hooks', 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [] } }))

  const legacy = join(base, 'legacy')
  await mkdir(join(legacy, '.codex-plugin'), { recursive: true })
  await writeFile(
    join(legacy, '.codex-plugin', 'plugin.json'),
    JSON.stringify({ name: 'legacy-inline', version: '1.0.0', mcpServers: { docs: { command: 'node', args: ['server.js'], oauth: { type: 'oauth' } } } }),
  )

  const direct = join(base, 'direct')
  await mkdir(join(direct, '.codex-plugin'), { recursive: true })
  await writeFile(join(direct, '.codex-plugin', 'plugin.json'), JSON.stringify({ name: 'direct-mcp', version: '1.0.0', mcpServers: './.mcp.json' }))
  await writeFile(join(direct, '.mcp.json'), JSON.stringify({ docs: { type: 'http', url: 'https://example.com/mcp' } }))

  const unknownType = join(base, 'unknown')
  await mkdir(unknownType, { recursive: true })
  await writePlugin(unknownType, { mcp: mcpDocument({ bad: { type: 'websocket', url: 'https://example.com' } }) })

  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const conflict = await manager.inspectSource(randomUUID(), hookConflict, authority())
    assert.equal(conflict.manifest.hooks, undefined)
    assert.ok((conflict.compatibility ?? []).some((item) => item.component === 'hooks' && item.status === 'conflict'))

    const inline = await manager.inspectSource(randomUUID(), legacy, authority())
    assert.deepEqual(
      inline.manifest.mcpServers?.map((server) => server.serverName),
      ['docs'],
    )

    const directInspection = await manager.inspectSource(randomUUID(), direct, authority())
    assert.equal(directInspection.manifest.mcpServers?.[0]?.serverName, 'docs')
    await assert.rejects(manager.inspectSource(randomUUID(), unknownType, authority()), /传输类型无效/)

    const missing = join(base, 'missing-schema')
    await mkdir(missing, { recursive: true })
    await writeFile(join(missing, 'plugin.json'), JSON.stringify({ name: 'missing-schema' }))
    await assert.rejects(manager.inspectSource(randomUUID(), missing, authority()), /缺少 \$schema/)
    const v11 = join(base, 'v11')
    await mkdir(v11, { recursive: true })
    await writeFile(join(v11, 'plugin.json'), JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.1.0/plugin.schema.json', name: 'v11' }))
    await assert.rejects(manager.inspectSource(randomUUID(), v11, authority()), /不支持的 Agent Plugins 版本/)
  } finally {
    await manager.close()
  }
})

test('skill parser rejects duplicate names and invalid SKILL.md; MCP cwd cannot escape plugin roots', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-skill-cwd-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const duplicate = join(base, 'duplicate')
  await mkdir(join(duplicate, 'skills', 'one'), { recursive: true })
  await mkdir(join(duplicate, 'skills', 'two'), { recursive: true })
  await writeFile(join(duplicate, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'duplicate-skills' }))
  await writeFile(join(duplicate, 'skills', 'one', 'SKILL.md'), skill('shared'))
  await writeFile(join(duplicate, 'skills', 'two', 'SKILL.md'), skill('shared'))

  const invalid = join(base, 'invalid')
  await mkdir(join(invalid, 'skills', 'bad'), { recursive: true })
  await writeFile(join(invalid, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'invalid-skill' }))
  await writeFile(join(invalid, 'skills', 'bad', 'SKILL.md'), 'not frontmatter')

  const invalidName = join(base, 'invalid-name')
  await mkdir(join(invalidName, 'skills', 'bad'), { recursive: true })
  await writeFile(join(invalidName, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'invalid-skill-name' }))
  await writeFile(join(invalidName, 'skills', 'bad', 'SKILL.md'), skill('1bad'))

  const traversal = join(base, 'traversal')
  await writePlugin(traversal, { mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', cwd: './../../outside' } }) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await assert.rejects(manager.inspectSource(randomUUID(), duplicate, authority()), /技能名称重复/)
    await assert.rejects(manager.inspectSource(randomUUID(), invalid, authority()), /技能文件无效/)
    await assert.rejects(manager.inspectSource(randomUUID(), invalidName, authority()), /技能文件无效/)
    await assert.rejects(manager.inspectSource(randomUUID(), traversal, authority()), /cwd 必须位于插件根目录或插件数据目录内/)
    assert.throws(
      () => bindPluginMcpServer({ serverName: 'tools', transport: 'stdio', command: 'node', cwd: '${PLUGIN_ROOT}/../../outside' }, join(base, 'root'), join(base, 'data')),
      /cwd 超出插件目录/,
    )
  } finally {
    await manager.close()
  }
})

test('update keeps the old immutable snapshot when confirmation is cancelled after materialization', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-update-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root)
  const trusted = createTrustedSkills()
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const before = manager.view().plugins[0]!
    const oldCache = pluginCacheTarget(base, 'local', 'review-tools', '1.2.0', before.contentDigest!)

    await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review', 'Updated description'))
    const updated = await manager.inspectSource(randomUUID(), root, authority())
    let guards = 0
    const cancelled = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: before.id!, source: updated.source },
      {
        signal: new AbortController().signal,
        guard: async (): Promise<void> => {
          guards++
          if (guards >= 3) throw new Error('cancelled after staging')
        },
        expectedRecord: before,
        expectedInspection: updated,
      },
    )
    assert.match(cancelled.error?.message ?? '', /cancelled after staging/)
    const after = manager.view().plugins[0]!
    assert.equal(after.contentDigest, before.contentDigest)
    assert.equal(existsSync(oldCache), true, 'old cache must remain intact when update confirmation fails')
    assert.deepEqual(
      trusted.summaries('main').map((entry) => entry.name),
      ['review'],
    )
  } finally {
    await manager.close()
  }
})

test('interrupted receipt recovery and staging cleanup happen on open', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-recovery-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const started = {
    operationId: randomUUID(),
    request: { action: 'install', source: '/tmp/demo' },
    phase: 'started',
    startedAt: 1,
    changed: false,
    application: 'unchanged',
    stage: 'install',
    error: null,
  }
  writeJsonFile(join(base, 'plugins', 'manager.json'), { snapshot: { state: { revision: 3, plugins: [], operations: [started] }, version: 1 } })
  await mkdir(join(base, 'plugins', 'cache', '.staging', 'leftover'), { recursive: true })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const saved = JSON.parse(await readFile(join(base, 'plugins', 'manager.json'), 'utf8')) as { snapshot: { state: { schemaVersion: number } } }
    assert.equal(saved.snapshot.state.schemaVersion, 2)
    const receipt = manager.view().operations[0]
    assert.equal(receipt?.phase, 'unknown')
    assert.equal(receipt?.error?.code, 'interrupted')
    assert.equal(existsSync(join(base, 'plugins', 'cache', '.staging')), false)
  } finally {
    await manager.close()
  }
})

test('trusted confirmation shows the execution surface and unsupported components', async (): Promise<void> => {
  const inspection: PluginInspection = {
    id: 'review-tools@local',
    marketplace: 'local',
    source: 'file:/plugins/review-tools',
    kind: 'local',
    packageName: 'review-tools',
    compatible: true,
    reason: null,
    contentDigest: 'a'.repeat(64),
    compatibility: [{ component: 'mcp:legacy', status: 'unsupported', message: '旧版 SSE 传输尚不支持' }],
    manifest: {
      manifestVersion: 2,
      id: 'review-tools',
      name: 'review-tools',
      version: '1.2.0',
      format: 'portable',
      skills: ['review'],
      mcpServers: [{ serverName: 'tools', transport: 'stdio', command: 'node', args: ['server.js'], cwd: '${PLUGIN_ROOT}', env: { MODE: 'strict', TOKEN: 'public-literal' } }],
      hooks: {
        present: true,
        files: ['hooks.json'],
        events: ['PreToolUse'],
        configHash: 'b'.repeat(64),
        entries: [{ event: 'PreToolUse', type: 'command', matcher: 'Bash', command: 'node', args: ['hooks/check.js'] }],
      },
      compatibility: [{ component: 'mcp:legacy', status: 'unsupported', message: '旧版 SSE 传输尚不支持' }],
    },
  }
  const confirmation = pluginActionConfirmation({ action: 'install', source: '/raw' }, undefined, inspection)
  assert.match(confirmation.detail, /Marketplace：local/)
  assert.match(confirmation.detail, /MCP tools（stdio）：`node server\.js`；cwd=\$\{PLUGIN_ROOT\}；env 键=MODE、TOKEN/)
  assert.match(confirmation.detail, /Hooks：hooks\.json；事件=PreToolUse；需单独审核信任后执行/)
  assert.match(confirmation.detail, /Hook PreToolUse \[Bash\]（command）：command=`node hooks\/check\.js`；timeout=默认/)
  assert.match(confirmation.detail, /不支持 mcp:legacy：旧版 SSE 传输尚不支持/)
  assert.equal(confirmation.detail.includes('public-literal'), false, 'literal values stay out of confirmation text')

  const savedRecord = {
    id: 'review-tools@local',
    marketplace: 'local',
    packageName: 'review-tools',
    source: 'file:/plugins/cache/local/review-tools/1.2.0/aaaaaaaaaaaaaaaa',
    enabled: false,
    compatible: true,
    reason: null,
    manifest: inspection.manifest,
    compatibility: inspection.compatibility,
  }
  const enable = pluginActionConfirmation({ action: 'enable', pluginId: savedRecord.id }, savedRecord)
  assert.match(enable.detail, /当前组件：1 个技能、1 个 MCP server、1 个 hook handler、1 个不支持项/)
  assert.match(enable.detail, /当前执行面：MCP tools（stdio）：`node server\.js`/)
  assert.match(enable.detail, /当前执行面：Hooks：hooks\.json/)
  assert.equal(enable.detail.includes('public-literal'), false)

  assert.equal(requiresPluginActionConfirmation('remove'), true, 'removal requires main-owned confirmation')
  const remove = pluginActionConfirmation({ action: 'remove', pluginId: savedRecord.id, removeData: true }, savedRecord)
  assert.match(remove.detail, /动作：remove/)
  assert.match(remove.detail, /将删除插件缓存与 PLUGIN_DATA 数据目录/)
  assert.match(remove.detail, /确认后从插件列表移除该插件；缓存、PLUGIN_DATA 与凭据按上述范围处理/)
  assert.match(remove.detail, /可访问本机文件与网络/)
  assert.equal(remove.detail.includes('将移除该插件及其缓存/数据'), false)
  const keep = pluginActionConfirmation({ action: 'remove', pluginId: savedRecord.id }, savedRecord)
  assert.match(keep.detail, /PLUGIN_DATA 数据目录默认保留/)
  assert.match(keep.detail, /将清除已保存的 MCP 秘密引用与 OAuth 授权/)
  const keepCredentials = pluginActionConfirmation({ action: 'remove', pluginId: savedRecord.id, retainCredentials: true, removeData: true }, savedRecord)
  assert.match(keepCredentials.detail, /将保留已保存的 MCP 秘密引用与 OAuth 授权/)
})

test('plugin skills expose bounded reference files and persist withdrawal pins after disable', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-skill-files-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'skills', 'review', 'references'), { recursive: true })
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'skill-files', version: '1.0.0' }))
  await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review'))
  await writeFile(join(root, 'skills', 'review', 'references', 'checklist.md'), '# Checklist\n\n- verify tests\n')
  const trusted = createTrustedSkills()
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  let pin: ReturnType<typeof trusted.pin> | undefined
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const receipt = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(receipt.error, null)
    const skillRead = trusted.read('main', 'review')
    assert.deepEqual(skillRead.references, ['references/checklist.md'])
    assert.match(normalizedPath(skillRead.text), new RegExp(`Plugin root \\(read-only; scripts can be run with authorized tools\\): .*plugins/cache/local/skill-files/1\\.0\\.0/`))
    assert.equal(existsSync(join(skillRead.text.match(/Plugin root[^:]*: (.+)/)?.[1]?.trim() ?? '', 'skills', 'review', 'references', 'checklist.md')), true)
    const reference = trusted.read('main', 'review', 'references/checklist.md')
    assert.match(reference.text, /verify tests/)
    pin = trusted.pin('review')
    const record = manager.view().plugins[0]!
    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: record.id! }, authority({ expectedRecord: record }))
    assert.equal(disabled.error, null)
    assert.equal(trusted.isWithdrawn(pin), true)
    assert.equal(manager.view().withdrawnCapabilities?.[0]?.skills[0]?.name, 'review')
  } finally {
    await manager.close()
  }
  const reopened = await openPluginManager({ directory: base, trustedSkills: trusted })
  try {
    assert.equal(pin !== undefined && trusted.isWithdrawn(pin), true)
    assert.equal(reopened.view().plugins[0]?.enabled, false)
  } finally {
    await reopened.close()
  }
})

test('local Codex marketplace resolves a named plugin, preserves marketplace identity and rejects unsupported sources', async (context): Promise<void> => {
  const win = parseGitMarketplaceSource('C:\\local-repo#review-tools')
  assert.equal(win?.url, 'C:\\local-repo')
  assert.equal(win?.pluginName, 'review-tools')
  const winGit = parseGitMarketplaceSource('git:D:/local-repo#review-tools')
  assert.equal(winGit?.url, 'D:/local-repo')
  assert.equal(winGit?.pluginName, 'review-tools')

  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-marketplace-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const marketRoot = join(base, 'repo')
  await mkdir(join(marketRoot, '.agents', 'plugins'), { recursive: true })
  await writePlugin(join(marketRoot, 'plugins', 'review-tools'))
  await writeFile(
    join(marketRoot, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: 'local-example-plugins',
      interface: { displayName: 'Local Example' },
      plugins: [
        { name: 'review-tools', source: { source: 'local', path: './plugins/review-tools' }, category: 'Productivity' },
        { name: 'remote-helper', source: { source: 'npm', package: '@example/remote-helper' }, category: 'Productivity' },
      ],
    }),
  )
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await assert.rejects(manager.inspectSource(randomUUID(), marketRoot, authority()), /本地 marketplace；请使用/)
    const canonicalRoot = realpathSync.native(marketRoot)
    const unsupported = `marketplace:${canonicalRoot}#remote-helper`
    await assert.rejects(manager.inspectSource(randomUUID(), unsupported, authority()), /来源 npm 在当前版本尚未支持/)
    const source = `marketplace:${canonicalRoot}#review-tools`
    const inspection = await manager.inspectSource(randomUUID(), source, authority())
    assert.equal(inspection.id, 'review-tools@local-example-plugins')
    assert.equal(inspection.marketplace, 'local-example-plugins')
    assert.equal(inspection.kind, 'marketplace')
    assert.equal(inspection.source, source)
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]
    assert.equal(record?.id, 'review-tools@local-example-plugins')
    assert.equal(record?.source, source)
    assert.equal(
      normalizedPath(pluginCacheTarget(base, 'local-example-plugins', 'review-tools', '1.2.0', record?.contentDigest ?? '')).includes('/cache/local-example-plugins/review-tools/1.2.0/'),
      true,
    )

    await writeFile(join(marketRoot, 'plugins', 'review-tools', 'skills', 'review', 'SKILL.md'), skill('review', 'Marketplace update'))
    const updatedInspection = await manager.inspectSource(randomUUID(), record!.source, authority())
    assert.notEqual(updatedInspection.contentDigest, inspection.contentDigest)
    const updated = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: record!.id!, source: record!.source },
      authority({ expectedRecord: record!, expectedInspection: updatedInspection }),
    )
    assert.equal(updated.error, null)
    assert.equal(manager.view().plugins[0]?.id, 'review-tools@local-example-plugins')
  } finally {
    await manager.close()
  }
})

test('plugin with 25 skills disables and persists all withdrawal pins', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-many-skills-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'many-skills', version: '1.0.0' }))
  for (let index = 0; index < 25; index++) {
    const name = `skill-${index}`
    await mkdir(join(root, 'skills', name), { recursive: true })
    await writeFile(join(root, 'skills', name, 'SKILL.md'), skill(name, `Skill ${index}`))
  }
  const trusted = createTrustedSkills()
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    assert.equal(trusted.summaries('main').length, 25)
    const record = manager.view().plugins[0]!
    const pins = record.manifest.skills.map((name) => trusted.pin(name))
    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: record.id! }, authority({ expectedRecord: record }))
    assert.equal(disabled.error, null)
    assert.equal(manager.view().withdrawnCapabilities?.[0]?.skills.length, 25)
    assert.ok(pins.every((pin) => trusted.isWithdrawn(pin)))
  } finally {
    await manager.close()
  }
})

test('skill file byte limits reject multi-byte UTF-8 overflow', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-skill-bytes-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const trusted = createTrustedSkills()
  const cjk = '审'.repeat(20000)
  const cjkBig = '审'.repeat(22000)
  assert.throws(
    () => trusted.register('byte-skill', { description: 'Byte skill', version: '1.0.0', text: skill('byte-skill'), roles: ['main'], files: { 'references/big.md': cjkBig } }),
    /Invalid plugin skill/,
  )
  const root = join(base, 'plugin')
  await mkdir(join(root, 'skills', 'review', 'references'), { recursive: true })
  await writeFile(join(root, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'byte-plugin' }))
  await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review'))
  for (let index = 0; index < 5; index++) await writeFile(join(root, 'skills', 'review', 'references', `file-${index}.md`), cjk)
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  try {
    await assert.rejects(manager.inspectSource(randomUUID(), root, authority()), /技能附带文件超过限额/)
  } finally {
    await manager.close()
  }
})

test('marketplace rejects duplicate names, reserved names, manifest mismatch and cross-root binding', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-marketplace-guards-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const makeMarket = async (name: string, marketName: string, entries: unknown[]): Promise<string> => {
    const root = join(base, name)
    await mkdir(join(root, '.agents', 'plugins'), { recursive: true })
    await writePlugin(join(root, 'plugins', 'review-tools'))
    await writeFile(join(root, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({ name: marketName, plugins: entries }))
    return realpathSync.native(root)
  }
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const duplicate = await makeMarket('dup', 'dup-market', [
      { name: 'review-tools', source: { source: 'local', path: './plugins/review-tools' } },
      { name: 'review-tools', source: { source: 'local', path: './plugins/review-tools' } },
    ])
    await assert.rejects(manager.inspectSource(randomUUID(), `marketplace:${duplicate}#review-tools`, authority()), /重复的插件 name/)
    const reserved = await makeMarket('reserved', 'local', [{ name: 'review-tools', source: './plugins/review-tools' }])
    await assert.rejects(manager.inspectSource(randomUUID(), `marketplace:${reserved}#review-tools`, authority()), /保留名称/)
    const mismatch = await makeMarket('mismatch', 'mismatch-market', [{ name: 'alias', source: './plugins/review-tools' }])
    await assert.rejects(manager.inspectSource(randomUUID(), `marketplace:${mismatch}#alias`, authority()), /条目 name 与插件 manifest name 不一致/)

    const firstRoot = await makeMarket('first', 'shared-market', [{ name: 'review-tools', source: './plugins/review-tools' }])
    const secondRoot = await makeMarket('second', 'shared-market', [{ name: 'review-tools', source: './plugins/review-tools' }])
    const inspection = await manager.inspectSource(randomUUID(), `marketplace:${firstRoot}#review-tools`, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const other = await manager.inspectSource(randomUUID(), `marketplace:${secondRoot}#review-tools`, authority())
    const crossInstall = await manager.operate(randomUUID(), { action: 'install', source: other.source }, authority())
    assert.match(crossInstall.error?.message ?? '', /Marketplace 名称 shared-market 已绑定到其他根目录/)
  } finally {
    await manager.close()
  }
})

test('remove keeps PLUGIN_DATA by default and deletes it only with explicit removeData', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-data-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root)
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const dataDir = pluginDataDirectory(base, 'review-tools@local')
    await mkdir(dataDir, { recursive: true })
    await writeFile(join(dataDir, 'state.txt'), 'keep me')
    const record = manager.view().plugins[0]!
    const removed = await manager.operate(randomUUID(), { action: 'remove', pluginId: record.id! }, authority({ expectedRecord: record }))
    assert.equal(removed.error, null)
    assert.equal(existsSync(join(dataDir, 'state.txt')), true, 'default removal must preserve plugin data')

    const second = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(second.error, null)
    await mkdir(dataDir, { recursive: true })
    await writeFile(join(dataDir, 'state.txt'), 'delete me')
    const record2 = manager.view().plugins[0]!
    const removed2 = await manager.operate(randomUUID(), { action: 'remove', pluginId: record2.id!, removeData: true }, authority({ expectedRecord: record2 }))
    assert.equal(removed2.error, null)
    assert.equal(existsSync(dataDir), false, 'explicit removeData must delete PLUGIN_DATA')
  } finally {
    await manager.close()
  }
})

test('plugin MCP secret binding projects a secretRef and clears back to the packaged literal', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-mcp-secret-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, { mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'public-token', MODE: 'strict' } } }) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]!
    assert.equal(record.mcpSecretKeys, undefined)
    await manager.setMcpSecret(record.id!, 'tools', 'TOKEN', 'user-secret-value', 'memory')
    const configured = manager.view().plugins[0]!
    assert.deepEqual(configured.mcpSecretKeys, ['tools.TOKEN'])
    const secretServer = mcp.applied.at(-1)![0]!
    if (secretServer.transport !== 'stdio') throw new Error('expected stdio')
    assert.deepEqual(secretServer.env.TOKEN, { secretRef: (secretServer.env.TOKEN as { secretRef: string }).secretRef })
    assert.equal('value' in secretServer.env.TOKEN!, false)
    assert.equal(secretServer.env.MODE && 'value' in secretServer.env.MODE ? secretServer.env.MODE.value : '', 'strict')
    assert.equal(Object.values(mcp.secretWrites.at(-1)?.secrets ?? {}).includes('user-secret-value'), true)
    assert.equal(mcp.secretWrites.at(-1)?.persistence, 'memory')

    await manager.setMcpSecret(record.id!, 'tools', 'TOKEN', null)
    const cleared = manager.view().plugins[0]!
    assert.equal(cleared.mcpSecretKeys, undefined)
    const literalServer = mcp.applied.at(-1)![0]!
    if (literalServer.transport !== 'stdio') throw new Error('expected stdio')
    assert.deepEqual(literalServer.env.TOKEN, { value: 'public-token' })
    assert.equal(Object.values(mcp.secretWrites.at(-1)?.secrets ?? {})[0], null)

    await assert.rejects(manager.setMcpSecret(record.id!, 'tools', 'UNKNOWN', 'x'), /未声明该 MCP/)
    await assert.rejects(manager.setMcpSecret(record.id!, 'tools', 'TOKEN', ''), /秘密值无效/)
    await assert.rejects(manager.setMcpSecret(record.id!, 'tools', 'TOKEN', 'next', 'memory', undefined, 'b'.repeat(64)), /Plugin record changed during confirmation/)

    const confirmation = pluginMcpSecretConfirmation({ pluginName: 'review-tools', serverName: 'tools', key: 'TOKEN', clearing: false, protectedStorage: true })
    assert.match(confirmation.detail, /受保护存储/)
    assert.equal(confirmation.detail.includes('user-secret-value'), false)
  } finally {
    await manager.close()
  }
})

test('disabled plugin secret refs remain retained, re-enable restores the ref and update preserves dotted server names', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-mcp-secret-lifecycle-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, { mcp: mcpDocument({ 'docs.server': { type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'public-token' } } }) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]!
    await manager.setMcpSecret(record.id!, 'docs.server', 'TOKEN', 'rotated-secret', 'memory')
    const ref = (() => {
      const server = mcp.applied.at(-1)![0]!
      if (server.transport !== 'stdio') throw new Error('expected stdio')
      const binding = server.env.TOKEN
      if (!binding || !('secretRef' in binding)) throw new Error('expected secretRef')
      return binding.secretRef
    })()
    const rotated = manager.view().plugins[0]!
    assert.deepEqual(rotated.mcpSecretKeys, ['docs.server.TOKEN'])

    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: record.id! }, authority({ expectedRecord: rotated }))
    assert.equal(disabled.error, null)
    assert.equal(mcp.applied.at(-1)?.length, 0)
    assert.equal(mcp.retainedCalls.at(-1)?.includes(ref), true, 'disabled record must retain its secret ref so re-enable can resolve it')
    assert.equal(manager.view().plugins[0]?.mcpSecretKeys?.[0], 'docs.server.TOKEN')

    const reenabled = await manager.operate(randomUUID(), { action: 'enable', pluginId: record.id! }, authority({ expectedRecord: manager.view().plugins[0]! }))
    assert.equal(reenabled.error, null)
    const projected = mcp.applied.at(-1)![0]!
    if (projected.transport !== 'stdio') throw new Error('expected stdio')
    assert.deepEqual(projected.env.TOKEN, { secretRef: ref })

    await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review', 'Updated for dotted server secret'))
    const updatedInspection = await manager.inspectSource(randomUUID(), record.source, authority())
    const updated = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: record.id!, source: record.source },
      authority({ expectedRecord: manager.view().plugins[0]!, expectedInspection: updatedInspection }),
    )
    assert.equal(updated.error, null)
    const afterUpdate = manager.view().plugins[0]!
    assert.deepEqual(afterUpdate.mcpSecretKeys, ['docs.server.TOKEN'], 'update must preserve dotted server secret bindings')
    const afterServer = mcp.applied.at(-1)![0]!
    if (afterServer.transport !== 'stdio') throw new Error('expected stdio')
    assert.deepEqual(afterServer.env.TOKEN, { secretRef: ref })
  } finally {
    await manager.close()
  }
})

test('plugin MCP secrets are cleaned from the real MCP settings store on orphan and removal', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-secret-cleanup-'))
  context.after(() => rm(base, { recursive: true, force: true }))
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
  const store = await openMcpSettings(base, crypto, 'linux', () => {})
  const runtime = {
    view: (): McpSettings => ({ ...store.view(), connections: [], pluginServers: store.pluginServers(), pluginConnections: [] }),
    setPluginServers: async (servers: McpServer[], secrets?: Record<string, string | null>, persistence?: 'protected' | 'memory', retained?: readonly string[]): Promise<void> => {
      await store.replacePluginServers(servers, secrets, persistence, retained)
    },
  }
  const root = join(base, 'plugin')
  await writePlugin(root, { mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'public-token' } } }) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await manager.attachMcp(runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]!
    await manager.setMcpSecret(record.id!, 'tools', 'TOKEN', 'secret-value', 'memory')
    assert.equal(store.view().secretRefs.length, 1)
    await assert.rejects(
      store
        .resolve({
          serverName: 'tools',
          enabled: true,
          transport: 'stdio',
          command: 'node',
          args: ['server.js'],
          env: { TOKEN: { secretRef: store.view().secretRefs[0]! } },
          cwd: realpathSync.native(base),
        })
        .then(() => {
          throw new Error('should not resolve after remove')
        }),
    )

    const configured = manager.view().plugins[0]!
    const removed = await manager.operate(randomUUID(), { action: 'remove', pluginId: configured.id!, removeData: true }, authority({ expectedRecord: configured }))
    assert.equal(removed.error, null)
    assert.equal(store.view().secretRefs.length, 0, 'removing an enabled plugin must clean its MCP secret refs')
    assert.deepEqual(store.pluginServers(), [])

    // Disabled plugin update removing the secret-bearing key must also clean the retained ref.
    const second = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(second.error, null)
    const record2 = manager.view().plugins[0]!
    await manager.setMcpSecret(record2.id!, 'tools', 'TOKEN', 'secret-value', 'memory')
    const configured2 = manager.view().plugins[0]!
    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: configured2.id! }, authority({ expectedRecord: configured2 }))
    assert.equal(disabled.error, null)
    assert.equal(store.view().secretRefs.length, 1, 'disable retains the secret ref')
    await writeFile(join(root, 'mcp.json'), JSON.stringify(mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['server.js'], env: { MODE: 'strict' } } })))
    await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review', 'Update drops secret key'))
    const updatedInspection = await manager.inspectSource(randomUUID(), root, authority())
    const updated = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: record2.id!, source: record2.source },
      authority({ expectedRecord: manager.view().plugins[0]!, expectedInspection: updatedInspection }),
    )
    assert.equal(updated.error, null)
    assert.equal(manager.view().plugins[0]?.mcpSecretKeys, undefined)
    assert.equal(store.view().secretRefs.length, 0, 'updating away a disabled secret key must clean its ref')
  } finally {
    await manager.close()
    await store.close()
  }
})

test('unreferenced plugin_ secret refs are dropped instead of becoming orphans', async (context): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-mcp-orphan-secret-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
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
  const store = await openMcpSettings(directory, crypto, 'linux', () => {})
  try {
    await store.replacePluginServers([], { plugin_orphan: 'orphan-value' }, 'memory')
    assert.equal(store.view().secretRefs.includes('plugin_orphan'), false, 'a secret ref not referenced by any retained server must not remain')
  } finally {
    await store.close()
  }
})

test('plugin skills conflicting with user or workspace skills are skipped and reported', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-skill-conflict-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root)
  const trusted = createTrustedSkills()
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  let observed = new Set(['review'])
  let listener: () => void = () => {}
  let unsubscribed = false
  try {
    await manager.attachSkills(
      async () => observed,
      (notify) => {
        listener = notify
        return () => {
          unsubscribed = true
        }
      },
    )
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    assert.deepEqual(trusted.summaries('main'), [], 'a plugin skill shadowed by a filesystem skill must not register')
    const record = manager.view().plugins[0]!
    assert.ok((record.compatibility ?? []).some((item) => item.component === 'runtime:skills' && item.status === 'conflict' && /review/.test(item.message)))

    observed = new Set()
    listener()
    for (let attempt = 0; attempt < 50 && trusted.summaries('main').length === 0; attempt++) await new Promise<void>((resolve) => setTimeout(resolve, 5))
    assert.deepEqual(
      trusted.summaries('main').map((entry) => entry.name),
      ['review'],
      'clearing the filesystem conflict must register the plugin skill',
    )
    const resolved = manager.view().plugins[0]!
    assert.equal(
      (resolved.compatibility ?? []).some((item) => item.component === 'runtime:skills'),
      false,
      'resolved conflict must be removed from the report',
    )
  } finally {
    await manager.attachSkills(undefined)
    assert.equal(unsubscribed, true)
    await manager.close()
  }
})

test('interface local icon and logo assets are validated and embedded while remote or oversized assets are reported', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-assets-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'assets'), { recursive: true })
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
  await writeFile(join(root, 'assets', 'icon.png'), png)
  await mkdir(join(root, 'skills', 'review'), { recursive: true })
  await writeFile(
    join(root, 'plugin.json'),
    JSON.stringify({
      $schema: portableSchema,
      name: 'asset-demo',
      version: '1.0.0',
      extensions: {
        'com.openai': {
          interface: { displayName: 'Asset Demo', composerIcon: './assets/icon.png', logo: 'https://example.com/logo.png' },
        },
      },
    }),
  )
  await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review'))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.match(inspection.manifest.interface?.composerIconDataUrl ?? '', /^data:image\/png;base64,/)
    assert.equal(inspection.manifest.interface?.logoDataUrl, undefined)
    assert.ok((inspection.compatibility ?? []).some((item) => item.component === 'interface.logo' && item.status === 'ignored'))
  } finally {
    await manager.close()
  }

  const oversized = join(base, 'oversized')
  await mkdir(join(oversized, 'assets'), { recursive: true })
  await writeFile(
    join(oversized, 'plugin.json'),
    JSON.stringify({ $schema: portableSchema, name: 'oversized-asset', extensions: { 'com.openai': { interface: { composerIcon: './assets/big.png' } } } }),
  )
  await writeFile(join(oversized, 'assets', 'big.png'), Buffer.concat([png, Buffer.alloc(512 * 1024)]))
  const manager2 = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await assert.rejects(manager2.inspectSource(randomUUID(), oversized, authority()), /exceeds inspection limits/)
  } finally {
    await manager2.close()
  }
})

test('git-subdir marketplace entries clone into a content-addressed cache and install the subdirectory plugin', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-git-marketplace-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  await writePlugin(join(repo, 'plugins', 'review-tools'))
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
    }).trim()
  git('init', '--quiet', '-b', 'main')
  git('add', '.')
  git('commit', '--quiet', '-m', 'initial plugin')
  const sha = git('rev-parse', 'HEAD')
  const marketRoot = join(base, 'market')
  await mkdir(join(marketRoot, '.agents', 'plugins'), { recursive: true })
  await writeFile(
    join(marketRoot, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: 'git-example',
      plugins: [{ name: 'review-tools', source: { source: 'git-subdir', url: `file://${repo}`, path: './plugins/review-tools', ref: 'main' }, category: 'Productivity' }],
    }),
  )
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const source = `marketplace:${realpathSync.native(marketRoot)}#review-tools`
    const inspection = await manager.inspectSource(randomUUID(), source, authority())
    assert.equal(inspection.id, 'review-tools@git-example')
    assert.equal(inspection.kind, 'marketplace')
    assert.equal(inspection.marketplace, 'git-example')
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    assert.equal(existsSync(join(base, 'plugins', 'cache', 'git')), true)
    assert.equal(existsSync(join(base, 'plugins', 'cache', 'git', '.staging', 'leftover')), false)
    const cacheHasCommit = await import('node:fs').then(({ readdirSync }) => readdirSync(join(base, 'plugins', 'cache', 'git'), { recursive: true }).some((entry) => String(entry).includes(sha)))
    assert.equal(cacheHasCommit, true)
  } finally {
    await manager.close()
  }
})

test('packaged interface data URLs are ignored instead of bypassing local asset validation', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-asset-bypass-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'skills', 'review'), { recursive: true })
  await writeFile(
    join(root, 'plugin.json'),
    JSON.stringify({
      $schema: portableSchema,
      name: 'asset-bypass',
      version: '1.0.0',
      extensions: {
        'com.openai': {
          interface: { logoDataUrl: 'https://tracker.example/logo.svg', composerIconDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' },
        },
      },
    }),
  )
  await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review'))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal(inspection.manifest.interface?.logoDataUrl, undefined)
    assert.equal(inspection.manifest.interface?.composerIconDataUrl, undefined)
    assert.ok((inspection.compatibility ?? []).some((item) => item.component === 'interface.logoDataUrl' && item.status === 'ignored'))
    assert.ok((inspection.compatibility ?? []).some((item) => item.component === 'interface.composerIconDataUrl' && item.status === 'ignored'))
  } finally {
    await manager.close()
  }
})

test('receipts strip interface data URLs while plugin records keep them for detail rendering', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-receipt-assets-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await mkdir(join(root, 'assets'), { recursive: true })
  await mkdir(join(root, 'skills', 'review'), { recursive: true })
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')
  await writeFile(join(root, 'assets', 'icon.png'), png)
  await writeFile(
    join(root, 'plugin.json'),
    JSON.stringify({ $schema: portableSchema, name: 'receipt-assets', version: '1.0.0', extensions: { 'com.openai': { interface: { composerIcon: './assets/icon.png' } } } }),
  )
  await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review'))
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const inspectReceipt = await manager.operate(randomUUID(), { action: 'inspect', source: inspection.source }, authority())
    assert.match(inspectReceipt.inspection?.manifest.interface?.composerIconDataUrl ?? '', /^data:image\/png;base64,/, 'returned in-memory inspection receipt keeps the icon data URL')
    assert.equal(
      manager.view().operations.find((row) => row.operationId === inspectReceipt.operationId)?.inspection?.manifest.interface?.composerIconDataUrl,
      undefined,
      'persisted inspect receipt must strip data URLs',
    )

    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    assert.match(manager.view().plugins[0]?.manifest.interface?.composerIconDataUrl ?? '', /^data:image\/png;base64,/)
    const list = await manager.operate(randomUUID(), { action: 'list' }, authority())
    assert.match(list.plugins?.[0]?.manifest.interface?.composerIconDataUrl ?? '', /^data:image\/png;base64,/, 'returned list receipt keeps the record snapshot')
    const persistedList = manager.view().operations.find((row) => row.operationId === list.operationId)
    assert.equal(persistedList?.plugins?.[0]?.manifest.interface?.composerIconDataUrl, undefined, 'persisted list receipt must strip data URLs')
    assert.match(manager.view().plugins[0]?.manifest.interface?.composerIconDataUrl ?? '', /^data:image\/png;base64,/)
  } finally {
    await manager.close()
  }
})

test('filesystem skill observer failures are reported instead of silently treated as no conflicts', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-skill-observe-error-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root)
  const trusted = createTrustedSkills()
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  let fail = true
  let listener: () => void = () => {}
  try {
    await manager.attachSkills(
      async () => {
        if (fail) throw new Error('/private/secret/skill-root unreadable')
        return new Set()
      },
      (notify) => {
        listener = notify
        return () => {}
      },
    )
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]!
    const issue = (record.compatibility ?? []).find((item) => item.component === 'runtime:skills' && item.status === 'unsupported')
    assert.ok(issue && /观察失败/.test(issue.message))
    assert.equal(issue.message.includes('/private/secret/skill-root'), false, 'observer error details must not expose local paths')

    fail = false
    listener()
    for (let attempt = 0; attempt < 50 && (manager.view().plugins[0]?.compatibility ?? []).some((item) => item.component === 'runtime:skills'); attempt++)
      await new Promise<void>((resolve) => setTimeout(resolve, 5))
    assert.equal(
      (manager.view().plugins[0]?.compatibility ?? []).some((item) => item.component === 'runtime:skills'),
      false,
      'a later successful observation must clear the stale failure report',
    )
    assert.deepEqual(
      trusted.summaries('main').map((entry) => entry.name),
      ['review'],
    )
  } finally {
    await manager.close()
  }
})

test('v1 legacy records with stale manifest fields are discarded from the v2 store', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-legacy-residue-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const legacyRecord = {
    id: 'demo@legacy',
    marketplace: 'legacy',
    packageName: 'twilight-demo',
    source: 'file:/tmp/demo',
    enabled: true,
    compatible: true,
    reason: '历史兼容原因',
    manifest: {
      manifestVersion: 1,
      abiVersion: 1,
      id: 'demo',
      version: '1.0.0',
      platforms: ['darwin'],
      hostEntry: 'host.js',
      clientEntry: 'client.js',
      tools: ['t'],
      skills: ['s'],
      settings: [],
      resources: [],
    },
  }
  writeJsonFile(join(base, 'plugins', 'manager.json'), { snapshot: { state: { revision: 1, plugins: [legacyRecord], operations: [] }, version: 1 } })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    assert.deepEqual(manager.view().plugins, [])
  } finally {
    await manager.close()
  }
})

test('OAuth parser accepts discovery and CIMD metadata URLs and rejects incomplete configs', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-oauth-discovery-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const makeRoot = async (name: string, auth: unknown): Promise<string> => {
    const root = join(base, name)
    await writePlugin(root, { mcp: mcpDocument({ secure: { type: 'streamable-http', url: 'https://example.com/mcp', extensions: { 'com.openai': { auth } } } }) })
    return root
  }
  const discovery = await makeRoot('discovery', { type: 'oauth', discovery: true, client: { mode: 'dcr' } })
  const cimd = await makeRoot('cimd', {
    type: 'oauth',
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    client: { mode: 'cimd', clientId: 'https://client.example.com/metadata.json' },
  })
  const incomplete = await makeRoot('incomplete', { type: 'oauth', authorizationUrl: 'https://auth.example.com/authorize', client: { mode: 'provided', clientId: 'client' } })
  const badCimd = await makeRoot('bad-cimd', {
    type: 'oauth',
    authorizationUrl: 'https://auth.example.com/authorize',
    tokenUrl: 'https://auth.example.com/token',
    client: { mode: 'cimd', clientId: 'not-a-url' },
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    const discovered = await manager.inspectSource(randomUUID(), discovery, authority())
    const discoveredOAuth = discovered.manifest.mcpServers?.[0]?.oauth
    assert.equal(discoveredOAuth?.discovery, true)
    assert.equal(discoveredOAuth?.authorizationUrl, undefined)
    assert.equal(discoveredOAuth?.client.mode, 'dcr')
    const cimdInspection = await manager.inspectSource(randomUUID(), cimd, authority())
    assert.equal(cimdInspection.manifest.mcpServers?.[0]?.oauth?.client.mode, 'cimd')
    assert.equal(cimdInspection.manifest.mcpServers?.[0]?.oauth?.client.clientId, 'https://client.example.com/metadata.json')
    await assert.rejects(manager.inspectSource(randomUUID(), incomplete, authority()), /需要 authorizationUrl 与 tokenUrl，或声明 discovery/)
    await assert.rejects(manager.inspectSource(randomUUID(), badCimd, authority()), /CIMD clientId URL 无效/)
  } finally {
    await manager.close()
  }
})

test('bound plugin HTTP MCP servers preserve oauth config and plugin authScope', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-oauth-projection-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, {
    mcp: mcpDocument({
      secure: {
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        extensions: {
          'com.openai': {
            auth: {
              type: 'oauth',
              authorizationUrl: 'https://auth.example.com/authorize',
              tokenUrl: 'https://auth.example.com/token',
              client: { mode: 'provided', clientId: 'docs-client', tokenEndpointAuthMethod: 'none' },
              baseScopes: ['mcp:read'],
            },
          },
        },
      },
    }),
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const server = mcp.applied.at(-1)![0]!
    assert.equal(server.transport, 'streamable-http')
    if (server.transport !== 'streamable-http') throw new Error('expected HTTP server')
    assert.equal(server.oauth?.authorizationUrl, 'https://auth.example.com/authorize')
    assert.equal(server.oauth?.client.mode, 'provided')
    assert.equal(server.authScope, 'review-tools@local')
    const preview = await manager.previewMcpOAuth?.('review-tools@local', 'secure')
    assert.equal(preview?.resourceUrl, 'https://example.com/mcp')
    assert.equal(preview?.authorizationUrl, 'https://auth.example.com/authorize')
    assert.equal(preview?.tokenUrl, 'https://auth.example.com/token')
  } finally {
    await manager.close()
  }
})

test('remove clears MCP secrets and OAuth by default, and retains them only with explicit retainCredentials', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-remove-credentials-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, {
    mcp: mcpDocument({
      tools: { type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'public-token' } },
      secure: {
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        extensions: {
          'com.openai': {
            auth: { type: 'oauth', authorizationUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', client: { mode: 'provided', clientId: 'client' } },
          },
        },
      },
    }),
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]!
    await manager.setMcpSecret(record.id!, 'tools', 'TOKEN', 'secret-value', 'memory')
    const server = mcp.applied.at(-1)!.find((row) => row.serverName === 'tools')!
    if (server.transport !== 'stdio') throw new Error('expected stdio')
    const ref = server.env.TOKEN && 'secretRef' in server.env.TOKEN ? server.env.TOKEN.secretRef : ''
    assert.match(ref, /^plugin_/)

    const retained = await manager.operate(randomUUID(), { action: 'remove', pluginId: record.id!, retainCredentials: true }, authority({ expectedRecord: manager.view().plugins[0]! }))
    assert.equal(retained.error, null)
    assert.equal(
      mcp.oauthWrites.some((entry) => entry.serverName.includes('secure')),
      false,
      'retainCredentials must not clear OAuth tokens',
    )
    assert.equal(mcp.retainedCalls.at(-1)?.includes(ref), true, 'retained plugin secret ref must survive removal projection')

    // The retained secret reference survives a manager restart until explicitly cleared.
    await manager.close()
    const reopened = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
    const mcp2 = fakeMcp()
    try {
      await reopened.attachMcp(mcp2.runtime)
      assert.equal(mcp2.retainedCalls.at(-1)?.includes(ref), true)
    } finally {
      await reopened.close()
    }

    const manager2 = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
    try {
      await manager2.attachMcp(mcp.runtime)
      const inspection2 = await manager2.inspectSource(randomUUID(), root, authority())
      const installed2 = await manager2.operate(randomUUID(), { action: 'install', source: inspection2.source }, authority({ expectedInspection: inspection2 }))
      assert.equal(installed2.error, null)
      const record2 = manager2.view().plugins[0]!
      assert.deepEqual(record2.mcpSecretKeys, ['tools.TOKEN'], 'retained secret refs must rebind automatically on reinstall')
      const reinstalledServer = mcp.applied.at(-1)!.find((row) => row.serverName === 'tools')!
      if (reinstalledServer.transport !== 'stdio') throw new Error('expected stdio')
      assert.deepEqual(reinstalledServer.env.TOKEN, { secretRef: ref })
      const removed = await manager2.operate(randomUUID(), { action: 'remove', pluginId: record2.id! }, authority({ expectedRecord: manager2.view().plugins[0]! }))
      assert.equal(removed.error, null)
      assert.equal(mcp.oauthWrites.at(-1)?.serverName, 'review-tools@local\0secure')
      assert.equal(mcp.oauthWrites.at(-1)?.state, null)
      assert.equal(mcp.retainedCalls.at(-1)?.includes(ref), false, 'default removal must drop retained secret refs')
    } finally {
      await manager2.close()
    }
  } finally {
    await manager.close().catch((): void => {})
  }
})

test('updating a plugin clears OAuth credentials removed by the new manifest while keeping still-declared servers', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-oauth-update-cleanup-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  const oauthServer = {
    type: 'streamable-http',
    url: 'https://example.com/mcp',
    extensions: {
      'com.openai': { auth: { type: 'oauth', authorizationUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', client: { mode: 'provided', clientId: 'client' } } },
    },
  }
  await writePlugin(root, { mcp: mcpDocument({ secure: oauthServer }) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))).error, null)

    await writeFile(join(root, 'notes.txt'), 'still declares OAuth server')
    const keptInspection = await manager.inspectSource(randomUUID(), root, authority())
    const kept = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: 'review-tools@local', source: keptInspection.source },
      authority({ expectedRecord: manager.view().plugins[0]!, expectedInspection: keptInspection }),
    )
    assert.equal(kept.error, null)
    assert.equal(mcp.oauthWrites.length, 0, 'updates that keep an OAuth server declaration must not clear its credentials')

    await writePlugin(root, { mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['server.js'] } }) })
    const removedInspection = await manager.inspectSource(randomUUID(), root, authority())
    const removed = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: 'review-tools@local', source: removedInspection.source },
      authority({ expectedRecord: manager.view().plugins[0]!, expectedInspection: removedInspection }),
    )
    assert.equal(removed.error, null)
    assert.deepEqual(mcp.oauthWrites.at(-1), { serverName: 'review-tools@local\0secure', state: null })
  } finally {
    await manager.close()
  }
})

test('top-level Git marketplace selector clones pinned repository, records gitSha and prunes transient cache on reopen', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-git-top-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const repo = join(base, 'repo')
  await writePlugin(join(repo, 'plugins', 'review-tools'))
  await writeFile(join(repo, 'excluded-root-file.txt'), 'not needed')
  await mkdir(join(repo, '.agents', 'plugins'), { recursive: true })
  await writeFile(
    join(repo, '.agents', 'plugins', 'marketplace.json'),
    JSON.stringify({
      name: 'git-market',
      plugins: [
        { name: 'review-tools', source: './plugins/review-tools' },
        { name: 'wrong-name', source: './plugins/review-tools' },
      ],
    }),
  )
  const git = (...args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
    }).trim()
  git('init', '--quiet', '-b', 'main')
  git('add', '.')
  git('commit', '--quiet', '-m', 'git marketplace')
  const sha = git('rev-parse', 'HEAD')
  assert.equal(parseGitMarketplaceSource('owner/repo#review-tools')?.canonical, 'git:https://github.com/owner/repo.git#review-tools')
  assert.equal(parseGitMarketplaceSource('owner/repo@main#review-tools')?.canonical, 'git:https://github.com/owner/repo.git?ref=main#review-tools')
  assert.throws(() => parseGitMarketplaceSource('git:https://example.com/repo?ref=main&path=x#review-tools'), /仅支持 ref、sha 或 sparse/)
  assert.equal(parseGitMarketplaceSource('git:file:///repo?ref=main&sparse=plugins/review-tools#review-tools')?.sparse, 'plugins/review-tools')
  assert.throws(() => parseGitMarketplaceSource('git:file:///repo?sparse=../evil#review-tools'), /sparse 路径无效/)
  const source = `git:file://${repo}?ref=main#review-tools`
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await assert.rejects(manager.inspectSource(randomUUID(), `git:file://${repo}?ref=main#wrong-name`, authority()), /Marketplace 条目 name 与插件 manifest name 不一致/)
    assert.throws(() => parseGitMarketplaceSource('git:../repo#review-tools'), /Git marketplace 仅支持/)
    const inspection = await manager.inspectSource(randomUUID(), source, authority())
    assert.equal(inspection.id, 'review-tools@git-market')
    assert.equal(inspection.marketplace, 'git-market')
    assert.equal(inspection.kind, 'marketplace')
    assert.equal(inspection.source, source)
    assert.equal(inspection.gitSha, sha)
    const confirmation = pluginActionConfirmation({ action: 'install', source: inspection.source }, undefined, inspection)
    assert.match(confirmation.detail, new RegExp(`目标 Git commit：${sha}`))
    const installed = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(installed.error, null)
    const record = manager.view().plugins[0]!
    assert.equal(record.gitSha, sha)
    assert.equal(record.source, source)
    const sparseSource = `git:file://${repo}?ref=main&sparse=plugins/review-tools#review-tools`
    const sparseInspection = await manager.inspectSource(randomUUID(), sparseSource, authority())
    assert.equal(sparseInspection.source, parseGitMarketplaceSource(sparseSource)?.canonical)
    assert.equal(sparseInspection.gitSha, sha)
    const sparseKey = createHash('sha256').update(`file://${repo}\0plugins/review-tools`).digest('hex').slice(0, 24)
    const sparseRoot = join(base, 'plugins', 'cache', 'git', sparseKey, sha)
    assert.equal(existsSync(join(sparseRoot, 'excluded-root-file.txt')), false, 'sparse checkout must not materialize unrelated root files')
    assert.equal(existsSync(join(sparseRoot, 'plugins', 'review-tools', 'plugin.json')), true)
    assert.equal(existsSync(join(sparseRoot, '.agents', 'plugins', 'marketplace.json')), true)
    const repo2 = join(base, 'repo2')
    await writePlugin(join(repo2, 'plugins', 'review-tools'))
    await mkdir(join(repo2, '.agents', 'plugins'), { recursive: true })
    await writeFile(join(repo2, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({ name: 'git-market', plugins: [{ name: 'review-tools', source: './plugins/review-tools' }] }))
    execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: repo2 })
    execFileSync('git', ['add', '.'], { cwd: repo2 })
    execFileSync('git', ['commit', '--quiet', '-m', 'second'], {
      cwd: repo2,
      env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
    })
    const source2 = `git:file://${repo2}?ref=main#review-tools`
    const inspection2 = await manager.inspectSource(randomUUID(), source2, authority())
    const conflict = await manager.operate(randomUUID(), { action: 'install', source: inspection2.source }, authority({ expectedInspection: inspection2 }))
    assert.match(conflict.error?.message ?? '', /Marketplace 名称 git-market 已绑定到其他根目录/)
    await mkdir(join(base, 'plugins', 'cache', 'git', 'stale', 'deadbeef'), { recursive: true })
  } finally {
    await manager.close()
  }
  const reopened = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    assert.equal(await import('node:fs').then(({ existsSync }) => existsSync(join(base, 'plugins', 'cache', 'git', 'stale'))), false)
    assert.equal(reopened.view().plugins[0]?.gitSha, sha)
  } finally {
    await reopened.close()
  }
})

test('default removal clears historical retained OAuth keys when reinstall no longer declares the server', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-oauth-retained-history-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, {
    mcp: mcpDocument({
      secure: {
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        extensions: {
          'com.openai': {
            auth: { type: 'oauth', authorizationUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', client: { mode: 'provided', clientId: 'client' } },
          },
        },
      },
    }),
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const firstInspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: firstInspection.source }, authority({ expectedInspection: firstInspection }))).error, null)
    const first = manager.view().plugins[0]!
    assert.equal((await manager.operate(randomUUID(), { action: 'remove', pluginId: first.id!, retainCredentials: true }, authority({ expectedRecord: first }))).error, null)
    assert.equal(mcp.oauthWrites.length, 0)
    await writePlugin(root, { mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['server.js'] } }) })
    const secondInspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: secondInspection.source }, authority({ expectedInspection: secondInspection }))).error, null)
    const second = manager.view().plugins[0]!
    assert.equal((await manager.operate(randomUUID(), { action: 'remove', pluginId: second.id! }, authority({ expectedRecord: second }))).error, null)
    assert.deepEqual(mcp.oauthWrites.at(-1), { serverName: 'review-tools@local\0secure', state: null })
    const saved = JSON.parse(await readFile(join(base, 'plugins', 'manager.json'), 'utf8')) as { snapshot: { state: { retainedOAuthOwners?: Record<string, string> } } }
    assert.equal(saved.snapshot.state.retainedOAuthOwners, undefined)
  } finally {
    await manager.close()
  }
})

test('plugin cache target sanitizes dot-only version segments', (): void => {
  const base = '/tmp/twilight-cache-root'
  const pluginRoot = join(base, 'plugins', 'cache', 'local', 'demo')
  for (const version of ['..', '.', '...', '../escape', '.hidden']) {
    const target = pluginCacheTarget(base, 'local', 'demo', version, 'a'.repeat(64))
    assert.equal(target.startsWith(`${pluginRoot}${sep}`), true, `cache target must stay inside the plugin directory: ${target}`)
    assert.equal(normalizedPath(target).includes('/../'), false)
  }
})

test('plugin MCP projection validates before saving and tolerates persisted bad servers during attach', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-mcp-projection-'))
  context.after(() => rm(base, { recursive: true, force: true }))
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
  const store = await openMcpSettings(base, crypto, 'linux', () => {})
  const runtime = {
    view: (): McpSettings => ({ ...store.view(), connections: [], pluginServers: store.pluginServers(), pluginConnections: [] }),
    setPluginServers: async (servers: McpServer[], secrets?: Record<string, string | null>, persistence?: 'protected' | 'memory', retained?: readonly string[]): Promise<void> => {
      await store.replacePluginServers(servers, secrets, persistence, retained)
    },
  }
  const root = join(base, 'plugin')
  await writePlugin(root, { mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['server.js'], cwd: './missing' } }) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await manager.attachMcp(runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    const rejected = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.notEqual(rejected.error, null)
    assert.match(rejected.error?.message ?? '', /插件 MCP server 配置无效/)
    assert.equal(manager.view().plugins.length, 0, 'rejected projection must not persist an installed record')
    assert.deepEqual(store.pluginServers(), [])
    assert.equal(existsSync(pluginCacheTarget(base, 'local', 'review-tools', '1.2.0', inspection.contentDigest!)), false, 'rejected projection must clean newly materialized cache')
    assert.equal(existsSync(pluginDataDirectory(base, inspection.id!)), false, 'rejected projection must clean newly created plugin data directory')

    // A record that was saved without MCP attached must not break later profile activation.
    await manager.attachMcp(undefined)
    const accepted = await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))
    assert.equal(accepted.error, null)
    await manager.attachMcp(runtime)
    const restored = manager.view().plugins[0]!
    assert.ok((restored.compatibility ?? []).some((entry) => entry.component === 'runtime:mcp:tools' && /工作目录/.test(entry.message)))
    assert.deepEqual(store.pluginServers(), [])
  } finally {
    await manager.close()
    await store.close()
  }
})

test('retained credentials summary is exposed and cleared only for uninstalled plugins without leaking refs', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-retained-clear-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, {
    mcp: mcpDocument({
      tools: { type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'public-token' } },
      secure: {
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        extensions: {
          'com.openai': {
            auth: { type: 'oauth', authorizationUrl: 'https://auth.example.com/authorize', tokenUrl: 'https://auth.example.com/token', client: { mode: 'provided', clientId: 'client' } },
          },
        },
      },
    }),
  })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  const mcp = fakeMcp()
  try {
    await manager.attachMcp(mcp.runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))).error, null)
    const record = manager.view().plugins[0]!
    await manager.setMcpSecret(record.id!, 'tools', 'TOKEN', 'secret-value', 'memory')
    const server = mcp.applied.at(-1)!.find((row) => row.serverName === 'tools')!
    if (server.transport !== 'stdio') throw new Error('expected stdio')
    const ref = server.env.TOKEN && 'secretRef' in server.env.TOKEN ? server.env.TOKEN.secretRef : ''
    assert.match(ref, /^plugin_/)

    const activeClear = await manager.operate(randomUUID(), { action: 'clear-retained-credentials', pluginId: record.id! }, authority({ expectedRecord: record }))
    assert.match(activeClear.error?.message ?? '', /仍在安装|先卸载/)
    assert.equal(manager.view().retainedCredentials, undefined)

    const retained = await manager.operate(randomUUID(), { action: 'remove', pluginId: record.id!, retainCredentials: true }, authority({ expectedRecord: manager.view().plugins[0]! }))
    assert.equal(retained.error, null)
    assert.deepEqual(manager.view().retainedCredentials, [{ pluginId: record.id!, secretRefCount: 1, oauthKeyCount: 1 }])
    assert.equal(mcp.oauthWrites.length, 0)
    assert.equal(mcp.retainedCalls.at(-1)?.includes(ref), true)

    await manager.close()
    const reopened = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
    const mcp2 = fakeMcp()
    try {
      await reopened.attachMcp(mcp2.runtime)
      assert.deepEqual(reopened.view().retainedCredentials, [{ pluginId: record.id!, secretRefCount: 1, oauthKeyCount: 1 }], 'retained credential summaries must persist across restart')
      const cleared = await reopened.operate(randomUUID(), { action: 'clear-retained-credentials', pluginId: record.id! }, authority())
      assert.equal(cleared.error, null)
      assert.equal(cleared.changed, true)
      assert.equal(reopened.view().retainedCredentials, undefined)
      assert.equal(mcp2.oauthWrites.length, 1)
      assert.equal(mcp2.oauthWrites[0]?.state, null)
      assert.match(mcp2.oauthWrites[0]?.serverName ?? '', /secure/)
      assert.equal(mcp2.retainedCalls.at(-1)?.includes(ref), false, 'cleared refs must no longer count toward retained secret projections')
    } finally {
      await reopened.close()
    }
    const after = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
    try {
      await after.attachMcp(fakeMcp().runtime)
      assert.equal(after.view().retainedCredentials, undefined, 'cleared retained credentials must stay cleared after restart')
    } finally {
      await after.close()
    }
  } finally {
    await manager.close().catch((): void => {})
  }

  const confirmation = pluginActionConfirmation({ action: 'clear-retained-credentials', pluginId: 'review-tools@local' }, undefined, undefined, { secretRefCount: 2, oauthKeyCount: 1 })
  assert.equal(requiresPluginActionConfirmation('clear-retained-credentials'), true)
  assert.match(confirmation.detail, /动作：clear-retained-credentials/)
  assert.match(confirmation.detail, /review-tools@local/)
  assert.match(confirmation.detail, /保留的 MCP 秘密引用数量：2/)
  assert.match(confirmation.detail, /保留的 OAuth 授权数量：1/)
  assert.match(confirmation.detail, /不影响当前已安装的插件/)
  assert.equal(confirmation.detail.includes('plugin_'), false)
})

test('orphan plugin cache snapshots are pruned on open, update and remove while referenced caches remain', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-cache-gc-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root)
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  let cacheRoot: string | undefined
  let newCacheRoot: string | undefined
  try {
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))).error, null)
    const record = manager.view().plugins[0]!
    cacheRoot = pluginCacheTarget(base, 'local', 'review-tools', '1.2.0', record.contentDigest!)
    assert.equal(existsSync(cacheRoot), true)
  } finally {
    await manager.close()
  }
  const cacheBase = join(base, 'plugins', 'cache')
  const orphan = join(cacheBase, 'local', 'orphan', '1.0.0', 'aaaaaaaaaaaaaaaa')
  await mkdir(orphan, { recursive: true })
  await writeFile(join(orphan, 'marker.txt'), 'orphan')
  const outsideDirectory = join(base, 'outside')
  await mkdir(outsideDirectory, { recursive: true })
  await writeFile(join(outsideDirectory, 'keep.txt'), 'keep')
  const linkedSnapshot = join(cacheBase, 'local', 'linked', '1.0.0', 'bbbbbbbbbbbbbbbb')
  await mkdir(join(cacheBase, 'local', 'linked', '1.0.0'), { recursive: true })
  await symlink(outsideDirectory, linkedSnapshot)

  const reopened = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    assert.equal(existsSync(orphan), false, 'open must remove unreferenced cache snapshots')
    assert.equal(existsSync(cacheRoot!), true, 'referenced enabled snapshots must remain')
    assert.equal(existsSync(join(outsideDirectory, 'keep.txt')), true, 'symlinked cache entries must not follow outside roots')
    assert.equal(existsSync(linkedSnapshot), true, 'symlinked cache entries are skipped rather than followed')

    const orphanBeforeUpdate = join(cacheBase, 'local', 'orphan-update', '1.0.0', 'cccccccccccccccc')
    await mkdir(orphanBeforeUpdate, { recursive: true })
    await writeFile(join(orphanBeforeUpdate, 'marker.txt'), 'orphan')
    await writeFile(join(root, 'plugin.json'), JSON.stringify({ $schema: portableSchema, name: 'review-tools', version: '1.3.0' }))
    const updatedInspection = await reopened.inspectSource(randomUUID(), root, authority())
    const update = await reopened.operate(
      randomUUID(),
      { action: 'update', pluginId: 'review-tools@local', source: updatedInspection.source },
      authority({ expectedRecord: reopened.view().plugins[0]!, expectedInspection: updatedInspection }),
    )
    assert.equal(update.error, null)
    const updatedRecord = reopened.view().plugins[0]!
    newCacheRoot = pluginCacheTarget(base, 'local', 'review-tools', '1.3.0', updatedRecord.contentDigest!)
    assert.equal(existsSync(newCacheRoot!), true)
    assert.equal(existsSync(cacheRoot!), false, 'update must prune the old snapshot')
    assert.equal(existsSync(orphanBeforeUpdate), false, 'post-update GC must remove unrelated orphan snapshots')
    const disabled = await reopened.operate(randomUUID(), { action: 'disable', pluginId: updatedRecord.id! }, authority({ expectedRecord: updatedRecord }))
    assert.equal(disabled.error, null)
  } finally {
    await reopened.close()
  }
  const disabledReopened = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    assert.equal(existsSync(newCacheRoot!), true, 'disabled record cache remains referenced')
    const disabledRecord = disabledReopened.view().plugins[0]!
    assert.equal(disabledRecord.enabled, false)
    const removed = await disabledReopened.operate(randomUUID(), { action: 'remove', pluginId: disabledRecord.id! }, authority({ expectedRecord: disabledRecord }))
    assert.equal(removed.error, null)
    assert.equal(existsSync(newCacheRoot!), false, 'remove must delete the plugin cache')
  } finally {
    await disabledReopened.close()
  }
})

test('active session skill catalog reflects install/update/disable at the next model step without rewriting loaded bodies', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-live-skills-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root)
  await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review', 'Review v1'))
  const trusted = createTrustedSkills()
  const registry = createToolRegistry()
  const manager = await openPluginManager({ directory: base, trustedSkills: trusted })
  const signal = new AbortController().signal
  try {
    const pinned = initialCapabilities('main', false, trusted, false, registry)
    assert.deepEqual(pinned.skills, [])
    let contextMessages: AgentMessage[] = [{ role: 'user', content: 'Start task', timestamp: Date.now() } as AgentMessage]
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))).error, null)
    let capabilities = refreshCapabilityCatalog(pinned, 'main', trusted, registry, { skills: trusted.summaries('main'), complete: true, diagnostics: [] })
    let prepared = await prepareSkillContext(trusted, 'main', capabilities, contextMessages, () => undefined, signal)
    assert.equal(prepared.capabilities.skills.find((entry) => entry.name === 'review')?.description, 'Review v1')
    const firstCatalog = prepared.context.findLast(
      (message) => message.role === 'user' && 'source' in message && message.source && typeof message.source === 'object' && 'kind' in message.source && message.source.kind === 'skill-catalog',
    )
    assert.ok(firstCatalog && typeof firstCatalog.content === 'string' && firstCatalog.content.includes('Review v1'))
    const body = await trusted.read('main', 'review')
    const loadedMessage = {
      role: 'user',
      content: JSON.stringify({ guidance: 'Task guidance only', ...body }),
      timestamp: Date.now(),
      source: { kind: 'skill-invocation', inputId: 'input-1', name: 'review', hash: body.summary.hash },
    } as AgentMessage
    contextMessages = [...prepared.context, loadedMessage]
    capabilities = prepared.capabilities

    await writeFile(join(root, 'skills', 'review', 'SKILL.md'), skill('review', 'Review v2'))
    const updatedInspection = await manager.inspectSource(randomUUID(), root, authority())
    const updated = await manager.operate(
      randomUUID(),
      { action: 'update', pluginId: 'review-tools@local', source: updatedInspection.source },
      authority({ expectedRecord: manager.view().plugins[0]!, expectedInspection: updatedInspection }),
    )
    assert.equal(updated.error, null)
    capabilities = refreshCapabilityCatalog(capabilities, 'main', trusted, registry, { skills: trusted.summaries('main'), complete: true, diagnostics: [] })
    prepared = await prepareSkillContext(trusted, 'main', capabilities, contextMessages, () => undefined, signal)
    assert.equal(prepared.capabilities.skills.find((entry) => entry.name === 'review')?.description, 'Review v2')
    const latestCatalog = prepared.context.findLast(
      (message) => message.role === 'user' && 'source' in message && message.source && typeof message.source === 'object' && 'kind' in message.source && message.source.kind === 'skill-catalog',
    )
    assert.ok(latestCatalog && typeof latestCatalog.content === 'string' && latestCatalog.content.includes('Review v2'))
    assert.ok(prepared.context.includes(loadedMessage), 'already loaded skill bodies must remain in transcript history without retroactive replacement')
    assert.equal(
      prepared.context.filter(
        (message) => message.role === 'user' && 'source' in message && message.source && typeof message.source === 'object' && 'kind' in message.source && message.source.kind === 'skill-catalog',
      ).length,
      2,
    )

    const pin = trusted.pin('review')
    capabilities = prepared.capabilities
    contextMessages = prepared.context
    const currentRecord = manager.view().plugins[0]!
    const disabled = await manager.operate(randomUUID(), { action: 'disable', pluginId: currentRecord.id! }, authority({ expectedRecord: currentRecord }))
    assert.equal(disabled.error, null)
    assert.equal(trusted.isWithdrawn(pin), true, 'disable must persist withdrawal for capability pin checks')
    capabilities = refreshCapabilityCatalog(capabilities, 'main', trusted, registry)
    assert.equal(
      capabilities.skills.some((entry) => entry.name === 'review'),
      false,
    )
    prepared = await prepareSkillContext(trusted, 'main', capabilities, contextMessages, () => undefined, signal)
    const withdrawnCatalog = prepared.context.findLast(
      (message) => message.role === 'user' && 'source' in message && message.source && typeof message.source === 'object' && 'kind' in message.source && message.source.kind === 'skill-catalog',
    )
    assert.ok(withdrawnCatalog && typeof withdrawnCatalog.content === 'string' && withdrawnCatalog.content.includes('"entries":[]'))
    assert.throws(() => trusted.read('main', 'review'), /Skill or reference|unavailable/i)
    assert.ok(prepared.context.includes(loadedMessage), 'loaded bodies remain visible even after the skill is withdrawn from the live catalog')
  } finally {
    await manager.close()
  }
})

test('plugin cache GC failure does not block manager open', async (context): Promise<void> => {
  const invalidBase = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-cache-gc-failure-'))
  context.after(() => rm(invalidBase, { recursive: true, force: true }))
  await mkdir(join(invalidBase, 'plugins'), { recursive: true })
  await writeFile(join(invalidBase, 'plugins', 'cache'), 'not a directory')
  const opened = await openPluginManager({ directory: invalidBase, trustedSkills: createTrustedSkills() })
  try {
    assert.deepEqual(opened.view().plugins, [])
    assert.equal(existsSync(join(invalidBase, 'plugins', 'cache')), true)
  } finally {
    await opened.close()
  }
})

test('plugin MCP projection rejects aggregate overflow before saving and does not fail attach', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-mcp-aggregate-'))
  context.after(() => rm(base, { recursive: true, force: true }))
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
  const store = await openMcpSettings(base, crypto, 'linux', () => {})
  const runtime = {
    view: (): McpSettings => ({ ...store.view(), connections: [], pluginServers: store.pluginServers(), pluginConnections: [] }),
    setPluginServers: async (servers: McpServer[], secrets?: Record<string, string | null>, persistence?: 'protected' | 'memory', retained?: readonly string[]): Promise<void> => {
      await store.replacePluginServers(servers, secrets, persistence, retained)
    },
  }
  const servers = (prefix: string): Record<string, unknown> =>
    Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`${prefix}-${index}`, { type: 'stdio', command: 'node', args: ['server.js'] }]))
  const firstRoot = join(base, 'first')
  const secondRoot = join(base, 'second')
  await writePlugin(firstRoot, { name: 'many-first', skillName: 'many-first', mcp: mcpDocument(servers('first')) })
  await writePlugin(secondRoot, { name: 'many-second', skillName: 'many-second', mcp: mcpDocument(servers('second')) })
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await manager.attachMcp(runtime)
    const firstInspection = await manager.inspectSource(randomUUID(), firstRoot, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: firstInspection.source }, authority({ expectedInspection: firstInspection }))).error, null)
    assert.equal(store.pluginServers().length, 20)
    const secondInspection = await manager.inspectSource(randomUUID(), secondRoot, authority())
    const overflow = await manager.operate(randomUUID(), { action: 'install', source: secondInspection.source }, authority({ expectedInspection: secondInspection }))
    assert.match(overflow.error?.message ?? '', /MCP server 数量超过 32 项上限/)
    assert.deepEqual(
      manager.view().plugins.map((plugin) => plugin.id),
      ['many-first@local'],
    )
    assert.equal(store.pluginServers().length, 20)
    await manager.attachMcp(runtime)
    assert.equal(manager.view().plugins.length, 1)
  } finally {
    await manager.close()
    await store.close()
  }
})

test('strict MCP secret projection failure rolls back the plugin record', async (context): Promise<void> => {
  const base = await mkdtemp(join(tmpdir(), 'TwilightHarness-agent-plugin-mcp-secret-rollback-'))
  context.after(() => rm(base, { recursive: true, force: true }))
  const root = join(base, 'plugin')
  await writePlugin(root, { mcp: mcpDocument({ tools: { type: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: 'public-token' } } }) })
  const applied: McpServer[][] = []
  const runtime = {
    view: (): McpSettings => ({ revision: 1, servers: [], secretRefs: [], protectedStorage: false, connections: [] }),
    setPluginServers: async (servers: McpServer[], secrets?: Record<string, string | null>): Promise<void> => {
      if (secrets && Object.keys(secrets).length) throw new Error('secret store failed')
      applied.push(servers)
    },
  }
  const manager = await openPluginManager({ directory: base, trustedSkills: createTrustedSkills() })
  try {
    await manager.attachMcp(runtime)
    const inspection = await manager.inspectSource(randomUUID(), root, authority())
    assert.equal((await manager.operate(randomUUID(), { action: 'install', source: inspection.source }, authority({ expectedInspection: inspection }))).error, null)
    const record = manager.view().plugins[0]!
    const appliedBefore = applied.length
    await assert.rejects(manager.setMcpSecret(record.id!, 'tools', 'TOKEN', 'secret-value', 'memory'), /secret store failed/)
    assert.equal(manager.view().plugins[0]?.mcpSecretKeys, undefined, 'failed strict projection must restore the previous record')
    assert.equal(applied.length, appliedBefore, 'failed strict projection must not leave a projected secret update')
  } finally {
    await manager.close()
  }
})
