/** Explicit application lifecycle state shared by startup, window and quit flows. */
export type AppPhase = 'starting' | 'ready' | 'quitting' | 'draining' | 'failed' | 'exited'

/** Application lifecycle phase and process exit code. */
export interface AppLifecycleState {
  phase: AppPhase
  exitCode: number
}

/** Events that advance the application lifecycle phase machine. */
export type AppLifecycleEvent = { type: 'ready' } | { type: 'quit-begin' } | { type: 'drain' } | { type: 'fail' } | { type: 'cancel-quit' } | { type: 'exit' } | { type: 'set-exit-code'; code: number }

const phaseTransitions: Record<string, Partial<Record<AppPhase, AppPhase>>> = {
  ready: { starting: 'ready' },
  'quit-begin': { starting: 'quitting', ready: 'quitting' },
  drain: { quitting: 'draining' },
  fail: { quitting: 'failed', draining: 'failed' },
  'cancel-quit': { quitting: 'ready', failed: 'ready' },
  exit: { starting: 'exited', ready: 'exited', quitting: 'exited', draining: 'exited', failed: 'exited' },
}

/** Pure application transition table; duplicate quit requests are rejected by callers, not here. */
export const transitionAppLifecycle = (state: AppLifecycleState, event: AppLifecycleEvent): AppLifecycleState => {
  if (event.type === 'set-exit-code') return state.exitCode === event.code ? state : { ...state, exitCode: event.code }
  const next = phaseTransitions[event.type]?.[state.phase]
  if (!next) throw new Error(`Invalid app transition: ${state.phase} -> ${event.type}`)
  return { ...state, phase: next }
}

/** Mutable harness exposing read-only application phase views and a send function. */
export interface AppStateMachine {
  readonly phase: AppPhase
  readonly exitCode: number
  /** True while quit, drain, failure dialog or forced release is in progress. */
  readonly quitting: boolean
  readonly finished: boolean
  readonly ready: boolean
  send: (event: AppLifecycleEvent) => void
}

/** Small mutable harness around the pure application transition table. */
export const createAppStateMachine = (): AppStateMachine => {
  let state: AppLifecycleState = { phase: 'starting', exitCode: 0 }
  return {
    get phase() {
      return state.phase
    },
    get exitCode() {
      return state.exitCode
    },
    get quitting() {
      return state.phase === 'quitting' || state.phase === 'draining' || state.phase === 'failed'
    },
    get finished() {
      return state.phase === 'exited'
    },
    get ready() {
      return state.phase === 'ready'
    },
    send: (event) => {
      const next = transitionAppLifecycle(state, event)
      if (next !== state) state = next
    },
  }
}
