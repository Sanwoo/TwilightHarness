import type { LocalScopeInput } from '@workspace/shared/shell'
import { mcpMethods, type McpInput, type McpServer } from '@workspace/shared/capabilities'
import { createSerialQueue } from '@workspace/shared/common'
import { ipcMain, type BrowserWindow } from 'electron'

import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import { mcpOAuthConfirmation } from '../../kernel/policy/index.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { CapabilityResources, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { requireConfirmation } from '../../app/guarded-operation.ts'
import { saveMcpSettingsGuarded } from '../../app/privileged-actions/index.ts'
import { clearOAuthAuthorization, resolveMcpOAuthConfig, runOAuthAuthorization } from './mcp-oauth.ts'
import { manualMcpOAuthBinding, type McpOAuthState, type McpOAuthWriteOptions } from './mcp-settings.ts'
import { LocalOperationError, OperationCancelledError, localErrorMessage } from '../../kernel/errors/domain-error.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

type McpIpcResources = Pick<ProfileScopeResources, 'scope'> & Pick<CapabilityResources, 'mcp'>

type HttpMcpServer = Extract<McpServer, { transport: 'streamable-http' }>
type OAuthMcpServer = Omit<HttpMcpServer, 'oauth'> & { oauth: NonNullable<HttpMcpServer['oauth']> }

const oauthServer = (servers: readonly McpServer[], serverName: string): OAuthMcpServer => {
  const server = servers.find((row) => row.serverName === serverName)
  if (!server || server.transport !== 'streamable-http' || !server.oauth) throw new LocalOperationError('该 MCP 服务未配置 OAuth。')
  return server as OAuthMcpServer
}

const captureOAuth = (resources: McpIpcResources, serverName: string) => {
  const mcp = resources.mcp!
  const server = oauthServer(mcp.view().servers, serverName)
  const binding = manualMcpOAuthBinding(server)
  if (!binding) throw new LocalOperationError('该 MCP 服务未配置 OAuth。')
  return { mcp, server, binding } as const
}

const publicMcpOAuthError = (error: unknown, signal: AbortSignal): Error => {
  if (error instanceof OperationCancelledError || error instanceof LocalOperationError || error instanceof ToolExecutionError) return error
  if (signal.aborted) return new OperationCancelledError()
  return new LocalOperationError('MCP OAuth 操作失败，请刷新后重试。')
}

const oauthKey = (input: { scopeId: string; generation: string }, serverName: string): string => JSON.stringify([input.scopeId, input.generation, serverName])

interface ActiveAuthorize {
  scope: LocalScopeInput
  serverName: string
  binding?: string
  lifecycle: AbortController
}

export const registerMcpIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation, openExternal?: (url: string) => Promise<void>): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: 'MCP 操作失败，请刷新设置并查看连接诊断。',
    // External errors are sanitized by the service; storage errors use local guidance.
    message: (error) => (error instanceof ToolExecutionError ? error.message : localErrorMessage(error, 'MCP 操作失败，请刷新设置并查看连接诊断。')),
  })
  const reads = new Map<string, AbortController>()
  const oauthLifecycles = new Set<AbortController>()
  const activeAuthorize = new Map<string, ActiveAuthorize>()
  const mutations = createSerialQueue()
  let disposed = false
  const use = <T>(input: LocalScopeInput, operation: (resources: McpIpcResources) => T | Promise<T>): Promise<T> =>
    controller.use((resources) => {
      if (disposed) throw new OperationCancelledError()
      if (resources.scope.scopeId !== input.scopeId || resources.scope.generation !== input.generation || !resources.mcp) throw new LocalOperationError('MCP Profile 已改变，请刷新设置。')
      return operation(resources)
    })
  const abortAllOAuth = (): void => {
    for (const lifecycle of oauthLifecycles) lifecycle.abort()
  }
  const abortServerAuthorize = (scope: LocalScopeInput, serverName: string): void => {
    for (const [key, entry] of activeAuthorize) {
      if (entry.scope.scopeId === scope.scopeId && entry.scope.generation === scope.generation && entry.serverName === serverName) {
        activeAuthorize.delete(key)
        entry.lifecycle.abort()
      }
    }
  }
  const abortConflictingAuthorize = (input: McpInput<'saveMcpSettings'>): void => {
    for (const [key, entry] of activeAuthorize) {
      if (entry.scope.scopeId !== input.scopeId || entry.scope.generation !== input.generation) continue
      const next = input.servers.find((server) => server.serverName === entry.serverName)
      const nextBinding = next ? manualMcpOAuthBinding(next as McpServer) : null
      if (!nextBinding || entry.binding === undefined || nextBinding !== entry.binding) {
        activeAuthorize.delete(key)
        entry.lifecycle.abort()
      }
    }
  }
  const capturedBinding = (resources: McpIpcResources, captured: Awaited<ReturnType<typeof captureOAuth>>): string | null => {
    if (resources.mcp !== captured.mcp) return null
    const server = resources.mcp.view().servers.find((row) => row.serverName === captured.server.serverName)
    return server ? manualMcpOAuthBinding(server) : null
  }
  const verifyCaptured = async (input: LocalScopeInput, captured: Awaited<ReturnType<typeof captureOAuth>>, signal: AbortSignal): Promise<void> => {
    if (signal.aborted) throw new OperationCancelledError()
    await use(input, (resources) => {
      if (capturedBinding(resources, captured) !== captured.binding) throw new LocalOperationError('MCP 配置已更新，请刷新后重新授权。')
    })
    if (signal.aborted) throw new OperationCancelledError()
  }
  const guardedOAuthStore = (input: LocalScopeInput, captured: Awaited<ReturnType<typeof captureOAuth>>, signal: AbortSignal) => ({
    readOAuth: (serverName: string, binding?: string): Promise<McpOAuthState | null> => captured.mcp.readOAuth(serverName, binding ?? captured.binding),
    oauthEpoch: (serverName: string): number => captured.mcp.oauthEpoch?.(serverName) ?? 0,
    writeOAuth: async (serverName: string, state: McpOAuthState | null, persistence?: 'protected' | 'memory', options?: McpOAuthWriteOptions): Promise<void> => {
      await verifyCaptured(input, captured, signal)
      await captured.mcp.writeOAuth(serverName, state, persistence, { ...options, binding: captured.binding, signal })
      await verifyCaptured(input, captured, signal)
    },
  })
  const connectedView = async (input: LocalScopeInput, captured: Awaited<ReturnType<typeof captureOAuth>>, signal: AbortSignal) =>
    await use(input, (resources) => {
      if (signal.aborted) throw new OperationCancelledError()
      if (capturedBinding(resources, captured) !== captured.binding) throw new LocalOperationError('MCP 配置已更新，请刷新后重新授权。')
      return resources.mcp!.reconnect(captured.server.serverName)
    })

  const onWindowClosed = (): void => abortAllOAuth()
  const onContentsDestroyed = (): void => abortAllOAuth()
  const onRenderProcessGone = (): void => abortAllOAuth()
  const onNavigate = (_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void => {
    if (mainFrame && !inPlace) abortAllOAuth()
  }
  window.once('closed', onWindowClosed)
  window.webContents.once('destroyed', onContentsDestroyed)
  window.webContents.on('render-process-gone', onRenderProcessGone)
  window.webContents.on('did-start-navigation', onNavigate)

  registration.method(mcpMethods.getMcpSettings, (input) => use(input, (resources) => resources.mcp!.view()))
  registration.method(mcpMethods.saveMcpSettings, (input) => {
    abortConflictingAuthorize(input)
    return mutations.run(() => {
      if (disposed) throw new OperationCancelledError()
      return saveMcpSettingsGuarded(controller, trusted, input)
    })
  })
  registration.method(mcpMethods.reconnectMcp, (input) =>
    mutations.run(() => {
      if (disposed) throw new OperationCancelledError()
      return use(input, (resources) => resources.mcp!.reconnect(input.serverName))
    }),
  )
  registration.method(mcpMethods.getMcpOAuthStatus, (input) =>
    mutations.run(() => {
      if (disposed) throw new OperationCancelledError()
      return use(input, async (resources) => {
        const server = resources.mcp!.view().servers.find((row) => row.serverName === input.serverName)
        if (!server || server.transport !== 'streamable-http' || !server.oauth) return { authorized: false }
        const binding = manualMcpOAuthBinding(server)
        if (!binding) return { authorized: false }
        const state = await resources.mcp!.readOAuth(server.serverName, binding)
        return { authorized: Boolean(state?.tokens?.accessToken) }
      })
    }),
  )
  registration.method(mcpMethods.authorizeMcpOAuth, async (input) => {
    abortServerAuthorize(input, input.serverName)
    const lifecycle = new AbortController()
    const signal = lifecycle.signal
    const key = oauthKey(input, input.serverName)
    const entry: ActiveAuthorize = { scope: { scopeId: input.scopeId, generation: input.generation }, serverName: input.serverName, lifecycle }
    activeAuthorize.set(key, entry)
    oauthLifecycles.add(lifecycle)
    try {
      return await mutations.run(async () => {
        if (disposed || signal.aborted) throw new OperationCancelledError()
        const captured = await use(input, (resources) => captureOAuth(resources, input.serverName))
        entry.binding = captured.binding
        await verifyCaptured(input, captured, signal)
        const resolved = await resolveMcpOAuthConfig(captured.server.oauth, { resourceUrl: captured.server.url, signal })
        if (signal.aborted) throw new OperationCancelledError()
        await verifyCaptured(input, captured, signal)
        await requireConfirmation(
          trusted,
          mcpOAuthConfirmation({
            serverName: captured.server.serverName,
            serverUrl: captured.server.url,
            authorizationUrl: resolved.authorizationUrl,
            tokenUrl: resolved.tokenUrl,
            ...(resolved.registrationUrl ? { registrationUrl: resolved.registrationUrl } : {}),
            ...(resolved.discovery ? { discovery: true } : {}),
            clientMode: resolved.client.mode,
            ...(resolved.client.clientId ? { clientId: resolved.client.clientId } : {}),
            ...((resolved.resource ?? captured.server.url) ? { resource: resolved.resource ?? captured.server.url } : {}),
            clearing: false,
          }),
          { signal },
        )
        if (signal.aborted) throw new OperationCancelledError()
        await verifyCaptured(input, captured, signal)
        if (!openExternal) throw new LocalOperationError('当前环境无法打开 OAuth 授权页面。')
        await runOAuthAuthorization({
          serverName: captured.server.serverName,
          oauth: captured.server.oauth,
          store: guardedOAuthStore(input, captured, signal),
          openExternal,
          signal,
          resourceUrl: captured.server.url,
          resolvedOAuth: resolved,
          binding: captured.binding,
          validate: () => verifyCaptured(input, captured, signal),
        })
        if (signal.aborted) throw new OperationCancelledError()
        return await connectedView(input, captured, signal)
      })
    } catch (error: unknown) {
      throw publicMcpOAuthError(error, signal)
    } finally {
      if (activeAuthorize.get(key) === entry) activeAuthorize.delete(key)
      oauthLifecycles.delete(lifecycle)
    }
  })
  registration.method(mcpMethods.clearMcpOAuth, async (input) => {
    abortServerAuthorize(input, input.serverName)
    const lifecycle = new AbortController()
    const signal = lifecycle.signal
    oauthLifecycles.add(lifecycle)
    try {
      return await mutations.run(async () => {
        if (disposed || signal.aborted) throw new OperationCancelledError()
        const captured = await use(input, (resources) => captureOAuth(resources, input.serverName))
        await verifyCaptured(input, captured, signal)
        let resolved: Awaited<ReturnType<typeof resolveMcpOAuthConfig>> | undefined
        try {
          resolved = await resolveMcpOAuthConfig(captured.server.oauth, { resourceUrl: captured.server.url, signal })
        } catch (error: unknown) {
          if (signal.aborted) throw error
        }
        if (signal.aborted) throw new OperationCancelledError()
        const raw = captured.server.oauth
        const explicitEndpoints = Boolean(raw.authorizationUrl && raw.tokenUrl)
        await requireConfirmation(
          trusted,
          mcpOAuthConfirmation({
            serverName: captured.server.serverName,
            serverUrl: captured.server.url,
            ...((resolved?.authorizationUrl ?? raw.authorizationUrl) ? { authorizationUrl: resolved?.authorizationUrl ?? raw.authorizationUrl } : {}),
            ...((resolved?.tokenUrl ?? raw.tokenUrl) ? { tokenUrl: resolved?.tokenUrl ?? raw.tokenUrl } : {}),
            ...((resolved?.registrationUrl ?? raw.registrationUrl) ? { registrationUrl: resolved?.registrationUrl ?? raw.registrationUrl } : {}),
            ...((resolved ? resolved.discovery : !explicitEndpoints && raw.discovery) ? { discovery: true } : {}),
            clientMode: resolved?.client.mode ?? raw.client.mode,
            ...((resolved?.client.clientId ?? raw.client.clientId) ? { clientId: resolved?.client.clientId ?? raw.client.clientId } : {}),
            ...((resolved?.resource ?? captured.server.url) ? { resource: resolved?.resource ?? raw.resource ?? captured.server.url } : {}),
            clearing: true,
          }),
          { signal },
        )
        if (signal.aborted) throw new OperationCancelledError()
        await verifyCaptured(input, captured, signal)
        await clearOAuthAuthorization(guardedOAuthStore(input, captured, signal), captured.server.serverName, { binding: captured.binding, signal })
        if (signal.aborted) throw new OperationCancelledError()
        return await connectedView(input, captured, signal)
      })
    } catch (error: unknown) {
      throw publicMcpOAuthError(error, signal)
    } finally {
      oauthLifecycles.delete(lifecycle)
    }
  })
  registration.method(mcpMethods.requestMcpResource, async (input) => {
    const resources = await use(input, (resources) => resources)
    if (reads.has(input.requestId)) throw new LocalOperationError('MCP 资源请求编号重复。')
    const abort = new AbortController()
    reads.set(input.requestId, abort)
    try {
      // Network I/O never holds the mutation queue, so cancel and disable can converge.
      const result = await resources.mcp!.resource(input.request, abort.signal)
      return await use(input, (current) => {
        abort.signal.throwIfAborted()
        if (current !== resources) throw new LocalOperationError('MCP 设置对应的工作区已变化，请刷新后重试。')
        return result
      })
    } finally {
      reads.delete(input.requestId)
    }
  })
  registration.method(mcpMethods.cancelMcpResource, (input) =>
    use(input, () => {
      const abort = reads.get(input.requestId)
      abort?.abort()
      return !!abort
    }),
  )
  return (): void => {
    disposed = true
    window.removeListener('closed', onWindowClosed)
    const contents = window.webContents
    if (!contents.isDestroyed()) {
      contents.removeListener('destroyed', onContentsDestroyed)
      contents.removeListener('render-process-gone', onRenderProcessGone)
      contents.removeListener('did-start-navigation', onNavigate)
    }
    registration.dispose()
    reads.forEach((abort) => abort.abort())
    reads.clear()
    abortAllOAuth()
    oauthLifecycles.clear()
    activeAuthorize.clear()
  }
}
