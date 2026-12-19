import assert from 'node:assert/strict'
import test from 'node:test'
import { createProfileStateMachine, transitionProfileLifecycle, type ProfileLifecycleState } from '../src/profile/profile-state-machine.ts'

const initial = (): ProfileLifecycleState => ({
  phase: 'closed',
  connection: 'online',
  quitting: false,
  retiringRuntime: false,
  taskCloseStarted: false,
})

test('profile state machine allows open, suspend, resume, recover and close transitions', () => {
  let state = initial()
  const send = (event: Parameters<typeof transitionProfileLifecycle>[1]): ProfileLifecycleState => (state = transitionProfileLifecycle(state, event))
  assert.equal(send({ type: 'open' }).phase, 'opening')
  assert.equal(send({ type: 'activated' }).phase, 'ready')
  assert.deepEqual(send({ type: 'connection', connection: 'sleeping' }), { ...state, connection: 'sleeping' })
  assert.equal(send({ type: 'suspended' }).phase, 'suspended')
  assert.equal(send({ type: 'activated' }).phase, 'ready')
  assert.equal(send({ type: 'recover-start' }).phase, 'recovering')
  assert.equal(send({ type: 'activated' }).phase, 'ready')
  assert.equal(send({ type: 'close-start' }).phase, 'closing')
  assert.equal(send({ type: 'release-start' }).phase, 'releasing')
  assert.equal(send({ type: 'close-complete' }).phase, 'closed')
})

test('profile state machine resets task-close ownership on close and preserves independent flags', () => {
  let state = initial()
  state = transitionProfileLifecycle(state, { type: 'open' })
  state = transitionProfileLifecycle(state, { type: 'activated' })
  state = transitionProfileLifecycle(state, { type: 'task-close-started', started: true })
  state = transitionProfileLifecycle(state, { type: 'retire-runtime', retiring: true })
  state = transitionProfileLifecycle(state, { type: 'connection', connection: 'lost' })
  state = transitionProfileLifecycle(state, { type: 'quit-begin' })
  assert.equal(state.taskCloseStarted, true)
  assert.equal(state.retiringRuntime, true)
  assert.equal(state.connection, 'lost')
  assert.equal(state.quitting, true)
  state = transitionProfileLifecycle(state, { type: 'close-start' })
  state = transitionProfileLifecycle(state, { type: 'release-start' })
  state = transitionProfileLifecycle(state, { type: 'close-complete' })
  assert.equal(state.phase, 'closed')
  assert.equal(state.taskCloseStarted, false)
  state = transitionProfileLifecycle(state, { type: 'quit-cancel' })
  assert.equal(state.quitting, false)
})

test('profile state machine rejects illegal transitions and allows idempotent flags', () => {
  const machine = createProfileStateMachine(initial())
  assert.throws(() => machine.send({ type: 'activated' }), /Invalid profile transition: closed -> activated/)
  assert.throws(() => machine.send({ type: 'suspended' }), /closed -> suspended/)
  const before = machine.state
  machine.send({ type: 'quit-begin' })
  const quitting = machine.state
  machine.send({ type: 'quit-begin' })
  assert.equal(machine.state, quitting)
  assert.notEqual(machine.state, before)
  machine.send({ type: 'quit-cancel' })
  assert.equal(machine.quitting, false)
})

test('opening failure can close directly and repeated suspend is idempotent', () => {
  let state = initial()
  state = transitionProfileLifecycle(state, { type: 'open' })
  state = transitionProfileLifecycle(state, { type: 'close-complete' })
  assert.equal(state.phase, 'closed')
  state = transitionProfileLifecycle(state, { type: 'open' })
  state = transitionProfileLifecycle(state, { type: 'activated' })
  state = transitionProfileLifecycle(state, { type: 'suspended' })
  const suspended = transitionProfileLifecycle(state, { type: 'suspended' })
  assert.equal(suspended.phase, 'suspended')
})
