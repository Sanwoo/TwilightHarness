/**
 * Module: app/profile-resources-types
 * Responsibility: profile resource facade types, host inputs and shared mutable scope/handle state.
 * Boundary: type-only declarations over profile composition ports; no runtime behavior.
 */
import type { LocalNotice, LocalScopeInput } from '@workspace/shared/shell'
import type { ModelCatalogChange } from '@workspace/shared/capabilities'
import type { SecretCrypto } from '../storage/credential-storage.ts'
import type { LocalIdentity } from '../profile/directory.ts'
import type { PluginRuntime } from './plugin-runtime.ts'
import type { ProfileResourceSet } from '../kernel/contracts/profile.ts'

/** Application-owned composition of every profile resource facet. Domains must not name this composite. */
export type ProfileResources = ProfileResourceSet

/** Storage mechanics are owned exclusively by the Profile controller. */
export interface OpenedProfile {
  resources: ProfileResources
  storage: {
    writable: () => boolean
    freeze: () => void
    reconcile: () => Promise<void>
    seal: () => Promise<void>
    release: () => Promise<void>
  }
}

/** Positional options accepted by profile resource opening, grouped for helper modules. */
export interface ProfileResourceHost {
  plugins: PluginRuntime
  userData: string
  identity: LocalIdentity
  crypto: SecretCrypto
  platform: string
  publish: (notice: LocalNotice) => void
  publishCatalog: (change: ModelCatalogChange) => void
  allowFakeModel?: boolean | undefined
}

/** Mutable lifetime flags shared by opened stores, operations and storage teardown. */
export interface ProfileResourceState {
  active: boolean
  recoveryRequired: boolean
  disposed: boolean
}

/** Mutable scope identity regenerated atomically during reconciliation. */
export interface ProfileResourceScope {
  scopeId: string
  generation: string
}

/** Scope/generation and recovery admission guard shared by all profile operations. */
export type ProfileScopeGuard = (input: LocalScopeInput, allowSuspended?: boolean) => void

/** Durable handle teardown operations closed or reconciled on profile release. */
export interface ProfileStoreHandle {
  close: () => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
}
