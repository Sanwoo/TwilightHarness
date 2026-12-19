/**
 * Plugin manager facade: one Profile owns the pnpm scope, receipts, module lifetimes and process supervision.
 */
import { parseDto, createChangeNotifier, createSerialQueue } from '@workspace/shared/common'
import { PluginStateSchema, type PluginState } from '@workspace/shared/capabilities'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { runtimeVersions } from '../../platform/primary-runtime/runtime-definition.ts'
import { openDurableStore } from '../../storage/durable-store.ts'
import { savePluginFile } from './plugin-installation.ts'
import { recoverPluginManager } from './plugin-manager-recovery.ts'
import { createPluginManagerFacade } from './plugin-manager-service.ts'
import type { OpenPluginManagerOptions, PluginManagerState } from './plugin-manager-state.ts'
import type { PluginManager } from './plugin-manager-types.ts'
import { savePluginBuilds } from './plugin-manager-utils.ts'

export type { PluginManager, PluginOperationAuthority } from './plugin-manager-types.ts'

/** Open one Profile's plugin manager, reconcile interrupted effects and return its live facade. */
export const openPluginManager = async (options: OpenPluginManagerOptions): Promise<PluginManager> => {
  const directory = join(options.directory, 'plugins')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const manifestPath = join(directory, 'package.json')
  const workspacePath = join(directory, 'pnpm-workspace.yaml')
  if (!existsSync(manifestPath))
    await savePluginFile(manifestPath, JSON.stringify({ name: 'twilight-profile-plugins', private: true, type: 'module', packageManager: `pnpm@${runtimeVersions.pnpm}`, dependencies: {} }))
  // Build decisions are invocation-local. A crash cannot turn one approval into a permanent grant.
  await savePluginBuilds(workspacePath, [])
  const store = await openDurableStore({
    directory,
    name: 'manager',
    limit: 16 * 1024 * 1024,
    initial: { revision: 0, plugins: [], operations: [] } as PluginState,
    validate: (value) => parseDto(PluginStateSchema, value),
  })
  options.host.setWithdrawnCapabilities(store.read().withdrawnCapabilities ?? [])
  const state: PluginManagerState = {
    directory,
    manifestPath,
    workspacePath,
    host: options.host,
    processes: options.processes,
    runtime: options.runtime,
    store,
    queue: createSerialQueue(),
    listeners: createChangeNotifier(),
    running: new Map(),
    loaded: new Set(),
    restart: new Set(),
    unsafeDisposals: new Set(),
    processUnsettled: false,
    closed: false,
    invocation: undefined,
  }
  await recoverPluginManager(state)
  return createPluginManagerFacade(state)
}
