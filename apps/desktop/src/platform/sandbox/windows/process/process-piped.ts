/**
 * Module: platform/sandbox/windows/process/process-piped
 * Responsibility: spawn piped restricted-token processes and drain/wait on their native handles.
 * Boundary: closes every owned native handle at the end of its operation; no ambient state.
 */
import { abi } from './abi.ts'
import {
  allocProcessInfo,
  allocPtrSlot,
  allocStartupInfo,
  allocUint32,
  decodeProcessInfo,
  decodePtr,
  decodeUint32,
  encodeStartupInfo,
  throwLastError,
  throwWin32,
  type NativePtr,
  type Win32ProcessBindings,
} from './ffi.ts'
import { requireKoffi } from '../koffi.ts'
import { closeAllOwned, closeBestEffort, closeOwned, createRestrictedProcess, freeNative, buildCommandLine, type RestrictedProcessSpawnOptions, type SpawnedPipedProcess } from './process-common.ts'

interface PipePair {
  read: NativePtr
  write: NativePtr
}

const createPipe = (api: Win32ProcessBindings, owned: Set<NativePtr>): PipePair => {
  const readSlot = allocPtrSlot()
  let writeSlot: NativePtr | undefined
  try {
    writeSlot = allocPtrSlot()
    if (api.createPipe(readSlot, writeSlot, null, 0) === 0) throwLastError(api, 'CreatePipe')
    const read = decodePtr(readSlot)
    const write = decodePtr(writeSlot)
    if (read === null || write === null) {
      closeBestEffort(api, read)
      closeBestEffort(api, write)
      throwLastError(api, 'CreatePipe', 'null pipe handle')
    }
    owned.add(read)
    owned.add(write)
    return { read, write }
  } finally {
    freeNative(writeSlot)
    requireKoffi().free(readSlot)
  }
}

/** Spawn a restricted-token child with piped standard streams. */
export const spawnPipedProcess = (api: Win32ProcessBindings, options: RestrictedProcessSpawnOptions): SpawnedPipedProcess => {
  const owned = new Set<NativePtr>()
  let startupInfo: NativePtr | undefined
  let processInfo: NativePtr | undefined
  try {
    const stdIn = createPipe(api, owned)
    const stdOut = createPipe(api, owned)
    const stdErr = createPipe(api, owned)
    for (const [handle, label] of [
      [stdIn.read, 'stdin read end'],
      [stdOut.write, 'stdout write end'],
      [stdErr.write, 'stderr write end'],
    ] as const) {
      if (api.setHandleInformation(handle, abi.HANDLE_FLAG_INHERIT, abi.HANDLE_FLAG_INHERIT) === 0) {
        throwLastError(api, 'SetHandleInformation', label)
      }
    }
    startupInfo = allocStartupInfo()
    encodeStartupInfo(startupInfo, {
      cb: abi.STARTUPINFOW_SIZE,
      dwFlags: abi.STARTF_USESTDHANDLES | abi.STARTF_USESHOWWINDOW,
      wShowWindow: abi.SW_HIDE,
      hStdInput: stdIn.read,
      hStdOutput: stdOut.write,
      hStdError: stdErr.write,
    })
    processInfo = allocProcessInfo()
    const created = createRestrictedProcess(api, options, buildCommandLine(options.command, options.args), 0, startupInfo, processInfo)
    if (created === 0) {
      const win32Code = api.getLastError()
      throwWin32(api, 'CreateProcessAsUserW', win32Code, `command: ${options.command}, cwd: ${options.cwd}`)
    }
    return finishPipedProcess(api, owned, stdIn, stdOut, stdErr, processInfo)
  } catch (error) {
    closeAllOwned(api, owned)
    throw error
  } finally {
    freeNative(processInfo)
    freeNative(startupInfo)
  }
}

const finishPipedProcess = (api: Win32ProcessBindings, owned: Set<NativePtr>, stdIn: PipePair, stdOut: PipePair, stdErr: PipePair, processInfo: NativePtr): SpawnedPipedProcess => {
  const info = decodeProcessInfo(processInfo)
  if (info.hProcess === null || info.hThread === null) {
    if (info.hProcess !== null) api.terminateProcess(info.hProcess, 1)
    closeBestEffort(api, info.hThread)
    closeBestEffort(api, info.hProcess)
    throw new Error(`CreateProcessAsUserW succeeded but returned null process/thread handles (pid ${info.dwProcessId})`)
  }
  closeOwned(api, owned, stdIn.read)
  closeOwned(api, owned, stdIn.write)
  closeOwned(api, owned, stdOut.write)
  closeOwned(api, owned, stdErr.write)
  closeBestEffort(api, info.hThread)
  owned.delete(stdOut.read)
  owned.delete(stdErr.read)
  return {
    pid: info.dwProcessId,
    process: info.hProcess,
    stdoutRead: stdOut.read,
    stderrRead: stdErr.read,
  }
}

/** Drain a pipe until the writer closes or breaks it, then close the read handle. */
export const drainPipe = async (api: Win32ProcessBindings, handle: NativePtr): Promise<Buffer> => {
  const chunks: Buffer[] = []
  let countSlot: NativePtr | undefined
  try {
    countSlot = allocUint32()
    for (;;) {
      const peeked = api.peekNamedPipe(handle, null, 0, null, countSlot, null)
      if (peeked === 0) {
        const win32Code = api.getLastError()
        if (win32Code === abi.ERROR_BROKEN_PIPE || win32Code === abi.ERROR_NO_DATA) break
        throwLastError(api, 'PeekNamedPipe', `drain failure after ${chunks.length} chunk(s)`)
      }
      const available = decodeUint32(countSlot)
      if (available > 0) {
        const chunk = Buffer.alloc(available)
        if (api.readFile(handle, chunk, chunk.length, countSlot, null) === 0) {
          throwLastError(api, 'ReadFile', `drain failure after ${chunks.length} chunk(s)`)
        }
        chunks.push(chunk.subarray(0, decodeUint32(countSlot)))
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 1))
    }
    return Buffer.concat(chunks)
  } finally {
    freeNative(countSlot)
    api.closeHandle(handle)
  }
}

/** Wait for a process handle, read its exit code and close the handle. */
export const waitForProcessExit = (api: Win32ProcessBindings, process: NativePtr): number => {
  let exitCodeSlot: NativePtr | undefined
  try {
    if (api.waitForSingleObject(process, abi.INFINITE) === 0xffffffff) {
      throwLastError(api, 'WaitForSingleObject')
    }
    exitCodeSlot = allocUint32()
    if (api.getExitCodeProcess(process, exitCodeSlot) === 0) throwLastError(api, 'GetExitCodeProcess')
    return decodeUint32(exitCodeSlot)
  } finally {
    freeNative(exitCodeSlot)
    api.closeHandle(process)
  }
}
