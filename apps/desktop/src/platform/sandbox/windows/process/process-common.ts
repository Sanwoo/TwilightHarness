/**
 * Module: platform/sandbox/windows/process/process-common
 * Responsibility: shared command-line, handle ownership and restricted process creation helpers.
 * Boundary: wraps explicit Win32 bindings passed by the caller; owns no long-lived native state.
 */
import { isNullPtr, type NativePtr, type Win32ProcessBindings } from './ffi.ts'
import { requireKoffi } from '../koffi.ts'

/** Spawn options shared by piped and job-confined Windows processes. */
export interface ProcessSpawnOptions {
  command: string
  args: readonly string[]
  cwd: string
}

/** Restricted-token spawn options for the current sandboxed user. */
export interface RestrictedProcessSpawnOptions extends ProcessSpawnOptions {
  token: NativePtr
  controlFileDescriptor?: 7
}

/** Native handles owned by a piped sandboxed child. */
export interface SpawnedPipedProcess {
  pid: number
  process: NativePtr
  stdoutRead: NativePtr
  stderrRead: NativePtr
}

/** Native handles owned by a job-confined sandboxed child. */
export interface SpawnedJobProcess {
  pid: number
  process: NativePtr
  job: NativePtr
}

/** Quote one Windows command-line argument using the MSVC CRT rules. */
export const quoteArg = (argument: string): string => {
  if (argument === '') return '""'
  if (!/[\s"]/u.test(argument)) return argument
  let quoted = '"'
  for (let index = 0; index < argument.length; index++) {
    let backslashes = 0
    while (index < argument.length && argument.charAt(index) === '\\') {
      backslashes += 1
      index += 1
    }
    if (index === argument.length) {
      quoted += '\\'.repeat(backslashes * 2)
    } else if (argument.charAt(index) === '"') {
      quoted += '\\'.repeat(backslashes * 2 + 1) + '"'
    } else {
      quoted += '\\'.repeat(backslashes) + argument.charAt(index)
    }
  }
  return quoted + '"'
}

/** Build a Windows command line from a program and argument list. */
export const buildCommandLine = (program: string, args: readonly string[]): string => {
  return [program, ...args].map(quoteArg).join(' ')
}

/** Free a native pointer allocated through Koffi when it is present. */
export const freeNative = (pointer: NativePtr | undefined): void => {
  if (pointer !== undefined) requireKoffi().free(pointer)
}

/** Close an optional native handle unless it is null. */
export const closeBestEffort = (api: Win32ProcessBindings, handle: NativePtr | null | undefined): void => {
  if (!isNullPtr(handle)) api.closeHandle(handle)
}

/** Close one owned handle and remove it from the ownership set. */
export const closeOwned = (api: Win32ProcessBindings, owned: Set<NativePtr>, handle: NativePtr): void => {
  /* v8 ignore next -- each successfully decoded pipe end is uniquely owned. */
  if (!owned.delete(handle)) return
  api.closeHandle(handle)
}

/** Close every owned handle and clear the ownership set. */
export const closeAllOwned = (api: Win32ProcessBindings, owned: Set<NativePtr>): void => {
  for (const handle of owned) api.closeHandle(handle)
  owned.clear()
}

/** Create a process through CreateProcessAsUserW; lpEnvironment stays NULL for sandbox mutations. */
export const createRestrictedProcess = (
  api: Win32ProcessBindings,
  options: RestrictedProcessSpawnOptions,
  commandLine: string,
  creationFlags: number,
  startupInfo: NativePtr,
  processInfo: NativePtr,
): number => {
  // The sandbox mutates its process environment before this call. Passing an
  // explicit block through Koffi makes CreateProcessAsUserW reject the request
  // with ERROR_INVALID_PARAMETER, so lpEnvironment remains NULL.
  return api.createProcessAsUserW(options.token, null, commandLine, null, null, 1, creationFlags, null, options.cwd, startupInfo, processInfo)
}
