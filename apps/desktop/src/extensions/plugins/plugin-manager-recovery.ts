/**
 * Plugin manager startup recovery: settle interrupted receipts, adopt manifest dependencies and reconcile records.
 * Interrupted effects are marked unknown and never replayed automatically.
 */
import { canonicalJson } from '@workspace/shared/common'
import { installedPluginRoot, activatePlugin, checkInstalledRecord, commitPluginState, pendingBuildSelectors, pluginBuildState, savePluginRecord } from './plugin-manager-lifecycle.ts'
import { readPluginPackage, pluginCompatibility } from './plugin-package.ts'
import type { PluginManagerState } from './plugin-manager-state.ts'
import { protectedPluginIds, readPluginDependencies, redactPluginText } from './plugin-manager-utils.ts'

const recoverInterruptedOperations = async (state: PluginManagerState): Promise<void> => {
  if (!state.store.read().operations.some((row) => row.phase === 'started')) return
  await commitPluginState(state, (pluginState) => ({
    ...pluginState,
    operations: pluginState.operations.map((row) =>
      row.phase === 'started'
        ? { ...row, phase: 'unknown', application: 'unknown', error: { code: 'interrupted', message: 'Previous operation did not settle; files are reconciled without replaying effects' } }
        : row,
    ),
  }))
}

const recoverUnregisteredDependencies = async (state: PluginManagerState): Promise<void> => {
  const dependencies = readPluginDependencies(state.manifestPath)
  for (const [packageName, source] of dependencies) {
    if (state.store.read().plugins.some((row) => row.packageName === packageName)) continue
    try {
      const actual = readPluginPackage(installedPluginRoot(state, packageName))
      if (protectedPluginIds.includes(actual.manifest.id) || state.store.read().plugins.some((row) => row.manifest.id === actual.manifest.id)) continue
      const reason = pluginCompatibility(actual.manifest)
      await savePluginRecord(state, { ...actual, source, enabled: false, compatible: !reason, reason, pendingBuilds: pendingBuildSelectors(state, packageName, pluginBuildState(state).all) })
    } catch {
      /* An interrupted dependency without plugin metadata remains in the pnpm manifest, never executable. */
    }
  }
}

const reconcileStartupRecords = async (state: PluginManagerState): Promise<void> => {
  for (const record of state.store.read().plugins) {
    try {
      const { reason, pending } = checkInstalledRecord(state, record)
      const reconciled = { ...record, compatible: !reason, reason, pendingBuilds: pending }
      if (canonicalJson(record) !== canonicalJson(reconciled)) await savePluginRecord(state, reconciled)
      if (record.enabled && !reason && !reconciled.pendingBuilds.length) {
        try {
          await activatePlugin(state, reconciled)
        } catch (error: unknown) {
          await savePluginRecord(state, { ...reconciled, compatible: true, reason: redactPluginText(error instanceof Error ? error.message : 'Activation failed').slice(0, 4000) })
        }
      }
    } catch (error: unknown) {
      await savePluginRecord(state, { ...record, compatible: false, reason: redactPluginText(error instanceof Error ? error.message : 'Installed package unavailable').slice(0, 4000) })
    }
  }
}

/** Reconcile plugin manager state on open without replaying any previously started operation effects. */
export const recoverPluginManager = async (state: PluginManagerState): Promise<void> => {
  await recoverInterruptedOperations(state)
  await recoverUnregisteredDependencies(state)
  await reconcileStartupRecords(state)
}
