import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ipcErrorMessage } from '../src/app/ipc-error.ts'

test('renderer IPC errors strip transport wrappers and custom error class names', (): void => {
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'resources:prepare-html': Error: 源文件已变化，请重新加载预览。"), 'fallback'), '源文件已变化，请重新加载预览。')
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'plugins:manage': OperationCancelledError: 操作已取消。"), 'fallback'), '操作已取消。')
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'local:choose-directory': Error: 操作已取消。"), 'fallback'), '操作已取消。')
  assert.equal(ipcErrorMessage('plain error', '本地操作失败。'), '本地操作失败。')
})
