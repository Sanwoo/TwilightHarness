/**
 * Module: app/profile-controller-types
 * Responsibility: dependency options, shared lifecycle context and serialized action types for the profile controller.
 * Boundary: type-only declarations over Application composition ports; no runtime behavior.
 */
import type { LocalNotice, LocalScopeInput } from '@workspace/shared/shell'
import type { ModelCatalogChange } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import type { BrowserSession } from '../capabilities/browser/browser-session.ts'
import type { NativeService } from '../capabilities/native/native-service.ts'
import type { PluginManager } from '../extensions/plugins/plugin-manager.ts'
import type { ProcessHost } from '../platform/process/process-host.ts'
import type { PiOperation, PiReply, PiRun } from '../execution/runtime/runtime-protocol.ts'
import type { SecretCrypto } from '../storage/credential-storage.ts'
import type { LocalIdentity } from '../profile/directory.ts'
import type { PluginRuntime } from './plugin-runtime.ts'
import type { ProfileController } from '../kernel/contracts/controller.ts'
import type { OpenedProfile, ProfileResources } from './profile-resources.ts'
import type { LifecycleRegistry } from './lifecycle/registry.ts'
import type { ProfileStateMachine } from '../profile/profile-state-machine.ts'

/** Application composition inputs for creating one profile lifecycle controller. */
export interface ProfileControllerOptions extends PluginRuntime {
  native?: NativeService
  plugins?: PluginManager
  processHost?: ProcessHost
  restoreBrowser?: (resources: ProfileResources, verify: () => Promise<void>) => Promise<void>
  closeBrowser?: () => Promise<void>
  closeSessionBrowser?: (resources: ProfileResources, task: TaskState, childId?: string) => Promise<void>
  browser?: (resources: ProfileResources, task: TaskState, childId: string | undefined, verify: () => Promise<void>, signal: AbortSignal) => Promise<BrowserSession>
  runPi?: (run: PiRun, handle: (operation: PiOperation) => Promise<PiReply>, signal: AbortSignal) => Promise<void>
  releasePiAgent?: (sessionId: string) => void
  userData: string
  crypto: SecretCrypto
  platform: string
  identity: LocalIdentity
  stopRuntime: () => Promise<void>
  startRuntime: () => void
  publish: (notice: LocalNotice) => void
  haltRuntime?: () => Promise<void>
  lifecycle?: LifecycleRegistry
  /** Enabled only by the test harness composition to permit fake-model execution and fixtures. */
  allowFakeModel?: boolean
}

/** Shared mutable state and lifecycle services for one controller instance. */
export interface ProfileControllerContext {
  options: ProfileControllerOptions
  profileState: ProfileStateMachine
  controller: Pick<ProfileController, 'use'> | undefined
  current: OpenedProfile | undefined
  recoveryScope: LocalScopeInput | undefined
  stopped: Set<string>
  catalogListeners: Set<(change: ModelCatalogChange) => void>
  shutdownWork: Promise<void> | undefined
}

/** Serialize profile transitions through one admission queue. */
export type ProfileSerial = <T>(operation: () => Promise<T>) => Promise<T>

/** Teardown mode distinguishing suspended recovery from final close. */
export type ProfileServiceMode = 'close' | 'recover'

/** Profile service lifecycle entry created and torn down together. */
export interface ProfileServiceDefinition {
  create: (resources: ProfileResources) => Promise<void> | void
  stop?: (resources: ProfileResources, mode: ProfileServiceMode) => Promise<void> | undefined
}

/** Profile-owned service table keyed by stable lifecycle name. */
export interface ProfileServiceTable {
  taskControl: ProfileServiceDefinition
  jobs: ProfileServiceDefinition
  mcp: ProfileServiceDefinition
  processes: ProfileServiceDefinition
  workflow: ProfileServiceDefinition
  ptc: ProfileServiceDefinition
  worktrees: ProfileServiceDefinition
  forge: ProfileServiceDefinition
  automationApi: ProfileServiceDefinition
  schedules: ProfileServiceDefinition
}
