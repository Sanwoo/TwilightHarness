/**
 * Module: capabilities/native/native-binding-contracts
 * Responsibility: shared types for per-session native tool binding, execution and dispatch state.
 * Boundary: type-only contracts shared by native-binding helper modules.
 */
import type { NativeApps, NativeIdentity, NativePermissions, NativeSessionView } from '@workspace/shared/capabilities'
import type { DurableStore } from '../../storage/durable-store.ts'
import type { NativeService, Selection, Session } from './native-contracts.ts'

/** Serialized operation queue used by native binding calls. */
export interface NativeBindingQueue {
  run: <T>(action: () => Promise<T>) => Promise<T>
}

/** Dependencies injected into a native tool binding. */
export interface NativeBindingContext {
  options: { changed: () => void }
  queue: NativeBindingQueue
  store: Pick<DurableStore<NativePermissions>, 'select'>
  blocked: Set<string>
  session: (id: string) => Promise<Session>
  allowed: (selection: Selection) => boolean
  save: (identity: NativeIdentity, update: (previous: NativePermissions['applications'][string]) => NativePermissions['applications'][string]) => Promise<NativePermissions>
  select: (owner: Session, selector: string, signal: AbortSignal) => Promise<Selection>
  invalidate: (owner: Session) => Promise<void>
  discover: (query?: string) => Promise<NativeApps>
  emptyView: () => NativeSessionView
}

/** Per-connection binding options supplied by the service. */
export type NativeBindingOptions = Parameters<NativeService['bind']>[0]

/** Mutable prepared selection shared across one binding lifecycle. */
export interface NativeBindingState {
  prepared?: Selection
}

/** Tracks whether a model execution dispatched input or launched an app for effect-unknown handling. */
export interface NativeDispatchState {
  input: boolean
  launch: boolean
}
