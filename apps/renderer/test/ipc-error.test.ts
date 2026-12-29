import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ipcErrorCode, ipcErrorMessage } from '../src/app/ipc-error.ts'

test('renderer IPC errors strip transport wrappers and custom error class names', (): void => {
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'resources:prepare-html': Error: 源文件已变化，请重新加载预览。"), 'fallback'), '源文件已变化，请重新加载预览。')
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'plugins:manage': OperationCancelledError: 操作已取消。"), 'fallback'), '操作已取消。')
  assert.equal(ipcErrorMessage(new Error("Error invoking remote method 'local:choose-directory': Error: 操作已取消。"), 'fallback'), '操作已取消。')
  assert.equal(ipcErrorMessage('plain error', '本地操作失败。'), '本地操作失败。')
})

test('renderer IPC error category uses the safe class name, not message text', (): void => {
  const storageError = new Error("Error invoking remote method 'local:recover': StorageRecoveryError: 本机存储写入未确认，请重新加载本机数据。")
  assert.equal(ipcErrorCode(storageError), 'storage-recovery')
  assert.equal(ipcErrorMessage(storageError, 'fallback'), '本机存储写入未确认，请重新加载本机数据。')
  const unwrapped = new Error('本机存储写入未确认，请重新加载本机数据。')
  unwrapped.name = 'StorageRecoveryError'
  assert.equal(ipcErrorCode(unwrapped), null)
  assert.equal(ipcErrorCode(new Error("Error invoking remote method 'local:recover': Error: 存储错误 storage-recovery StorageRecoveryError")), null)
  assert.equal(ipcErrorCode(new Error("Error invoking remote method 'local:recover': OperationCancelledError: 操作已取消。")), null)
  assert.equal(ipcErrorCode('StorageRecoveryError'), null)
})
