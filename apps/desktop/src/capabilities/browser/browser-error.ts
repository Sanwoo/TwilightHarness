import { ValidationError } from '@workspace/shared/common'
import { StorageRecoveryError } from '../../kernel/errors/domain-error.ts'

/** Preserve a paused human session only for storage recovery, never for lost account authority. */
export const retainPausedBrowser = (paused: boolean, error: unknown): boolean => paused && error instanceof StorageRecoveryError

export type BrowserActionPhase = 'not_dispatched' | 'dispatched' | 'completed'

/** Carry only reviewed adapter messages and explicit recovery semantics across the browser boundary. */
export class BrowserError extends Error {
  readonly recovery: 'observe' | 'human' | 'unknown'
  readonly effectKnown: boolean
  /** Construct a safe adapter rejection; no raw Playwright cause or page content is retained. */
  constructor(message: string, recovery: 'observe' | 'human' | 'unknown' = 'observe', effectKnown = false) {
    super(message)
    this.name = 'BrowserError'
    this.recovery = recovery
    this.effectKnown = effectKnown
  }
}

/** Classify a failed operation without consulting its wording or leaking library diagnostics. */
export const browserFailure = (error: unknown, phase: BrowserActionPhase): BrowserError => {
  const dispatched = phase === 'dispatched'
  const safe =
    error instanceof BrowserError
      ? error
      : error instanceof ValidationError
        ? new BrowserError('Invalid browser request')
        : new BrowserError('Browser operation blocked; observe again or request human handling', dispatched ? 'unknown' : 'observe')
  if (phase === 'completed' && safe.recovery === 'observe') return new BrowserError('Browser action completed; observe again without repeating the action', 'observe', true)
  return dispatched && !safe.effectKnown ? new BrowserError(safe.message, 'unknown') : safe
}
