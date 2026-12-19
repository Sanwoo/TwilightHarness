import assert from 'node:assert/strict'
import test from 'node:test'
import { createAppStateMachine, transitionAppLifecycle, type AppLifecycleState } from '../src/app/lifecycle/app-state-machine.ts'

test('app lifecycle transitions through startup, drain, failure recovery and exit', () => {
  let state: AppLifecycleState = { phase: 'starting', exitCode: 0 }
  const send = (event: Parameters<typeof transitionAppLifecycle>[1]): AppLifecycleState => (state = transitionAppLifecycle(state, event))
  assert.equal(send({ type: 'ready' }).phase, 'ready')
  assert.equal(send({ type: 'quit-begin' }).phase, 'quitting')
  assert.equal(send({ type: 'drain' }).phase, 'draining')
  assert.equal(send({ type: 'fail' }).phase, 'failed')
  assert.equal(send({ type: 'cancel-quit' }).phase, 'ready')
  assert.equal(send({ type: 'quit-begin' }).phase, 'quitting')
  assert.equal(send({ type: 'drain' }).phase, 'draining')
  assert.equal(send({ type: 'set-exit-code', code: 7 }).exitCode, 7)
  assert.equal(send({ type: 'exit' }).phase, 'exited')
})

test('app lifecycle exposes quit/finished getters and rejects duplicate phase events', () => {
  const machine = createAppStateMachine()
  assert.equal(machine.phase, 'starting')
  assert.equal(machine.quitting, false)
  assert.equal(machine.finished, false)
  machine.send({ type: 'quit-begin' })
  assert.equal(machine.quitting, true)
  assert.throws(() => machine.send({ type: 'quit-begin' }), /Invalid app transition: quitting -> quit-begin/)
  machine.send({ type: 'drain' })
  machine.send({ type: 'exit' })
  assert.equal(machine.finished, true)
  assert.equal(machine.quitting, false)
  assert.throws(() => machine.send({ type: 'ready' }), /exited -> ready/)
})
