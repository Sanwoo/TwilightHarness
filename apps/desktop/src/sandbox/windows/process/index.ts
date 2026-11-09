// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
export { ERROR_INSUFFICIENT_BUFFER } from './abi.ts'
export * from './errors.ts'
export { allocPtrSlot, allocUint32, decodePtr, decodeUint32, extendWin32ProcessBindings, isNullPtr, throwLastError, throwWin32 } from './ffi.ts'
export type { NativePtr, Win32ProcessBindings } from './ffi.ts'
export { drainPipe, spawnInheritedJobProcess, spawnPipedProcess, waitForProcessExit } from './process.ts'
export type { SpawnedJobProcess, SpawnedPipedProcess } from './process.ts'
