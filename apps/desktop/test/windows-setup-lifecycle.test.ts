import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shutdownWindowsSandboxSetup } from '../src/platform/sandbox/sandbox.ts'
import { createWindowsSetupLifecycle } from '../src/platform/sandbox/windows-setup-lifecycle.ts'

test('Windows setup lifecycle serializes queued work', async (): Promise<void> => {
  const lifecycle = createWindowsSetupLifecycle()
  const order: string[] = []
  const releaseFirst = Promise.withResolvers<void>()
  const first = lifecycle.enqueue(async (): Promise<number> => {
    order.push('start-1')
    await releaseFirst.promise
    order.push('end-1')
    return 1
  })
  const second = lifecycle.enqueue(async (): Promise<number> => {
    order.push('start-2')
    return 2
  })
  await Promise.resolve()
  assert.deepEqual(order, ['start-1'])
  releaseFirst.resolve()
  assert.equal(await first, 1)
  assert.equal(await second, 2)
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2'])
  assert.equal(lifecycle.closing, false)
})

test('Windows setup lifecycle shutdown waits for an in-flight operation within its timeout', async (): Promise<void> => {
  const lifecycle = createWindowsSetupLifecycle()
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let cancelCalls = 0
  const running = lifecycle.enqueue(async (control): Promise<string> => {
    control.onCancel(async (): Promise<boolean> => {
      cancelCalls += 1
      return false
    })
    started.resolve()
    await release.promise
    return 'done'
  })
  await started.promise
  let settled = false
  const shutdown = lifecycle.shutdown(500, 50).then((outcome) => {
    settled = true
    return outcome
  })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(lifecycle.closing, true)
  assert.equal(settled, false)
  release.resolve()
  assert.equal(await running, 'done')
  assert.equal(await shutdown, 'completed')
  assert.equal(cancelCalls, 0)
})

test('Windows setup lifecycle reports completed when a no-op cancel lets work settle during the grace period', async (): Promise<void> => {
  const lifecycle = createWindowsSetupLifecycle()
  const started = Promise.withResolvers<void>()
  let cancelCalls = 0
  const running = lifecycle.enqueue(async (control): Promise<string> => {
    control.onCancel(async (): Promise<boolean> => {
      cancelCalls += 1
      return false
    })
    started.resolve()
    await new Promise((resolve) => setTimeout(resolve, 25))
    return 'finished'
  })
  await started.promise
  assert.equal(await lifecycle.shutdown(10, 100), 'completed')
  assert.equal(cancelCalls, 1)
  assert.equal(await running, 'finished')
})

test('Windows setup lifecycle cancels an operation that exceeds the shutdown timeout', async (): Promise<void> => {
  const lifecycle = createWindowsSetupLifecycle()
  const started = Promise.withResolvers<void>()
  const cancelled = Promise.withResolvers<void>()
  let cancelCalls = 0
  const running = lifecycle.enqueue(async (control): Promise<void> => {
    control.onCancel(async (): Promise<boolean> => {
      cancelCalls += 1
      cancelled.reject(new Error('cancelled'))
      throw new Error('cancel cleanup failure')
    })
    started.resolve()
    await cancelled.promise
  })
  const settled = running.then(
    (): string => 'resolved',
    (error: unknown): string => (error instanceof Error ? error.message : 'rejected'),
  )
  await started.promise
  const shutdown = lifecycle.shutdown(10, 20)
  assert.equal(await shutdown, 'terminated')
  assert.equal(cancelCalls, 1)
  assert.equal(await settled, 'cancelled')
  assert.equal(await lifecycle.shutdown(), 'terminated')
  assert.equal(cancelCalls, 1)
  assert.equal(await lifecycle.enqueue(async (control): Promise<boolean> => control.closing), true)
})

test('Windows setup lifecycle terminates stuck work without a cancel callback and does not queue behind it', async (): Promise<void> => {
  const lifecycle = createWindowsSetupLifecycle()
  const started = Promise.withResolvers<void>()
  const running = lifecycle.enqueue(async (): Promise<void> => {
    started.resolve()
    await new Promise<void>(() => {})
  })
  void running
  await started.promise
  assert.equal(await lifecycle.shutdown(5, 5), 'terminated')
  const queued = await Promise.race([lifecycle.enqueue(async (control): Promise<boolean> => control.closing), new Promise<string>((resolve) => setTimeout(() => resolve('timeout'), 100))])
  assert.equal(queued, true)
})

test('Windows setup lifecycle shutdown is idle with no pending work', async (): Promise<void> => {
  const lifecycle = createWindowsSetupLifecycle()
  assert.equal(await lifecycle.shutdown(), 'idle')
  assert.equal(lifecycle.closing, true)
  assert.equal(await lifecycle.shutdown(), 'idle')
})

test('Windows sandbox quit finalizer is idle without pending setup work', async (): Promise<void> => {
  assert.equal(await shutdownWindowsSandboxSetup(), 'idle')
})
