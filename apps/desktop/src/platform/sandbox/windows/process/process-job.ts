/**
 * Module: platform/sandbox/windows/process/process-job
 * Responsibility: create kill-on-close job objects and spawn inherited-handle restricted processes inside them.
 * Boundary: uses explicit Win32 bindings and caller-supplied stdio resolution; owns job/handle cleanup on failure.
 */
import { abi } from './abi.ts'
import { inheritedControlStdio } from './control-stdio.ts'
import { allocProcessInfo, allocStartupInfo, decodeProcessInfo, encodeStartupInfo, isNullPtr, throwLastError, throwWin32, type NativePtr, type Win32ProcessBindings } from './ffi.ts'
import { requireKoffi } from '../koffi.ts'
import { buildCommandLine, closeBestEffort, createRestrictedProcess, freeNative, type ProcessSpawnOptions, type RestrictedProcessSpawnOptions, type SpawnedJobProcess } from './process-common.ts'

/** Create a Job Object configured to kill every assigned process when its handle closes. */
export const createKillOnCloseJob = (api: Win32ProcessBindings): NativePtr => {
  const job = api.createJobObjectW(null, null)
  if (isNullPtr(job)) throwLastError(api, 'CreateJobObjectW')
  const information = Buffer.alloc(abi.JOBOBJECT_EXTENDED_LIMIT_SIZE)
  information.writeUInt32LE(abi.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, abi.JOBOBJECT_EXTENDED_LIMIT_FLAGS_OFFSET)
  if (api.setInformationJobObject(job, abi.JobObjectExtendedLimitInformation, information, information.length) === 0) {
    const win32Code = api.getLastError()
    api.closeHandle(job)
    throwWin32(api, 'SetInformationJobObject', win32Code)
  }
  return job
}

interface ProcessStandardHandles {
  stdin: NativePtr
  stdout: NativePtr
  stderr: NativePtr
  control?: {
    fileDescriptor: 7
    handle: NativePtr
  }
}

interface ControlDescriptorBlock {
  pointer: NativePtr
  length: number
}

// Koffi exposes PVOID as an unsigned 64-bit bigint on supported Windows hosts.
const UV_INVALID_OS_FILE_HANDLE = 0xffffffffffffffffn
const UV_INVALID_FILE_DESCRIPTOR = 0xfffffffffffffffen

const descriptorHandle = (api: Win32ProcessBindings, fileDescriptor: number, label: string): NativePtr => {
  const handle = api.uvGetOsfhandle(fileDescriptor)
  if (isNullPtr(handle) || handle === UV_INVALID_OS_FILE_HANDLE || handle === UV_INVALID_FILE_DESCRIPTOR) {
    throw new Error(`uv_get_osfhandle returned an invalid handle for target ${label} fd ${String(fileDescriptor)}`)
  }
  return handle
}

const inheritedStandardHandles = (api: Win32ProcessBindings, controlFileDescriptor?: 7): ProcessStandardHandles => {
  const get = (selector: number, label: string): NativePtr => {
    const handle = api.getStdHandle(selector)
    if (!isNullPtr(handle)) return handle
    throwLastError(api, 'GetStdHandle', `null ${label} handle`)
  }
  return {
    stdin: get(abi.STD_INPUT_HANDLE, 'stdin'),
    stdout: get(abi.STD_OUTPUT_HANDLE, 'stdout'),
    stderr: get(abi.STD_ERROR_HANDLE, 'stderr'),
    ...(controlFileDescriptor === undefined
      ? {}
      : {
          control: { fileDescriptor: controlFileDescriptor, handle: descriptorHandle(api, controlFileDescriptor, 'control') },
        }),
  }
}

const enableInheritedStdio = (api: Win32ProcessBindings, stdio: ProcessStandardHandles, enabled: NativePtr[]): void => {
  const inherited: Array<readonly [NativePtr, string]> = [
    [stdio.stdin, 'stdin'],
    [stdio.stdout, 'stdout'],
    [stdio.stderr, 'stderr'],
  ]
  if (stdio.control !== undefined) inherited.push([stdio.control.handle, 'control'])
  for (const [handle, label] of inherited) {
    if (api.setHandleInformation(handle, abi.HANDLE_FLAG_INHERIT, abi.HANDLE_FLAG_INHERIT) === 0) {
      throwLastError(api, 'SetHandleInformation', `${label} (enable inherit)`)
    }
    enabled.push(handle)
  }
}

const allocateControlDescriptorBlock = (api: Win32ProcessBindings, stdio: ProcessStandardHandles): ControlDescriptorBlock | undefined => {
  const controlBytes = stdio.control === undefined ? undefined : inheritedControlStdio(api, { ...stdio, control: stdio.control })
  if (controlBytes === undefined) return undefined
  const koffi = requireKoffi()
  const pointer = koffi.alloc('uint8', controlBytes.length) as NativePtr
  try {
    koffi.encode(pointer, 'uint8', controlBytes, controlBytes.length)
  } catch (error) {
    koffi.free(pointer)
    throw error
  }
  return { pointer, length: controlBytes.length }
}

const createJobStartupInfo = (stdio: ProcessStandardHandles, controlDescriptorBlock: ControlDescriptorBlock | undefined): NativePtr => {
  const startupInfo = allocStartupInfo()
  try {
    encodeStartupInfo(startupInfo, {
      cb: abi.STARTUPINFOW_SIZE,
      // Preserve console inheritance: CREATE_NO_WINDOW can fail restricted-token DLL initialization.
      dwFlags: abi.STARTF_USESTDHANDLES | abi.STARTF_USESHOWWINDOW,
      wShowWindow: abi.SW_HIDE,
      hStdInput: stdio.stdin,
      hStdOutput: stdio.stdout,
      hStdError: stdio.stderr,
      ...(controlDescriptorBlock === undefined
        ? {}
        : {
            cbReserved2: controlDescriptorBlock.length,
            lpReserved2: controlDescriptorBlock.pointer,
          }),
    })
  } catch (error) {
    freeNative(startupInfo)
    throw error
  }
  return startupInfo
}

const finishJobProcess = (
  api: Win32ProcessBindings,
  options: ProcessSpawnOptions,
  job: NativePtr,
  processInfo: NativePtr | undefined,
  created: number,
  createFailureCode: number,
): SpawnedJobProcess => {
  if (created === 0) {
    freeNative(processInfo)
    api.closeHandle(job)
    throwWin32(api, 'CreateProcessAsUserW', createFailureCode, `command: ${options.command}, cwd: ${options.cwd}`)
  }
  let info: ReturnType<typeof decodeProcessInfo>
  try {
    info = decodeProcessInfo(processInfo!)
  } finally {
    freeNative(processInfo)
  }
  if (info.hProcess === null || info.hThread === null) {
    if (info.hProcess !== null) api.terminateProcess(info.hProcess, 1)
    api.closeHandle(job)
    closeBestEffort(api, info.hThread)
    closeBestEffort(api, info.hProcess)
    throw new Error(`CreateProcessAsUserW succeeded but returned null process/thread handles (pid ${info.dwProcessId})`)
  }
  if (api.assignProcessToJobObject(job, info.hProcess) === 0) {
    const win32Code = api.getLastError()
    api.terminateProcess(info.hProcess, 1)
    closeBestEffort(api, info.hThread)
    closeBestEffort(api, info.hProcess)
    api.closeHandle(job)
    throwWin32(api, 'AssignProcessToJobObject', win32Code, `pid ${info.dwProcessId}`)
  }
  if (api.resumeThread(info.hThread) === 0xffffffff) {
    const win32Code = api.getLastError()
    closeBestEffort(api, info.hThread)
    closeBestEffort(api, info.hProcess)
    api.closeHandle(job)
    throwWin32(api, 'ResumeThread', win32Code, `pid ${info.dwProcessId}`)
  }
  closeBestEffort(api, info.hThread)
  return { pid: info.dwProcessId, process: info.hProcess, job }
}

const spawnJobProcess = (
  api: Win32ProcessBindings,
  options: ProcessSpawnOptions,
  resolveStdio: () => ProcessStandardHandles,
  create: (startupInfo: NativePtr, processInfo: NativePtr) => number,
): SpawnedJobProcess => {
  const job = createKillOnCloseJob(api)
  const enabled: NativePtr[] = []
  let startupInfo: NativePtr | undefined
  let processInfo: NativePtr | undefined
  let controlDescriptorBlock: ControlDescriptorBlock | undefined
  let created: number
  let createFailureCode = 0
  try {
    const stdio = resolveStdio()
    enableInheritedStdio(api, stdio, enabled)
    controlDescriptorBlock = allocateControlDescriptorBlock(api, stdio)
    startupInfo = createJobStartupInfo(stdio, controlDescriptorBlock)
    processInfo = allocProcessInfo()
    created = create(startupInfo, processInfo)
    if (created === 0) createFailureCode = api.getLastError()
  } catch (error) {
    freeNative(processInfo)
    api.closeHandle(job)
    throw error
  } finally {
    freeNative(startupInfo)
    freeNative(controlDescriptorBlock?.pointer)
    for (const handle of enabled) {
      // The runner spawns nothing else; cleanup failure must not mask the child.
      api.setHandleInformation(handle, abi.HANDLE_FLAG_INHERIT, 0)
    }
  }
  return finishJobProcess(api, options, job, processInfo, created, createFailureCode)
}

/** Spawn an inherited-stdio child inside a kill-on-close job using a restricted token. */
export const spawnInheritedJobProcess = (api: Win32ProcessBindings, options: RestrictedProcessSpawnOptions): SpawnedJobProcess => {
  const commandLine = buildCommandLine(options.command, options.args)
  return spawnJobProcess(
    api,
    options,
    () => inheritedStandardHandles(api, options.controlFileDescriptor),
    (startupInfo, processInfo) => createRestrictedProcess(api, options, commandLine, abi.CREATE_SUSPENDED, startupInfo, processInfo),
  )
}
