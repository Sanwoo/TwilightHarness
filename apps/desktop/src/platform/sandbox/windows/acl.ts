// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  allocOverlapped,
  allocPtrSlot,
  decodePtr,
  decodeUint8At,
  decodeUint16At,
  decodeUint32At,
  getTempPath,
  isInvalidHandle,
  isNullPtr,
  ptrAddress,
  sameSidAt,
  throwLastError,
  throwWin32,
  type NativePtr,
  type Win32Bindings,
} from './ffi.ts'

import { abi } from './win32-abi.ts'
export const buildExplicitAccess = (sidPtr: NativePtr, mode: number, permissions: number, inheritance: number = abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT): Buffer => {
  const entry = Buffer.alloc(abi.EXPLICIT_ACCESS_W_SIZE)
  entry.writeUInt32LE(permissions, 0) // grfAccessPermissions
  entry.writeUInt32LE(mode, 4) // grfAccessMode
  entry.writeUInt32LE(inheritance, 8) // grfInheritance
  entry.writeUInt32LE(abi.NO_MULTIPLE_TRUSTEE, 24) // Trustee.MultipleTrusteeOperation
  entry.writeUInt32LE(abi.TRUSTEE_IS_SID, 28) // Trustee.TrusteeForm
  entry.writeUInt32LE(abi.TRUSTEE_IS_UNKNOWN, 32) // Trustee.TrusteeType
  entry.writeBigUInt64LE(ptrAddress(sidPtr), 40) // Trustee.ptstrName = the capability SID
  return entry
}
const lockFilePath = (api: Win32Bindings, path: string): string => {
  const digest = createHash('sha256').update(path.toLowerCase()).digest('hex').slice(0, 16)
  return join(getTempPath(api), 'dsh-acl-locks', `${digest}.lock`)
}
const withPathLock = <T>(api: Win32Bindings, path: string, action: () => T): T => {
  const lockPath = lockFilePath(api, path)
  mkdirSync(dirname(lockPath), { recursive: true })
  const handle = api.createFileW(lockPath, abi.GENERIC_READ | abi.GENERIC_WRITE, abi.FILE_SHARE_READ | abi.FILE_SHARE_WRITE, null, abi.OPEN_ALWAYS, 0, null)
  if (isInvalidHandle(handle)) throwLastError(api, 'CreateFileW', lockPath)
  const overlapped = allocOverlapped() // stays zeroed: offset 0, hEvent NULL
  if (api.lockFileEx(handle, abi.LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, overlapped) === 0) {
    const win32Code = api.getLastError()
    api.closeHandle(handle) // best-effort on the lock-failure path
    throwWin32(api, 'LockFileEx', win32Code, lockPath)
  }
  let result: T
  try {
    result = action()
  } catch (error) {
    // Best-effort release on the action-failure path: cleanup failures must
    // not mask the action's error.
    api.unlockFileEx(handle, 0, 1, 0, overlapped)
    api.closeHandle(handle)
    throw error
  }
  if (api.unlockFileEx(handle, 0, 1, 0, overlapped) === 0) {
    const win32Code = api.getLastError()
    api.closeHandle(handle) // best-effort on the unlock-failure path
    throwWin32(api, 'UnlockFileEx', win32Code, lockPath)
  }
  if (api.closeHandle(handle) === 0) throwLastError(api, 'CloseHandle', `lock file ${lockPath}`)
  return result
}
const readCurrentSecurity = (
  api: Win32Bindings,
  path: string,
): {
  oldAcl: NativePtr | null
  labelAcl: NativePtr | null
  descriptor: NativePtr | null
} => {
  const ownerSlot = allocPtrSlot()
  const groupSlot = allocPtrSlot()
  const daclSlot = allocPtrSlot()
  const saclSlot = allocPtrSlot()
  const descriptorSlot = allocPtrSlot()
  const readResult = api.getNamedSecurityInfoW(path, abi.SE_FILE_OBJECT, abi.DACL_SECURITY_INFORMATION | abi.LABEL_SECURITY_INFORMATION, ownerSlot, groupSlot, daclSlot, saclSlot, descriptorSlot)
  if (readResult !== abi.ERROR_SUCCESS) throwWin32(api, 'GetNamedSecurityInfoW', readResult, path)
  return { oldAcl: decodePtr(daclSlot), labelAcl: decodePtr(saclSlot), descriptor: decodePtr(descriptorSlot) }
}
const buildLowLabelAcl = (api: Win32Bindings, lowLabelSidPtr: NativePtr): NativePtr => {
  const sidLength = api.getLengthSid(lowLabelSidPtr)
  if (sidLength === 0) throwLastError(api, 'GetLengthSid', 'Low mandatory label SID')
  const aclLength = abi.ACL_HEADER_SIZE + abi.MANDATORY_ACE_OVERHEAD + sidLength
  const acl = api.localAlloc(abi.LPTR, aclLength)
  if (isNullPtr(acl)) throwLastError(api, 'LocalAlloc', 'Low mandatory label ACL')
  if (api.initializeAcl(acl, aclLength, abi.ACL_REVISION) === 0) {
    const win32Code = api.getLastError()
    api.localFree(acl) // best-effort on the error path
    throwWin32(api, 'InitializeAcl', win32Code, 'Low mandatory label ACL')
  }
  if (api.addMandatoryAce(acl, abi.ACL_REVISION, abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT, abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, lowLabelSidPtr) === 0) {
    const win32Code = api.getLastError()
    api.localFree(acl) // best-effort on the error path
    throwWin32(api, 'AddMandatoryAce', win32Code, 'Low mandatory label ACL')
  }
  return acl
}
const hasExactLabel = (labelAcl: NativePtr, lowLabelSidPtr: NativePtr): boolean => {
  return hasExactEntry(labelAcl, abi.SYSTEM_MANDATORY_LABEL_ACE_TYPE, abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT, abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, lowLabelSidPtr)
}
type LabelEdit =
  | {
      kind: 'apply'
      acl: NativePtr
    }
  | {
      kind: 'clear'
    }
  | {
      kind: 'keep'
    }
const releaseMergeAllocations = (api: Win32Bindings, descriptor: NativePtr | null, labelEdit: LabelEdit): void => {
  if (descriptor !== null) api.localFree(descriptor) // frees the ACL block too
  if (labelEdit.kind === 'apply') api.localFree(labelEdit.acl)
}

const assertLocalFree = (api: Win32Bindings, freed: NativePtr | null, detail: string): void => {
  if (freed !== null && !isNullPtr(freed)) throwLastError(api, 'LocalFree', detail)
}

const mergeAndApply = (api: Win32Bindings, path: string, entries: Buffer, oldAcl: NativePtr | null, labelEdit: LabelEdit, descriptor: NativePtr | null, label: string): void => {
  const newAclSlot = allocPtrSlot()
  const mergeResult = api.setEntriesInAclW(entries.length / abi.EXPLICIT_ACCESS_W_SIZE, entries, oldAcl, newAclSlot)
  if (mergeResult !== abi.ERROR_SUCCESS) {
    releaseMergeAllocations(api, descriptor, labelEdit)
    throwWin32(api, 'SetEntriesInAclW', mergeResult, `${label}(${path})`)
  }
  const newAcl = decodePtr(newAclSlot)
  if (newAcl === null) {
    releaseMergeAllocations(api, descriptor, labelEdit)
    throwWin32(api, 'SetEntriesInAclW', api.getLastError(), `${label}(${path}): null new ACL`)
  }
  // The descriptor block (oldAcl included) is dead after the merge — free it
  // before applying, exactly like the POC.
  const freedDescriptor = descriptor !== null ? api.localFree(descriptor) : null
  const applyResult = api.setNamedSecurityInfoW(
    path,
    abi.SE_FILE_OBJECT,
    labelEdit.kind === 'keep' ? abi.DACL_SECURITY_INFORMATION : abi.DACL_SECURITY_INFORMATION | abi.LABEL_SECURITY_INFORMATION,
    null,
    null,
    newAcl,
    labelEdit.kind === 'apply' ? labelEdit.acl : null,
  )
  const freedNew = api.localFree(newAcl)
  const freedLabel = labelEdit.kind === 'apply' ? api.localFree(labelEdit.acl) : null
  if (applyResult !== abi.ERROR_SUCCESS) throwWin32(api, 'SetNamedSecurityInfoW', applyResult, `${label}(${path})`)
  assertLocalFree(api, freedDescriptor, `${label}(${path}) descriptor`)
  assertLocalFree(api, freedNew, `${label}(${path}) new ACL`)
  assertLocalFree(api, freedLabel, `${label}(${path}) label ACL`)
}
const hasExactEntry = (acl: NativePtr, aceType: number, inheritance: number, mask: number, sidPtr: NativePtr): boolean => {
  const aclSize = decodeUint16At(acl, 2)
  const aceCount = decodeUint16At(acl, 4)
  if (aclSize < 8 || aclSize > 1048576) return false // implausible: fall back to the merge path
  let offset = 8 // the first ACE follows the 8-byte ACL header
  for (let index = 0; index < aceCount; index++) {
    // ACE_HEADER: AceType@0, AceFlags@1, AceSize@2 (WORD); Mask@4, inline SID@8.
    const aceSize = decodeUint16At(acl, offset + 2)
    if (aceSize < 8 || offset + aceSize > aclSize) return false // implausible: fall back to the merge path
    const exact = decodeUint8At(acl, offset) === aceType && decodeUint8At(acl, offset + 1) === inheritance && decodeUint32At(acl, offset + 4) === mask
    if (exact && sameSidAt(acl, offset + 8, sidPtr, 0)) return true
    offset += aceSize
  }
  return false
}
const hasExactGrant = (oldAcl: NativePtr, sidPtr: NativePtr): boolean => {
  return hasExactEntry(oldAcl, abi.ACCESS_ALLOWED_ACE_TYPE, abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT, abi.GRANT_MASK, sidPtr)
}
const hasExactDeny = (oldAcl: NativePtr, worldSidPtr: NativePtr): boolean => {
  return hasExactEntry(oldAcl, abi.ACCESS_DENIED_ACE_TYPE, abi.CONTAINER_INHERIT_ACE, abi.FILE_DELETE_CHILD, worldSidPtr)
}
const hasForeignGrant = (oldAcl: NativePtr, sidPtr: NativePtr): boolean => {
  const aclSize = decodeUint16At(oldAcl, 2)
  const aceCount = decodeUint16At(oldAcl, 4)
  if (aclSize < 8 || aclSize > 1048576) return false // implausible: leave the label alone
  let offset = 8
  for (let index = 0; index < aceCount; index++) {
    const aceSize = decodeUint16At(oldAcl, offset + 2)
    if (aceSize < 8 || offset + aceSize > aclSize) return false // implausible: leave the label alone
    const isGrant = decodeUint8At(oldAcl, offset) === abi.ACCESS_ALLOWED_ACE_TYPE && decodeUint32At(oldAcl, offset + 4) === abi.GRANT_MASK
    if (isGrant && !sameSidAt(oldAcl, offset + 8, sidPtr, 0)) return true
    offset += aceSize
  }
  return false
}
export const grantWrite = (api: Win32Bindings, path: string, sidPtr: NativePtr, lowLabelSidPtr: NativePtr, worldSidPtr: NativePtr): void => {
  withPathLock(api, path, () => {
    const { oldAcl, labelAcl, descriptor } = readCurrentSecurity(api, path)
    if (oldAcl !== null && labelAcl !== null && hasExactGrant(oldAcl, sidPtr) && hasExactDeny(oldAcl, worldSidPtr) && hasExactLabel(labelAcl, lowLabelSidPtr)) {
      // The exact ACE, deny, and label stand: releasing the descriptor is the whole operation.
      if (descriptor !== null) {
        const freed = api.localFree(descriptor)
        if (!isNullPtr(freed)) throwLastError(api, 'LocalFree', `grantWrite(${path}) descriptor`)
      }
      return
    }
    let label: NativePtr
    try {
      label = buildLowLabelAcl(api, lowLabelSidPtr)
    } catch (error) {
      // The read already owns a descriptor allocation; release it before the
      // label failure propagates.
      if (descriptor !== null) api.localFree(descriptor)
      throw error
    }
    mergeAndApply(
      api,
      path,
      Buffer.concat([buildExplicitAccess(worldSidPtr, abi.DENY_ACCESS, abi.FILE_DELETE_CHILD, abi.CONTAINER_INHERIT_ACE), buildExplicitAccess(sidPtr, abi.GRANT_ACCESS, abi.GRANT_MASK)]),
      oldAcl,
      { kind: 'apply', acl: label },
      descriptor,
      'grantWrite',
    )
  })
}
export const revokeWrite = (api: Win32Bindings, path: string, sidPtr: NativePtr): boolean => {
  return withPathLock(api, path, () => {
    const { oldAcl, descriptor } = readCurrentSecurity(api, path)
    if (oldAcl === null) {
      if (descriptor !== null) {
        const freed = api.localFree(descriptor)
        if (!isNullPtr(freed)) throwLastError(api, 'LocalFree', `revokeWrite(${path}) descriptor`)
      }
      return false
    }
    mergeAndApply(api, path, buildExplicitAccess(sidPtr, abi.REVOKE_ACCESS, 0), oldAcl, hasForeignGrant(oldAcl, sidPtr) ? { kind: 'keep' } : { kind: 'clear' }, descriptor, 'revokeWrite')
    return true
  })
}
