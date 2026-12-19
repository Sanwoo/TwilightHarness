/**
 * Module: extensions/plugins/plugin-ipc-operations
 * Responsibility: register plugin management, catalog, cancel and settings IPC handlers with exact request sequencing.
 * Boundary: IPC adapter over profile services; all authority and confirmations stay in main.
 */
import { pluginMethods, SkillRootsSchema, type PluginAction, type PluginInspection, type PluginReceipt, type PluginRecord } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto, type JsonValue } from '@workspace/shared/common'
import type { Static } from 'typebox'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { builtinPluginSettingChange, pluginBuildConfirmation, type TrustedConfirmation } from '../../kernel/policy/index.ts'
import { LocalOperationError, OperationCancelledError } from '../../storage/local-error.ts'
import type { PluginManager } from './plugin-manager-types.ts'
import { normalizeSkillRoots } from '../skills/skill-paths.ts'
import type { PluginIpcGuards } from './plugin-ipc-guards.ts'

type PluginIpcRegistration = ReturnType<(typeof import('../../platform/ipc/ipc-registration.ts'))['createIpcRegistration']>
type ManagePluginGuarded = (typeof import('../../app/privileged-actions/index.ts'))['managePluginGuarded']
type PluginWriteSettingInput = Static<typeof pluginMethods.writePluginSetting.input>

/** One active renderer-requested plugin operation tracked for cancellation. */
export interface PluginOperationEntry {
  scopeId: string
  generation: string
  lifecycle: AbortController
}

/** Dependencies and guards shared by plugin IPC operation handlers. */
export interface PluginIpcContext {
  controller: ProfileController
  trusted: TrustedConfirmation
  registration: PluginIpcRegistration
  pluginHost: ProfileController['pluginHost']
  operations: Map<string, Set<PluginOperationEntry>>
  check: PluginIpcGuards['check']
  available: PluginIpcGuards['available']
  attachLifecycle: PluginIpcGuards['attachLifecycle']
  publicPluginError: PluginIpcGuards['publicPluginError']
  managePlugin: ManagePluginGuarded
}

const createManagementGuard =
  (context: PluginIpcContext, scope: { scopeId: string; generation: string }, lifecycle: AbortController): (() => Promise<void>) =>
  (): Promise<void> =>
    context.controller.readTransient(scope, () => {
      if (!context.available()) throw new Error('Management window closed')
      if (lifecycle.signal.aborted) throw new OperationCancelledError()
    })

const assertPluginWindowOpen = (context: PluginIpcContext, lifecycle: AbortController): void => {
  if (!context.available()) throw new Error('Management window closed')
  if (lifecycle.signal.aborted) throw new OperationCancelledError()
}

const registerManagerQuery = (context: PluginIpcContext): void => {
  context.registration.method(pluginMethods.getPluginManager, (input) =>
    context.controller.use((resources) => {
      context.check(resources, input)
      if (!resources.plugins) throw new Error('Plugin manager unavailable')
      return resources.plugins.view()
    }),
  )
}

const requiresInstalledPlugin = (action: PluginAction['action']): boolean => action === 'enable' || action === 'update' || action === 'approve-builds'

const assertUpdateIdentity = (request: PluginAction, inspection: PluginInspection, record: PluginRecord | null | undefined): void => {
  if (request.action === 'update' && (inspection.manifest.id !== record!.manifest.id || inspection.packageName !== record!.packageName))
    throw new Error('Update must retain plugin and package identities')
}

const resolveManagedPluginRequest = async (
  context: PluginIpcContext,
  plugins: PluginManager,
  operationId: string,
  lifecycle: AbortController,
  guard: () => Promise<void>,
  request: PluginAction,
): Promise<{ record?: PluginRecord; managedRequest: PluginAction; inspection?: PluginInspection }> => {
  // Install identity is never taken from renderer-supplied pluginId or old record metadata.
  const record = request.action === 'install' ? undefined : request.pluginId ? plugins.view().plugins.find((row) => row.manifest.id === request.pluginId) : undefined
  if (requiresInstalledPlugin(request.action) && !record) throw new Error('Installed plugin required')
  let managedRequest: PluginAction = request
  let inspection: PluginInspection | undefined
  if (request.action === 'install' || request.action === 'update') {
    if (!request.source) throw new Error('Installation source required')
    inspection = await plugins.inspectSource(operationId, request.source, { signal: lifecycle.signal, guard })
    if (lifecycle.signal.aborted) throw new OperationCancelledError()
    if (!inspection.compatible) throw new Error(inspection.reason ?? 'Incompatible plugin')
    assertUpdateIdentity(request, inspection, record)
    managedRequest = { ...request, source: inspection.source }
    if (request.action === 'install') delete managedRequest.pluginId
  }
  return { ...(record !== undefined ? { record } : {}), managedRequest, ...(inspection !== undefined ? { inspection } : {}) }
}

const executeManagedPluginOperation = async (
  context: PluginIpcContext,
  operationId: string,
  scope: { scopeId: string; generation: string },
  lifecycle: AbortController,
  guard: () => Promise<void>,
  request: PluginAction,
): Promise<PluginReceipt> => {
  const plugins = await context.controller.use((resources) => {
    context.check(resources, scope)
    if (!resources.plugins) throw new Error('Plugin manager unavailable')
    return resources.plugins
  })
  if (lifecycle.signal.aborted) throw new OperationCancelledError()
  const { record, managedRequest, inspection } = await resolveManagedPluginRequest(context, plugins, operationId, lifecycle, guard, request)
  const buildPlugin = record
    ? { pluginId: record.manifest.id, packageName: record.packageName, version: record.manifest.version, source: record.source }
    : inspection
      ? { pluginId: inspection.manifest.id, packageName: inspection.packageName, version: inspection.manifest.version, source: inspection.source }
      : undefined
  return await context.managePlugin(
    plugins,
    context.trusted,
    operationId,
    managedRequest,
    record,
    {
      signal: lifecycle.signal,
      guard,
      approveBuilds: (builds, signal) => context.trusted.confirm(pluginBuildConfirmation(builds, buildPlugin), { signal }),
    },
    inspection,
  )
}

const registerManageOperation = (context: PluginIpcContext): void => {
  context.registration.method(pluginMethods.managePlugin, async ({ operationId, scopeId, generation, ...request }) => {
    const scope = { scopeId, generation }
    const lifecycle = new AbortController()
    const entry = { scopeId, generation, lifecycle }
    const active = context.operations.get(operationId) ?? new Set<PluginOperationEntry>()
    active.add(entry)
    context.operations.set(operationId, active)
    const detachLifecycle = context.attachLifecycle(lifecycle)
    const guard = createManagementGuard(context, scope, lifecycle)
    try {
      return await executeManagedPluginOperation(context, operationId, scope, lifecycle, guard, request)
    } catch (error: unknown) {
      throw context.publicPluginError(error, lifecycle)
    } finally {
      detachLifecycle()
      active.delete(entry)
      if (!active.size) context.operations.delete(operationId)
    }
  })
}

const registerCancelQuery = (context: PluginIpcContext): void => {
  context.registration.method(pluginMethods.cancelPluginOperation, async (input) => {
    for (const entry of context.operations.get(input.operationId) ?? []) if (entry.scopeId === input.scopeId && entry.generation === input.generation) entry.lifecycle.abort()
    const plugins = await context.controller.use((resources) => {
      context.check(resources, input)
      return resources.plugins
    })
    await plugins?.cancel(input.operationId)
  })
}

const registerCatalogQueries = (context: PluginIpcContext): void => {
  context.registration.method(pluginMethods.getPlugins, (input) =>
    context.controller.use((resources) => {
      context.check(resources, input)
      return context.pluginHost.catalog()
    }),
  )
  context.registration.method(pluginMethods.readPluginSlot, (input) =>
    context.controller.use((resources) => {
      context.check(resources, input)
      return context.pluginHost.read(resources, input.pluginId, input.slot, input.id)
    }),
  )
}

const writePluginSettingOperation = async (context: PluginIpcContext, input: PluginWriteSettingInput, lifecycle: AbortController): Promise<JsonValue> => {
  const previous = await context.controller.use((resources) => {
    context.check(resources, input)
    assertPluginWindowOpen(context, lifecycle)
    return context.pluginHost.read(resources, input.pluginId, 'settings', input.id)
  })
  const baseline = canonicalJson(previous)
  const skillSetting = input.pluginId === 'general' && input.id === 'skills'
  const next = skillSetting ? normalizeSkillRoots(parseDto(SkillRootsSchema, input.value)) : input.value
  const change = builtinPluginSettingChange(input, previous, next)
  if (change) {
    if (!(await context.trusted.confirm(change, { signal: lifecycle.signal })) || lifecycle.signal.aborted) throw new OperationCancelledError()
  }
  return await context.controller.use(async (resources) => {
    context.check(resources, input)
    assertPluginWindowOpen(context, lifecycle)
    if (canonicalJson(context.pluginHost.read(resources, input.pluginId, 'settings', input.id)) !== baseline) throw new LocalOperationError('插件设置已变化，请刷新后重新确认。')
    if (skillSetting && canonicalJson(normalizeSkillRoots(parseDto(SkillRootsSchema, input.value))) !== canonicalJson(next))
      throw new LocalOperationError('技能根目录真实路径已变化，请刷新后重新确认。')
    assertPluginWindowOpen(context, lifecycle)
    return context.pluginHost.write(resources, input.pluginId, input.id, input.expectedRevision, next)
  })
}

const registerSettingOperation = (context: PluginIpcContext): void => {
  context.registration.method(pluginMethods.writePluginSetting, async (input) => {
    const lifecycle = new AbortController()
    const detachLifecycle = context.attachLifecycle(lifecycle)
    try {
      return await writePluginSettingOperation(context, input, lifecycle)
    } catch (error: unknown) {
      throw context.publicPluginError(error, lifecycle)
    } finally {
      detachLifecycle()
    }
  })
}

/** Register every plugin IPC handler in the bridge's declaration order. */
export const registerPluginOperations = (context: PluginIpcContext): void => {
  registerManagerQuery(context)
  registerManageOperation(context)
  registerCancelQuery(context)
  registerCatalogQueries(context)
  registerSettingOperation(context)
}
