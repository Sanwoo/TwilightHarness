// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
import type { NativePtr, Win32ProcessBindings } from './ffi.ts'
export interface InheritedControlStdio {
  stdin: NativePtr
  stdout: NativePtr
  stderr: NativePtr
  control: {
    fileDescriptor: 7
    handle: NativePtr
  }
}
const HANDLE_BYTES = 8
const INVALID_HANDLE = 0xffffffffffffffffn
const FOPEN = 0x01
const FPIPE = 0x08
const FDEV = 0x40
const FILE_TYPE_CHAR = 2
const FILE_TYPE_PIPE = 3
export const inheritedControlStdio = (api: Pick<Win32ProcessBindings, 'getFileType'>, stdio: InheritedControlStdio): Buffer => {
  const count = stdio.control.fileDescriptor + 1
  const handleOffset = 4 + count
  const bytes = Buffer.alloc(handleOffset + count * HANDLE_BYTES)
  bytes.writeUInt32LE(count, 0)
  for (let index = 0; index < count; index++) {
    bytes.writeBigUInt64LE(INVALID_HANDLE, handleOffset + index * HANDLE_BYTES)
  }
  const entries = [
    [0, stdio.stdin],
    [1, stdio.stdout],
    [2, stdio.stderr],
    [stdio.control.fileDescriptor, stdio.control.handle],
  ] as const
  for (const [fd, handle] of entries) {
    const kind = api.getFileType(handle)
    if (fd === stdio.control.fileDescriptor && kind !== FILE_TYPE_PIPE) {
      throw new Error('subprocess control descriptor is not a Windows pipe')
    }
    bytes[4 + fd] = FOPEN | (kind === FILE_TYPE_PIPE ? FPIPE : kind === FILE_TYPE_CHAR ? FDEV : 0)
    bytes.writeBigUInt64LE(handle, handleOffset + fd * HANDLE_BYTES)
  }
  return bytes
}
