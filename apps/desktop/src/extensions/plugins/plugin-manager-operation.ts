/**
 * Plugin operation receipt lifecycle, action dispatch and post-effect reconciliation.
 * Receipts settle exactly once; publication, reconciliation and fingerprint failures mark unknown state explicitly.
 */
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { PluginActionSchema, type PluginAction, type PluginReceipt, type PluginRecord } from '@workspace/shared/capabilities'
import { approveBuilds, disableOrRemove, enablePlugin } from './plugin-manager-actions.ts'
import { installOrUpdate } from './plugin-manager-install.ts'
import { commitPluginState, reconcilePluginPackages } from './plugin-manager-lifecycle.ts'
import { fingerprintPluginScope, inspectPluginSource } from './plugin-manager-process.ts'
import type { PluginActionContext, PluginManagerState } from './plugin-manager-state.ts'
import type { PluginOperationAuthority } from './plugin-manager-types.ts'
import { protectedPluginIds, redactPluginText } from './plugin-manager-utils.ts'

const existingPluginOperation = (state: PluginManagerState, operationId: string, auditRequest: PluginAction): PluginReceipt | undefined => {
  const previous = state.store.read().operations.find((row) => row.operationId === operationId)
  if (!previous) return undefined
  if (canonicalJson(previous.request) !== canonicalJson(auditRequest)) throw new Error('Operation id is already bound to another request')
  return previous
}

const assertOperationAllowed = (state: PluginManagerState, context: PluginActionContext, request: PluginAction): PluginRecord | undefined => {
  const { authority, receipt } = context
  const action = request.action
  if (state.processUnsettled && action !== 'list' && action !== 'inspect') throw new Error('Previous process did not acknowledge cleanup; restart and reconcile before modifying this scope')
  if (request.pluginId && protectedPluginIds.includes(request.pluginId)) throw new Error('Application and plugin manager modules are protected')
  const record = action === 'install' ? undefined : state.store.read().plugins.find((row) => row.manifest.id === request.pluginId)
  if (authority.expectedRecord !== undefined && canonicalJson(record ?? null) !== canonicalJson(authority.expectedRecord))
    throw new Error('Plugin record changed during confirmation; refresh and retry')
  if (request.pluginId && state.unsafeDisposals.has(request.pluginId)) {
    receipt.application = 'restart-required'
    throw new Error('Plugin disposal did not finish; restart before changing it again')
  }
  return record
}

const executePluginOperation = async (state: PluginManagerState, context: PluginActionContext, request: PluginAction): Promise<void> => {
  const action = request.action
  const record = assertOperationAllowed(state, context, request)
  const { receipt, authority } = context
  if (action === 'list') {
    receipt.stage = 'list'
    receipt.plugins = state.store.read().plugins
    receipt.active = state.host.catalog()
    return
  }
  if (action === 'inspect') {
    receipt.stage = 'inspect'
    if (!request.source) throw new Error('Installation source required')
    receipt.inspection = await inspectPluginSource(state, request.source, authority, receipt, false)
    return
  }
  if (action === 'install' || action === 'update') {
    await installOrUpdate(state, context, record, action)
    return
  }
  if (!record) throw new Error('Installed plugin required')
  receipt.pendingBuilds = record.pendingBuilds
  if (action === 'approve-builds') await approveBuilds(state, context, record)
  else if (action === 'enable') await enablePlugin(state, context, record)
  else if (action === 'disable' || action === 'remove') await disableOrRemove(state, context, record, action)
}

const recordOperationError = (context: PluginActionContext, error: unknown): void => {
  const { authority, receipt } = context
  receipt.error = {
    code: authority.signal.aborted ? 'cancelled' : receipt.stage === 'activate' ? 'activation-failed' : receipt.stage === 'dispose' ? 'disposal-failed' : `${receipt.stage}-failed`,
    message: redactPluginText(error instanceof Error ? error.message : 'Plugin operation failed').slice(0, 4000),
  }
}

const markPublicationOutcome = (context: PluginActionContext, receipt: PluginReceipt): void => {
  if (!context.installation?.publicationStarted()) return
  receipt.changed = true
  if (receipt.error) {
    receipt.phase = 'unknown'
    if (receipt.application !== 'restart-required') receipt.application = 'unknown'
  }
}

const reconcileOperationPackages = async (state: PluginManagerState, context: PluginActionContext, receipt: PluginReceipt): Promise<void> => {
  if (!context.packageOperation) return
  const previousRestarts = state.restart.size
  try {
    await reconcilePluginPackages(state)
  } catch (error: unknown) {
    const message = `Package reconciliation failed: ${redactPluginText(error instanceof Error ? error.message : 'Unable to verify package state')}`
    receipt.error = receipt.error ? { ...receipt.error, message: `${receipt.error.message}\n${message}`.slice(0, 4000) } : { code: 'reconcile-failed', message: message.slice(0, 4000) }
    receipt.phase = 'unknown'
    if (state.restart.size > previousRestarts) receipt.application = 'restart-required'
    else if (receipt.application !== 'restart-required') receipt.application = 'unknown'
  }
}

const closeInstallationStaging = async (context: PluginActionContext, receipt: PluginReceipt): Promise<void> => {
  try {
    await context.installation?.close()
  } catch (error: unknown) {
    const message = `Temporary installation cleanup failed: ${redactPluginText(error instanceof Error ? error.message : 'Unable to remove temporary files')}`
    receipt.error = receipt.error ? { ...receipt.error, message: `${receipt.error.message}\n${message}`.slice(0, 4000) } : { code: 'cleanup-failed', message: message.slice(0, 4000) }
  }
}

const verifyOperationChange = (state: PluginManagerState, receipt: PluginReceipt, before: string | undefined): string | undefined => {
  if (before === undefined || receipt.changed) return undefined
  try {
    receipt.changed = before !== fingerprintPluginScope(state)
    return undefined
  } catch (error: unknown) {
    receipt.changed = true
    receipt.phase = 'unknown'
    if (receipt.application !== 'restart-required') receipt.application = 'unknown'
    return `Package change verification failed: ${redactPluginText(error instanceof Error ? error.message : 'Unable to read package state').slice(0, 1000)}`
  }
}

const finalizeOperationReceipt = (state: PluginManagerState, receipt: PluginReceipt, request: PluginAction, readDiagnostic: string | undefined): void => {
  if (receipt.error) {
    if (receipt.stage === 'dispose' && request.pluginId) {
      state.unsafeDisposals.add(request.pluginId)
      state.restart.add(request.pluginId)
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
}

/** Execute one plugin operation through a recorded receipt and settle its post-effect checks. */
export const performPluginOperation = async (state: PluginManagerState, operationId: string, input: PluginAction, authority: PluginOperationAuthority): Promise<PluginReceipt> => {
  const request = parseDto(PluginActionSchema, input)
  const auditRequest = { ...request, ...(request.source ? { source: redactPluginText(request.source) } : {}) }
  const previous = existingPluginOperation(state, operationId, auditRequest)
  if (previous) return previous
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
    commitPluginState(state, (pluginState) => ({ ...pluginState, operations: [...pluginState.operations.filter((row) => row.operationId !== operationId).slice(-99), structuredClone(receipt)] }))
  await recordReceipt()
  let before: string | undefined
  const context: PluginActionContext = { operationId, request, authority, receipt, recordReceipt, packageOperation: false }
  try {
    before = fingerprintPluginScope(state)
    await executePluginOperation(state, context, request)
  } catch (error: unknown) {
    recordOperationError(context, error)
  }
  markPublicationOutcome(context, receipt)
  await reconcileOperationPackages(state, context, receipt)
  await closeInstallationStaging(context, receipt)
  const readDiagnostic = verifyOperationChange(state, receipt, before)
  finalizeOperationReceipt(state, receipt, request, readDiagnostic)
  await recordReceipt()
  return structuredClone(receipt)
}
