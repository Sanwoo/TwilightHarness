/**
 * Mutable plugin manager state and per-action operation context shared by helper modules.
 * One Profile owns the pnpm scope, receipts, module lifetimes and serial queue.
 */
import type { PluginAction, PluginManifest, PluginReceipt, PluginState } from '@workspace/shared/capabilities'
import type { ChangeNotifier } from '@workspace/shared/common'
import type { ProcessHost } from '../../platform/process/process-host.ts'
import type { RuntimePaths } from '../../platform/primary-runtime/runtime-definition.ts'
import type { RuntimeResolver } from '../../platform/primary-runtime/runtime-resolver.ts'
import type { DurableStore } from '../../storage/durable-store.ts'
import type { PluginHost } from './plugin-host.ts'
import type { PluginInstallation } from './plugin-installation.ts'
import type { PluginOperationAuthority } from './plugin-manager-types.ts'

/** Construction options supplied to openPluginManager. */
export interface OpenPluginManagerOptions {
  directory: string
  host: PluginHost
  processes: ProcessHost
  runtime: Pick<RuntimeResolver, 'resolve'>
}

/** Serial queue surface owned by the plugin manager state. */
export interface PluginManagerSerialQueue {
  run: <T>(operation: () => T | Promise<T>) => Promise<T>
  drain: () => Promise<void>
}

/** In-flight package operation tracked for idempotency, cancellation and closure drain. */
export interface TrackedPluginOperation {
  abort: AbortController
  work: Promise<unknown>
  request: PluginAction
  kind: 'operate' | 'inspect'
}

/** Mutable runtime state shared by plugin manager helper modules. */
export interface PluginManagerState {
  directory: string
  manifestPath: string
  workspacePath: string
  host: PluginHost
  processes: ProcessHost
  runtime: Pick<RuntimeResolver, 'resolve'>
  store: DurableStore<PluginState>
  queue: PluginManagerSerialQueue
  listeners: ChangeNotifier
  running: Map<string, TrackedPluginOperation>
  loaded: Set<string>
  restart: Set<string>
  unsafeDisposals: Set<string>
  processUnsettled: boolean
  closed: boolean
  invocation: RuntimePaths | undefined
}

/** Context bound to one plugin operation receipt and optional staging installation. */
export interface PluginActionContext {
  operationId: string
  request: PluginAction
  authority: PluginOperationAuthority
  receipt: PluginReceipt
  recordReceipt: () => Promise<void>
  installation?: PluginInstallation
  packageOperation: boolean
}

/** Checked installation facts re-read at a lifecycle boundary. */
export interface CheckedInstallation {
  root: string
  actual: { packageName: string; manifest: PluginManifest }
  entry: string
  reason: string | null
  pending: string[]
}
