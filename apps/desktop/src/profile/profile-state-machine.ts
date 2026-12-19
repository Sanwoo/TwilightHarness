/** Explicit profile lifecycle state; replaces scattered phase and connection booleans. */
export type ProfilePhase = 'closed' | 'opening' | 'ready' | 'suspended' | 'recovering' | 'closing' | 'releasing'

/** Runtime connection can change while a phase transition is queued. */
export type ProfileConnection = 'online' | 'sleeping' | 'lost'

/** Profile lifecycle phase plus orthogonal connection, quit and cleanup flags. */
export interface ProfileLifecycleState {
  phase: ProfilePhase
  connection: ProfileConnection
  quitting: boolean
  retiringRuntime: boolean
  taskCloseStarted: boolean
}

/** Events that advance profile lifecycle state or orthogonal flags. */
export type ProfileLifecycleEvent =
  | { type: 'open' }
  | { type: 'activated' }
  | { type: 'suspended' }
  | { type: 'recover-start' }
  | { type: 'close-start' }
  | { type: 'release-start' }
  | { type: 'close-complete' }
  | { type: 'connection'; connection: ProfileConnection }
  | { type: 'quit-begin' }
  | { type: 'quit-cancel' }
  | { type: 'retire-runtime'; retiring: boolean }
  | { type: 'task-close-started'; started: boolean }

const phaseTransitions: Record<string, Partial<Record<ProfilePhase, ProfilePhase>>> = {
  open: { closed: 'opening' },
  activated: { opening: 'ready', suspended: 'ready', recovering: 'ready' },
  suspended: { ready: 'suspended', suspended: 'suspended' },
  'recover-start': { ready: 'recovering', suspended: 'recovering', recovering: 'recovering' },
  'close-start': { opening: 'closing', ready: 'closing', suspended: 'closing', recovering: 'closing' },
  'release-start': { closing: 'releasing' },
  'close-complete': { opening: 'closed', closing: 'closed', releasing: 'closed' },
}

const initialState = (): ProfileLifecycleState => ({
  phase: 'closed',
  connection: 'online',
  quitting: false,
  retiringRuntime: false,
  taskCloseStarted: false,
})

/** Pure transition table; invalid lifecycle transitions fail loudly instead of silently drifting state. */
export const transitionProfileLifecycle = (state: ProfileLifecycleState, event: ProfileLifecycleEvent): ProfileLifecycleState => {
  switch (event.type) {
    case 'connection':
      return { ...state, connection: event.connection }
    case 'quit-begin':
      return state.quitting ? state : { ...state, quitting: true }
    case 'quit-cancel':
      return state.quitting ? { ...state, quitting: false } : state
    case 'retire-runtime':
      return state.retiringRuntime === event.retiring ? state : { ...state, retiringRuntime: event.retiring }
    case 'task-close-started':
      return state.taskCloseStarted === event.started ? state : { ...state, taskCloseStarted: event.started }
    default: {
      const next = phaseTransitions[event.type]?.[state.phase]
      if (!next) throw new Error(`Invalid profile transition: ${state.phase} -> ${event.type}`)
      const resetTaskClose = event.type === 'close-complete'
      return { ...state, phase: next, ...(resetTaskClose ? { taskCloseStarted: false } : {}) }
    }
  }
}

/** Single-controller mutable harness around the pure profile transition table. */
export interface ProfileStateMachine {
  readonly state: ProfileLifecycleState
  readonly phase: ProfilePhase
  readonly connection: ProfileConnection
  readonly quitting: boolean
  readonly retiringRuntime: boolean
  readonly taskCloseStarted: boolean
  send: (event: ProfileLifecycleEvent) => void
}

/** Small mutable harness around the pure transition table for a single profile controller instance. */
export const createProfileStateMachine = (initial: ProfileLifecycleState = initialState()): ProfileStateMachine => {
  let state = initial
  return {
    get state() {
      return state
    },
    get phase() {
      return state.phase
    },
    get connection() {
      return state.connection
    },
    get quitting() {
      return state.quitting
    },
    get retiringRuntime() {
      return state.retiringRuntime
    },
    get taskCloseStarted() {
      return state.taskCloseStarted
    },
    send: (event) => {
      state = transitionProfileLifecycle(state, event)
    },
  }
}
