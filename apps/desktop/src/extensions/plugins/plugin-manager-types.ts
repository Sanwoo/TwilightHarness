/**
 * Public plugin manager operation authority and manager contracts.
 * Trusted callers bind operations to the exact record or package shown in a confirmation prompt.
 */
import type { PluginAction, PluginInspection, PluginManagerView, PluginReceipt, PluginRecord } from '@workspace/shared/capabilities'

/** Per-operation authority and confirmation binding supplied by the trusted caller. */
export interface PluginOperationAuthority {
  signal: AbortSignal
  guard: () => Promise<void>
  approveBuilds: (builds: string[], signal: AbortSignal) => Promise<boolean>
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
  close: () => Promise<void>
}
