import type { ForgeAction, ForgeView, McpInput, McpSettings, NativeStatus, PluginAction, PluginInspection, PluginReceipt, PluginRecord, WebInput, WebSettings } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import type { Forge } from '../../capabilities/forge/forge-service.ts'
import { isReservedMcpSecretRef, mcpAutoCleanedSecretRefs, normalizeMcpServers, validateManualMcpSecretRefs } from '../../capabilities/mcp/mcp-settings.ts'
import type { NativeService } from '../../capabilities/native/native-service.ts'
import { normalizeWebSearchSaveConfig, webSearchCredentialBinding } from '../../capabilities/web/web-settings.ts'
import type { PluginManager, PluginOperationAuthority } from '../../extensions/plugins/plugin-manager.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import {
  forgeActionConfirmation,
  mcpSettingsConfirmation,
  nativeOsPermissionConfirmation,
  pluginActionConfirmation,
  requiresMcpSettingsConfirmation,
  requiresPluginActionConfirmation,
  requiresWebSettingsConfirmation,
  webSettingsConfirmation,
  type TrustedConfirmation,
} from '../../kernel/policy/index.ts'
import { guardedProfileOperation, requireConfirmation } from '../guarded-operation.ts'
import type { ProfileController } from '../profile-controller.ts'
import type { CapabilityResources, ProfileScopeResources } from '../profile-resources.ts'

type NativeOsPermissionRequest = { permission: 'accessibility' | 'screenRecording'; action: 'request' | 'settings' }

export const requestNativeOsPermissionGuarded = async (native: Pick<NativeService, 'permission'>, trusted: TrustedConfirmation, input: NativeOsPermissionRequest): Promise<NativeStatus> => {
  await requireConfirmation(trusted, nativeOsPermissionConfirmation(input.permission, input.action))
  return native.permission(input.permission, input.action)
}

export const actForgeGuarded = async (forge: Pick<Forge, 'act'>, trusted: TrustedConfirmation, input: ForgeAction, referenceUrl?: string): Promise<ForgeView> => {
  await requireConfirmation(trusted, forgeActionConfirmation(input, referenceUrl))
  return forge.act(input)
}

export const managePluginGuarded = async (
  plugins: Pick<PluginManager, 'operate'>,
  trusted: TrustedConfirmation,
  operationId: string,
  request: PluginAction,
  record: PluginRecord | undefined,
  authority: PluginOperationAuthority,
  inspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>,
  retained?: { secretRefCount: number; oauthKeyCount: number },
): Promise<PluginReceipt> => {
  const boundAuthority: PluginOperationAuthority = {
    ...authority,
    ...((request.action === 'enable' || request.action === 'update' || request.action === 'remove' || request.action === 'trust-hooks' || request.action === 'revoke-hooks') &&
    authority.expectedRecord === undefined
      ? { expectedRecord: record ? structuredClone(record) : null }
      : {}),
    ...(inspection && (request.action === 'install' || request.action === 'update') ? { expectedInspection: structuredClone(inspection) } : {}),
  }
  if (requiresPluginActionConfirmation(request.action)) await requireConfirmation(trusted, pluginActionConfirmation(request, record, inspection, retained), { signal: authority.signal })
  return plugins.operate(operationId, request, boundAuthority)
}

export const saveMcpSettingsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: McpInput<'saveMcpSettings'>): Promise<McpSettings> => {
  const effective = async (
    resources: Pick<ProfileScopeResources, 'assertScope'> & Pick<CapabilityResources, 'mcp'>,
    expectedScope: { scopeId: string; generation: string },
    payload: McpInput<'saveMcpSettings'>,
  ) => {
    resources.assertScope(expectedScope)
    const mcp = resources.mcp
    if (!mcp) throw new Error('MCP Profile 已改变，请刷新设置。')
    const view = mcp.view()
    const pluginServers = view.pluginServers ?? []
    const autoCleaned = mcpAutoCleanedSecretRefs({
      previousServers: view.servers,
      nextServers: payload.servers,
      pluginServers,
      currentSecretRefs: view.secretRefs,
      secrets: payload.secrets,
    })
    const changedSecrets = [...new Set([...Object.keys(payload.secrets), ...autoCleaned])].sort()
    const refs = new Set([
      ...payload.servers
        .filter((server): boolean => server.enabled)
        .flatMap((server) => Object.values(server.transport === 'stdio' ? server.env : server.headers))
        .flatMap((binding): string[] => ('secretRef' in binding ? [binding.secretRef] : [])),
      ...autoCleaned,
    ])
    // Auto-cleaned plugin/OAuth refs are listed in changedSecrets, but manual previews must reject reserved prefixes.
    const previewableRefs = [...refs].filter((ref) => !isReservedMcpSecretRef(ref))
    const stored = previewableRefs.length ? await mcp.previewSecrets(previewableRefs) : {}
    const resolved: Record<string, string | null> = {
      ...stored,
      ...Object.fromEntries(
        [...refs].flatMap((ref): [string, string | null][] => {
          if (Object.hasOwn(payload.secrets, ref)) return [[ref, payload.secrets[ref] ?? null]]
          if (!Object.hasOwn(stored, ref)) return [[ref, '(未设置)']]
          return []
        }),
      ),
    }
    return {
      revision: view.revision,
      servers: view.servers,
      pluginServers,
      secretRefs: [...view.secretRefs].sort(),
      resolved,
      changedSecrets,
    }
  }
  const normalizedInput = { ...input, servers: normalizeMcpServers(input.servers) }
  validateManualMcpSecretRefs(normalizedInput.servers, normalizedInput.secrets)
  return guardedProfileOperation({
    controller,
    trusted,
    inspect: async (resources) => {
      const previous = await effective(resources, input, normalizedInput)
      return {
        ...(requiresMcpSettingsConfirmation(previous.servers, normalizedInput.servers, normalizedInput.secrets, previous.changedSecrets)
          ? { request: mcpSettingsConfirmation(normalizedInput.servers, previous.changedSecrets, previous.resolved) }
          : {}),
        binding: canonicalJson({
          revision: previous.revision,
          servers: previous.servers,
          pluginServers: previous.pluginServers,
          secretRefs: previous.secretRefs,
          resolved: previous.resolved,
          changedSecrets: previous.changedSecrets,
        }),
      }
    },
    commit: async (resources) => {
      await effective(resources, normalizedInput, normalizedInput)
      if (canonicalJson(normalizeMcpServers(normalizedInput.servers)) !== canonicalJson(normalizedInput.servers)) throw new LocalOperationError('MCP 工作目录真实路径已变化，请刷新后重新确认。')
      const mcp = resources.mcp
      if (!mcp) throw new Error('MCP Profile 已改变，请刷新设置。')
      return mcp.save(normalizedInput)
    },
    driftMessage: 'MCP 设置或密钥已变化，请刷新后重新确认。',
  })
}

const webSettingsBaseline = (view: WebSettings): string => canonicalJson({ revision: view.revision, config: view.config, hasKey: view.hasKey })

export const saveWebSettingsGuarded = async (controller: Pick<ProfileController, 'use'>, trusted: TrustedConfirmation, input: WebInput<'saveWebSettings'>): Promise<WebSettings> => {
  const normalizedInput = { ...input, config: normalizeWebSearchSaveConfig(input) }
  const keyActionFor = (view: WebSettings): 'replace' | 'clear' | 'clear-on-binding-change' | 'keep' =>
    input.key ? 'replace' : input.clearKey ? 'clear' : webSearchCredentialBinding(view.config) !== webSearchCredentialBinding(normalizedInput.config) ? 'clear-on-binding-change' : 'keep'
  return guardedProfileOperation({
    controller,
    trusted,
    inspect: (resources) => {
      resources.assertScope(input)
      const view = resources.webSettings.view()
      const keyAction = keyActionFor(view)
      return {
        ...(requiresWebSettingsConfirmation(view.config, normalizedInput.config, keyAction !== 'keep')
          ? { request: webSettingsConfirmation(view.config, normalizedInput.config, keyAction, view.hasKey) }
          : {}),
        binding: webSettingsBaseline(view),
      }
    },
    commit: (resources) => {
      resources.assertScope(input)
      return resources.webSettings.save(normalizedInput)
    },
    driftMessage: '网页检索设置已变化，请刷新后重新确认。',
  })
}
