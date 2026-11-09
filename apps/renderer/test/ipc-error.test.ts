import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ipcErrorMessage } from '../src/app/ipc-error.ts'

test('IPC messages remove only the transport prefix and preserve business error context', (): void => {
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'harness:save': Error: detail: Error: keep"), 'fallback'), 'detail: Error: keep')
  assert.equal(ipcErrorMessage(new Error('detail: Error: keep'), 'fallback'), 'detail: Error: keep')
  assert.equal(ipcErrorMessage(null, 'fallback'), 'fallback')
})
