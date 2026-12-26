/**
 * Module: extensions/plugins/plugin-ipc-operations
 * Responsibility: register plugin management, catalog, cancel and settings IPC handlers with exact request sequencing.
 * Boundary: IPC adapter over profile services; all authority and confirmations stay in main.
 */
import { builtinMethods, pluginMethods, SkillRootsSchema, type PluginAction, type PluginInspection, type PluginReceipt, type PluginRecord } from '@workspace/shared/capabilities'
import { canonicalJson, parseDto, type JsonValue } from '@workspace/shared/common'
import type { Static } from 'typebox'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { builtinPluginSettingChange, pluginMcpSecretConfirmation, pluginOAuthConfirmation, type TrustedConfirmation } from '../../kernel/policy/index.ts'
import { LocalOperationError, OperationCancelledError } from '../../storage/local-error.ts'
import type { PluginManager } from './plugin-manager-types.ts'
import { normalizeSkillRoots } from '../skills/skill-paths.ts'
import type { PluginIpcGuards } from './plugin-ipc-guards.ts'

type PluginIpcRegistration = ReturnType<(typeof import('../../platform/ipc/ipc-registration.ts'))['createIpcRegistration']>
type ManagePluginGuarded = (typeof import('../../app/privileged-actions/index.ts'))['managePluginGuarded']
type BuiltinSettingWriteInput = Static<typeof builtinMethods.writeBuiltinSetting.input>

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
  builtin: ProfileController['builtin']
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

const requiresInstalledPlugin = (action: PluginAction['action']): boolean => action === 'enable' || action === 'update' || action === 'trust-hooks' || action === 'revoke-hooks'

const recordIdentity = (record: Pick<PluginRecord, 'id'>): string => record.id

const findPluginRecord = (plugins: PluginManager, pluginId: string | undefined): PluginRecord | undefined => {
  if (!pluginId) return undefined
  return plugins.view().plugins.find((row) => recordIdentity(row) === pluginId)
}

const assertUpdateIdentity = (request: PluginAction, inspection: PluginInspection, record: PluginRecord | null | undefined): void => {
  if (request.action === 'update' && (inspection.manifest.name ?? inspection.manifest.id) !== (record!.manifest.name ?? record!.manifest.id)) throw new Error('Update must retain plugin identity')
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
  const record = request.action === 'install' ? undefined : findPluginRecord(plugins, request.pluginId)
  if (requiresInstalledPlugin(request.action) && !record) throw new Error('Installed plugin required')
  if (request.action === 'clear-retained-credentials') {
    if (!request.pluginId) throw new Error('pluginId required')
    if (record) throw new Error('插件仍在安装列表中；请先卸载插件或通过移除流程清理凭据。')
  }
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
  const retained =
    managedRequest.action === 'clear-retained-credentials'
      ? (() => {
          const row = plugins.view().retainedCredentials?.find((entry) => entry.pluginId === managedRequest.pluginId)
          return { secretRefCount: row?.secretRefCount ?? 0, oauthKeyCount: row?.oauthKeyCount ?? 0 }
        })()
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
    },
    inspection,
    retained,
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

const registerMcpSecretOperation = (context: PluginIpcContext): void => {
  context.registration.method(pluginMethods.setPluginMcpSecret, async (input) => {
    const scope = { scopeId: input.scopeId, generation: input.generation }
    const lifecycle = new AbortController()
    const entry = { scopeId: input.scopeId, generation: input.generation, lifecycle }
    const active = context.operations.get(input.operationId) ?? new Set<PluginOperationEntry>()
    active.add(entry)
    context.operations.set(input.operationId, active)
    const detachLifecycle = context.attachLifecycle(lifecycle)
    const guard = createManagementGuard(context, scope, lifecycle)
    try {
      const plugins = await context.controller.use((resources) => {
        context.check(resources, scope)
        if (!resources.plugins) throw new Error('Plugin manager unavailable')
        return resources.plugins
      })
      const record = findPluginRecord(plugins, input.pluginId)
      if (!record) throw new Error('Installed plugin required')
      if (!record.enabled || !record.compatible) throw new Error('启用插件后才能配置 MCP 秘密')
      const protectedStorage = await context.controller.use((resources) => {
        context.check(resources, scope)
        return resources.mcp?.view().protectedStorage ?? false
      })
      if (
        !(await context.trusted.confirm(
          pluginMcpSecretConfirmation({
            pluginName: record.manifest.name ?? record.manifest.id,
            serverName: input.serverName,
            key: input.key,
            clearing: input.value === null,
            protectedStorage: input.persistence === 'memory' ? false : protectedStorage,
          }),
          { signal: lifecycle.signal },
        ))
      )
        throw new OperationCancelledError()
      await guard()
      await plugins.setMcpSecret(recordIdentity(record), input.serverName, input.key, input.value, input.persistence, lifecycle.signal, input.expectedDigest)
      await guard()
      return await context.controller.use((resources) => {
        context.check(resources, scope)
        if (!resources.mcp) throw new Error('MCP service unavailable')
        return resources.mcp.view()
      })
    } catch (error: unknown) {
      throw context.publicPluginError(error, lifecycle)
    } finally {
      detachLifecycle()
      active.delete(entry)
      if (!active.size) context.operations.delete(input.operationId)
    }
  })
}

const oauthRecordServer = (plugins: PluginManager, pluginId: string, serverName: string) => {
  const record = findPluginRecord(plugins, pluginId)
  if (!record) throw new Error('Installed plugin required')
  if (!record.enabled || !record.compatible) throw new Error('启用插件后才能授权 MCP 服务')
  const server = (record.manifest.mcpServers ?? []).find((row) => row.serverName === serverName)
  if (!server || server.transport !== 'streamable-http' || !server.oauth) throw new Error('插件未声明需要 OAuth 的 MCP server')
  return { record, server }
}

const registerOAuthOperations = (context: PluginIpcContext): void => {
  context.registration.method(pluginMethods.authorizePluginMcp, async (input) => {
    const scope = { scopeId: input.scopeId, generation: input.generation }
    const lifecycle = new AbortController()
    const entry = { scopeId: input.scopeId, generation: input.generation, lifecycle }
    const active = context.operations.get(input.operationId) ?? new Set<PluginOperationEntry>()
    active.add(entry)
    context.operations.set(input.operationId, active)
    const detachLifecycle = context.attachLifecycle(lifecycle)
    const guard = createManagementGuard(context, scope, lifecycle)
    try {
      const plugins = await context.controller.use((resources) => {
        context.check(resources, scope)
        if (!resources.plugins) throw new Error('Plugin manager unavailable')
        return resources.plugins
      })
      const { record, server } = oauthRecordServer(plugins, input.pluginId, input.serverName)
      const preview = plugins.previewMcpOAuth ? await plugins.previewMcpOAuth(recordIdentity(record), server.serverName, lifecycle.signal) : undefined
      if (lifecycle.signal.aborted) throw new OperationCancelledError()
      const previewSource = preview ?? {
        authorizationUrl: server.oauth?.authorizationUrl ?? '',
        tokenUrl: server.oauth?.tokenUrl ?? '',
        ...(server.oauth?.registrationUrl ? { registrationUrl: server.oauth.registrationUrl } : {}),
        ...(server.oauth?.resource ? { resourceUrl: server.oauth.resource } : {}),
        ...(server.oauth?.discovery ? { discovery: true } : {}),
        clientMode: server.oauth?.client.mode ?? 'provided',
        ...(server.oauth?.client.clientId ? { clientId: server.oauth.client.clientId } : {}),
      }
      if (
        !(await context.trusted.confirm(
          pluginOAuthConfirmation({
            pluginName: record.manifest.name ?? record.manifest.id,
            serverName: server.serverName,
            ...(previewSource.authorizationUrl ? { authorizationUrl: previewSource.authorizationUrl } : {}),
            ...(previewSource.tokenUrl ? { tokenUrl: previewSource.tokenUrl } : {}),
            ...(previewSource.registrationUrl ? { registrationUrl: previewSource.registrationUrl } : {}),
            ...(previewSource.discovery ? { discovery: true } : {}),
            clientMode: previewSource.clientMode,
            ...(previewSource.clientId ? { clientId: previewSource.clientId } : {}),
            ...(previewSource.resourceUrl ? { resource: previewSource.resourceUrl } : {}),
            clearing: false,
          }),
          { signal: lifecycle.signal },
        ))
      )
        throw new OperationCancelledError()
      await guard()
      await plugins.authorizeMcpServer(recordIdentity(record), server.serverName, {
        ...(input.clientSecret ? { clientSecret: input.clientSecret } : {}),
        signal: lifecycle.signal,
        ...(preview?.resolvedOAuth ? { resolvedOAuth: preview.resolvedOAuth } : {}),
      })
      await guard()
      return await context.controller.use((resources) => {
        context.check(resources, scope)
        if (!resources.mcp) throw new Error('MCP service unavailable')
        return resources.mcp.view()
      })
    } catch (error: unknown) {
      throw context.publicPluginError(error, lifecycle)
    } finally {
      detachLifecycle()
      active.delete(entry)
      if (!active.size) context.operations.delete(input.operationId)
    }
  })
  context.registration.method(pluginMethods.clearPluginMcpAuth, async (input) => {
    const scope = { scopeId: input.scopeId, generation: input.generation }
    const lifecycle = new AbortController()
    const detachLifecycle = context.attachLifecycle(lifecycle)
    const guard = createManagementGuard(context, scope, lifecycle)
    try {
      const plugins = await context.controller.use((resources) => {
        context.check(resources, scope)
        if (!resources.plugins) throw new Error('Plugin manager unavailable')
        return resources.plugins
      })
      const { record, server } = oauthRecordServer(plugins, input.pluginId, input.serverName)
      if (
        !(await context.trusted.confirm(pluginOAuthConfirmation({ pluginName: record.manifest.name ?? record.manifest.id, serverName: server.serverName, clearing: true }), {
          signal: lifecycle.signal,
        }))
      )
        throw new OperationCancelledError()
      await guard()
      await plugins.clearMcpOAuth(recordIdentity(record), server.serverName)
      await guard()
      return await context.controller.use((resources) => {
        context.check(resources, scope)
        if (!resources.mcp) throw new Error('MCP service unavailable')
        return resources.mcp.view()
      })
    } catch (error: unknown) {
      throw context.publicPluginError(error, lifecycle)
    } finally {
      detachLifecycle()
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

const registerBuiltinQueries = (context: PluginIpcContext): void => {
  context.registration.method(builtinMethods.getBuiltinCatalog, (input) =>
    context.controller.use((resources) => {
      context.check(resources, input)
      return context.builtin.catalog()
    }),
  )
  context.registration.method(builtinMethods.readBuiltinSetting, (input) =>
    context.controller.use((resources) => {
      context.check(resources, input)
      return context.builtin.readSetting(resources, input.id)
    }),
  )
  context.registration.method(builtinMethods.readBuiltinResource, (input) =>
    context.controller.use((resources) => {
      context.check(resources, input)
      return context.builtin.readResource(input.id)
    }),
  )
}

const writeBuiltinSettingOperation = async (context: PluginIpcContext, input: BuiltinSettingWriteInput, lifecycle: AbortController): Promise<JsonValue> => {
  const previous = await context.controller.use((resources) => {
    context.check(resources, input)
    assertPluginWindowOpen(context, lifecycle)
    return context.builtin.readSetting(resources, input.id)
  })
  const baseline = canonicalJson(previous)
  const skillSetting = input.id === 'skills'
  const next = skillSetting ? normalizeSkillRoots(parseDto(SkillRootsSchema, input.value)) : input.value
  const change = builtinPluginSettingChange({ pluginId: 'general', id: input.id }, previous, next)
  if (change) {
    if (!(await context.trusted.confirm(change, { signal: lifecycle.signal })) || lifecycle.signal.aborted) throw new OperationCancelledError()
  }
  return await context.controller.use(async (resources) => {
    context.check(resources, input)
    assertPluginWindowOpen(context, lifecycle)
    if (canonicalJson(context.builtin.readSetting(resources, input.id)) !== baseline) throw new LocalOperationError('插件设置已变化，请刷新后重新确认。')
    if (skillSetting && canonicalJson(normalizeSkillRoots(parseDto(SkillRootsSchema, input.value))) !== canonicalJson(next))
      throw new LocalOperationError('技能根目录真实路径已变化，请刷新后重新确认。')
    return context.builtin.writeSetting(resources, input.id, input.expectedRevision, next)
  })
}

const registerBuiltinSettingOperation = (context: PluginIpcContext): void => {
  context.registration.method(builtinMethods.writeBuiltinSetting, async (input) => {
    const lifecycle = new AbortController()
    const detachLifecycle = context.attachLifecycle(lifecycle)
    try {
      return await writeBuiltinSettingOperation(context, input, lifecycle)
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
  registerMcpSecretOperation(context)
  registerOAuthOperations(context)
  registerBuiltinQueries(context)
  registerBuiltinSettingOperation(context)
}
