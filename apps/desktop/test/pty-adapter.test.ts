import assert from 'node:assert/strict'
import { test } from 'node:test'
import { markPtyReady, ptyEndInput, ptyEnvironment, ptyInput, waitForPtyPid } from '../src/platform/process/pty-adapter.ts'

test('terminal input and end-of-input normalization stay platform-specific', (): void => {
  assert.equal(ptyInput('first\nsecond\r\nthird', 'win32'), 'first\rsecond\rthird')
  assert.equal(ptyInput('first\nsecond\r\nthird', 'darwin'), 'first\nsecond\r\nthird')
  assert.equal(ptyInput('line\n', 'linux'), 'line\n')
  assert.equal(ptyEndInput('win32'), '\u001a\r')
  assert.equal(ptyEndInput('darwin'), '\u0004')
})

test('pty environment injects TERM without mutating the caller environment', (): void => {
  const env = { PATH: '/bin', TERM: 'dumb' }
  assert.deepEqual(ptyEnvironment(env), { PATH: '/bin', TERM: 'xterm-256color' })
  assert.deepEqual(env, { PATH: '/bin', TERM: 'dumb' })
})

test('waitForPtyPid waits for Windows ConPTY to assign its asynchronous pid', async (): Promise<void> => {
  let pid = 0
  const waiting = waitForPtyPid({ readPid: () => pid, cancelled: () => false, exited: () => false, retryMs: 2 })
  await new Promise<void>((resolve) => setTimeout(resolve, 12))
  pid = 4321
  assert.equal(await waiting, 4321)
})

test('waitForPtyPid returns undefined when the launch is cancelled or exits before pid assignment', async (): Promise<void> => {
  assert.equal(await waitForPtyPid({ readPid: () => 0, cancelled: () => true, exited: () => false, retryMs: 2 }), undefined)
  assert.equal(await waitForPtyPid({ readPid: () => 0, cancelled: () => false, exited: () => true, retryMs: 2 }), undefined)
})

test('markPtyReady releases deferred node-pty writes only on Windows', (): void => {
  const windows = { pid: 1, _isReady: false }
  markPtyReady(windows, 'win32')
  assert.equal(windows._isReady, true)
  const unix = { pid: 1, _isReady: false }
  markPtyReady(unix, 'darwin')
  assert.equal(unix._isReady, false)
})
