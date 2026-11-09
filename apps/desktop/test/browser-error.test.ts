import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BrowserError, browserFailure } from '../src/browser/browser-error.ts'

test('completed browser actions allow fresh observation while uncertain effects require review', (): void => {
  const stale = new BrowserError('Browser changed during observation; observe again')
  assert.equal(browserFailure(stale, 'dispatched').recovery, 'unknown')
  const completed = browserFailure(stale, 'completed')
  assert.equal(completed.recovery, 'observe')
  assert.equal(completed.effectKnown, true)
  assert.match(completed.message, /action completed; observe again without repeating the action/)
  const cancelled = new BrowserError('Browser cancelled; delivered actions are not replayable', 'unknown')
  assert.equal(browserFailure(cancelled, 'completed'), cancelled)
})
