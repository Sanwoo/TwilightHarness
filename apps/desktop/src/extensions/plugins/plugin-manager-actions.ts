/**
 * Plugin build approval, enable, disable and remove workflows.
 * Failed or cancelled build commands never prove a saved build complete; removals publish atomically.
 */
import type { PluginRecord } from '@workspace/shared/capabilities'
import { pluginCompatibility } from './plugin-package.ts'
import { activatePlugin, acknowledgeActivation, commitPluginState, pendingBuildSelectors, pluginBuildState, savePluginRecord } from './plugin-manager-lifecycle.ts'
import { preparePluginInstallationFor, runPluginPackageProcess } from './plugin-manager-process.ts'
import type { PluginActionContext, PluginManagerState } from './plugin-manager-state.ts'
import { readPluginDependencies, savePluginBuilds } from './plugin-manager-utils.ts'

/** Approve pending build scripts for exact selectors and rebuild only the approved groups. */
export const approveBuilds = async (state: PluginManagerState, context: PluginActionContext, record: PluginRecord): Promise<void> => {
  const { request, authority, receipt } = context
  receipt.stage = 'build'
  const builds = request.builds ?? []
  const beforeBuild = pluginBuildState(state)
  const pending = [...new Set([...record.pendingBuilds, ...pendingBuildSelectors(state, record.packageName, beforeBuild.all)])]
  if (!builds.length || builds.some((name) => !pending.includes(name) || !beforeBuild.all.includes(name))) throw new Error('Stale or empty build approval')
  if (!(await authority.approveBuilds(builds, authority.signal))) throw new Error('Build scripts were not approved; no scripts executed')
  await authority.guard()
  authority.signal.throwIfAborted()
  await savePluginBuilds(state.workspacePath, builds)
  context.packageOperation = true
  receipt.changed = true
  try {
    const ignored = builds.filter((name) => !beforeBuild.pending.includes(name) && beforeBuild.ignored.includes(name))
    const groups = [
      { builds: builds.filter((name) => beforeBuild.pending.includes(name)), args: ['rebuild', '--pending'] },
      { builds: ignored, args: ['rebuild', ...ignored] },
    ]
    for (const group of groups.filter((entry) => entry.builds.length)) {
      let succeeded = false
      try {
        await runPluginPackageProcess(state, group.args, authority, receipt)
        succeeded = true
      } finally {
        // A failed/cancelled command never proves a saved build complete, even if pnpm rewrote its queues.
        const remaining = pluginBuildState(state).all
        await commitPluginState(state, (pluginState) => ({
          ...pluginState,
          plugins: pluginState.plugins.map((row) => ({
            ...row,
            pendingBuilds: [
              ...new Set([...row.pendingBuilds.filter((name) => !succeeded || !group.builds.includes(name) || remaining.includes(name)), ...pendingBuildSelectors(state, row.packageName, remaining)]),
            ],
          })),
        }))
        receipt.pendingBuilds = state.store.read().plugins.find((row) => row.manifest.id === request.pluginId)!.pendingBuilds
      }
    }
  } finally {
    await savePluginBuilds(state.workspacePath, [])
  }
  record = state.store.read().plugins.find((row) => row.manifest.id === request.pluginId)!
  receipt.pendingBuilds = record.pendingBuilds
  if (builds.some((name) => record!.pendingBuilds.includes(name))) throw new Error('Approved builds remain unfinished; activation is blocked')
  if (state.restart.has(record.manifest.id)) receipt.application = 'restart-required'
  else if (record.enabled && !record.pendingBuilds.length && !state.host.catalog().some((row) => row.id === record!.manifest.id)) {
    receipt.stage = 'activate'
    await activatePlugin(state, record)
    receipt.application = 'applied'
  }
}

/** Enable a compatible plugin after re-reading pending build state, activating when safe. */
export const enablePlugin = async (state: PluginManagerState, context: PluginActionContext, record: PluginRecord): Promise<void> => {
  const { authority, receipt } = context
  receipt.stage = 'enable'
  if (!record.compatible || pluginCompatibility(record.manifest)) throw new Error(record.reason ?? 'Incompatible plugin')
  record = { ...record, pendingBuilds: [...new Set([...record.pendingBuilds, ...pendingBuildSelectors(state, record.packageName, pluginBuildState(state).all)])] }
  receipt.pendingBuilds = record.pendingBuilds
  await savePluginRecord(state, record)
  if (record.pendingBuilds.length) throw new Error('Approve pending build scripts before activation')
  await authority.guard()
  await savePluginRecord(state, { ...record, enabled: true })
  receipt.changed = !record.enabled
  if (state.restart.has(record.manifest.id)) receipt.application = 'restart-required'
  else {
    receipt.stage = 'activate'
    if (!state.host.catalog().some((row) => row.id === record!.manifest.id)) await activatePlugin(state, record)
    else await acknowledgeActivation(state, record.manifest.id)
    receipt.application = 'applied'
  }
}

const stopPluginForAction = async (state: PluginManagerState, context: PluginActionContext, record: PluginRecord, action: 'disable' | 'remove'): Promise<void> => {
  const { authority, receipt } = context
  await authority.guard()
  authority.signal.throwIfAborted()
  const active = state.host.catalog().some((row) => row.id === record.manifest.id)
  const withdrawn = state.host.capabilities(record.manifest.id)
  await commitPluginState(state, (pluginState) => ({
    ...pluginState,
    plugins: pluginState.plugins.map((row) => (row.manifest.id === record.manifest.id ? { ...row, enabled: false } : row)),
    ...(withdrawn ? { withdrawnCapabilities: [...(pluginState.withdrawnCapabilities ?? []).filter((row) => row.pluginId !== record.manifest.id), withdrawn] } : {}),
  }))
  receipt.changed = record.enabled
  if (active && !state.host.canDispose(record.manifest.id)) {
    receipt.application = 'restart-required'
    if (action === 'remove') throw new Error('Disable and restart before removing a module that cannot be safely stopped')
  } else {
    receipt.stage = 'dispose'
    if (active) {
      receipt.changed = true
      await state.host.dispose(record.manifest.id)
    }
    receipt.stage = action
  }
  await authority.guard()
  authority.signal.throwIfAborted()
}

/** Disable a plugin or remove its package through an atomic staged publication when required. */
export const disableOrRemove = async (state: PluginManagerState, context: PluginActionContext, record: PluginRecord, action: 'disable' | 'remove'): Promise<void> => {
  const { authority, receipt } = context
  receipt.stage = action
  await authority.guard()
  if (action === 'remove' && readPluginDependencies(state.manifestPath).has(record.packageName)) {
    const installation = await preparePluginInstallationFor(state, context.operationId, record.packageName, record.manifest.id, false)
    context.installation = installation
    context.packageOperation = true
    await runPluginPackageProcess(state, ['remove', record.packageName, '--config.ignore-scripts=true'], authority, receipt, installation.directory)
    await authority.guard()
    authority.signal.throwIfAborted()
  }
  const stop = (): Promise<void> => stopPluginForAction(state, context, record, action)
  if (action === 'remove') {
    if (context.installation) await context.installation.publish(stop)
    else await stop()
    await commitPluginState(state, (pluginState) => ({ ...pluginState, plugins: pluginState.plugins.filter((row) => row.manifest.id !== record.manifest.id) }))
    await context.installation?.complete()
    receipt.changed = true
  } else await stop()
  if (receipt.application !== 'restart-required') receipt.application = 'applied'
}
