/**
 * Module: kernel/contracts/controller
 * Responsibility: domain-facing profile lifecycle port implemented by the app composition root.
 * Boundary: type-only imports from domain contracts; no runtime dependencies.
 */
import type { ModelCatalogChange } from '@workspace/shared/capabilities'
import type { LocalScopeInput, LocalSnapshot } from '@workspace/shared/shell'
import type { LocalIdentity, PluginRuntime, ProfileResourceSet, ProfileScopeResources, TaskApi } from './profile.ts'

/** Narrow view of profile resources available before the full store set is ready. */
export type TransientResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> & Pick<TaskApi, 'findTask'>

/** Domain-facing profile lifecycle port; the app composition root provides the implementation. */
export interface ProfileController extends Pick<PluginRuntime, 'pluginHost'> {
  onModelCatalogChange: (listener: (change: ModelCatalogChange) => void) => () => void
  readTransient: <T>(scope: LocalScopeInput, read: (resources: TransientResources) => T) => Promise<T>
  serial: <T>(operation: () => Promise<T>) => Promise<T>
  use: <T>(operation: (resources: ProfileResourceSet) => Promise<T> | T) => Promise<T>
  shutdown: () => Promise<void>
  activeScheduleCount: () => number
  resume: () => Promise<void>
  disconnect: (runtimeLost?: boolean) => Promise<void>
  verify: () => Promise<void>
  recover: (input: LocalScopeInput) => Promise<LocalSnapshot>
  maintain: <T>(operation: (directory: string, identity: LocalIdentity, historyRoot: string) => Promise<T>) => Promise<T>
}
