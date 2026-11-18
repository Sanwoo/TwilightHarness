// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
import { abi } from './abi.ts'
import { Win32Error } from './errors.ts'
import { requireKoffi, type Koffi } from '../koffi.ts'
declare const nativePtr: unique symbol
export type NativePtr = bigint & {
  readonly [nativePtr]: true
}
type Ptr = ReturnType<Koffi['pointer']>
export interface Win32BindingContext {
  readonly kernel32: ReturnType<Koffi['load']>
  readonly advapi32: ReturnType<Koffi['load']>
  readonly bind: (library: ReturnType<Koffi['load']>, name: string, result: Ptr | string, args: Array<Ptr | string>) => unknown
}
export const isNullPtr = (value: NativePtr | null | undefined): value is null | undefined => {
  return value === null || value === undefined || (value as bigint) === 0n
}
export interface StartupInfoInput {
  cb: number
  dwFlags: number
  wShowWindow: number
  hStdInput: NativePtr
  hStdOutput: NativePtr
  hStdError: NativePtr
  cbReserved2?: number
  lpReserved2?: NativePtr
}
export interface ProcessInfoOutput {
  hProcess: NativePtr | null
  hThread: NativePtr | null
  dwProcessId: number
  dwThreadId: number
}
export interface Win32ProcessBindings {
  closeHandle(handle: NativePtr): number
  getLastError(): number
  getFileType(handle: NativePtr): number
  uvGetOsfhandle(fileDescriptor: number): NativePtr | null
  formatMessageW(flags: number, source: null, messageId: number, languageId: number, buffer: Buffer, size: number, args: null): number
  createPipe(readHandle: NativePtr, writeHandle: NativePtr, attributes: null, size: number): number
  setHandleInformation(handle: NativePtr, mask: number, flags: number): number
  createProcessAsUserW(
    token: NativePtr,
    applicationName: string | null,
    commandLine: string,
    processAttributes: null,
    threadAttributes: null,
    inheritHandles: number,
    creationFlags: number,
    environment: null,
    currentDirectory: string | null,
    startupInfo: NativePtr,
    processInfo: NativePtr,
  ): number
  readFile(file: NativePtr, buffer: Buffer, count: number, bytesRead: NativePtr, overlapped: null): number
  peekNamedPipe(pipe: NativePtr, buffer: null, size: number, bytesRead: NativePtr | null, totalAvail: NativePtr, leftThisMessage: NativePtr | null): number
  waitForSingleObject(handle: NativePtr, milliseconds: number): number
  getExitCodeProcess(process: NativePtr, exitCode: NativePtr): number
  createJobObjectW(attributes: null, name: null): NativePtr
  setInformationJobObject(job: NativePtr, cls: number, information: Buffer, length: number): number
  queryInformationJobObject(job: NativePtr, cls: number, information: Buffer, length: number, returnLength: null): number
  assignProcessToJobObject(job: NativePtr, process: NativePtr): number
  resumeThread(thread: NativePtr): number
  terminateProcess(process: NativePtr, exitCode: number): number
  getStdHandle(stdHandle: number): NativePtr
}
interface Win32Types {
  PVOID: Ptr
  PPVOID: Ptr
  STARTUPINFOW: ReturnType<Koffi['struct']>
  PROCESS_INFORMATION: ReturnType<Koffi['struct']>
}
let cachedTypes: Win32Types | undefined
const win32Types = (): Win32Types => {
  if (cachedTypes !== undefined) return cachedTypes
  const koffi = requireKoffi()
  const PVOID = koffi.pointer('void')
  const PPVOID = koffi.pointer(PVOID)
  const STARTUPINFOW = koffi.struct('DSH_STARTUPINFOW', {
    cb: 'uint32',
    lpReserved: 'str16',
    lpDesktop: 'str16',
    lpTitle: 'str16',
    dwX: 'uint32',
    dwY: 'uint32',
    dwXSize: 'uint32',
    dwYSize: 'uint32',
    dwXCountChars: 'uint32',
    dwYCountChars: 'uint32',
    dwFillAttribute: 'uint32',
    dwFlags: 'uint32',
    wShowWindow: 'uint16',
    cbReserved2: 'uint16',
    lpReserved2: koffi.pointer('uint8'),
    hStdInput: PVOID,
    hStdOutput: PVOID,
    hStdError: PVOID,
  })
  const PROCESS_INFORMATION = koffi.struct('DSH_PROCESS_INFORMATION', {
    hProcess: PVOID,
    hThread: PVOID,
    dwProcessId: 'uint32',
    dwThreadId: 'uint32',
  })
  /* v8 ignore start -- ABI guards are pinned by native header probes. */
  if (STARTUPINFOW.size !== abi.STARTUPINFOW_SIZE) {
    throw new Error(`STARTUPINFOW layout mismatch: koffi computed ${STARTUPINFOW.size}, expected ${abi.STARTUPINFOW_SIZE}`)
  }
  if (PROCESS_INFORMATION.size !== abi.PROCESS_INFORMATION_SIZE) {
    throw new Error(`PROCESS_INFORMATION layout mismatch: koffi computed ${PROCESS_INFORMATION.size}, expected ${abi.PROCESS_INFORMATION_SIZE}`)
  }
  /* v8 ignore stop */
  return (cachedTypes = { PVOID, PPVOID, STARTUPINFOW, PROCESS_INFORMATION })
}
export const allocPtrSlot = (): NativePtr => {
  const { PVOID } = win32Types()
  return requireKoffi().alloc(PVOID, 1) as NativePtr
}
export const allocUint32 = (): NativePtr => {
  return requireKoffi().alloc('uint32', 1) as NativePtr
}
export const decodePtr = (slot: NativePtr): NativePtr | null => {
  const value = requireKoffi().decode(slot, win32Types().PVOID) as NativePtr | null
  return isNullPtr(value) ? null : value
}
export const decodeUint32 = (slot: NativePtr): number => {
  return requireKoffi().decode(slot, 'uint32') as number
}
export const allocStartupInfo = (): NativePtr => {
  return requireKoffi().alloc(win32Types().STARTUPINFOW, 1) as NativePtr
}
export const encodeStartupInfo = (startupInfo: NativePtr, fields: StartupInfoInput): void => {
  requireKoffi().encode(startupInfo, win32Types().STARTUPINFOW, fields)
}
export const allocProcessInfo = (): NativePtr => {
  return requireKoffi().alloc(win32Types().PROCESS_INFORMATION, 1) as NativePtr
}
export const decodeProcessInfo = (processInfo: NativePtr): ProcessInfoOutput => {
  return requireKoffi().decode(processInfo, win32Types().PROCESS_INFORMATION) as ProcessInfoOutput
}
let cachedContext: Win32BindingContext | undefined
let cached: Win32ProcessBindings | undefined
const bindingContext = (): Win32BindingContext => {
  if (cachedContext !== undefined) return cachedContext
  const koffi = requireKoffi()
  const kernel32 = koffi.load('kernel32.dll')
  const advapi32 = koffi.load('advapi32.dll')
  const bind = (lib: ReturnType<typeof koffi.load>, name: string, result: Ptr | string, args: Array<Ptr | string>): unknown => lib.func('__stdcall', name, result, args)
  cachedContext = { kernel32, advapi32, bind }
  return cachedContext
}
const bindings = (): Win32ProcessBindings => {
  if (cached !== undefined) return cached
  const koffi = requireKoffi()
  const { PVOID, PPVOID, STARTUPINFOW, PROCESS_INFORMATION } = win32Types()
  const { kernel32, advapi32, bind } = bindingContext()
  const node = koffi.load(null)
  cached = {
    closeHandle: bind(kernel32, 'CloseHandle', 'int', [PVOID]),
    getLastError: bind(kernel32, 'GetLastError', 'uint32', []),
    getFileType: bind(kernel32, 'GetFileType', 'uint32', [PVOID]),
    formatMessageW: bind(kernel32, 'FormatMessageW', 'uint32', ['uint32', PVOID, 'uint32', 'uint32', PVOID, 'uint32', PVOID]),
    createPipe: bind(kernel32, 'CreatePipe', 'int', [PPVOID, PPVOID, PVOID, 'uint32']),
    setHandleInformation: bind(kernel32, 'SetHandleInformation', 'int', [PVOID, 'uint32', 'uint32']),
    createProcessAsUserW: bind(advapi32, 'CreateProcessAsUserW', 'int', [
      PVOID,
      'str16',
      'str16',
      PVOID,
      PVOID,
      'int',
      'uint32',
      PVOID,
      'str16',
      koffi.pointer(STARTUPINFOW),
      koffi.pointer(PROCESS_INFORMATION),
    ]),
    readFile: bind(kernel32, 'ReadFile', 'int', [PVOID, PVOID, 'uint32', koffi.pointer('uint32'), PVOID]),
    peekNamedPipe: bind(kernel32, 'PeekNamedPipe', 'int', [PVOID, PVOID, 'uint32', koffi.pointer('uint32'), koffi.pointer('uint32'), koffi.pointer('uint32')]),
    waitForSingleObject: bind(kernel32, 'WaitForSingleObject', 'uint32', [PVOID, 'uint32']),
    getExitCodeProcess: bind(kernel32, 'GetExitCodeProcess', 'int', [PVOID, koffi.pointer('uint32')]),
    createJobObjectW: bind(kernel32, 'CreateJobObjectW', PVOID, [PVOID, 'str16']),
    setInformationJobObject: bind(kernel32, 'SetInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32']),
    queryInformationJobObject: bind(kernel32, 'QueryInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32', PVOID]),
    assignProcessToJobObject: bind(kernel32, 'AssignProcessToJobObject', 'int', [PVOID, PVOID]),
    resumeThread: bind(kernel32, 'ResumeThread', 'uint32', [PVOID]),
    terminateProcess: bind(kernel32, 'TerminateProcess', 'int', [PVOID, 'uint32']),
    getStdHandle: bind(kernel32, 'GetStdHandle', PVOID, ['int']),
    uvGetOsfhandle: node.func('uv_get_osfhandle', PVOID, ['int']),
  } as unknown as Win32ProcessBindings
  return cached
}
export const extendWin32ProcessBindings = <Extension extends object>(create: (context: Win32BindingContext) => Extension): Win32ProcessBindings & Extension => {
  return { ...bindings(), ...create(bindingContext()) }
}
/* v8 ignore stop */
export const errorText = (api: Win32ProcessBindings, win32Code: number): string => {
  const buffer = Buffer.alloc(1024)
  const length = api.formatMessageW(abi.FORMAT_MESSAGE_FROM_SYSTEM | abi.FORMAT_MESSAGE_IGNORE_INSERTS, null, win32Code, 0, buffer, buffer.length / 2, null)
  return length === 0
    ? ''
    : buffer
        .subarray(0, length * 2)
        .toString('utf16le')
        .trim()
}
export const throwLastError: (api: Win32ProcessBindings, name: string, detail?: string) => never = (api, name, detail) => {
  const win32Code = api.getLastError()
  throw new Win32Error(name, win32Code, detail ?? errorText(api, win32Code))
}
export const throwWin32: (api: Win32ProcessBindings, name: string, win32Code: number, detail?: string) => never = (api, name, win32Code, detail) => {
  throw new Win32Error(name, win32Code, detail ?? errorText(api, win32Code))
}
