/** Structural error categories shared by main, storage, execution and IPC boundaries. */
export type DomainErrorCode = 'local-operation' | 'operation-cancelled' | 'model-unavailable' | 'revision-conflict' | 'storage-recovery' | 'internal'

/** Explicit user guidance when an operation targets a superseded profile/workspace scope. */
export const PROFILE_SCOPE_EXPIRED_MESSAGE = '本机数据或工作区状态已变化，请刷新后重试。'

/** Mark a deliberately public local-operation message; backend errors and causes stay private. */
export class LocalOperationError extends Error {
  readonly domainCategory: DomainErrorCode = 'local-operation'
}

/** User declined or cancelled a trusted confirmation; safe to surface as a normal cancelled action. */
export class OperationCancelledError extends LocalOperationError {
  override readonly domainCategory = 'operation-cancelled' as const
  constructor() {
    super('操作已取消。')
    this.name = 'OperationCancelledError'
  }
}

/** Explicitly public error for an unavailable configured model. */
export class ModelUnavailableError extends LocalOperationError {
  override readonly domainCategory = 'model-unavailable' as const
}

/** Optimistic concurrency conflict for a durable store revision. */
export class RevisionConflict extends LocalOperationError {
  override readonly domainCategory = 'revision-conflict' as const
  constructor() {
    super('Revision conflict; reload the snapshot')
    this.name = 'RevisionConflict'
  }
}

/** Identify an unconfirmed or frozen store that requires explicit disk reconciliation. */
export class StorageRecoveryError extends LocalOperationError {
  override readonly domainCategory = 'storage-recovery' as const
}

/** Expose only explicitly safe domain messages, regardless of a backend error's wording. */
export const localErrorMessage = (error: unknown, fallback: string): string => (error instanceof LocalOperationError ? error.message : fallback)

/** Map any thrown value to the stable category used by logging and the public error catalog. */
export const domainErrorCode = (error: unknown): DomainErrorCode => (error instanceof LocalOperationError ? error.domainCategory : 'internal')
