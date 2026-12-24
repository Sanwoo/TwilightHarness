/**
 * Module: platform/sandbox/windows-scope
 * Responsibility: own the Windows supervisor process tree through a kill-on-close Job Object.
 * Boundary: platform process cleanup only; restricted-token ACL mechanics live in the sandbox package.
 */
import koffi from 'koffi'

type Ptr = bigint | null
const PVOID = koffi.pointer('void')
const kernel32 = koffi.load('kernel32.dll')
const bind = (name: string, result: Parameters<typeof kernel32.func>[2], args: Parameters<typeof kernel32.func>[3]) =>
  kernel32.func('__stdcall', name, result, args) as unknown as (...input: unknown[]) => unknown
const closeHandle = bind('CloseHandle', 'int', [PVOID]) as (handle: Ptr) => number
const getLastError = bind('GetLastError', 'uint32', []) as () => number
const createJobObjectW = bind('CreateJobObjectW', PVOID, [PVOID, 'str16']) as (attributes: null, name: null) => Ptr
const setInformationJobObject = bind('SetInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32']) as (job: Ptr, infoClass: number, information: Buffer, length: number) => number
const queryInformationJobObject = bind('QueryInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32', PVOID]) as (
  job: Ptr,
  infoClass: number,
  information: Buffer,
  length: number,
  returnLength: null,
) => number
const assignProcessToJobObject = bind('AssignProcessToJobObject', 'int', [PVOID, PVOID]) as (job: Ptr, process: Ptr) => number
const openProcess = bind('OpenProcess', PVOID, ['uint32', 'int', 'uint32']) as (access: number, inherit: number, pid: number) => Ptr
const terminateProcess = bind('TerminateProcess', 'int', [PVOID, 'uint32']) as (process: Ptr, exitCode: number) => number
const waitForSingleObject = bind('WaitForSingleObject', 'uint32', [PVOID, 'uint32']) as (handle: Ptr, milliseconds: number) => number

const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const JobObjectExtendedLimitInformation = 9
const JobObjectBasicProcessIdList = 3
const ERROR_INVALID_PARAMETER = 87
const ERROR_MORE_DATA = 234
const PROCESS_TERMINATE = 0x0001
const PROCESS_SET_QUOTA = 0x0100
const PROCESS_SYNCHRONIZE = 0x00100000

const nullPtr = (value: Ptr): boolean => value === null || value === 0n

const fail = (api: string): never => {
  throw new Error(`${api} failed (Win32 ${getLastError()})`)
}

const createKillOnCloseJob = (): Ptr => {
  const job = createJobObjectW(null, null)
  if (nullPtr(job)) fail('CreateJobObjectW')
  const information = Buffer.alloc(144)
  information.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 16)
  if (setInformationJobObject(job, JobObjectExtendedLimitInformation, information, information.length) === 0) {
    closeHandle(job)
    fail('SetInformationJobObject')
  }
  return job
}

const ownedPids = (job: Ptr): number[] => {
  let bytes = Buffer.alloc(65536)
  while (queryInformationJobObject(job, JobObjectBasicProcessIdList, bytes, bytes.length, null) === 0) {
    if (getLastError() !== ERROR_MORE_DATA || bytes.length >= 4_194_304) fail('QueryInformationJobObject')
    bytes = Buffer.alloc(bytes.length * 2)
  }
  const count = bytes.readUInt32LE(4)
  return Array.from({ length: count }, (_, index) => Number(bytes.readBigUInt64LE(8 + index * 8))).filter((pid) => pid !== process.pid)
}

/** Own the supervisor and every inherited descendant, including ConPTY and nested ACL Jobs. */
export const createWindowsScope = async (): Promise<{ cleanup: () => Promise<void> }> => {
  const job = createKillOnCloseJob()
  const self = openProcess(PROCESS_TERMINATE | PROCESS_SET_QUOTA | PROCESS_SYNCHRONIZE, 0, process.pid)
  if (nullPtr(self)) fail('OpenProcess')
  try {
    if (assignProcessToJobObject(job, self) === 0) fail('AssignProcessToJobObject')
  } catch (error: unknown) {
    closeHandle(job)
    throw error
  } finally {
    closeHandle(self)
  }
  return {
    cleanup: async (): Promise<void> => {
      for (;;) {
        const pids = ownedPids(job)
        if (!pids.length) return
        for (const pid of pids) {
          const child = openProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid)
          if (nullPtr(child)) {
            if (getLastError() === ERROR_INVALID_PARAMETER) continue
            fail('OpenProcess')
          }
          try {
            if (terminateProcess(child, 1) === 0 && waitForSingleObject(child, 0) !== 0) fail('TerminateProcess')
          } finally {
            closeHandle(child)
          }
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 20))
      }
    },
  }
}
