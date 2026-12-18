/** Mark a deliberately public local-operation message; backend errors and causes stay private. */
export class LocalOperationError extends Error {}

/** User declined or cancelled a trusted confirmation; safe to surface as a normal cancelled action. */
export class OperationCancelledError extends LocalOperationError {
  constructor() {
    super('操作已取消。')
    this.name = 'OperationCancelledError'
  }
}

export class ModelUnavailableError extends LocalOperationError {}

export class RevisionConflict extends LocalOperationError {
  constructor() {
    super('Revision conflict; reload the snapshot')
    this.name = 'RevisionConflict'
  }
}

/** Identify an unconfirmed or frozen store that requires explicit disk reconciliation. */
export class StorageRecoveryError extends LocalOperationError {}

/** Expose only explicitly safe domain messages, regardless of a backend error's wording. */
export const localErrorMessage = (error: unknown, fallback: string): string => (error instanceof LocalOperationError ? error.message : fallback)
