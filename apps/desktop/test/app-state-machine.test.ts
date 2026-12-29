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

test('app lifecycle exposes quit/finished/getters and rejects invalid transitions across every phase', () => {
  const machine = createAppStateMachine()
  assert.equal(machine.phase, 'starting')
  assert.equal(machine.quitting, false)
  assert.equal(machine.finished, false)
  assert.equal(machine.ready, false)
  const initial = { phase: 'starting' as const, exitCode: 0 }
  assert.equal(transitionAppLifecycle({ ...initial, exitCode: -1 }, { type: 'set-exit-code', code: -1 }).exitCode, -1)
  assert.equal(transitionAppLifecycle(initial, { type: 'set-exit-code', code: 0 }), initial)
  machine.send({ type: 'set-exit-code', code: 7 })
  assert.equal(machine.exitCode, 7)
  machine.send({ type: 'set-exit-code', code: 7 })
  assert.equal(machine.exitCode, 7)
  machine.send({ type: 'quit-begin' })
  assert.equal(machine.quitting, true)
  assert.equal(machine.ready, false)
  assert.throws(() => machine.send({ type: 'quit-begin' }), /Invalid app transition: quitting -> quit-begin/)
  machine.send({ type: 'drain' })
  assert.equal(machine.quitting, true)
  assert.throws(() => machine.send({ type: 'drain' }), /Invalid app transition: draining -> drain/)
  machine.send({ type: 'fail' })
  assert.equal(machine.phase, 'failed')
  assert.equal(machine.quitting, true)
  machine.send({ type: 'cancel-quit' })
  assert.equal(machine.phase, 'ready')
  assert.equal(machine.ready, true)
  assert.equal(machine.quitting, false)
  machine.send({ type: 'quit-begin' })
  assert.equal(machine.quitting, true)
  machine.send({ type: 'drain' })
  assert.equal(machine.phase, 'draining')
  machine.send({ type: 'exit' })
  assert.equal(machine.finished, true)
  assert.equal(machine.quitting, false)
  assert.equal(machine.ready, false)
  assert.throws(() => machine.send({ type: 'ready' }), /Invalid app transition: exited -> ready/)
})

test('app lifecycle allows only declared phase pairs and each phase exits cleanly', () => {
  const phases = ['starting', 'ready', 'quitting', 'draining', 'failed', 'exited'] as const
  const allowed: Record<string, readonly string[]> = {
    'ready:starting': ['ready'],
    'quit-begin:starting': ['quitting'],
    'quit-begin:ready': ['quitting'],
    'drain:quitting': ['draining'],
    'fail:quitting': ['failed'],
    'fail:draining': ['failed'],
    'cancel-quit:quitting': ['ready'],
    'cancel-quit:failed': ['ready'],
  }
  for (const phase of phases) {
    for (const event of ['ready', 'quit-begin', 'drain', 'fail', 'cancel-quit'] as const) {
      const key = `${event}:${phase}`
      const next = allowed[key]?.[0]
      if (next) assert.equal(transitionAppLifecycle({ phase, exitCode: 0 }, { type: event }).phase, next, key)
      else assert.throws(() => transitionAppLifecycle({ phase, exitCode: 0 }, { type: event }), new RegExp(`Invalid app transition: ${phase} -> ${event}`), key)
    }
    if (phase === 'exited') assert.throws(() => transitionAppLifecycle({ phase, exitCode: 2 }, { type: 'exit' }), /Invalid app transition: exited -> exit/)
    else assert.deepEqual(transitionAppLifecycle({ phase, exitCode: 2 }, { type: 'exit' }), { phase: 'exited', exitCode: 2 })
    const stable = { phase, exitCode: 1 }
    assert.equal(transitionAppLifecycle(stable, { type: 'set-exit-code', code: 1 }), stable)
  }
})

test('background launch accepts explicit hidden flags or macOS login launches', async () => {
  const { launchInBackground } = await import('../src/app/startup-profile.ts')
  assert.equal(launchInBackground([], false), false)
  assert.equal(launchInBackground(['--background'], false), true)
  assert.equal(launchInBackground(['--hidden'], false), true)
  assert.equal(launchInBackground(['--profile=dev'], true), true)
})
