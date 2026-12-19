import assert from 'node:assert/strict'
import test from 'node:test'
import { createLifecycleRegistry, quitOrder } from '../src/app/lifecycle/registry.ts'

test('lifecycle registry runs ordered stops once and resumes after a failed step', async () => {
  const registry = createLifecycleRegistry()
  const closed: string[] = []
  let fail = true
  registry.register(quitOrder.processesClose, 'processes', () => {
    closed.push('processes')
  })
  registry.register(quitOrder.nativeClose, 'native', () => {
    closed.push('native')
    if (fail) {
      fail = false
      throw new Error('retry me')
    }
  })
  registry.register(quitOrder.speechClose, 'speech', () => {
    closed.push('speech')
  })
  const progress: [string, number][] = []
  await assert.rejects(
    registry.run((name, completed) => progress.push([name, completed])),
    /retry me/,
  )
  assert.equal(registry.completedCount(), 1)
  assert.deepEqual(closed, ['speech', 'native'])
  await registry.run((name, completed) => progress.push([name, completed]))
  assert.deepEqual(closed, ['speech', 'native', 'native', 'processes'])
  assert.deepEqual(progress, [
    ['speech', 1],
    ['native', 2],
    ['processes', 3],
  ])
  assert.equal(registry.completedCount(), 3)
})

test('lifecycle registry rejects duplicate names, late registration and runs finalizers', async () => {
  const registry = createLifecycleRegistry()
  registry.register(quitOrder.storageDrain, 'storage', () => {})
  assert.throws(() => registry.register(quitOrder.storageDrain, 'storage', () => {}), /Duplicate lifecycle step: storage/)
  const finalized: string[] = []
  registry.registerFinalizer('outbound-proxy', () => {
    finalized.push('proxy')
  })
  assert.throws(() => registry.registerFinalizer('outbound-proxy', () => {}), /Duplicate lifecycle finalizer: outbound-proxy/)
  await registry.run()
  assert.throws(() => registry.register(quitOrder.pluginHostDispose, 'host', () => {}), /Cannot register lifecycle steps after shutdown started/)
  await registry.runFinalizers()
  assert.deepEqual(finalized, ['proxy'])
})

test('lifecycle service descriptors sort dependencies ahead of order-only ties', async () => {
  const registry = createLifecycleRegistry()
  const stopped: string[] = []
  registry.registerService({ id: 'storage-drain', scope: 'app', order: 10, stop: () => stopped.push('storage-drain') })
  registry.registerService({
    id: 'plugin-tools',
    scope: 'app',
    order: 20,
    dependencies: ['plugin-host'],
    stop: () => stopped.push('plugin-tools'),
    finalize: () => stopped.push('plugin-tools-finalize'),
  })
  registry.registerService({ id: 'plugin-host', scope: 'app', order: 30, stop: () => stopped.push('plugin-host') })
  await registry.run()
  assert.deepEqual(stopped, ['storage-drain', 'plugin-host', 'plugin-tools'])
  await registry.runFinalizers()
  assert.deepEqual(stopped, ['storage-drain', 'plugin-host', 'plugin-tools', 'plugin-tools-finalize'])
})

test('lifecycle service descriptors reject missing, self and cyclic dependencies', async () => {
  const missing = createLifecycleRegistry()
  missing.registerService({ id: 'child', scope: 'profile', order: 1, dependencies: ['missing'], stop: () => {} })
  await assert.rejects(missing.run(), /Unknown lifecycle dependency: child -> missing/)

  const self = createLifecycleRegistry()
  assert.throws(() => self.registerService({ id: 'self', scope: 'window', order: 1, dependencies: ['self'], stop: () => {} }), /depends on itself/)

  const cyclic = createLifecycleRegistry()
  cyclic.registerService({ id: 'a', scope: 'app', order: 1, dependencies: ['b'], stop: () => {} })
  cyclic.registerService({ id: 'b', scope: 'app', order: 2, dependencies: ['a'], stop: () => {} })
  await assert.rejects(cyclic.run(), /Lifecycle dependency cycle: a, b/)
})
