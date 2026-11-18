import { win32, isNullPtr, throwLastError } from './ffi.ts'
import { createKillOnCloseJob } from './process/process.ts'

/** Own the supervisor and every inherited descendant, including ConPTY and nested ACL Jobs. */
export const createWindowsScope = async (): Promise<{ cleanup: () => Promise<void> }> => {
  const api = await win32()
  const job = createKillOnCloseJob(api)
  const self = api.openProcess(0x00100101, 0, process.pid)
  if (isNullPtr(self)) throwLastError(api, 'OpenProcess', 'supervisor')
  try {
    if (!api.assignProcessToJobObject(job, self)) throwLastError(api, 'AssignProcessToJobObject', 'supervisor')
  } catch (error: unknown) {
    api.closeHandle(job)
    throw error
  } finally {
    api.closeHandle(self)
  }
  // Keep this kill-on-close handle until supervisor exit; closing it here would also kill the owner.
  return {
    cleanup: async (): Promise<void> => {
      for (;;) {
        let bytes = Buffer.alloc(65536)
        while (!api.queryInformationJobObject(job, 3, bytes, bytes.length, null)) {
          if (api.getLastError() !== 234 || bytes.length >= 4194304) throwLastError(api, 'QueryInformationJobObject', 'owned process identities')
          bytes = Buffer.alloc(bytes.length * 2)
        }
        const count = bytes.readUInt32LE(4)
        const pids = Array.from({ length: count }, (_, index) => Number(bytes.readBigUInt64LE(8 + index * 8))).filter((pid) => pid !== process.pid)
        if (!pids.length) return
        pids.forEach((pid): void => {
          const child = api.openProcess(0x00100001, 0, pid)
          if (isNullPtr(child)) {
            if (api.getLastError() !== 87) throwLastError(api, 'OpenProcess', 'owned descendant')
            return
          }
          try {
            if (!api.terminateProcess(child, 1) && api.waitForSingleObject(child, 0) !== 0) throwLastError(api, 'TerminateProcess', 'owned descendant')
          } finally {
            api.closeHandle(child)
          }
        })
        await new Promise<void>((resolve) => setTimeout(resolve, 20))
      }
    },
  }
}
