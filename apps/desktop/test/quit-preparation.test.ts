import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { QuitPreparation } from '@workspace/shared/shell'
import { createQuitPreparation } from '../src/app/quit-preparation.ts'

test('quit waits for the matching renderer, shares a pending request and cancels the acknowledged lock', async () => {
  const sent: QuitPreparation[] = []
  const quit = createQuitPreparation((request) => sent.push(request))
  const waiting = quit.prepare()
  assert.equal(quit.prepare(), waiting)
  quit.complete({ requestId: 'unrelated', status: 'ready', message: '' })
  const requestId = sent[0]!.requestId
  quit.complete({ requestId, status: 'ready', message: '' })
  assert.equal((await waiting).status, 'ready')
  quit.cancel()
  assert.deepEqual(sent, [
    { requestId, phase: 'prepare' },
    { requestId, phase: 'cancel' },
  ])
})

test('timeout and retry retire late acknowledgements; disposal rejects a pending quit', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const sent: QuitPreparation[] = []
  const quit = createQuitPreparation((request) => sent.push(request))
  const expired = quit.prepare()
  const rejected = assert.rejects(expired, /超时/)
  context.mock.timers.tick(10000)
  await rejected
  const retry = quit.prepare()
  const currentId = sent.at(-1)!.requestId
  assert.notEqual(currentId, sent[0]!.requestId)
  quit.complete({ requestId: sent[0]!.requestId, status: 'ready', message: '' })
  let completed = false
  void retry.then(
    () => {
      completed = true
    },
    () => {},
  )
  await Promise.resolve()
  assert.equal(completed, false)
  quit.complete({ requestId: currentId, status: 'blocked', message: '仍在录音' })
  assert.equal((await retry).status, 'blocked')
  const disposed = assert.rejects(quit.prepare(), /未确认/)
  quit.dispose()
  await disposed
})
