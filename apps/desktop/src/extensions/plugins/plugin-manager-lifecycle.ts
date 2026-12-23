/**
 * Plugin installation state checks, record commits, activation and package reconciliation.
 * Installation facts are re-read at every lifecycle boundary, including immediately before evaluation.
 */
import { canonicalJson, parseDto } from '@workspace/shared/common'
import type { PluginRecord, PluginState } from '@workspace/shared/capabilities'
import { randomUUID } from 'node:crypto'
import { realpathSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { HostPluginContext } from './plugin-host.ts'
import { readPluginBuildState, readPluginPublication, type PluginBuildState } from './plugin-installation.ts'
import { PackageMetadataSchema, installedPackageManifest, packageFile, pluginCompatibility, readPluginPackage } from './plugin-package.ts'
import type { CheckedInstallation, PluginManagerState } from './plugin-manager-state.ts'
import { readPluginDependencies, redactPluginText } from './plugin-manager-utils.ts'

/** Resolve an installed package root through pnpm's node_modules link. */
export const installedPluginRoot = (state: PluginManagerState, name: string): string => realpathSync.native(join(state.directory, 'node_modules', name))

/** Read pnpm's current pending/ignored build state from the installation directory. */
export const pluginBuildState = (state: PluginManagerState): PluginBuildState => readPluginBuildState(state.directory)

/** Select pending build selectors whose installed package closure contains the target package. */
export const pendingBuildSelectors = (state: PluginManagerState, packageName: string, pending: string[]): string[] => {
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
      if (dependency) visit(realpathSync.native(join(dependency, '..')))
    })
  }
  visit(installedPluginRoot(state, packageName))
  return pending.filter((selector) => packages.has(selector.match(/^(@[^/]+\/[^@]+|[^@]+)@/)?.[1] ?? selector))
}

/** Commit one plugin state update with revision increment and withdrawn capability refresh. */
export const commitPluginState = async (state: PluginManagerState, update: (pluginState: PluginState) => PluginState): Promise<void> => {
  await state.store.commit(
    state.store.revision(),
    () => {},
    (pluginState) => ({ ...update(pluginState), revision: pluginState.revision + 1 }),
  )
  state.host.setWithdrawnCapabilities(state.store.read().withdrawnCapabilities ?? [])
  state.listeners.notify()
}

/** Insert or replace an installed plugin record unless it is unchanged. */
export const savePluginRecord = (state: PluginManagerState, record: PluginRecord): Promise<void> => {
  const saved = state.store.read().plugins.find((row) => row.manifest.id === record.manifest.id)
  if (saved && canonicalJson(saved) === canonicalJson(record)) return Promise.resolve()
  return commitPluginState(state, (pluginState) => ({ ...pluginState, plugins: [...pluginState.plugins.filter((row) => row.manifest.id !== record.manifest.id), record] }))
}

/** Re-read installation facts at every lifecycle boundary, including immediately before evaluation. */
export const checkInstalledRecord = (state: PluginManagerState, record: PluginRecord): CheckedInstallation => {
  if (!readPluginDependencies(state.manifestPath).has(record.packageName)) throw new Error('Package is absent from the installation manifest')
  const root = installedPluginRoot(state, record.packageName)
  const actual = readPluginPackage(root)
  if (actual.packageName !== record.packageName || canonicalJson(actual.manifest) !== canonicalJson(record.manifest)) throw new Error('Installed manifest changed; inspect and update explicitly')
  const entry = packageFile(root, actual.manifest.hostEntry)
  if (actual.manifest.clientEntry) packageFile(root, actual.manifest.clientEntry)
  if (readPluginPublication(state.directory)?.pluginId === record.manifest.id) throw new Error('Package publication was interrupted; retry the package operation before activation')
  return {
    root,
    actual,
    entry,
    reason: pluginCompatibility(actual.manifest),
    pending: [...new Set([...record.pendingBuilds, ...pendingBuildSelectors(state, record.packageName, pluginBuildState(state).all)])],
  }
}

/** Clear saved failure diagnostics and withdrawn capabilities once a plugin activates. */
export const acknowledgeActivation = (state: PluginManagerState, id: string): Promise<void> => {
  const saved = state.store.read()
  if (!saved.plugins.some((row) => row.manifest.id === id && row.reason !== null) && !saved.withdrawnCapabilities?.some((row) => row.pluginId === id)) return Promise.resolve()
  return commitPluginState(state, (pluginState) => {
    const withdrawnCapabilities = pluginState.withdrawnCapabilities?.filter((row) => row.pluginId !== id)
    return {
      ...pluginState,
      plugins: pluginState.plugins.map((row) => (row.manifest.id === id ? { ...row, reason: null } : row)),
      ...(withdrawnCapabilities !== undefined ? { withdrawnCapabilities } : {}),
    }
  })
}

/** Activate one installed plugin module after re-verifying installation and restart boundaries. */
export const activatePlugin = async (state: PluginManagerState, record: PluginRecord): Promise<void> => {
  if (state.restart.has(record.manifest.id)) throw new Error('Restart required before loading this replacement')
  const { root, actual, entry, reason, pending } = checkInstalledRecord(state, record)
  if (reason) throw new Error(reason)
  if (pending.length) throw new Error('Package build scripts require approval before activation')
  // A failed evaluation can also leave transitive modules in Node's cache.
  state.loaded.add(record.manifest.id)
  const module: unknown = await import(`${pathToFileURL(entry).href}?activation=${randomUUID()}`)
  if (!module || typeof module !== 'object' || !('activate' in module) || typeof module.activate !== 'function') throw new Error('Plugin must export activate(context)')
  state.host.activate(actual.manifest, module.activate as (context: HostPluginContext) => { dispose: () => void | Promise<void> }, root)
  await acknowledgeActivation(state, record.manifest.id)
}

/** Reconcile all stored plugin records against installed packages and retire damaged modules. */
export const reconcilePluginPackages = async (state: PluginManagerState): Promise<void> => {
  const retired: string[] = []
  for (const record of state.store.read().plugins) {
    let issue: string | null = null
    let pending = record.pendingBuilds
    try {
      const checked = checkInstalledRecord(state, record)
      issue = checked.reason
      pending = checked.pending
    } catch (error: unknown) {
      issue = redactPluginText(error instanceof Error ? error.message : 'Installed package unavailable').slice(0, 4000)
    }
    await commitPluginState(state, (pluginState) => ({
      ...pluginState,
      plugins: pluginState.plugins.map((row) => (row.manifest.id === record.manifest.id ? { ...row, compatible: !issue, reason: issue ?? row.reason, pendingBuilds: pending } : row)),
    }))
    if ((issue || pending.length) && state.host.catalog().some((row) => row.id === record.manifest.id)) {
      // Damage is not an authorized lifecycle withdrawal and must not exempt historical integrity checks.
      retired.push(record.manifest.id)
      state.host.retire(record.manifest.id)
      if (state.host.canDispose(record.manifest.id)) {
        try {
          await state.host.dispose(record.manifest.id)
        } catch (error: unknown) {
          state.unsafeDisposals.add(record.manifest.id)
          state.restart.add(record.manifest.id)
          retired[retired.length - 1] += ` (dispose: ${redactPluginText(error instanceof Error ? error.message : 'Disposal failed')})`
        }
      } else state.restart.add(record.manifest.id)
    }
  }
  if (retired.length) throw new Error(`Plugin capabilities withdrawn until the installation is repaired: ${retired.join(', ')}`)
}
