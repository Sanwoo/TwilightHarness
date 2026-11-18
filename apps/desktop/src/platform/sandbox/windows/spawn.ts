// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
import { spawnInheritedJobProcess, spawnPipedProcess, waitForProcessExit, type NativePtr, type SpawnedJobProcess, type SpawnedPipedProcess } from './process/index.ts'

import type { Win32Bindings } from './ffi.ts'
export { drainPipe } from './process/index.ts'
export type SpawnedNative = SpawnedPipedProcess
export type SpawnedInherited = SpawnedJobProcess
export const spawnSandboxed = (
  api: Win32Bindings,
  token: NativePtr,
  options: {
    command: string
    args: readonly string[]
    cwd: string
  },
): SpawnedNative => {
  return spawnPipedProcess(api, { ...options, token })
}
export const spawnSandboxedInherited = (
  api: Win32Bindings,
  token: NativePtr,
  options: {
    command: string
    args: readonly string[]
    cwd: string
    controlFileDescriptor?: 7
  },
): SpawnedInherited => {
  return spawnInheritedJobProcess(api, { ...options, token })
}
export const waitForExit = (api: Win32Bindings, process: NativePtr): number => {
  return waitForProcessExit(api, process)
}
