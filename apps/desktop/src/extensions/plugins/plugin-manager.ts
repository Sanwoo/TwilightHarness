import {
  PluginActionSchema,
  PluginManifestSchema,
  PluginStateSchema,
  type PluginAction,
  type PluginInspection,
  type PluginManagerView,
  type PluginReceipt,
  type PluginRecord,
  type PluginState,
} from '@workspace/shared/capabilities'
import { canonicalJson, createChangeNotifier, createSerialQueue, parseDto } from '@workspace/shared/common'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseDocument } from 'yaml'
import { runtimeVersions, type RuntimePaths } from '../../platform/primary-runtime/runtime-definition.ts'
import type { RuntimeResolver } from '../../platform/primary-runtime/runtime-resolver.ts'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import type { HostPluginContext, PluginHost } from './plugin-host.ts'
import { preparePluginInstallation, readPluginBuildState, readPluginPublication, savePluginFile, type PluginInstallation } from './plugin-installation.ts'
import {
  PackageMetadataSchema,
  detachLocalPackageCopy,
  inspectLocalPluginSource,
  installedPackageManifest,
  packageFile,
  pluginCompatibility,
  readLocalPackageTree,
  readPluginPackage,
} from './plugin-package.ts'

export interface PluginOperationAuthority {
  signal: AbortSignal
  guard: () => Promise<void>
  approveBuilds: (builds: string[], signal: AbortSignal) => Promise<boolean>
  /** Bind the operation to the exact installed record shown in the trusted prompt. */
  expectedRecord?: PluginRecord | null
  /** Bind install/update confirmation to the exact inspected package shown in the trusted prompt. */
  expectedInspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>
}
export interface PluginManager {
  view: () => PluginManagerView
  operate: (operationId: string, action: PluginAction, authority: PluginOperationAuthority) => Promise<PluginReceipt>
  inspectSource: (operationId: string, source: string, authority: Pick<PluginOperationAuthority, 'signal' | 'guard'>) => Promise<PluginInspection>
  cancel: (operationId: string) => Promise<void>
  subscribe: (listener: () => void) => () => void
  close: () => Promise<void>
}
const protectedIds = ['general', 'plugin-manager']
const optionalFile = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf8') : null)
const readDependencies = (path: string): Map<string, string> => {
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!manifest || typeof manifest !== 'object') throw new Error('Invalid plugin installation manifest')
  if (!('dependencies' in manifest)) return new Map()
  if (!manifest.dependencies || typeof manifest.dependencies !== 'object' || Array.isArray(manifest.dependencies)) throw new Error('Invalid plugin dependencies')
  return new Map(Object.entries(manifest.dependencies).filter((row): row is [string, string] => typeof row[1] === 'string'))
}
const redact = (text: string): string => {
  let safe = text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@').replace(/((?:token|password|secret|api[_-]?key|authorization)\s*[=:]\s*)[^\s,;]+/gi, '$1[redacted]')
  Object.entries(process.env)
    .filter(([key, value]) => /key|token|secret|password|credential|authorization/i.test(key) && value && value.length >= 4)
    .forEach(([, value]) => {
      safe = safe.replaceAll(value!, '[redacted]')
    })
  return safe.slice(-131072)
}

/** One Profile owns the pnpm scope, receipts and module lifetimes. Package processes use the process host for supervision. */
export const openPluginManager = async (options: { directory: string; host: PluginHost; processes: ProcessHost; runtime: Pick<RuntimeResolver, 'resolve'> }): Promise<PluginManager> => {
  const directory = join(options.directory, 'plugins')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const manifestPath = join(directory, 'package.json')
  const workspacePath = join(directory, 'pnpm-workspace.yaml')
  if (!existsSync(manifestPath))
    await savePluginFile(manifestPath, JSON.stringify({ name: 'twilight-profile-plugins', private: true, type: 'module', packageManager: `pnpm@${runtimeVersions.pnpm}`, dependencies: {} }))
  // Build decisions are invocation-local. A crash cannot turn one approval into a permanent grant.
  const saveBuilds = async (builds: string[]): Promise<void> => {
    const original = optionalFile(workspacePath)
    const document = parseDocument(original ?? '{}')
    const settings = document.toJS()
    if (document.errors.length || !settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Malformed plugin workspace settings')
    document.set('allowBuilds', Object.fromEntries(builds.map((name) => [name, true])))
    const next = document.toString()
    if (next !== original) await savePluginFile(workspacePath, next)
  }
  await saveBuilds([])
  const store = await openDurableStore({
    directory,
    name: 'manager',
    limit: 16 * 1024 * 1024,
    initial: { revision: 0, plugins: [], operations: [] } as PluginState,
    validate: (value) => parseDto(PluginStateSchema, value),
  })
  options.host.setWithdrawnCapabilities(store.read().withdrawnCapabilities ?? [])
  const queue = createSerialQueue()
  const listeners = createChangeNotifier()
  const running = new Map<string, { abort: AbortController; work: Promise<unknown>; request: PluginAction; kind: 'operate' | 'inspect' }>()
  const trackOperation = <T>(operationId: string, request: PluginAction, kind: 'operate' | 'inspect', abort: AbortController, signal: AbortSignal, execute: () => Promise<T>): Promise<T> => {
    let started = false
    let rejectQueued: (error: Error) => void = () => {}
    const cancelledBeforeStart = new Promise<never>((_, reject): void => {
      rejectQueued = reject
    })
    const cancelWhileQueued = (): void => {
      if (!started) rejectQueued(new Error('Package operation cancelled before start'))
    }
    signal.addEventListener('abort', cancelWhileQueued, { once: true })
    if (signal.aborted) cancelWhileQueued()
    const underlying = queue.run(async (): Promise<T> => {
      started = true
      signal.removeEventListener('abort', cancelWhileQueued)
      return execute()
    })
    const work = Promise.race([underlying, cancelledBeforeStart])
    running.set(operationId, { abort, work, request, kind })
    const release = (): void => {
      if (running.get(operationId)?.abort === abort) running.delete(operationId)
    }
    void underlying.finally(release).catch((): void => {})
    void work.then(release, release)
    return work
  }
  const loaded = new Set<string>()
  const restart = new Set<string>()
  const unsafeDisposals = new Set<string>()
  let processUnsettled = false
  let closed = false
  let invocation: RuntimePaths | undefined
  const notify = (): void => listeners.notify()
  const commit = async (update: (state: PluginState) => PluginState): Promise<void> => {
    await store.commit(
      store.revision(),
      () => {},
      (state) => ({ ...update(state), revision: state.revision + 1 }),
    )
    options.host.setWithdrawnCapabilities(store.read().withdrawnCapabilities ?? [])
    notify()
  }
  const put = (record: PluginRecord): Promise<void> => {
    const saved = store.read().plugins.find((row) => row.manifest.id === record.manifest.id)
    if (saved && canonicalJson(saved) === canonicalJson(record)) return Promise.resolve()
    return commit((state) => ({ ...state, plugins: [...state.plugins.filter((row) => row.manifest.id !== record.manifest.id), record] }))
  }
  const installed = (name: string): string => realpathSync(join(directory, 'node_modules', name))
  const buildState = (): ReturnType<typeof readPluginBuildState> => readPluginBuildState(directory)
  const pendingFor = (packageName: string, pending: string[]): string[] => {
    const packages = new Set<string>()
    const visited = new Set<string>()
    const visit = (directory: string): void => {
      if (visited.has(directory)) return
      visited.add(directory)
      const path = join(directory, 'package.json')
      const metadata = parseDto(PackageMetadataSchema, JSON.parse(readFileSync(path, 'utf8')))
      packages.add(metadata.name)
      const resolver = createRequire(path)
      Object.keys({ ...metadata.dependencies, ...metadata.optionalDependencies, ...metadata.peerDependencies }).forEach((name) => {
        const dependency = installedPackageManifest(resolver, name)
        if (dependency) visit(realpathSync(join(dependency, '..')))
      })
    }
    visit(installed(packageName))
    return pending.filter((selector) => packages.has(selector.match(/^(@[^/]+\/[^@]+|[^@]+)@/)?.[1] ?? selector))
  }
  /** Re-read installation facts at every lifecycle boundary, including immediately before evaluation. */
  const checkInstalled = (record: PluginRecord): { root: string; actual: ReturnType<typeof readPluginPackage>; entry: string; reason: string | null; pending: string[] } => {
    if (!readDependencies(manifestPath).has(record.packageName)) throw new Error('Package is absent from the installation manifest')
    const root = installed(record.packageName)
    const actual = readPluginPackage(root)
    if (actual.packageName !== record.packageName || canonicalJson(actual.manifest) !== canonicalJson(record.manifest)) throw new Error('Installed manifest changed; inspect and update explicitly')
    const entry = packageFile(root, actual.manifest.hostEntry)
    if (actual.manifest.clientEntry) packageFile(root, actual.manifest.clientEntry)
    if (readPluginPublication(directory)?.pluginId === record.manifest.id) throw new Error('Package publication was interrupted; retry the package operation before activation')
    return { root, actual, entry, reason: pluginCompatibility(actual.manifest), pending: [...new Set([...record.pendingBuilds, ...pendingFor(record.packageName, buildState().all)])] }
  }
  const activate = async (record: PluginRecord): Promise<void> => {
    if (restart.has(record.manifest.id)) throw new Error('Restart required before loading this replacement')
    const { root, actual, entry, reason, pending } = checkInstalled(record)
    if (reason) throw new Error(reason)
    if (pending.length) throw new Error('Package build scripts require approval before activation')
    // A failed evaluation can also leave transitive modules in Node's cache.
    loaded.add(record.manifest.id)
    const module: unknown = await import(`${pathToFileURL(entry).href}?activation=${randomUUID()}`)
    if (!module || typeof module !== 'object' || !('activate' in module) || typeof module.activate !== 'function') throw new Error('Plugin must export activate(context)')
    options.host.activate(actual.manifest, module.activate as (context: HostPluginContext) => { dispose: () => void | Promise<void> }, root)
    await acknowledgeActivation(record.manifest.id)
  }
  const acknowledgeActivation = (id: string): Promise<void> => {
    const saved = store.read()
    if (!saved.plugins.some((row) => row.manifest.id === id && row.reason !== null) && !saved.withdrawnCapabilities?.some((row) => row.pluginId === id)) return Promise.resolve()
    return commit((state) => ({
      ...state,
      plugins: state.plugins.map((row) => (row.manifest.id === id ? { ...row, reason: null } : row)),
      withdrawnCapabilities: state.withdrawnCapabilities?.filter((row) => row.pluginId !== id),
    }))
  }
  const reconcilePackages = async (): Promise<void> => {
    const retired: string[] = []
    for (const record of store.read().plugins) {
      let issue: string | null = null
      let pending = record.pendingBuilds
      try {
        const checked = checkInstalled(record)
        issue = checked.reason
        pending = checked.pending
      } catch (error: unknown) {
        issue = redact(error instanceof Error ? error.message : 'Installed package unavailable').slice(0, 4000)
      }
      await commit((state) => ({
        ...state,
        plugins: state.plugins.map((row) => (row.manifest.id === record.manifest.id ? { ...row, compatible: !issue, reason: issue ?? row.reason, pendingBuilds: pending } : row)),
      }))
      if ((issue || pending.length) && options.host.catalog().some((row) => row.id === record.manifest.id)) {
        // Damage is not an authorized lifecycle withdrawal and must not exempt historical integrity checks.
        retired.push(record.manifest.id)
        options.host.retire(record.manifest.id)
        if (options.host.canDispose(record.manifest.id)) {
          try {
            await options.host.dispose(record.manifest.id)
          } catch (error: unknown) {
            unsafeDisposals.add(record.manifest.id)
            restart.add(record.manifest.id)
            retired[retired.length - 1] += ` (dispose: ${redact(error instanceof Error ? error.message : 'Disposal failed')})`
          }
        } else restart.add(record.manifest.id)
      }
    }
    if (retired.length) throw new Error(`Plugin capabilities withdrawn until the installation is repaired: ${retired.join(', ')}`)
  }
  const run = async (args: string[], authority: PluginOperationAuthority, receipt: PluginReceipt, cwd = directory): Promise<void> => {
    await authority.guard()
    authority.signal.throwIfAborted()
    // The process host verifies the runtime again at every launch; retain only the pinned invocation paths.
    const paths = (invocation ??= await options.runtime.resolve())
    await authority.guard()
    authority.signal.throwIfAborted()
    // ProcessHost supplies a scrubbed environment. No model code or shell interpolation participates.
    const handle = await options.processes.start(
      {
        executable: paths.node,
        args: [
          paths.pnpm,
          ...args,
          '--config.manage-package-manager-versions=false',
          '--config.update-notifier=false',
          '--config.offline=false',
          '--config.strict-dep-builds=false',
          `--config.store-dir=${join(directory, '.store')}`,
          '--config.fetch-retries=0',
          '--config.extend-node-path=false',
        ],
        cwd,
        policy: { mode: 'danger-full-access', workspaceRoot: cwd, additionalWritableRoots: [] },
        timeoutMs: 300000,
        pty: false,
      },
      authority.signal,
    )
    try {
      const result = await handle.result
      receipt.packageResult = { exitCode: result.exitCode, status: result.status, output: redact(result.stdout + result.stderr), truncated: result.truncated }
      if (result.status === 'runner-failed') {
        processUnsettled = true
        receipt.phase = 'unknown'
        receipt.application = 'unknown'
      }
      if (result.status !== 'completed')
        throw new Error(result.status === 'cancelled' ? 'Package operation cancelled after process-tree cleanup' : `Package operation ${result.status}; exit ${result.exitCode}`)
    } finally {
      await handle.release()
    }
  }
  const inspect = async (source: string, authority: PluginOperationAuthority, receipt: PluginReceipt, computeDigest = true): Promise<PluginInspection> => {
    const local = await inspectLocalPluginSource(source, authority.signal, computeDigest)
    if (local) return local
    const kind = 'registry'
    if (!/^(?:@[a-z0-9_-]+\/)?[a-z0-9][a-z0-9._-]*(?:@[a-zA-Z0-9.*^~<>=| -]+)?$/.test(source) || source.startsWith('-'))
      throw new Error('Use an absolute local package directory or a registry package spec; URLs, Git sources and executable text are not admitted')
    await run(['view', source, 'name', 'version', 'twilight', '--json'], authority, receipt)
    const raw = parseDto(PackageMetadataSchema, JSON.parse(receipt.packageResult!.output))
    const manifest = parseDto(PluginManifestSchema, raw.twilight)
    if (!('version' in raw) || raw.version !== manifest.version) throw new Error('Package and plugin versions must match')
    const reason = pluginCompatibility(manifest)
    return { source: `${raw.name}@${manifest.version}`, kind, packageName: raw.name, manifest, compatible: !reason, reason }
  }
  const inspectSource: PluginManager['inspectSource'] = (operationId, source, authority) => {
    if (closed) return Promise.reject(new Error('Plugin manager is closed'))
    const request = parseDto(PluginActionSchema, { action: 'inspect', source })
    const active = running.get(operationId)
    if (active) {
      if (active.kind === 'inspect' && canonicalJson(active.request) === canonicalJson(request)) return active.work as Promise<PluginInspection>
      return Promise.reject(new Error('Operation id is already bound to another request'))
    }
    const abort = new AbortController()
    const bound = { signal: AbortSignal.any([authority.signal, abort.signal]), guard: authority.guard }
    const receipt: PluginReceipt = {
      operationId,
      request,
      phase: 'started',
      startedAt: Date.now(),
      changed: false,
      application: 'unchanged',
      stage: 'inspect',
      error: null,
      packageResult: null,
      pendingBuilds: [],
    }
    const work = trackOperation(operationId, request, 'inspect', abort, bound.signal, async (): Promise<PluginInspection> => {
      if (closed) throw new Error('Plugin manager is closed')
      await bound.guard()
      bound.signal.throwIfAborted()
      const inspection = await inspect(source, { signal: bound.signal, guard: bound.guard, approveBuilds: async (): Promise<boolean> => false }, receipt)
      await bound.guard()
      bound.signal.throwIfAborted()
      return inspection
    })
    return work
  }
  const fingerprint = (): string =>
    createHash('sha256')
      .update(
        JSON.stringify(['package.json', 'pnpm-lock.yaml', 'node_modules/.modules.yaml'].map((name) => optionalFile(join(directory, name)))) +
          JSON.stringify(
            existsSync(join(directory, 'node_modules'))
              ? readdirSync(join(directory, 'node_modules')).map((name) => {
                  const path = join(directory, 'node_modules', name)
                  return [name, statSync(path, { throwIfNoEntry: false })?.mtimeMs]
                })
              : [],
          ),
      )
      .digest('hex')
  interface PluginActionContext {
    operationId: string
    request: PluginAction
    authority: PluginOperationAuthority
    receipt: PluginReceipt
    recordReceipt: () => Promise<void>
    installation?: PluginInstallation
    packageOperation: boolean
  }

  const prepareInstallation = async (operationId: string, packageName: string, pluginId: string, replacing: boolean): Promise<PluginInstallation> => {
    const dependencies = readDependencies(manifestPath)
    return preparePluginInstallation({
      directory,
      target: { operationId, packageName, pluginId },
      protectedPackages: [...dependencies.keys()].filter((name) => name !== packageName),
      replacing,
    })
  }
  const installOrUpdate = async (context: PluginActionContext, record: PluginRecord | undefined, action: 'install' | 'update'): Promise<void> => {
    const { request, authority, receipt, recordReceipt } = context

    receipt.stage = 'inspect'
    if (!request.source || (action === 'update' && !record)) throw new Error('Source and installed update target required')
    const inspected = await inspect(request.source, authority, receipt)
    receipt.inspection = inspected
    if (authority.expectedInspection) {
      const expected = authority.expectedInspection
      if (
        inspected.source !== expected.source ||
        inspected.packageName !== expected.packageName ||
        canonicalJson(inspected.manifest) !== canonicalJson(expected.manifest) ||
        inspected.contentDigest !== expected.contentDigest
      )
        throw new Error('Plugin package changed during confirmation; refresh and retry')
    }
    let localFiles: Awaited<ReturnType<typeof readLocalPackageTree>>['files'] | undefined
    if (inspected.kind === 'local') {
      if (!inspected.contentDigest) throw new Error('Local plugin inspection is missing its content digest')
      await authority.guard()
      authority.signal.throwIfAborted()
      const tree = await readLocalPackageTree(inspected.source.slice(5), authority.signal)
      if (tree.digest !== inspected.contentDigest) throw new Error('Plugin package changed during confirmation; refresh and retry')
      localFiles = tree.files
    }
    if (!inspected.compatible) throw new Error(inspected.reason!)
    if (protectedIds.includes(inspected.manifest.id)) throw new Error('Protected plugin identity')
    if (action === 'install' && store.read().plugins.some((row) => row.manifest.id === inspected.manifest.id || row.packageName === inspected.packageName))
      throw new Error('Plugin already installed; use explicit update')
    if (record && (record.manifest.id !== inspected.manifest.id || record.packageName !== inspected.packageName)) throw new Error('Update must retain plugin and package identities')
    receipt.stage = action
    await recordReceipt()
    context.installation = await prepareInstallation(context.operationId, inspected.packageName, inspected.manifest.id, true)
    context.packageOperation = true
    await run(['add', inspected.source, '--save-exact', '--ignore-scripts', '--config.confirm-modules-purge=false'], authority, receipt, context.installation.directory)
    const stagedRoot = realpathSync(join(context.installation.directory, 'node_modules', inspected.packageName))
    if (localFiles) {
      await authority.guard()
      authority.signal.throwIfAborted()
      await detachLocalPackageCopy(
        stagedRoot,
        localFiles,
        ['package.json', inspected.manifest.hostEntry, ...(inspected.manifest.clientEntry ? [inspected.manifest.clientEntry] : [])],
        authority.signal,
      )
      await authority.guard()
      authority.signal.throwIfAborted()
    }
    const actual = readPluginPackage(stagedRoot)
    if (actual.packageName !== inspected.packageName || canonicalJson(actual.manifest) !== canonicalJson(inspected.manifest)) throw new Error('Installed metadata differs from inspection')
    packageFile(stagedRoot, actual.manifest.hostEntry)
    if (actual.manifest.clientEntry) packageFile(stagedRoot, actual.manifest.clientEntry)
    await context.installation.publish(async (): Promise<void> => {
      await authority.guard()
      authority.signal.throwIfAborted()
      if (options.host.catalog().some((row) => row.id === actual.manifest.id)) {
        if (!options.host.canDispose(actual.manifest.id)) {
          receipt.application = 'restart-required'
          throw new Error('Disable and restart before replacing a module that cannot be safely stopped')
        }
        const withdrawn = options.host.capabilities(actual.manifest.id)
        if (withdrawn) await commit((state) => ({ ...state, withdrawnCapabilities: [...(state.withdrawnCapabilities ?? []).filter((row) => row.pluginId !== actual.manifest.id), withdrawn] }))
        receipt.stage = 'dispose'
        receipt.changed = true
        await options.host.dispose(actual.manifest.id)
        receipt.stage = action
      }
      await authority.guard()
      authority.signal.throwIfAborted()
    })
    receipt.changed = true
    const pending = pendingFor(actual.packageName, buildState().all)
    const replacement: PluginRecord = { ...actual, source: inspected.source, enabled: record?.enabled ?? true, compatible: true, reason: null, pendingBuilds: pending }
    await put(replacement)
    await context.installation.complete()
    record = replacement
    receipt.pendingBuilds = pending
    if (loaded.has(actual.manifest.id)) {
      restart.add(actual.manifest.id)
      options.host.retireClient(actual.manifest.id)
      receipt.application = 'restart-required'
    } else if (pending.length) {
      receipt.stage = 'build'
    } else if (record.enabled) {
      receipt.stage = 'activate'
      await activate(record)
      receipt.application = 'applied'
    }
  }

  const approveBuilds = async (context: PluginActionContext, record: PluginRecord): Promise<void> => {
    const { request, authority, receipt } = context

    receipt.stage = 'build'
    const builds = request.builds ?? []
    const beforeBuild = buildState()
    const pending = [...new Set([...record.pendingBuilds, ...pendingFor(record.packageName, beforeBuild.all)])]
    if (!builds.length || builds.some((name) => !pending.includes(name) || !beforeBuild.all.includes(name))) throw new Error('Stale or empty build approval')
    if (!(await authority.approveBuilds(builds, authority.signal))) throw new Error('Build scripts were not approved; no scripts executed')
    await authority.guard()
    authority.signal.throwIfAborted()
    await saveBuilds(builds)
    context.packageOperation = true
    receipt.changed = true
    try {
      const ignored = builds.filter((name) => !beforeBuild.pending.includes(name) && beforeBuild.ignored.includes(name))
      const groups = [
        { builds: builds.filter((name) => beforeBuild.pending.includes(name)), args: ['rebuild', '--pending'] },
        { builds: ignored, args: ['rebuild', ...ignored] },
      ]
      for (const group of groups.filter((group) => group.builds.length)) {
        let succeeded = false
        try {
          await run(group.args, authority, receipt)
          succeeded = true
        } finally {
          // A failed/cancelled command never proves a saved build complete, even if pnpm rewrote its queues.
          const remaining = buildState().all
          await commit((state) => ({
            ...state,
            plugins: state.plugins.map((row) => ({
              ...row,
              pendingBuilds: [...new Set([...row.pendingBuilds.filter((name) => !succeeded || !group.builds.includes(name) || remaining.includes(name)), ...pendingFor(row.packageName, remaining)])],
            })),
          }))
          receipt.pendingBuilds = store.read().plugins.find((row) => row.manifest.id === request.pluginId)!.pendingBuilds
        }
      }
    } finally {
      await saveBuilds([])
    }
    record = store.read().plugins.find((row) => row.manifest.id === request.pluginId)!
    receipt.pendingBuilds = record.pendingBuilds
    if (builds.some((name) => record!.pendingBuilds.includes(name))) throw new Error('Approved builds remain unfinished; activation is blocked')
    if (restart.has(record.manifest.id)) receipt.application = 'restart-required'
    else if (record.enabled && !record.pendingBuilds.length && !options.host.catalog().some((row) => row.id === record!.manifest.id)) {
      receipt.stage = 'activate'
      await activate(record)
      receipt.application = 'applied'
    }
  }

  const enablePlugin = async (context: PluginActionContext, record: PluginRecord): Promise<void> => {
    const { authority, receipt } = context

    receipt.stage = 'enable'
    if (!record.compatible || pluginCompatibility(record.manifest)) throw new Error(record.reason ?? 'Incompatible plugin')
    record = { ...record, pendingBuilds: [...new Set([...record.pendingBuilds, ...pendingFor(record.packageName, buildState().all)])] }
    receipt.pendingBuilds = record.pendingBuilds
    await put(record)
    if (record.pendingBuilds.length) throw new Error('Approve pending build scripts before activation')
    await authority.guard()
    await put({ ...record, enabled: true })
    receipt.changed = !record.enabled
    if (restart.has(record.manifest.id)) receipt.application = 'restart-required'
    else {
      receipt.stage = 'activate'
      if (!options.host.catalog().some((row) => row.id === record!.manifest.id)) await activate(record)
      else await acknowledgeActivation(record.manifest.id)
      receipt.application = 'applied'
    }
  }

  const disableOrRemove = async (context: PluginActionContext, record: PluginRecord, action: 'disable' | 'remove'): Promise<void> => {
    const { authority, receipt } = context

    receipt.stage = action
    await authority.guard()
    if (action === 'remove' && readDependencies(manifestPath).has(record.packageName)) {
      context.installation = await prepareInstallation(context.operationId, record.packageName, record.manifest.id, false)
      context.packageOperation = true
      await run(['remove', record.packageName, '--config.ignore-scripts=true'], authority, receipt, context.installation.directory)
      await authority.guard()
      authority.signal.throwIfAborted()
    }
    const stop = async (): Promise<void> => {
      await authority.guard()
      authority.signal.throwIfAborted()
      const active = options.host.catalog().some((row) => row.id === record!.manifest.id)
      const withdrawn = options.host.capabilities(record!.manifest.id)
      await commit((state) => ({
        ...state,
        plugins: state.plugins.map((row) => (row.manifest.id === record!.manifest.id ? { ...row, enabled: false } : row)),
        ...(withdrawn ? { withdrawnCapabilities: [...(state.withdrawnCapabilities ?? []).filter((row) => row.pluginId !== record!.manifest.id), withdrawn] } : {}),
      }))
      receipt.changed = record!.enabled
      if (active && !options.host.canDispose(record!.manifest.id)) {
        receipt.application = 'restart-required'
        if (action === 'remove') throw new Error('Disable and restart before removing a module that cannot be safely stopped')
      } else {
        receipt.stage = 'dispose'
        if (active) {
          receipt.changed = true
          await options.host.dispose(record!.manifest.id)
        }
        receipt.stage = action
      }
      await authority.guard()
      authority.signal.throwIfAborted()
    }
    if (action === 'remove') {
      if (context.installation) await context.installation.publish(stop)
      else await stop()
      await commit((state) => ({ ...state, plugins: state.plugins.filter((row) => row.manifest.id !== record!.manifest.id) }))
      await context.installation?.complete()
      receipt.changed = true
    } else await stop()
    if (receipt.application !== 'restart-required') receipt.application = 'applied'
  }

  const perform = async (operationId: string, input: PluginAction, authority: PluginOperationAuthority): Promise<PluginReceipt> => {
    const request = parseDto(PluginActionSchema, input)
    const auditRequest = { ...request, ...(request.source ? { source: redact(request.source) } : {}) }
    const previous = store.read().operations.find((row) => row.operationId === operationId)
    if (previous) {
      if (canonicalJson(previous.request) !== canonicalJson(auditRequest)) throw new Error('Operation id is already bound to another request')
      return previous
    }
    await authority.guard()
    authority.signal.throwIfAborted()
    const receipt: PluginReceipt = {
      operationId,
      request: auditRequest,
      phase: 'started',
      startedAt: Date.now(),
      changed: false,
      application: 'unchanged',
      stage: 'check',
      error: null,
      packageResult: null,
      pendingBuilds: [],
    }
    const recordReceipt = (): Promise<void> =>
      commit((state) => ({ ...state, operations: [...state.operations.filter((row) => row.operationId !== operationId).slice(-99), structuredClone(receipt)] }))
    await recordReceipt()
    let before: string | undefined
    const context: PluginActionContext = { operationId, request, authority, receipt, recordReceipt, packageOperation: false }
    try {
      before = fingerprint()
      const action = request.action
      if (processUnsettled && action !== 'list' && action !== 'inspect') throw new Error('Previous process did not acknowledge cleanup; restart and reconcile before modifying this scope')
      if (request.pluginId && protectedIds.includes(request.pluginId)) throw new Error('Application and plugin manager modules are protected')
      const record = request.action === 'install' ? undefined : store.read().plugins.find((row) => row.manifest.id === request.pluginId)
      if (authority.expectedRecord !== undefined && canonicalJson(record ?? null) !== canonicalJson(authority.expectedRecord))
        throw new Error('Plugin record changed during confirmation; refresh and retry')
      if (request.pluginId && unsafeDisposals.has(request.pluginId)) {
        receipt.application = 'restart-required'
        throw new Error('Plugin disposal did not finish; restart before changing it again')
      }
      if (action === 'list') {
        receipt.stage = 'list'
        receipt.plugins = store.read().plugins
        receipt.active = options.host.catalog()
      } else if (action === 'inspect') {
        receipt.stage = 'inspect'
        if (!request.source) throw new Error('Installation source required')
        receipt.inspection = await inspect(request.source, authority, receipt, false)
      } else if (action === 'install' || action === 'update') {
        await installOrUpdate(context, record, action)
      } else {
        if (!record) throw new Error('Installed plugin required')
        receipt.pendingBuilds = record.pendingBuilds
        if (action === 'approve-builds') {
          await approveBuilds(context, record)
        } else if (action === 'enable') {
          await enablePlugin(context, record)
        } else if (action === 'disable' || action === 'remove') {
          await disableOrRemove(context, record, action)
        }
      }
    } catch (error: unknown) {
      receipt.error = {
        code: authority.signal.aborted ? 'cancelled' : receipt.stage === 'activate' ? 'activation-failed' : receipt.stage === 'dispose' ? 'disposal-failed' : `${receipt.stage}-failed`,
        message: redact(error instanceof Error ? error.message : 'Plugin operation failed').slice(0, 4000),
      }
    }
    if (context.installation?.publicationStarted()) {
      receipt.changed = true
      if (receipt.error) {
        receipt.phase = 'unknown'
        if (receipt.application !== 'restart-required') receipt.application = 'unknown'
      }
    }
    if (context.packageOperation) {
      const previousRestarts = restart.size
      try {
        await reconcilePackages()
      } catch (error: unknown) {
        const message = `Package reconciliation failed: ${redact(error instanceof Error ? error.message : 'Unable to verify package state')}`
        receipt.error = receipt.error ? { ...receipt.error, message: `${receipt.error.message}\n${message}`.slice(0, 4000) } : { code: 'reconcile-failed', message: message.slice(0, 4000) }
        receipt.phase = 'unknown'
        if (restart.size > previousRestarts) receipt.application = 'restart-required'
        else if (receipt.application !== 'restart-required') receipt.application = 'unknown'
      }
    }
    try {
      await context.installation?.close()
    } catch (error: unknown) {
      const message = `Temporary installation cleanup failed: ${redact(error instanceof Error ? error.message : 'Unable to remove temporary files')}`
      receipt.error = receipt.error ? { ...receipt.error, message: `${receipt.error.message}\n${message}`.slice(0, 4000) } : { code: 'cleanup-failed', message: message.slice(0, 4000) }
    }
    let readDiagnostic: string | undefined
    // A second read cannot strand a started receipt when package state becomes unreadable.
    if (before !== undefined && !receipt.changed) {
      try {
        receipt.changed = before !== fingerprint()
      } catch (error: unknown) {
        receipt.changed = true
        receipt.phase = 'unknown'
        if (receipt.application !== 'restart-required') receipt.application = 'unknown'
        readDiagnostic = `Package change verification failed: ${redact(error instanceof Error ? error.message : 'Unable to read package state').slice(0, 1000)}`
      }
    }
    if (receipt.error) {
      if (receipt.stage === 'dispose' && request.pluginId) {
        unsafeDisposals.add(request.pluginId)
        restart.add(request.pluginId)
        receipt.application = 'restart-required'
      }
      if (receipt.application !== 'restart-required' && receipt.application !== 'unknown') receipt.application = 'failed'
    }
    if (readDiagnostic)
      receipt.error = receipt.error
        ? { ...receipt.error, message: `${receipt.error.message.slice(0, 3999 - readDiagnostic.length)}\n${readDiagnostic}` }
        : { code: 'fingerprint-failed', message: readDiagnostic }
    if (receipt.phase !== 'unknown') receipt.phase = 'settled'
    receipt.finishedAt = Date.now()
    if (receipt.error) receipt.error.message = receipt.error.message.slice(0, 4000)
    await recordReceipt()
    return structuredClone(receipt)
  }
  if (store.read().operations.some((row) => row.phase === 'started'))
    await commit((state) => ({
      ...state,
      operations: state.operations.map((row) =>
        row.phase === 'started'
          ? { ...row, phase: 'unknown', application: 'unknown', error: { code: 'interrupted', message: 'Previous operation did not settle; files are reconciled without replaying effects' } }
          : row,
      ),
    }))
  const dependencies = readDependencies(manifestPath)
  for (const [packageName, source] of dependencies) {
    if (store.read().plugins.some((row) => row.packageName === packageName)) continue
    try {
      const actual = readPluginPackage(installed(packageName))
      if (protectedIds.includes(actual.manifest.id) || store.read().plugins.some((row) => row.manifest.id === actual.manifest.id)) continue
      const reason = pluginCompatibility(actual.manifest)
      await put({ ...actual, source, enabled: false, compatible: !reason, reason, pendingBuilds: pendingFor(packageName, buildState().all) })
    } catch {
      /* An interrupted dependency without plugin metadata remains in the pnpm manifest, never executable. */
    }
  }
  for (const record of store.read().plugins) {
    try {
      const { reason, pending } = checkInstalled(record)
      const reconciled = { ...record, compatible: !reason, reason, pendingBuilds: pending }
      if (canonicalJson(record) !== canonicalJson(reconciled)) await put(reconciled)
      if (record.enabled && !reason && !reconciled.pendingBuilds.length) {
        try {
          await activate(reconciled)
        } catch (error: unknown) {
          await put({ ...reconciled, compatible: true, reason: redact(error instanceof Error ? error.message : 'Activation failed').slice(0, 4000) })
        }
      }
    } catch (error: unknown) {
      await put({ ...record, compatible: false, reason: redact(error instanceof Error ? error.message : 'Installed package unavailable').slice(0, 4000) })
    }
  }
  return {
    view: () => ({ ...store.read(), active: options.host.catalog(), protectedIds, restartRequired: [...restart] }),
    inspectSource,
    subscribe: listeners.subscribe,
    operate: (operationId, action, authority) => {
      if (closed) return Promise.reject(new Error('Plugin manager is closed'))
      const active = running.get(operationId)
      if (active)
        return active.kind === 'operate' && canonicalJson(active.request) === canonicalJson(action)
          ? (active.work as Promise<PluginReceipt>)
          : Promise.reject(new Error('Operation id is already bound to another request'))
      const abort = new AbortController()
      const bound = { ...authority, signal: AbortSignal.any([authority.signal, abort.signal]) }
      return trackOperation(operationId, structuredClone(action), 'operate', abort, bound.signal, () => perform(operationId, action, bound))
    },
    cancel: async (id) => {
      const operation = running.get(id)
      operation?.abort.abort()
      await operation?.work.catch((): void => {})
    },
    close: async () => {
      closed = true
      running.forEach(({ abort }) => abort.abort())
      await queue.drain()
      await store.close()
      listeners.clear()
    },
  }
}
