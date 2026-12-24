/**
 * Plugin install and update workflow: inspect, stage, publish and activate replacements.
 * Confirmation binds the inspected package; local copies detach before publication is admitted.
 */
import { canonicalJson } from '@workspace/shared/common'
import type { PluginInspection, PluginRecord } from '@workspace/shared/capabilities'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { detachLocalPackageCopy, packageFile, readLocalPackageTree, readPluginPackage } from './plugin-package.ts'
import { activatePlugin, commitPluginState, pendingBuildSelectors, pluginBuildState, savePluginRecord } from './plugin-manager-lifecycle.ts'
import { inspectPluginSource, preparePluginInstallationFor, runPluginPackageProcess } from './plugin-manager-process.ts'
import type { PluginActionContext, PluginManagerState } from './plugin-manager-state.ts'
import type { PluginOperationAuthority } from './plugin-manager-types.ts'
import { protectedPluginIds } from './plugin-manager-utils.ts'

type LocalPackageFiles = Awaited<ReturnType<typeof readLocalPackageTree>>['files']
type StagedPackageMetadata = ReturnType<typeof readPluginPackage>

const assertExpectedInspection = (authority: PluginOperationAuthority, inspected: PluginInspection): void => {
  if (!authority.expectedInspection) return
  const expected = authority.expectedInspection
  if (
    inspected.source !== expected.source ||
    inspected.packageName !== expected.packageName ||
    canonicalJson(inspected.manifest) !== canonicalJson(expected.manifest) ||
    inspected.contentDigest !== expected.contentDigest
  )
    throw new Error('Plugin package changed during confirmation; refresh and retry')
}

const readInspectedLocalFiles = async (inspected: PluginInspection, authority: PluginOperationAuthority): Promise<LocalPackageFiles | undefined> => {
  if (inspected.kind !== 'local') return undefined
  if (!inspected.contentDigest) throw new Error('Local plugin inspection is missing its content digest')
  await authority.guard()
  authority.signal.throwIfAborted()
  const tree = await readLocalPackageTree(inspected.source.slice(5), authority.signal)
  if (tree.digest !== inspected.contentDigest) throw new Error('Plugin package changed during confirmation; refresh and retry')
  return tree.files
}

const assertInstallTarget = (state: PluginManagerState, inspected: PluginInspection, record: PluginRecord | undefined, action: 'install' | 'update'): void => {
  if (!inspected.compatible) throw new Error(inspected.reason!)
  if (protectedPluginIds.includes(inspected.manifest.id)) throw new Error('Protected plugin identity')
  if (action === 'install' && state.store.read().plugins.some((row) => row.manifest.id === inspected.manifest.id || row.packageName === inspected.packageName))
    throw new Error('Plugin already installed; use explicit update')
  if (record && (record.manifest.id !== inspected.manifest.id || record.packageName !== inspected.packageName)) throw new Error('Update must retain plugin and package identities')
}

const inspectInstallCandidate = async (
  state: PluginManagerState,
  context: PluginActionContext,
  record: PluginRecord | undefined,
  action: 'install' | 'update',
): Promise<{ inspection: PluginInspection; localFiles: LocalPackageFiles | undefined }> => {
  const { request, authority, receipt } = context
  receipt.stage = 'inspect'
  if (!request.source || (action === 'update' && !record)) throw new Error('Source and installed update target required')
  const inspected = await inspectPluginSource(state, request.source, authority, receipt)
  receipt.inspection = inspected
  assertExpectedInspection(authority, inspected)
  const localFiles = await readInspectedLocalFiles(inspected, authority)
  assertInstallTarget(state, inspected, record, action)
  return { inspection: inspected, localFiles }
}

const stageInstallPackage = async (state: PluginManagerState, context: PluginActionContext, inspected: PluginInspection, localFiles: LocalPackageFiles | undefined): Promise<StagedPackageMetadata> => {
  const { authority, receipt } = context
  const installation = await preparePluginInstallationFor(state, context.operationId, inspected.packageName, inspected.manifest.id, true)
  context.installation = installation
  context.packageOperation = true
  await runPluginPackageProcess(state, ['add', inspected.source, '--save-exact', '--ignore-scripts', '--config.confirm-modules-purge=false'], authority, receipt, installation.directory)
  const stagedRoot = realpathSync.native(join(installation.directory, 'node_modules', inspected.packageName))
  if (localFiles) {
    await authority.guard()
    authority.signal.throwIfAborted()
    await detachLocalPackageCopy(stagedRoot, localFiles, ['package.json', inspected.manifest.hostEntry, ...(inspected.manifest.clientEntry ? [inspected.manifest.clientEntry] : [])], authority.signal)
    await authority.guard()
    authority.signal.throwIfAborted()
  }
  const actual = readPluginPackage(stagedRoot)
  if (actual.packageName !== inspected.packageName || canonicalJson(actual.manifest) !== canonicalJson(inspected.manifest)) throw new Error('Installed metadata differs from inspection')
  packageFile(stagedRoot, actual.manifest.hostEntry)
  if (actual.manifest.clientEntry) packageFile(stagedRoot, actual.manifest.clientEntry)
  return actual
}

const publishStagedInstallation = async (state: PluginManagerState, context: PluginActionContext, action: 'install' | 'update', actual: StagedPackageMetadata): Promise<void> => {
  const { authority, receipt } = context
  await context.installation!.publish(async (): Promise<void> => {
    await authority.guard()
    authority.signal.throwIfAborted()
    if (state.host.catalog().some((row) => row.id === actual.manifest.id)) {
      if (!state.host.canDispose(actual.manifest.id)) {
        receipt.application = 'restart-required'
        throw new Error('Disable and restart before replacing a module that cannot be safely stopped')
      }
      const withdrawn = state.host.capabilities(actual.manifest.id)
      if (withdrawn)
        await commitPluginState(state, (pluginState) => ({
          ...pluginState,
          withdrawnCapabilities: [...(pluginState.withdrawnCapabilities ?? []).filter((row) => row.pluginId !== actual.manifest.id), withdrawn],
        }))
      receipt.stage = 'dispose'
      receipt.changed = true
      await state.host.dispose(actual.manifest.id)
      receipt.stage = action
    }
    await authority.guard()
    authority.signal.throwIfAborted()
  })
}

const finalizeInstallRecord = async (
  state: PluginManagerState,
  context: PluginActionContext,
  record: PluginRecord | undefined,
  inspected: PluginInspection,
  actual: StagedPackageMetadata,
): Promise<PluginRecord> => {
  const { receipt } = context
  receipt.changed = true
  const pending = pendingBuildSelectors(state, actual.packageName, pluginBuildState(state).all)
  const replacement: PluginRecord = { ...actual, source: inspected.source, enabled: record?.enabled ?? true, compatible: true, reason: null, pendingBuilds: pending }
  await savePluginRecord(state, replacement)
  await context.installation!.complete()
  receipt.pendingBuilds = pending
  return replacement
}

const applyInstalledReplacement = async (state: PluginManagerState, context: PluginActionContext, record: PluginRecord): Promise<void> => {
  const { receipt } = context
  if (state.loaded.has(record.manifest.id)) {
    state.restart.add(record.manifest.id)
    state.host.retireClient(record.manifest.id)
    receipt.application = 'restart-required'
  } else if (record.pendingBuilds.length) {
    receipt.stage = 'build'
  } else if (record.enabled) {
    receipt.stage = 'activate'
    await activatePlugin(state, record)
    receipt.application = 'applied'
  }
}

/** Install or update one plugin package and activate it when no build approval is pending. */
export const installOrUpdate = async (state: PluginManagerState, context: PluginActionContext, record: PluginRecord | undefined, action: 'install' | 'update'): Promise<void> => {
  const { inspection, localFiles } = await inspectInstallCandidate(state, context, record, action)
  context.receipt.stage = action
  await context.recordReceipt()
  const actual = await stageInstallPackage(state, context, inspection, localFiles)
  await publishStagedInstallation(state, context, action, actual)
  const replacement = await finalizeInstallRecord(state, context, record, inspection, actual)
  await applyInstalledReplacement(state, context, replacement)
}
