/**
 * Plugin manager v2: Agent Plugins portable/Codex packages, immutable cache, skills and MCP projection.
 * No third-party JavaScript or renderer client code is loaded into the host process.
 */
import { canonicalJson, createChangeNotifier, createSerialQueue, parseDto } from '@workspace/shared/common'
import {
  mcpLimits,
  type ToolCapabilityPin,
  PluginActionSchema,
  PluginReceiptSchema,
  PluginStateSchema,
  PluginRecordSchema,
  type McpServer,
  type PluginMcpServer,
  type PluginAction,
  type PluginInspection,
  type PluginManagerView,
  type PluginManifest,
  type PluginReceipt,
  type PluginRecord,
  type PluginState,
  type PluginCatalog,
  type PluginHookDiagnostic,
  type PluginRetainedCredential,
} from '@workspace/shared/capabilities'
import { clearOAuthAuthorization, resolveMcpOAuthConfig, runOAuthAuthorization } from '../../capabilities/mcp/mcp-oauth.ts'
import { validatePluginMcpServers } from '../../capabilities/mcp/mcp-settings.ts'
import { createHookRuntimeScope, isPluginHookTrustCurrent, manifestHookHash, runPluginHooks, type PluginHookDiagnostic as HookDiagnosticEvent } from './plugin-hooks.ts'
import type { DurableStore } from '../../storage/durable-store.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import type { TrustedSkills } from '../skills/trusted-skills.ts'
import { lstatSync, realpathSync } from 'node:fs'
import { access, lstat, mkdir, readdir, rm, rmdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import {
  bindPluginMcpServer,
  inspectLocalAgentPlugin,
  materializeAgentPlugin,
  pluginCacheTarget,
  pluginDataDirectory,
  pluginMcpSecretRef,
  type InspectedAgentPlugin,
  type ParsedAgentPlugin,
} from './agent-plugin-package.ts'
import type { McpPluginRuntime, PluginOperationAuthority, PluginManager } from './plugin-manager-types.ts'
import {
  hasLocalMarketplaceCatalog,
  parseGitMarketplaceSource,
  parseMarketplaceSource,
  pruneGitMarketplaceCache,
  resolveGitMarketplacePlugin,
  resolveMarketplacePlugin,
} from './agent-plugin-marketplace.ts'

export type { PluginManager, PluginOperationAuthority } from './plugin-manager-types.ts'

export interface OpenPluginManagerOptions {
  directory: string
  trustedSkills?: TrustedSkills
  openExternal?: (url: string) => Promise<void>
}

interface CachedParsedPlugin {
  size: number
  parsed: ParsedAgentPlugin
}

interface PluginManagerState {
  directory: string
  trustedSkills: TrustedSkills
  store: DurableStore<PluginState>
  queue: ReturnType<typeof createSerialQueue>
  running: Map<string, { abort: AbortController; work: Promise<unknown>; request: PluginAction; kind: 'operate' | 'inspect' }>
  listeners: ReturnType<typeof createChangeNotifier>
  closed: boolean
  skillReleases: Map<string, (() => void)[]>
  parsedCache: Map<string, CachedParsedPlugin>
  parsedCacheBytes: number
  mcpRuntime?: McpPluginRuntime | undefined
  mcpAppliedSignature?: string | undefined
  mcpRetainedSignature?: string | undefined
  externalSkillNames?: (() => Promise<Set<string>>) | undefined
  externalSkillUnsubscribe?: (() => void) | undefined
  openExternal?: ((url: string) => Promise<void>) | undefined
  externalSkillRefreshPending?: boolean | undefined
  hookScope: ReturnType<typeof createHookRuntimeScope>
  hookDiagnostics: Map<string, PluginHookDiagnostic>
  hookDiagnosticsPersistScheduled: boolean
  hookDiagnosticsDirty: boolean
}

const maxParsedCacheBytes = 32 * 1024 * 1024

const runtimeIssuePrefix = 'runtime:'
const pluginIdOf = (record: PluginRecord): string => record.id
const pluginName = (record: PluginRecord): string => record.manifest.name ?? record.manifest.id
const parseSecretKeyId = (value: string): { serverName: string; key: string } | undefined => {
  const dot = value.lastIndexOf('.')
  return dot <= 0 || dot === value.length - 1 ? undefined : { serverName: value.slice(0, dot), key: value.slice(dot + 1) }
}
const nameOf = (manifest: PluginManifest): string => manifest.name ?? manifest.id

const isLegacyTwilightManifest = (manifest: unknown): boolean => {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false
  const shape = manifest as Record<string, unknown>
  return (
    shape.manifestVersion !== 2 ||
    (shape.format !== 'portable' && shape.format !== 'legacy-codex') ||
    shape.abiVersion !== undefined ||
    shape.hostEntry !== undefined ||
    shape.clientEntry !== undefined ||
    shape.hotReload !== undefined ||
    shape.tools !== undefined ||
    shape.settings !== undefined ||
    shape.resources !== undefined ||
    shape.platforms !== undefined
  )
}

const isLegacyTwilightRecord = (entry: unknown): boolean => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
  const record = entry as Record<string, unknown>
  return record.legacy === true || record.marketplace === 'legacy' || 'pendingBuilds' in record || isLegacyTwilightManifest(record.manifest)
}

const hasLegacyCatalogEntries = (catalog: unknown): boolean => {
  if (!Array.isArray(catalog)) return false
  return catalog.some((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const row = entry as Record<string, unknown>
    return 'clientEntry' in row || 'settings' in row || 'resources' in row || 'settingSchemas' in row
  })
}

const hasLegacyOperationShape = (entry: unknown): boolean => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
  const operation = entry as Record<string, unknown>
  const request = operation.request && typeof operation.request === 'object' && !Array.isArray(operation.request) ? (operation.request as Record<string, unknown>) : undefined
  const inspection = operation.inspection && typeof operation.inspection === 'object' && !Array.isArray(operation.inspection) ? (operation.inspection as Record<string, unknown>) : undefined
  return (
    request?.action === 'approve-builds' ||
    'builds' in (request ?? {}) ||
    operation.stage === 'build' ||
    'packageResult' in operation ||
    'pendingBuilds' in operation ||
    isLegacyTwilightManifest(inspection?.manifest) ||
    (Array.isArray(operation.plugins) && operation.plugins.some(isLegacyTwilightRecord)) ||
    hasLegacyCatalogEntries(operation.active)
  )
}

const canonicalPluginId = (manifest: unknown, marketplace: unknown): string | undefined => {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return undefined
  const shape = manifest as Record<string, unknown>
  const name = typeof shape.name === 'string' && shape.name ? shape.name : typeof shape.id === 'string' && shape.id ? shape.id : undefined
  if (!name) return undefined
  return `${name}@${typeof marketplace === 'string' && marketplace ? marketplace : 'local'}`
}

const normalizeRecordIdentity = (entry: unknown): unknown => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
  const record = entry as Record<string, unknown>
  if (typeof record.id === 'string' && record.id) return record
  const id = canonicalPluginId(record.manifest, record.marketplace)
  return id ? { ...record, id } : record
}

const normalizeOperationIdentity = (entry: unknown): unknown => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
  const operation = entry as Record<string, unknown>
  const inspection =
    operation.inspection && typeof operation.inspection === 'object' && !Array.isArray(operation.inspection)
      ? (() => {
          const raw = operation.inspection as Record<string, unknown>
          if (typeof raw.id === 'string' && raw.id) return raw
          const id = canonicalPluginId(raw.manifest, raw.marketplace)
          return id ? { ...raw, id } : raw
        })()
      : operation.inspection
  const plugins = Array.isArray(operation.plugins) ? operation.plugins.map(normalizeRecordIdentity) : operation.plugins
  return {
    ...operation,
    ...(inspection !== undefined ? { inspection } : {}),
    ...(plugins !== undefined ? { plugins } : {}),
  }
}

const normalizeState = (value: unknown): PluginState => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid plugin state')
  const raw = value as Record<string, unknown>
  // v2 is the only supported plugin contract; legacy Twilight v1 records/receipts are discarded on load.
  const plugins = (Array.isArray(raw.plugins) ? raw.plugins : []).filter((entry) => !isLegacyTwilightRecord(entry)).map(normalizeRecordIdentity)
  const operations = (Array.isArray(raw.operations) ? raw.operations : []).filter((entry) => !hasLegacyOperationShape(entry)).map(normalizeOperationIdentity)
  const candidate = {
    revision: typeof raw.revision === 'number' ? raw.revision : 0,
    schemaVersion: 2,
    plugins,
    operations,
    ...(raw.marketplaces && typeof raw.marketplaces === 'object' && !Array.isArray(raw.marketplaces) ? { marketplaces: raw.marketplaces } : {}),
    ...(Array.isArray(raw.withdrawnCapabilities) ? { withdrawnCapabilities: raw.withdrawnCapabilities } : {}),
    ...(Array.isArray(raw.retainedSecrets) ? { retainedSecrets: raw.retainedSecrets } : {}),
    ...(raw.retainedSecretOwners && typeof raw.retainedSecretOwners === 'object' && !Array.isArray(raw.retainedSecretOwners) ? { retainedSecretOwners: raw.retainedSecretOwners } : {}),
    ...(raw.retainedOAuthOwners && typeof raw.retainedOAuthOwners === 'object' && !Array.isArray(raw.retainedOAuthOwners) ? { retainedOAuthOwners: raw.retainedOAuthOwners } : {}),
    ...(Array.isArray(raw.hookDiagnostics) ? { hookDiagnostics: raw.hookDiagnostics } : {}),
  }
  const state = parseDto(PluginStateSchema, candidate)
  return { ...state, schemaVersion: 2, plugins: state.plugins.map((record) => parseDto(PluginRecordSchema, record)) }
}

const normalizeSource = (source: string): string => {
  const value = source.startsWith('file:') ? source.slice(5) : source
  if (!value || (!value.startsWith('/') && !/^[a-zA-Z]:[\\/]/.test(value))) throw new Error('仅支持本地绝对目录作为插件来源')
  return value
}

const marketplaceBinding = (source: string): string | undefined => {
  const git = parseGitMarketplaceSource(source)
  return git ? `git:${git.url}` : parseMarketplaceSource(source)?.root
}

const hookBinding = (source: string): string | undefined => parseGitMarketplaceSource(source)?.pluginName ?? parseMarketplaceSource(source)?.pluginName

const toInspection = (
  parsed: ParsedAgentPlugin,
  digest: string,
  marketplace: string,
  kind: 'local' | 'marketplace',
  source: string,
  marketplaceEntryName?: string,
  gitSha?: string,
): PluginInspection => {
  if (marketplaceEntryName !== undefined && nameOf(parsed.manifest) !== marketplaceEntryName) throw new Error('Marketplace 条目 name 与插件 manifest name 不一致')
  const name = nameOf(parsed.manifest)
  return {
    id: `${name}@${marketplace}`,
    marketplace,
    source,
    kind,
    packageName: name,
    manifest: parsed.manifest,
    contentDigest: digest,
    ...(gitSha ? { gitSha } : {}),
    compatible: true,
    reason: null,
    ...(parsed.manifest.compatibility ? { compatibility: parsed.manifest.compatibility } : {}),
  }
}

const resolvePluginSource = async (source: string, cacheDirectory: string): Promise<{ root: string; marketplace: string; kind: 'local' | 'marketplace'; source: string; gitSha?: string }> => {
  const gitMarketplace = parseGitMarketplaceSource(source)
  if (gitMarketplace) {
    const resolved = await resolveGitMarketplacePlugin(source, { cacheDirectory })
    return { root: resolved.root, marketplace: resolved.marketplace, kind: 'marketplace', source: resolved.source, ...(resolved.gitSha ? { gitSha: resolved.gitSha } : {}) }
  }
  const marketplaceSource = parseMarketplaceSource(source)
  if (marketplaceSource) {
    const resolved = await resolveMarketplacePlugin(marketplaceSource.root, marketplaceSource.pluginName, { cacheDirectory })
    return { root: resolved.root, marketplace: resolved.marketplace, kind: 'marketplace', source: resolved.source }
  }
  const path = normalizeSource(source)
  const hasPluginManifest = await access(join(path, 'plugin.json')).then(
    () => true,
    () => false,
  )
  const hasLegacyManifest = await access(join(path, '.codex-plugin', 'plugin.json')).then(
    () => true,
    () => false,
  )
  if (!hasPluginManifest && !hasLegacyManifest && (await hasLocalMarketplaceCatalog(path).catch((): boolean => false)))
    throw new Error('该目录是本地 marketplace；请使用 marketplace:<绝对目录>#<插件名> 选择插件')
  return { root: path, marketplace: 'local', kind: 'local', source: `file:${path}` }
}

const inspectSourceValue = async (
  source: string,
  signal?: AbortSignal,
  cacheDirectory?: string,
): Promise<{ root: string; inspected: InspectedAgentPlugin; inspection: PluginInspection; gitSha?: string }> => {
  const target = await resolvePluginSource(source, cacheDirectory ?? '')
  const root = await inspectLocalAgentPlugin(target.root, signal)
  const entryName = target.kind === 'marketplace' ? hookBinding(target.source) : undefined
  const inspection = toInspection(root.parsed, root.digest, target.marketplace, target.kind, target.kind === 'marketplace' ? target.source : `file:${root.root}`, entryName, target.gitSha)
  return { root: root.root, inspected: root, inspection, ...(target.gitSha ? { gitSha: target.gitSha } : {}) }
}

const assertExpectedInspection = (authority: PluginOperationAuthority, inspection: PluginInspection): void => {
  const expected = authority.expectedInspection
  if (!expected) return
  if (
    inspection.source !== expected.source ||
    inspection.packageName !== expected.packageName ||
    canonicalJson(inspection.manifest) !== canonicalJson(expected.manifest) ||
    inspection.contentDigest !== expected.contentDigest
  )
    throw new Error('Plugin package changed during confirmation; refresh and retry')
}

const pluginRecords = (state: PluginManagerState): PluginRecord[] => state.store.read().plugins

const findRecord = (state: PluginManagerState, pluginId: string | undefined): PluginRecord | undefined => {
  if (!pluginId) return undefined
  return pluginRecords(state).find((record) => pluginIdOf(record) === pluginId)
}

const commitState = async (state: PluginManagerState, update: (current: PluginState) => PluginState): Promise<void> => {
  await state.store.commit(
    state.store.revision(),
    () => {},
    (current) => ({ ...update(current), revision: current.revision + 1, schemaVersion: 2 }),
  )
  state.listeners.notify()
}

const stripAssetDataUrls = (manifest: PluginManifest): PluginManifest => {
  const metadata = manifest.interface
  if (!metadata || (metadata.composerIconDataUrl === undefined && metadata.logoDataUrl === undefined)) return manifest
  const { composerIconDataUrl: _icon, logoDataUrl: _logo, ...rest } = metadata
  return { ...manifest, interface: rest }
}

const stripReceiptAssets = (receipt: PluginReceipt): PluginReceipt => ({
  ...receipt,
  ...(receipt.inspection ? { inspection: { ...receipt.inspection, manifest: stripAssetDataUrls(receipt.inspection.manifest) } } : {}),
  ...(receipt.plugins ? { plugins: receipt.plugins.map((record) => ({ ...record, manifest: stripAssetDataUrls(record.manifest) })) } : {}),
})

const recordReceipt = async (state: PluginManagerState, receipt: PluginReceipt): Promise<void> => {
  const persisted = stripReceiptAssets(structuredClone(receipt))
  await commitState(state, (current) => ({
    ...current,
    operations: [...current.operations.filter((row) => row.operationId !== receipt.operationId).slice(-99), persisted],
  }))
}

const saveRecord = async (state: PluginManagerState, record: PluginRecord, marketplaceRoot?: string): Promise<void> => {
  const id = pluginIdOf(record)
  const saved = pluginRecords(state).find((row) => pluginIdOf(row) === id)
  const marketplace = record.marketplace ?? 'local'
  const nextMarketplaces = marketplaceRoot && marketplace !== 'local' ? { ...(state.store.read().marketplaces ?? {}), [marketplace]: marketplaceRoot } : state.store.read().marketplaces
  const bindingChanged = marketplaceRoot !== undefined && marketplace !== 'local' && canonicalJson(nextMarketplaces) !== canonicalJson(state.store.read().marketplaces)
  if (saved && canonicalJson(saved) === canonicalJson(record) && !bindingChanged) return
  await commitState(state, (current) => ({
    ...current,
    plugins: [...current.plugins.filter((row) => pluginIdOf(row) !== id), record],
    ...(nextMarketplaces ? { marketplaces: nextMarketplaces } : {}),
  }))
}

const removeRecord = async (state: PluginManagerState, record: PluginRecord): Promise<void> => {
  const id = pluginIdOf(record)
  await commitState(state, (current) => {
    const plugins = current.plugins.filter((row) => pluginIdOf(row) !== id)
    const marketplace = record.marketplace ?? 'local'
    const marketplaces =
      marketplace !== 'local' && !plugins.some((row) => (row.marketplace ?? 'local') === marketplace)
        ? Object.fromEntries(Object.entries(current.marketplaces ?? {}).filter(([name]) => name !== marketplace))
        : current.marketplaces
    const { marketplaces: _old, ...rest } = current
    return { ...rest, plugins, ...(marketplaces && Object.keys(marketplaces).length ? { marketplaces } : {}) }
  })
}

/** Persist capability pins for plugin skills and MCP tools being withdrawn so existing sessions cannot reuse them after restart. */
const withdrawPluginCapabilities = async (state: PluginManagerState, record: PluginRecord): Promise<void> => {
  const id = pluginIdOf(record)
  const skillPins = state.skillReleases.has(id)
    ? record.manifest.skills.flatMap((name) => {
        try {
          return [state.trustedSkills.pin(name)]
        } catch {
          return []
        }
      })
    : []
  const serverNames = (record.manifest.mcpServers ?? []).map((server) => server.serverName)
  const toolPins: ToolCapabilityPin[] = state.mcpRuntime?.pluginToolPins?.(serverNames) ?? []
  if (!skillPins.length && !toolPins.length) return
  await commitState(state, (current) => {
    const withdrawn = [...(current.withdrawnCapabilities ?? []).filter((row) => row.pluginId !== id), { pluginId: id, tools: toolPins, skills: skillPins }]
    return { ...current, withdrawnCapabilities: withdrawn.slice(-1024) }
  })
  const all = state.store.read().withdrawnCapabilities ?? []
  state.trustedSkills.setWithdrawn(all.flatMap((row) => row.skills))
  state.mcpRuntime?.setWithdrawnTools?.(all.flatMap((row) => row.tools))
}

const staticCompatibility = (record: PluginRecord): NonNullable<PluginRecord['compatibility']> =>
  (record.compatibility ?? record.manifest.compatibility ?? []).filter((entry) => !entry.component.startsWith(runtimeIssuePrefix))

const withRuntimeIssues = (record: PluginRecord, issues: NonNullable<PluginRecord['compatibility']>): PluginRecord => {
  const staticIssues = staticCompatibility(record).filter((entry) => !(entry.component === 'compatibility' && entry.message.includes('已省略')))
  const combined = [...issues, ...staticIssues]
  const compatibility = combined.length > 64 ? [...combined.slice(0, 63), { component: 'compatibility', status: 'ignored' as const, message: '兼容性报告超过 64 项，其余项已省略。' }] : combined
  if (!compatibility.length) {
    const { compatibility: _removed, ...rest } = record
    return rest
  }
  return { ...record, compatibility }
}

const cacheRootForManifest = (state: PluginManagerState, record: PluginRecord): string =>
  pluginCacheTarget(state.directory, record.marketplace ?? 'local', pluginName(record), record.manifest.version, record.contentDigest ?? '')

const hookDiagnosticKey = (entry: Pick<PluginHookDiagnostic, 'pluginId' | 'event' | 'message'>): string => `${entry.pluginId}\0${entry.event}\0${entry.message}`

const hookDiagnosticList = (state: PluginManagerState): PluginHookDiagnostic[] => [...state.hookDiagnostics.values()].sort((left, right) => left.at - right.at)

const schedulePersistHookDiagnostics = (state: PluginManagerState): void => {
  state.hookDiagnosticsDirty = true
  if (state.hookDiagnosticsPersistScheduled) return
  state.hookDiagnosticsPersistScheduled = true
  void state.queue
    .run(async (): Promise<void> => {
      state.hookDiagnosticsPersistScheduled = false
      if (!state.hookDiagnosticsDirty) return
      state.hookDiagnosticsDirty = false
      const diagnostics = hookDiagnosticList(state)
      try {
        await commitState(state, (current) => {
          const { hookDiagnostics: _old, ...rest } = current
          return { ...rest, ...(diagnostics.length ? { hookDiagnostics: diagnostics } : {}) }
        })
      } catch (error: unknown) {
        state.hookDiagnosticsDirty = true
        console.warn('Plugin hook diagnostics could not be persisted:', error)
      }
    })
    .catch((error: unknown) => {
      state.hookDiagnosticsPersistScheduled = false
      state.hookDiagnosticsDirty = true
      console.warn('Plugin hook diagnostics could not be persisted:', error)
    })
}

/** Merge repeated failures in memory and persist via the manager serial queue without blocking hooks. */
const recordHookDiagnostics = (state: PluginManagerState, entries: readonly HookDiagnosticEvent[]): void => {
  if (state.closed || !entries.length) return
  for (const entry of entries) {
    const message = entry.message.slice(0, 500)
    const key = hookDiagnosticKey({ pluginId: entry.pluginId, event: entry.event, message })
    const existing = state.hookDiagnostics.get(key)
    if (existing) {
      state.hookDiagnostics.set(key, { ...existing, count: existing.count + 1, at: Math.max(existing.at, entry.at) })
      continue
    }
    if (state.hookDiagnostics.size >= 64) {
      const oldest = [...state.hookDiagnostics.entries()].sort((left, right) => left[1].at - right[1].at)[0]
      if (oldest) state.hookDiagnostics.delete(oldest[0])
    }
    state.hookDiagnostics.set(key, { pluginId: entry.pluginId, event: entry.event, count: 1, at: entry.at, message })
  }
  schedulePersistHookDiagnostics(state)
}

const removePluginHookDiagnostics = (state: PluginManagerState, pluginId: string): void => {
  let removed = false
  for (const [key, entry] of state.hookDiagnostics) {
    if (entry.pluginId !== pluginId) continue
    state.hookDiagnostics.delete(key)
    removed = true
  }
  if (removed) schedulePersistHookDiagnostics(state)
}

const referencedPluginCacheRoots = (state: PluginManagerState): Set<string> => new Set(pluginRecords(state).map((record) => resolve(cacheRootForManifest(state, record))))

const isRealDirectory = async (path: string): Promise<boolean> => {
  const stat = await lstat(path).catch((): null => null)
  return !!stat && stat.isDirectory() && !stat.isSymbolicLink()
}

const removeEmptyPluginCacheParents = async (directory: string, cacheRoot: string): Promise<void> => {
  let current = directory
  while (current !== cacheRoot && current.startsWith(`${cacheRoot}${sep}`)) {
    const removed = await rmdir(current).then(
      () => true,
      () => false,
    )
    if (!removed) break
    current = dirname(current)
  }
}

/** Delete managed cache snapshots no record references; git cache and staging stay owned by their existing cleanup. */
const pruneOrphanPluginCaches = async (state: PluginManagerState): Promise<number> => {
  const cacheRoot = resolve(join(state.directory, 'plugins', 'cache'))
  const referenced = referencedPluginCacheRoots(state)
  const markets = await readdir(cacheRoot, { withFileTypes: true }).catch((error: unknown): [] => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  })
  let removed = 0
  for (const market of markets) {
    if (market.name === '.staging' || market.name === 'git' || !market.isDirectory() || market.isSymbolicLink()) continue
    const marketPath = join(cacheRoot, market.name)
    if (!(await isRealDirectory(marketPath))) continue
    const names = await readdir(marketPath, { withFileTypes: true })
    for (const name of names) {
      if (name.name === '.staging' || !name.isDirectory() || name.isSymbolicLink()) continue
      const namePath = join(marketPath, name.name)
      if (!(await isRealDirectory(namePath))) continue
      const versions = await readdir(namePath, { withFileTypes: true })
      for (const version of versions) {
        if (version.name === '.staging' || !version.isDirectory() || version.isSymbolicLink()) continue
        const versionPath = join(namePath, version.name)
        if (!(await isRealDirectory(versionPath)) || referenced.has(resolve(versionPath))) continue
        const snapshots = await readdir(versionPath, { withFileTypes: true })
        for (const snapshot of snapshots) {
          if (!snapshot.isDirectory() || snapshot.isSymbolicLink()) continue
          const path = join(versionPath, snapshot.name)
          if (referenced.has(resolve(path)) || !(await isRealDirectory(path))) continue
          await rm(path, { recursive: true, force: true })
          removed++
        }
        await removeEmptyPluginCacheParents(versionPath, cacheRoot)
      }
    }
  }
  return removed
}

const parsedCacheKey = (state: PluginManagerState, record: PluginRecord): string => `${cacheRootForManifest(state, record)}\0${record.contentDigest ?? ''}`

const invalidateParsedCache = (state: PluginManagerState, record: PluginRecord): void => {
  const key = parsedCacheKey(state, record)
  const cached = state.parsedCache.get(key)
  if (!cached) return
  state.parsedCache.delete(key)
  state.parsedCacheBytes -= cached.size
}

const parsedFromCache = async (state: PluginManagerState, record: PluginRecord, signal?: AbortSignal): Promise<ParsedAgentPlugin> => {
  const key = parsedCacheKey(state, record)
  const cached = state.parsedCache.get(key)
  if (cached) {
    state.parsedCache.delete(key)
    state.parsedCache.set(key, cached)
    return cached.parsed
  }
  const root = cacheRootForManifest(state, record)
  const inspected = await inspectLocalAgentPlugin(root, signal)
  if (record.contentDigest && inspected.digest !== record.contentDigest) throw new Error('缓存内容摘要与记录不一致')
  const size = Buffer.byteLength(JSON.stringify(inspected.parsed), 'utf8')
  if (size <= maxParsedCacheBytes) {
    state.parsedCache.set(key, { size, parsed: inspected.parsed })
    state.parsedCacheBytes += size
    while (state.parsedCacheBytes > maxParsedCacheBytes) {
      const oldestKey = state.parsedCache.keys().next().value
      if (oldestKey === undefined) break
      const oldest = state.parsedCache.get(oldestKey)
      state.parsedCache.delete(oldestKey)
      if (oldest) state.parsedCacheBytes -= oldest.size
    }
  }
  return inspected.parsed
}

const bindPluginRecordServer = (state: PluginManagerState, record: PluginRecord, server: PluginMcpServer): McpServer => {
  const pluginId = pluginIdOf(record)
  const pluginRoot = cacheRootForManifest(state, record)
  const dataDirectory = pluginDataDirectory(state.directory, pluginId)
  const secretBindings: Record<string, string> = {}
  for (const secretKey of record.mcpSecretKeys ?? []) {
    const parsedKey = parseSecretKeyId(secretKey)
    if (!parsedKey || parsedKey.serverName !== server.serverName) continue
    const present = Object.hasOwn(server.transport === 'stdio' ? (server.env ?? {}) : (server.headers ?? {}), parsedKey.key)
    if (present) secretBindings[parsedKey.key] = pluginMcpSecretRef(pluginId, server.serverName, parsedKey.key)
  }
  return { ...bindPluginMcpServer(server, pluginRoot, dataDirectory, secretBindings), ...(server.oauth ? { authScope: pluginId } : {}) }
}

/** Reject an install/update/enable before recording it when its MCP servers cannot be projected. */
const assertPluginMcpProjection = async (state: PluginManagerState, candidate: PluginRecord, previous?: PluginRecord): Promise<void> => {
  if (!state.mcpRuntime) return
  const declared = candidate.manifest.mcpServers ?? []
  if (!declared.length) return
  const manualServers = state.mcpRuntime.view().servers
  const manualNames = new Set(manualServers.map((server) => server.serverName))
  const previousNames = new Set((previous?.manifest.mcpServers ?? []).map((server) => server.serverName))
  const projected = (state.mcpRuntime.view().pluginServers ?? []).filter((server) => !previousNames.has(server.serverName))
  const projectedNames = new Set(projected.map((server) => server.serverName))
  const conflicts = declared.map((server) => server.serverName).filter((name) => manualNames.has(name) || projectedNames.has(name))
  if (conflicts.length) throw new Error(`MCP server 名称冲突，无法应用该插件：${conflicts.join('、')}`)
  if (projected.length + declared.length > mcpLimits.pluginServers) throw new Error(`插件 MCP server 数量超过 ${mcpLimits.pluginServers} 项上限，无法应用该插件`)
  if (projected.length + declared.length + manualServers.length > mcpLimits.totalServers) throw new Error(`MCP server 总数超过 ${mcpLimits.totalServers} 项上限，无法应用该插件`)
  const pluginId = pluginIdOf(candidate)
  const dataDirectory = pluginDataDirectory(state.directory, pluginId)
  const dataExisted = await access(dataDirectory).then(
    () => true,
    () => false,
  )
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 })
  try {
    const bound = declared.map((server) => bindPluginRecordServer(state, candidate, server))
    validatePluginMcpServers(bound, manualServers)
  } catch (error: unknown) {
    if (!dataExisted) await rm(dataDirectory, { recursive: true, force: true }).catch((): void => {})
    throw new Error(`插件 MCP server 配置无效，无法应用插件：${error instanceof Error ? error.message : '未知错误'}`.slice(0, 2000), { cause: error })
  }
}

/** Rebuild plugin skills and MCP servers from the enabled records; failures become structured runtime issues. */
const applyRuntime = async (
  state: PluginManagerState,
  persistIssues: boolean,
  secretWrites?: { secrets: Record<string, string | null>; persistence?: 'protected' | 'memory' },
  options: { strictMcpProjection?: boolean } = {},
): Promise<Map<string, NonNullable<PluginRecord['compatibility']>>> => {
  const issues = new Map<string, NonNullable<PluginRecord['compatibility']>>()
  const add = (pluginId: string, component: string, status: 'ignored' | 'unsupported' | 'conflict', message: string): void => {
    const list = issues.get(pluginId) ?? []
    list.push({ component: `${runtimeIssuePrefix}${component}`, status, message: message.slice(0, 2000) })
    issues.set(pluginId, list)
  }
  // Release every plugin-owned skill before rebuilding so updates and removals cannot leave stale entries.
  for (const [pluginId, releases] of state.skillReleases) {
    releases.forEach((release) => release())
    state.skillReleases.delete(pluginId)
  }
  let externalSkillNames = new Set<string>()
  let externalSkillError: string | null = null
  if (state.externalSkillNames) {
    try {
      externalSkillNames = await state.externalSkillNames()
    } catch {
      externalSkillError = '文件系统技能观察失败，插件技能冲突可能未完整检测；请检查技能根目录后重试。'
    }
  }
  const existingSkillNames = new Set([...state.trustedSkills.summaries('main').map((skill) => skill.name), ...externalSkillNames])
  const allRecords = pluginRecords(state)
  if (externalSkillError) allRecords.forEach((record) => add(pluginIdOf(record), 'skills', 'unsupported', externalSkillError!))
  const enabled = allRecords.filter((record) => record.enabled)
  for (const record of enabled) {
    const pluginId = pluginIdOf(record)
    try {
      const parsed = await parsedFromCache(state, record)
      const releases: (() => void)[] = []
      for (const skill of parsed.skills) {
        if (existingSkillNames.has(skill.name)) {
          add(pluginId, 'skills', 'conflict', `技能名称与现有技能冲突，已跳过：${skill.name}`)
          continue
        }
        try {
          const release = state.trustedSkills.register(skill.name, {
            description: skill.description.slice(0, 1000),
            version: (skill.version || record.manifest.version).slice(0, 40),
            text: skill.text,
            roles: ['main', 'agent', 'browser'],
            files: skill.files,
            root: cacheRootForManifest(state, record),
          })
          releases.push(release)
          existingSkillNames.add(skill.name)
        } catch (error: unknown) {
          add(pluginId, 'skills', 'unsupported', `技能注册失败，已跳过 ${skill.name}：${error instanceof Error ? error.message : '未知错误'}`)
        }
      }
      state.skillReleases.set(pluginId, releases)
    } catch (error: unknown) {
      add(pluginId, 'skills', 'unsupported', `插件缓存不可用：${error instanceof Error ? error.message : '无法读取'}`)
    }
  }
  if (state.mcpRuntime) {
    const manualServers = state.mcpRuntime.view().servers
    const manualNames = new Set(manualServers.map((server) => server.serverName))
    const seenServers = new Set<string>()
    const servers: McpServer[] = []
    for (const record of enabled) {
      const pluginId = pluginIdOf(record)
      const dataDirectory = pluginDataDirectory(state.directory, pluginId)
      try {
        await mkdir(dataDirectory, { recursive: true, mode: 0o700 })
      } catch (error: unknown) {
        add(pluginId, 'mcp', 'unsupported', `插件数据目录不可用：${error instanceof Error ? error.message : '未知错误'}`)
        continue
      }
      for (const server of record.manifest.mcpServers ?? []) {
        if (manualNames.has(server.serverName) || seenServers.has(server.serverName)) {
          add(pluginId, `mcp:${server.serverName}`, 'conflict', `MCP server 名称冲突，已跳过：${server.serverName}`)
          continue
        }
        if (servers.length >= mcpLimits.pluginServers || servers.length + manualServers.length >= mcpLimits.totalServers) {
          add(pluginId, `mcp:${server.serverName}`, 'unsupported', `MCP server 数量超过 ${mcpLimits.totalServers} 项或插件 ${mcpLimits.pluginServers} 项上限，已跳过：${server.serverName}`)
          continue
        }
        try {
          const bound = bindPluginRecordServer(state, record, server)
          const normalized = validatePluginMcpServers([bound], manualServers)[0]!
          seenServers.add(server.serverName)
          servers.push(normalized)
        } catch (error: unknown) {
          add(pluginId, `mcp:${server.serverName}`, 'unsupported', `MCP server 配置无效，已跳过：${error instanceof Error ? error.message : '未知错误'}`)
        }
      }
    }
    const retainedSecretRefs = new Set<string>(state.store.read().retainedSecrets ?? [])
    for (const record of allRecords) {
      const pluginId = pluginIdOf(record)
      for (const secretKey of record.mcpSecretKeys ?? []) {
        const parsedKey = parseSecretKeyId(secretKey)
        if (!parsedKey) continue
        const server = (record.manifest.mcpServers ?? []).find((row) => row.serverName === parsedKey.serverName)
        const present = !!server && Object.hasOwn(server.transport === 'stdio' ? (server.env ?? {}) : (server.headers ?? {}), parsedKey.key)
        if (present) retainedSecretRefs.add(pluginMcpSecretRef(pluginId, parsedKey.serverName, parsedKey.key))
      }
    }
    const signature = canonicalJson(servers)
    const retainedSignature = canonicalJson([...retainedSecretRefs].sort())
    const pendingSecrets = secretWrites?.secrets ?? {}
    if (state.mcpAppliedSignature !== signature || state.mcpRetainedSignature !== retainedSignature || Object.keys(pendingSecrets).length) {
      try {
        await state.mcpRuntime.setPluginServers(servers, Object.keys(pendingSecrets).length ? pendingSecrets : undefined, secretWrites?.persistence, [...retainedSecretRefs])
        state.mcpAppliedSignature = signature
        state.mcpRetainedSignature = retainedSignature
      } catch (error: unknown) {
        if (options.strictMcpProjection) throw error
        const message = error instanceof Error ? error.message : '未知错误'
        enabled.forEach((record) => add(pluginIdOf(record), 'mcp', 'unsupported', `插件 MCP 服务投影失败：${message}`))
        state.mcpAppliedSignature = undefined
        state.mcpRetainedSignature = undefined
      }
    }
  } else {
    state.mcpAppliedSignature = undefined
    state.mcpRetainedSignature = undefined
  }
  if (persistIssues) {
    for (const record of pluginRecords(state)) {
      const next = withRuntimeIssues(record, issues.get(pluginIdOf(record)) ?? [])
      const currentStatic = staticCompatibility(record)
      const currentRuntime = (record.compatibility ?? []).filter((entry) => entry.component.startsWith(runtimeIssuePrefix))
      const nextRuntime = next.compatibility?.filter((entry) => entry.component.startsWith(runtimeIssuePrefix)) ?? []
      if (canonicalJson(currentStatic) === canonicalJson(staticCompatibility(next)) && canonicalJson(currentRuntime) === canonicalJson(nextRuntime)) continue
      if (canonicalJson(record) === canonicalJson(next)) continue
      await saveRecord(state, next)
    }
  }
  return issues
}

const mcpManualConflicts = (state: PluginManagerState, record: PluginRecord, others: readonly PluginRecord[]): string[] => {
  const names = new Set((state.mcpRuntime?.view().servers ?? []).map((server) => server.serverName))
  others.filter((row) => row.enabled && pluginIdOf(row) !== pluginIdOf(record)).forEach((row) => (row.manifest.mcpServers ?? []).forEach((server) => names.add(server.serverName)))
  return (record.manifest.mcpServers ?? []).map((server) => server.serverName).filter((name) => names.has(name))
}

const recordFromInspection = (inspection: PluginInspection, marketplace: string): PluginRecord => {
  const name = nameOf(inspection.manifest)
  const id = `${name}@${marketplace}`
  return {
    id,
    marketplace,
    packageName: name,
    source: inspection.source,
    manifest: inspection.manifest,
    enabled: true,
    compatible: true,
    reason: null,
    ...(inspection.contentDigest ? { contentDigest: inspection.contentDigest } : {}),
    ...(inspection.gitSha ? { gitSha: inspection.gitSha } : {}),
    ...(inspection.compatibility ? { compatibility: inspection.compatibility } : {}),
  }
}

const installRecord = async (
  state: PluginManagerState,
  action: 'install' | 'update',
  source: string,
  authority: PluginOperationAuthority,
  record?: PluginRecord,
): Promise<{ record: PluginRecord; parsed: ParsedAgentPlugin }> => {
  const { root, inspected, inspection } = await inspectSourceValue(source, authority.signal, join(state.directory, 'plugins', 'cache'))
  await authority.guard()
  assertExpectedInspection(authority, inspection)
  const name = nameOf(inspection.manifest)
  const marketplace = record?.marketplace ?? inspection.marketplace ?? 'local'
  if (action === 'update' && (!record || pluginName(record) !== name || (inspection.marketplace ?? 'local') !== (record.marketplace ?? 'local')))
    throw new Error('Update must retain plugin identity and marketplace')
  const marketplaceRoot = marketplaceBinding(inspection.source)
  if (marketplace !== 'local' && marketplaceRoot) {
    const bound = state.store.read().marketplaces?.[marketplace]
    if (bound && bound !== marketplaceRoot) throw new Error(`Marketplace 名称 ${marketplace} 已绑定到其他根目录`)
    if (action === 'update' && record) {
      const previousRoot = marketplaceBinding(record.source)
      if (previousRoot !== marketplaceRoot) throw new Error('Update must retain marketplace root')
    }
  }
  const candidateId = record?.id ?? `${name}@${marketplace}`
  if (action === 'install' && pluginRecords(state).some((row) => pluginIdOf(row) === candidateId)) throw new Error('Plugin already installed; use explicit update')
  const others = pluginRecords(state)
  const candidateBase = { ...recordFromInspection(inspection, marketplace), id: candidateId }
  const preservedSecrets = (record?.mcpSecretKeys ?? []).filter((secretKey) => {
    const parsedKey = parseSecretKeyId(secretKey)
    if (!parsedKey) return false
    const server = (candidateBase.manifest.mcpServers ?? []).find((row) => row.serverName === parsedKey.serverName)
    return !!server && Object.hasOwn(server.transport === 'stdio' ? (server.env ?? {}) : (server.headers ?? {}), parsedKey.key)
  })
  const retained = new Set(state.store.read().retainedSecrets ?? [])
  const restoredSecrets = (candidateBase.manifest.mcpServers ?? []).flatMap((server) =>
    Object.keys(server.transport === 'stdio' ? (server.env ?? {}) : (server.headers ?? {}))
      .map((key) => `${server.serverName}.${key}`)
      .filter((keyId) => {
        const parsedKey = parseSecretKeyId(keyId)
        return !!parsedKey && retained.has(pluginMcpSecretRef(candidateId, parsedKey.serverName, parsedKey.key))
      }),
  )
  const candidateKeys = [...new Set([...preservedSecrets, ...restoredSecrets])].slice(0, 64)
  const candidate = candidateKeys.length ? { ...candidateBase, mcpSecretKeys: candidateKeys } : candidateBase
  if (action === 'update' && record) {
    if (
      mcpManualConflicts(
        state,
        candidate,
        others.filter((row) => pluginIdOf(row) !== pluginIdOf(record)),
      ).length
    )
      throw new Error('MCP server 名称冲突，无法更新插件')
  } else if (mcpManualConflicts(state, candidate, others).length) throw new Error('MCP server 名称冲突，无法安装插件')
  const retainedHookTrust =
    action === 'update' && record?.hookTrust && record.contentDigest === candidate.contentDigest && manifestHookHash(record.manifest) === manifestHookHash(candidate.manifest)
      ? record.hookTrust
      : undefined
  const saved: PluginRecord = {
    ...candidate,
    enabled: record?.enabled ?? true,
    compatible: true,
    reason: null,
    ...(retainedHookTrust ? { hookTrust: retainedHookTrust } : {}),
  }
  if (saved.enabled) {
    if (action === 'update' && record) {
      if (
        mcpManualConflicts(
          state,
          candidate,
          others.filter((row) => pluginIdOf(row) !== pluginIdOf(record)),
        ).length
      )
        throw new Error('MCP server 名称冲突，无法更新插件')
    } else if (mcpManualConflicts(state, candidate, others).length) throw new Error('MCP server 名称冲突，无法安装插件')
  }
  const target = cacheRootForManifest(state, saved)
  const existed = await access(target).then(
    () => true,
    () => false,
  )
  try {
    await materializeAgentPlugin(root, inspection.contentDigest!, inspected.files, target, join(state.directory, 'plugins', 'cache'), authority.signal)
    await authority.guard()
    if (saved.enabled) await assertPluginMcpProjection(state, saved, record)
  } catch (error: unknown) {
    if (!existed) await rm(target, { recursive: true, force: true }).catch((): void => {})
    throw error
  }
  await saveRecord(state, saved, marketplaceRoot)
  if (action === 'update' && record) {
    invalidateParsedCache(state, record)
    const previous = cacheRootForManifest(state, record)
    if (previous !== target) await rm(previous, { recursive: true, force: true }).catch((): void => {})
  }
  return { record: saved, parsed: inspected.parsed }
}

const executeAction = async (state: PluginManagerState, receipt: PluginReceipt, request: PluginAction, authority: PluginOperationAuthority): Promise<void> => {
  if (request.action === 'list') {
    receipt.stage = 'list'
    receipt.plugins = pluginRecords(state)
    receipt.active = activeCatalog(state)
    return
  }
  if (request.action === 'inspect') {
    receipt.stage = 'inspect'
    if (!request.source) throw new Error('Installation source required')
    receipt.inspection = (await inspectSourceValue(request.source, authority.signal, join(state.directory, 'plugins', 'cache'))).inspection
    return
  }
  if (request.action === 'install' || request.action === 'update') {
    receipt.stage = 'inspect'
    const record = request.action === 'update' ? findRecord(state, request.pluginId) : undefined
    if (request.action === 'update' && !record) throw new Error('Installed plugin required')
    if (authority.expectedRecord !== undefined && canonicalJson(record ?? null) !== canonicalJson(authority.expectedRecord))
      throw new Error('Plugin record changed during confirmation; refresh and retry')
    if (!request.source) throw new Error('Installation source required')
    receipt.stage = request.action
    if (record) state.hookScope.abortPlugin(pluginIdOf(record))
    const installed = await installRecord(state, request.action, request.source, authority, record)
    const removedOAuthKeys =
      request.action === 'update' && record
        ? (() => {
            const pluginId = pluginIdOf(record)
            const currentKeys = new Set((installed.record.manifest.mcpServers ?? []).filter((server) => server.oauth).map((server) => oauthStorageKey(pluginId, server.serverName)))
            const previousKeys = (record.manifest.mcpServers ?? []).filter((server) => server.oauth).map((server) => oauthStorageKey(pluginId, server.serverName))
            const ownedKeys = Object.entries(state.store.read().retainedOAuthOwners ?? {})
              .filter(([, owner]) => owner === pluginId)
              .map(([key]) => key)
            return [...new Set([...previousKeys, ...ownedKeys])].filter((key) => !currentKeys.has(key))
          })()
        : []
    if (removedOAuthKeys.length) {
      await commitState(state, (current) => {
        const owners = current.retainedOAuthOwners ?? {}
        const nextOwners = Object.fromEntries(Object.entries(owners).filter(([key]) => !removedOAuthKeys.includes(key)))
        const { retainedOAuthOwners: _old, ...rest } = current
        return { ...rest, ...(Object.keys(nextOwners).length ? { retainedOAuthOwners: nextOwners } : {}) }
      })
    }
    await applyRuntime(state, true)
    for (const key of removedOAuthKeys) await clearPluginOAuth(state.mcpRuntime, key)
    receipt.changed = true
    receipt.application = 'applied'
    receipt.stage = request.action
    return
  }
  if (request.action === 'clear-retained-credentials') {
    receipt.stage = 'remove'
    if (!request.pluginId) throw new Error('pluginId required')
    if (findRecord(state, request.pluginId)) throw new Error('插件仍在安装列表中；请先卸载插件或通过移除流程清理凭据。')
    const pluginId = request.pluginId
    const saved = state.store.read()
    const retained = saved.retainedSecrets ?? []
    const owners = saved.retainedSecretOwners ?? {}
    const oauthOwners = saved.retainedOAuthOwners ?? {}
    const refs = new Set([
      ...retained.filter((ref) => owners[ref] === pluginId),
      ...Object.entries(owners)
        .filter(([, owner]) => owner === pluginId)
        .map(([ref]) => ref),
    ])
    const oauthKeys = Object.keys(oauthOwners).filter((key) => oauthOwners[key] === pluginId)
    if (!refs.size && !oauthKeys.length) {
      receipt.changed = false
      receipt.application = 'unchanged'
      return
    }
    const nextRetained = retained.filter((ref) => !refs.has(ref))
    const nextOwners = Object.fromEntries(Object.entries(owners).filter(([ref, owner]) => !refs.has(ref) && owner !== pluginId))
    const nextOAuthOwners = Object.fromEntries(Object.entries(oauthOwners).filter(([, owner]) => owner !== pluginId))
    await commitState(state, (current) => {
      const { retainedSecrets: _oldSecrets, retainedSecretOwners: _oldOwners, retainedOAuthOwners: _oldOAuth, ...rest } = current
      return {
        ...rest,
        ...(nextRetained.length ? { retainedSecrets: nextRetained } : {}),
        ...(Object.keys(nextOwners).length ? { retainedSecretOwners: nextOwners } : {}),
        ...(Object.keys(nextOAuthOwners).length ? { retainedOAuthOwners: nextOAuthOwners } : {}),
      }
    })
    await applyRuntime(state, true)
    for (const key of oauthKeys) await clearPluginOAuth(state.mcpRuntime, key)
    receipt.changed = true
    receipt.application = 'applied'
    return
  }
  const record = findRecord(state, request.pluginId)
  if (!record) throw new Error('Installed plugin required')
  if (authority.expectedRecord !== undefined && canonicalJson(record) !== canonicalJson(authority.expectedRecord)) throw new Error('Plugin record changed during confirmation; refresh and retry')
  const others = pluginRecords(state)
  if (request.action === 'trust-hooks' || request.action === 'revoke-hooks') {
    receipt.stage = 'activate'
    if (request.action === 'revoke-hooks') state.hookScope.abortPlugin(pluginIdOf(record))
    if (request.action === 'trust-hooks') {
      const configHash = manifestHookHash(record.manifest)
      if (!record.enabled || !record.compatible) throw new Error('启用插件后才能审核 Hooks 信任')
      if (!record.manifest.hooks?.entries?.length || !configHash) throw new Error('插件未声明可执行的 Hooks')
      if (!record.contentDigest) throw new Error('插件缺少内容摘要，无法绑定 Hooks 信任')
      const next: PluginRecord = { ...record, hookTrust: { digest: record.contentDigest, configHash, trustedAt: Date.now() } }
      await saveRecord(state, next)
      receipt.changed = canonicalJson(record.hookTrust) !== canonicalJson(next.hookTrust)
    } else {
      const { hookTrust: _removed, ...rest } = record
      await saveRecord(state, rest)
      receipt.changed = record.hookTrust !== undefined
    }
    receipt.application = 'applied'
    return
  }
  if (request.action === 'enable') {
    receipt.stage = 'enable'
    if (!record.compatible) throw new Error(record.reason ?? 'Incompatible plugin')
    const conflicts = mcpManualConflicts(state, record, others)
    if (conflicts.length) throw new Error(`MCP server 名称冲突，无法启用：${conflicts.join('、')}`)
    const next = { ...record, enabled: true }
    await assertPluginMcpProjection(state, next, record)
    await saveRecord(state, next)
    await applyRuntime(state, true)
    receipt.changed = !record.enabled
    receipt.application = 'applied'
    return
  }
  if (request.action === 'disable') {
    receipt.stage = 'disable'
    state.hookScope.abortPlugin(pluginIdOf(record))
    await withdrawPluginCapabilities(state, record)
    const next = { ...record, enabled: false }
    await saveRecord(state, next)
    await applyRuntime(state, true)
    receipt.changed = record.enabled
    receipt.application = 'applied'
    return
  }
  if (request.action === 'remove') {
    receipt.stage = 'remove'
    const pluginId = pluginIdOf(record)
    state.hookScope.abortPlugin(pluginId)
    const existingRetained = state.store.read().retainedSecrets ?? []
    const existingOwners = state.store.read().retainedSecretOwners ?? {}
    const currentSecretRefs = (record.mcpSecretKeys ?? []).flatMap((secretKey) => {
      const parsedKey = parseSecretKeyId(secretKey)
      return parsedKey ? [pluginMcpSecretRef(pluginId, parsedKey.serverName, parsedKey.key)] : []
    })
    const pluginSecretRefs = [...new Set([...currentSecretRefs, ...existingRetained.filter((ref) => existingOwners[ref] === pluginId)])]
    const retainCredentials = request.retainCredentials === true
    const oauthKeys = (record.manifest.mcpServers ?? []).filter((server) => server.oauth).map((server) => oauthStorageKey(pluginId, server.serverName))
    const existingOAuthOwners = state.store.read().retainedOAuthOwners ?? {}
    const pluginOAuthKeys = [
      ...new Set([
        ...oauthKeys,
        ...Object.entries(existingOAuthOwners)
          .filter(([, owner]) => owner === pluginId)
          .map(([key]) => key),
      ]),
    ]
    if (pluginSecretRefs.length || existingRetained.length || pluginOAuthKeys.length || Object.keys(existingOAuthOwners).length) {
      const remainingRetained = existingRetained.filter((ref) => !pluginSecretRefs.includes(ref))
      const retainedSecrets = retainCredentials ? [...new Set([...remainingRetained, ...pluginSecretRefs])] : remainingRetained
      if (retainedSecrets.length > 256) throw new Error('保留的 MCP 秘密引用超过 256 项上限')
      const nextOwners: Record<string, string> = {}
      for (const [ref, owner] of Object.entries(existingOwners)) if (retainedSecrets.includes(ref) && owner !== pluginId) nextOwners[ref] = owner
      if (retainCredentials) for (const ref of pluginSecretRefs) nextOwners[ref] = pluginId
      const nextOAuthOwners: Record<string, string> = {}
      for (const [key, owner] of Object.entries(existingOAuthOwners)) if (!pluginOAuthKeys.includes(key) && owner !== pluginId) nextOAuthOwners[key] = owner
      if (retainCredentials) for (const key of pluginOAuthKeys) nextOAuthOwners[key] = pluginId
      if (Object.keys(nextOAuthOwners).length > 256) throw new Error('保留的 OAuth 授权超过 256 项上限')
      await commitState(state, (current) => {
        const { retainedSecrets: _oldSecrets, retainedSecretOwners: _oldOwners, retainedOAuthOwners: _oldOAuth, ...rest } = current
        return {
          ...rest,
          ...(retainedSecrets.length ? { retainedSecrets } : {}),
          ...(Object.keys(nextOwners).length ? { retainedSecretOwners: nextOwners } : {}),
          ...(Object.keys(nextOAuthOwners).length ? { retainedOAuthOwners: nextOAuthOwners } : {}),
        }
      })
    }
    await withdrawPluginCapabilities(state, record)
    await saveRecord(state, { ...record, enabled: false })
    await applyRuntime(state, true)
    invalidateParsedCache(state, record)
    await rm(cacheRootForManifest(state, record), { recursive: true, force: true })
    if (request.removeData === true) await rm(pluginDataDirectory(state.directory, pluginId), { recursive: true, force: true })
    if (!retainCredentials) {
      for (const key of pluginOAuthKeys) await clearPluginOAuth(state.mcpRuntime, key)
    }
    await removeRecord(state, record)
    removePluginHookDiagnostics(state, pluginId)
    // Re-project after the record is gone so plugin_ secret refs no longer retained are cleaned up.
    await applyRuntime(state, true)
    receipt.changed = true
    receipt.application = 'applied'
    return
  }
  throw new Error('Unknown plugin action')
}

const activeCatalog = (state: PluginManagerState): PluginCatalog =>
  pluginRecords(state)
    .filter((record) => record.enabled && record.compatible)
    .map((record) => ({ id: pluginIdOf(record), version: record.manifest.version }))

const retainedCredentialSummaries = (saved: PluginState): PluginRetainedCredential[] => {
  const owners = saved.retainedSecretOwners ?? {}
  const retained = new Set(saved.retainedSecrets ?? [])
  const oauthOwners = saved.retainedOAuthOwners ?? {}
  const counts = new Map<string, { secretRefCount: number; oauthKeyCount: number }>()
  for (const [ref, owner] of Object.entries(owners)) {
    if (!retained.has(ref)) continue
    const entry = counts.get(owner) ?? { secretRefCount: 0, oauthKeyCount: 0 }
    entry.secretRefCount++
    counts.set(owner, entry)
  }
  for (const owner of Object.values(oauthOwners)) {
    const entry = counts.get(owner) ?? { secretRefCount: 0, oauthKeyCount: 0 }
    entry.oauthKeyCount++
    counts.set(owner, entry)
  }
  return [...counts]
    .filter(([, counts]) => counts.secretRefCount > 0 || counts.oauthKeyCount > 0)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([pluginId, counts]) => ({ pluginId, ...counts }))
}

const publicView = (state: PluginManagerState): PluginManagerView => {
  const saved = state.store.read()
  const diagnostics = hookDiagnosticList(state)
  const retainedCredentials = retainedCredentialSummaries(saved)
  return {
    revision: saved.revision,
    schemaVersion: 2,
    plugins: saved.plugins,
    operations: saved.operations,
    ...(saved.withdrawnCapabilities ? { withdrawnCapabilities: saved.withdrawnCapabilities } : {}),
    ...(diagnostics.length ? { hookDiagnostics: diagnostics } : {}),
    ...(retainedCredentials.length ? { retainedCredentials } : {}),
    active: activeCatalog(state),
    protectedIds: [],
    restartRequired: [],
  }
}

const performSetMcpSecret = async (
  state: PluginManagerState,
  pluginId: string,
  serverName: string,
  key: string,
  value: string | null,
  persistence: 'protected' | 'memory' | undefined,
  signal: AbortSignal | undefined,
  expectedDigest?: string,
): Promise<void> => {
  if (!state.mcpRuntime) throw new Error('MCP 服务尚未就绪')
  signal?.throwIfAborted()
  const record = findRecord(state, pluginId)
  if (!record) throw new Error('Installed plugin required')
  if (expectedDigest !== undefined && record.contentDigest !== expectedDigest) throw new Error('Plugin record changed during confirmation; refresh and retry')
  if (!record.enabled || !record.compatible) throw new Error('启用插件后才能配置 MCP 秘密')
  const server = (record.manifest.mcpServers ?? []).find((row) => row.serverName === serverName)
  if (!server) throw new Error('插件未声明该 MCP server')
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) || !Object.hasOwn(server.transport === 'stdio' ? (server.env ?? {}) : (server.headers ?? {}), key)) throw new Error('插件未声明该 MCP 环境变量或请求头')
  if (value !== null && (typeof value !== 'string' || value.length === 0 || value.length > 8192)) throw new Error('MCP 秘密值无效')
  const keyId = `${serverName}.${key}`
  const previousKeys = record.mcpSecretKeys ?? []
  const nextKeys = value === null ? previousKeys.filter((entry) => entry !== keyId) : previousKeys.includes(keyId) ? previousKeys : [...previousKeys, keyId]
  if (nextKeys.length > 64 || keyId.length > 300) throw new Error('插件 MCP 秘密键数量或标识超过上限')
  const { mcpSecretKeys: _old, ...recordBase } = record
  const updated: PluginRecord = nextKeys.length ? { ...recordBase, mcpSecretKeys: nextKeys } : recordBase
  signal?.throwIfAborted()
  await saveRecord(state, updated)
  try {
    signal?.throwIfAborted()
    await applyRuntime(
      state,
      true,
      {
        secrets: { [pluginMcpSecretRef(pluginId, serverName, key)]: value },
        ...(persistence ? { persistence } : {}),
      },
      { strictMcpProjection: true },
    )
  } catch (error: unknown) {
    const rollbackErrors: string[] = []
    await saveRecord(state, record).catch((rollback: unknown): void => {
      rollbackErrors.push(`record: ${rollback instanceof Error ? rollback.message : '无法恢复记录'}`)
    })
    await applyRuntime(state, true).catch((rollback: unknown): void => {
      rollbackErrors.push(`runtime: ${rollback instanceof Error ? rollback.message : '无法恢复运行时'}`)
    })
    if (rollbackErrors.length) throw new Error(`${error instanceof Error ? error.message : 'MCP 秘密保存失败'}；回滚失败：${rollbackErrors.join('；')}`.slice(0, 4000), { cause: error })
    throw error
  }
}

const oauthStorageKey = (pluginId: string, serverName: string): string => `${pluginId}\0${serverName}`

const clearPluginOAuth = async (runtime: PluginManagerState['mcpRuntime'], key: string): Promise<void> => {
  if (!runtime) return
  if (runtime.clearOAuth) {
    await runtime.clearOAuth(key)
    return
  }
  await runtime.writeOAuth?.(key, null)
}

const oauthTarget = (state: PluginManagerState, pluginId: string, serverName: string) => {
  const record = findRecord(state, pluginId)
  if (!record) throw new Error('Installed plugin required')
  if (!record.enabled || !record.compatible) throw new Error('启用插件后才能授权 MCP 服务')
  const server = (record.manifest.mcpServers ?? []).find((row) => row.serverName === serverName)
  if (!server || server.transport !== 'streamable-http' || !server.oauth) throw new Error('插件未声明需要 OAuth 的 MCP server')
  return { record, server, oauth: server.oauth }
}

const performAuthorizeMcp = async (
  state: PluginManagerState,
  pluginId: string,
  serverName: string,
  options: { clientSecret?: string; signal?: AbortSignal; resolvedOAuth?: import('../../capabilities/mcp/mcp-oauth.ts').ResolvedMcpOAuthConfig },
): Promise<void> => {
  const { server, oauth } = oauthTarget(state, pluginId, serverName)
  const key = oauthStorageKey(pluginIdOf(findRecord(state, pluginId)!), serverName)
  if (!state.openExternal) throw new Error('当前环境无法打开 OAuth 授权页面')
  if (!state.mcpRuntime?.readOAuth || !state.mcpRuntime.writeOAuth) throw new Error('MCP 服务尚未就绪')
  await runOAuthAuthorization({
    serverName: key,
    oauth,
    store: {
      readOAuth: state.mcpRuntime.readOAuth,
      writeOAuth: state.mcpRuntime.writeOAuth,
      ...(state.mcpRuntime.oauthEpoch ? { oauthEpoch: state.mcpRuntime.oauthEpoch } : {}),
    },
    openExternal: state.openExternal,
    ...(server.url ? { resourceUrl: server.url } : {}),
    ...(options.clientSecret ? { clientSecret: options.clientSecret } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.resolvedOAuth ? { resolvedOAuth: options.resolvedOAuth } : {}),
  })
  await state.mcpRuntime.reconnect?.(serverName)
}

const performClearMcpOAuth = async (state: PluginManagerState, pluginId: string, serverName: string): Promise<void> => {
  const { record } = oauthTarget(state, pluginId, serverName)
  if (!state.mcpRuntime) throw new Error('MCP 服务尚未就绪')
  const key = oauthStorageKey(pluginIdOf(record), serverName)
  if (state.mcpRuntime.clearOAuth) await state.mcpRuntime.clearOAuth(key)
  else {
    if (!state.mcpRuntime.writeOAuth || !state.mcpRuntime.readOAuth) throw new Error('MCP 服务尚未就绪')
    await clearOAuthAuthorization(
      {
        readOAuth: state.mcpRuntime.readOAuth,
        writeOAuth: state.mcpRuntime.writeOAuth,
        ...(state.mcpRuntime.oauthEpoch ? { oauthEpoch: state.mcpRuntime.oauthEpoch } : {}),
      },
      key,
    )
  }
  await state.mcpRuntime.reconnect?.(serverName)
}

const performInspect = async (state: PluginManagerState, source: string, authority: Pick<PluginOperationAuthority, 'signal' | 'guard'>): Promise<PluginInspection> => {
  if (state.closed) throw new Error('Plugin manager is closed')
  if (!source) throw new Error('Installation source required')
  await authority.guard()
  authority.signal.throwIfAborted()
  const result = await inspectSourceValue(source, authority.signal, join(state.directory, 'plugins', 'cache'))
  await authority.guard()
  return result.inspection
}

const performOperate = async (state: PluginManagerState, operationId: string, action: PluginAction, authority: PluginOperationAuthority): Promise<PluginReceipt> => {
  const request = parseDto(PluginActionSchema, action)
  const auditRequest = { ...request, ...(request.source ? { source: request.source.slice(0, 2048) } : {}) }
  const previous = state.store.read().operations.find((row) => row.operationId === operationId)
  if (previous) {
    if (canonicalJson(previous.request) !== canonicalJson(auditRequest)) throw new Error('Operation id is already bound to another request')
    return structuredClone(previous)
  }
  const receipt: PluginReceipt = {
    operationId,
    request: auditRequest,
    phase: 'started',
    startedAt: Date.now(),
    changed: false,
    application: 'unchanged',
    stage: 'check',
    error: null,
  }
  await authority.guard()
  authority.signal.throwIfAborted()
  await recordReceipt(state, receipt)
  try {
    await executeAction(state, receipt, request, authority)
  } catch (error: unknown) {
    receipt.error = {
      code: authority.signal.aborted ? 'cancelled' : `${receipt.stage}-failed`,
      message: (error instanceof Error ? error.message : 'Plugin operation failed').slice(0, 4000),
    }
    receipt.application = 'failed'
  }
  if (receipt.phase !== 'unknown') receipt.phase = 'settled'
  receipt.finishedAt = Date.now()
  await recordReceipt(state, receipt)
  return structuredClone(parseDto(PluginReceiptSchema, receipt))
}

const markInterruptedOperations = async (store: DurableStore<PluginState>): Promise<void> => {
  const interrupted = store.read().operations.filter((flight) => flight.phase === 'started')
  if (!interrupted.length) return
  const now = Date.now()
  await store.commit(
    store.revision(),
    () => {},
    (current) => ({
      ...current,
      revision: current.revision + 1,
      schemaVersion: 2,
      operations: current.operations.map((flight) =>
        flight.phase === 'started'
          ? {
              ...flight,
              phase: 'unknown' as const,
              application: 'unknown' as const,
              finishedAt: now,
              error: { code: 'interrupted', message: '插件操作在完成前中断；请核对缓存、记录与诊断后再重试。' },
            }
          : flight,
      ),
    }),
  )
}

/** Open the Profile's Agent Plugins v2 manager and discard unsupported v1 records. */
export const openPluginManager = async (options: OpenPluginManagerOptions): Promise<PluginManager> => {
  const directory = join(options.directory, 'plugins')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const trustedSkills = options.trustedSkills
  if (!trustedSkills) throw new Error('Plugin manager requires trustedSkills')
  const store = await openDurableStore<PluginState>({
    directory,
    name: 'manager',
    version: 1,
    limit: 16 * 1024 * 1024,
    initial: { revision: 0, schemaVersion: 2, plugins: [], operations: [] },
    validate: normalizeState,
  })
  const diagnostics = new Map<string, PluginHookDiagnostic>()
  for (const entry of store.read().hookDiagnostics ?? []) diagnostics.set(hookDiagnosticKey(entry), entry)
  const state: PluginManagerState = {
    directory: options.directory,
    trustedSkills,
    store,
    queue: createSerialQueue(),
    running: new Map(),
    listeners: createChangeNotifier(),
    closed: false,
    skillReleases: new Map(),
    parsedCache: new Map(),
    parsedCacheBytes: 0,
    openExternal: options.openExternal,
    hookScope: createHookRuntimeScope(),
    hookDiagnostics: diagnostics,
    hookDiagnosticsPersistScheduled: false,
    hookDiagnosticsDirty: false,
  }
  await pruneGitMarketplaceCache(join(directory, 'cache')).catch((): void => {})
  await rm(join(directory, 'cache', '.staging'), { recursive: true, force: true }).catch((): void => {})
  await rm(join(directory, 'cache', 'git', '.staging'), { recursive: true, force: true }).catch((): void => {})
  await markInterruptedOperations(store)
  await pruneOrphanPluginCaches(state).catch((error: unknown) => {
    console.warn('Plugin cache GC failed:', error)
  })
  state.trustedSkills.setWithdrawn((store.read().withdrawnCapabilities ?? []).flatMap((row) => row.skills))
  // Re-register skills from the stored enabled plugins; runtime issues are reconciled on the first operation.
  await applyRuntime(state, false)
  return {
    view: () => publicView(state),
    inspectSource: (operationId, source, authority) => {
      const active = state.running.get(operationId)
      if (active)
        return active.kind === 'inspect' && active.request.source === source
          ? (active.work as Promise<PluginInspection>)
          : Promise.reject(new Error('Operation id is already bound to another request'))
      const abort = new AbortController()
      const signal = AbortSignal.any([authority.signal, abort.signal])
      const work = state.queue.run(() => performInspect(state, source, { signal, guard: authority.guard }))
      state.running.set(operationId, { abort, work, request: { action: 'inspect', source }, kind: 'inspect' })
      void work
        .finally(() => {
          if (state.running.get(operationId)?.work === work) state.running.delete(operationId)
        })
        .catch((): void => {})
      return work
    },
    operate: (operationId, action, authority) => {
      const request = parseDto(PluginActionSchema, action)
      const active = state.running.get(operationId)
      if (active) {
        if (active.kind === 'operate' && canonicalJson(active.request) === canonicalJson(request)) return active.work as Promise<PluginReceipt>
        return Promise.reject(new Error('Operation id is already bound to another request'))
      }
      const abort = new AbortController()
      const bound = { ...authority, signal: AbortSignal.any([authority.signal, abort.signal]) }
      const work = state.queue.run(async () => {
        const result = await performOperate(state, operationId, request, bound)
        if (request.action === 'install' || request.action === 'update' || request.action === 'remove')
          await pruneOrphanPluginCaches(state).catch((error: unknown) => {
            console.warn('Plugin cache GC failed:', error)
          })
        return result
      })
      state.running.set(operationId, { abort, work, request, kind: 'operate' })
      void work
        .finally(() => {
          if (state.running.get(operationId)?.work === work) state.running.delete(operationId)
        })
        .catch((): void => {})
      return work
    },
    cancel: async (id) => {
      const operation = state.running.get(id)
      operation?.abort.abort()
      await operation?.work.catch((): void => {})
    },
    subscribe: state.listeners.subscribe,
    previewMcpOAuth: async (pluginId, serverName, signal) => {
      if (state.closed) throw new Error('Plugin manager is closed')
      return await state.queue.run(async () => {
        const { server, oauth } = oauthTarget(state, pluginId, serverName)
        signal?.throwIfAborted()
        const resolved = await resolveMcpOAuthConfig(oauth, { ...(server.url ? { resourceUrl: server.url } : {}), ...(signal ? { signal } : {}) })
        signal?.throwIfAborted()
        return {
          authorizationUrl: resolved.authorizationUrl,
          tokenUrl: resolved.tokenUrl,
          ...(resolved.registrationUrl ? { registrationUrl: resolved.registrationUrl } : {}),
          ...((resolved.resource ?? server.url) ? { resourceUrl: resolved.resource ?? server.url! } : {}),
          ...(resolved.discovery ? { discovery: true } : {}),
          clientMode: resolved.client.mode,
          ...(resolved.client.clientId ? { clientId: resolved.client.clientId } : {}),
          resolvedOAuth: resolved,
        }
      })
    },
    authorizeMcpServer: async (pluginId, serverName, options) => {
      if (state.closed) throw new Error('Plugin manager is closed')
      await state.queue.run(() => performAuthorizeMcp(state, pluginId, serverName, options))
    },
    clearMcpOAuth: async (pluginId, serverName) => {
      if (state.closed) throw new Error('Plugin manager is closed')
      await state.queue.run(() => performClearMcpOAuth(state, pluginId, serverName))
    },
    runHooks: async (event, input, options = {}) => {
      if (state.closed) throw new Error('Plugin manager is closed')
      const signal = options.signal ?? new AbortController().signal
      signal.throwIfAborted()
      const records = pluginRecords(state).filter(isPluginHookTrustCurrent)
      const manualNames = new Set(state.mcpRuntime?.view().servers.map((server) => server.serverName) ?? [])
      const enabledServers = new Map<string, Set<string>>()
      for (const row of pluginRecords(state).filter((entry) => entry.enabled)) {
        for (const server of row.manifest.mcpServers ?? []) {
          const names = enabledServers.get(server.serverName) ?? new Set<string>()
          names.add(pluginIdOf(row))
          enabledServers.set(server.serverName, names)
        }
      }
      const targets = records.flatMap((record) => {
        const entries = record.manifest.hooks?.entries?.filter((entry) => entry.event === event) ?? []
        if (!entries.length) return []
        const pluginId = pluginIdOf(record)
        const ownServers = new Set((record.manifest.mcpServers ?? []).map((server) => server.serverName))
        return [
          {
            pluginId,
            root: cacheRootForManifest(state, record),
            dataDirectory: pluginDataDirectory(state.directory, pluginId),
            entries,
            callMcpTool: async (serverName: string, toolName: string, args: Record<string, unknown>, hookSignal: AbortSignal) => {
              const owners = enabledServers.get(serverName)
              if (ownServers.has(serverName)) {
                if (manualNames.has(serverName) || (owners && owners.size > 1)) throw new Error(`mcp_tool hook 目标 server 同名歧义：${serverName}`)
                const projected = state.mcpRuntime?.view().pluginServers
                if (projected && !projected.some((server) => server.serverName === serverName)) throw new Error(`mcp_tool hook 目标 server 未投影：${serverName}`)
              } else if (!manualNames.has(serverName)) {
                if (owners && owners.size > 1) throw new Error(`mcp_tool hook 目标 server 同名歧义：${serverName}`)
                if (owners && owners.size === 1) throw new Error(`mcp_tool hook 只能调用本插件或手动 MCP server：${serverName}`)
                throw new Error(`mcp_tool hook 目标 server 不存在：${serverName}`)
              }
              if (!state.mcpRuntime?.callTool) throw new Error('MCP 服务尚未就绪；mcp_tool hook 不会启动 server')
              return state.mcpRuntime.callTool(serverName, toolName, args, hookSignal)
            },
          },
        ]
      })
      const outcome = await runPluginHooks({
        event,
        input: { ...input, hook_event_name: event },
        targets,
        signal,
        scope: state.hookScope,
        onBackgroundDiagnostic: (diagnostic) => recordHookDiagnostics(state, [diagnostic]),
      })
      if (outcome.diagnosticEntries.length) recordHookDiagnostics(state, outcome.diagnosticEntries)
      return outcome
    },
    setMcpSecret: async (pluginId, serverName, key, value, persistence, signal, expectedDigest) => {
      if (state.closed) throw new Error('Plugin manager is closed')
      await state.queue.run(() => performSetMcpSecret(state, pluginId, serverName, key, value, persistence, signal, expectedDigest))
    },
    readableRoots: () =>
      pluginRecords(state).flatMap((record) => {
        if (!record.enabled || !record.compatible) return []
        const root = cacheRootForManifest(state, record)
        try {
          const stat = lstatSync(root)
          if (!stat.isDirectory() || stat.isSymbolicLink()) return []
          return [{ pluginId: pluginIdOf(record), root: realpathSync.native(root) }]
        } catch {
          return []
        }
      }),
    attachMcp: async (service) => {
      state.mcpRuntime = service
      state.mcpAppliedSignature = undefined
      state.mcpRetainedSignature = undefined
      service?.setWithdrawnTools?.((state.store.read().withdrawnCapabilities ?? []).flatMap((row) => row.tools))
      await state.queue.run(async () => {
        if (!state.closed) {
          await applyRuntime(state, true).catch((): void => {})
        }
      })
    },
    attachSkills: async (observe, subscribe) => {
      state.externalSkillUnsubscribe?.()
      state.externalSkillUnsubscribe = undefined
      state.externalSkillRefreshPending = false
      state.externalSkillNames = observe
      if (observe && subscribe) {
        state.externalSkillUnsubscribe = subscribe(() => {
          if (state.externalSkillRefreshPending) return
          state.externalSkillRefreshPending = true
          void state.queue.run(async () => {
            state.externalSkillRefreshPending = false
            if (!state.closed) await applyRuntime(state, true).catch((): void => {})
          })
        })
      }
      await state.queue.run(async () => {
        if (!state.closed) await applyRuntime(state, true)
      })
    },
    close: async () => {
      state.closed = true
      state.hookScope.abortAll()
      state.externalSkillRefreshPending = false
      state.externalSkillUnsubscribe?.()
      state.externalSkillUnsubscribe = undefined
      state.running.forEach(({ abort }) => abort.abort())
      state.running.clear()
      await state.queue.drain()
      for (const releases of state.skillReleases.values()) releases.forEach((release) => release())
      state.skillReleases.clear()
      state.parsedCache.clear()
      state.parsedCacheBytes = 0
      state.mcpRuntime = undefined
      await state.store.close()
      state.listeners.clear()
    },
  }
}
