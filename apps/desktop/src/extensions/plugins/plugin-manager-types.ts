/**
 * Public plugin manager operation authority and manager contracts.
 * Trusted callers bind operations to the exact record or package shown in a confirmation prompt.
 */
import type { PluginAction, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'
import type { PluginHookEventName, PluginHookOutcome } from './plugin-hooks.ts'
import type { ResolvedMcpOAuthConfig } from '../../capabilities/mcp/mcp-oauth.ts'

/** Per-operation authority and confirmation binding supplied by the trusted caller. */
export interface PluginOperationAuthority {
  signal: AbortSignal
  guard: () => Promise<void>
  /** Bind the operation to the exact installed record shown in the trusted prompt. */
  expectedRecord?: PluginRecord | null
  /** Bind install/update confirmation to the exact inspected package shown in the trusted prompt. */
  expectedInspection?: Pick<PluginInspection, 'source' | 'packageName' | 'manifest' | 'contentDigest'>
}

/** Public plugin manager surface owned by one Profile. */
export interface PluginManager {
  view: () => PluginManagerView
  operate: (operationId: string, action: PluginAction, authority: PluginOperationAuthority) => Promise<PluginReceipt>
  inspectSource: (operationId: string, source: string, authority: Pick<PluginOperationAuthority, 'signal' | 'guard'>) => Promise<PluginInspection>
  cancel: (operationId: string) => Promise<void>
  subscribe: (listener: () => void) => () => void
  /** Attach or detach the active Profile's MCP service so plugin servers follow enable/disable/update state. */
  attachMcp: (service?: McpPluginRuntime) => Promise<void>
  /** Attach or detach the active Profile's filesystem skill catalog observer for conflict reports. */
  attachSkills: (observe?: () => Promise<Set<string>>, subscribe?: (listener: () => void) => () => void) => Promise<void>
  /** Resolve OAuth endpoints (including discovery/CIMD metadata) for trusted confirmation display. */
  previewMcpOAuth?: (
    pluginId: string,
    serverName: string,
    signal?: AbortSignal,
  ) => Promise<{
    authorizationUrl: string
    tokenUrl: string
    registrationUrl?: string
    resourceUrl?: string
    discovery?: boolean
    clientMode: 'provided' | 'dcr' | 'cimd'
    clientId?: string
    resolvedOAuth?: ResolvedMcpOAuthConfig
  }>
  /** Run interactive OAuth authorization and persist tokens for a plugin MCP HTTP server. */
  authorizeMcpServer: (pluginId: string, serverName: string, options: { clientSecret?: string; signal?: AbortSignal; resolvedOAuth?: ResolvedMcpOAuthConfig }) => Promise<void>
  /** Clear stored OAuth tokens/client metadata for a plugin MCP HTTP server. */
  clearMcpOAuth: (pluginId: string, serverName: string) => Promise<void>
  /** Execute trusted plugin hooks for one lifecycle event; untrusted or mismatched packages are skipped. */
  runHooks: (event: PluginHookEventName, input: Record<string, unknown>, options?: { signal?: AbortSignal }) => Promise<PluginHookOutcome>
  /** Set or clear a user-supplied secret for a packaged plugin MCP env/header key. */
  setMcpSecret: (pluginId: string, serverName: string, key: string, value: string | null, persistence?: 'protected' | 'memory', signal?: AbortSignal, expectedDigest?: string) => Promise<void>
  /** Read-only installed plugin cache roots exposed to workspace file tools while the plugin is enabled. */
  readableRoots: () => { pluginId: string; root: string }[]
  close: () => Promise<void>
}

/** Narrow MCP service surface consumed by plugin lifecycle; secrets and connections remain MCP-owned. */
export interface McpPluginRuntime {
  view: () => import('@workspace/shared/capabilities').McpSettings
  readOAuth?: (serverName: string, binding?: string) => Promise<import('../../capabilities/mcp/mcp-settings.ts').McpOAuthState | null>
  writeOAuth?: (
    serverName: string,
    state: import('../../capabilities/mcp/mcp-settings.ts').McpOAuthState | null,
    persistence?: 'protected' | 'memory',
    options?: import('../../capabilities/mcp/mcp-settings.ts').McpOAuthWriteOptions,
  ) => Promise<void>
  oauthEpoch?: (serverName: string) => number
  clearOAuth?: (serverName: string, options?: import('../../capabilities/mcp/mcp-settings.ts').McpOAuthWriteOptions) => Promise<void>
  reconnect?: (serverName: string) => Promise<unknown>
  callTool?: (serverName: string, toolName: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<{ texts: string[]; isError: boolean }>
  pluginToolPins?: (serverNames: readonly string[]) => import('@workspace/shared/capabilities').ToolCapabilityPin[]
  setWithdrawnTools?: (pins: readonly import('@workspace/shared/capabilities').ToolCapabilityPin[]) => void
  setPluginServers: (
    servers: import('@workspace/shared/capabilities').McpServer[],
    secrets?: Record<string, string | null>,
    persistence?: 'protected' | 'memory',
    retainedSecrets?: readonly string[],
  ) => Promise<void>
}
