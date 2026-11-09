import { toNamespacedPath } from 'node:path'

/** Load only for Windows mutations; publication preserves the original file's access control. */
export const workspaceFileSecurity = async (): Promise<{ copy: (source: string, target: string) => void; replace: (source: string, target: string) => void } | undefined> => {
  if (process.platform !== 'win32') return undefined
  const koffi = (await import('koffi')).default
  const security = koffi.load('advapi32.dll')
  const kernel = koffi.load('kernel32.dll')
  const get = security.func('int __stdcall GetFileSecurityW(const char16_t *path, uint32_t requested, void *descriptor, uint32_t length, _Out_ uint32_t *needed)')
  const set = security.func('int __stdcall SetFileSecurityW(const char16_t *path, uint32_t information, const void *descriptor)')
  const replace = kernel.func('int __stdcall ReplaceFileW(const char16_t *replaced, const char16_t *replacement, const char16_t *backup, uint32_t flags, void *exclude, void *reserved)')
  const lastError = kernel.func('uint32_t __stdcall GetLastError()')
  return {
    copy: (source, target): void => {
      const needed = [0]
      get(toNamespacedPath(source), 4, null, 0, needed)
      if (!needed[0]) throw new Error(`Cannot read file access control (Win32 ${lastError()})`)
      const descriptor = Buffer.alloc(needed[0])
      if (!get(toNamespacedPath(source), 4, descriptor, descriptor.length, needed) || !set(toNamespacedPath(target), 0x80000004, descriptor))
        throw new Error(`Cannot preserve file access control (Win32 ${lastError()})`)
    },
    replace: (source, target): void => {
      if (!replace(toNamespacedPath(source), toNamespacedPath(target), null, 0, null, null)) throw new Error(`Atomic file replacement failed (Win32 ${lastError()})`)
    },
  }
}
