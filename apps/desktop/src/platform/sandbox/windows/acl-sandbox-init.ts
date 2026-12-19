/**
 * Module: platform/sandbox/windows/acl-sandbox-init
 * Responsibility: Windows ACL sandbox initialization helpers for SID parsing, temp validation and fail-closed cleanup.
 * Boundary: operates on explicit Win32 bindings and caller-owned resources; no hidden sandbox state.
 */
import { existsSync, statSync } from 'node:fs'
import { grantWrite, revokeWrite } from './acl.ts'
import { allocPtrSlot, decodePtr, isNullPtr, throwLastError, type NativePtr, type Win32Bindings } from './ffi.ts'
import { assertPrivateTempDisjoint } from './path-boundary.ts'
import { createRestrictedToken, findLogonSid, makeWellKnownSid, restrictTokenIntegrity, setTokenDefaultDaclGrant } from './token.ts'
import { abi } from './win32-abi.ts'
import { Win32Error } from './process/index.ts'

/** Parse a string SID into an allocated native SID pointer; callers own the returned allocation. */
export const parseSandboxSid = (api: Win32Bindings, sid: string): NativePtr => {
  const sidSlot = allocPtrSlot()
  if (api.convertStringSidToSidW(sid, sidSlot) === 0) {
    throwLastError(api, 'ConvertStringSidToSidW', sid)
  }
  const parsedSid = decodePtr(sidSlot)
  if (parsedSid === null) throw new Win32Error('ConvertStringSidToSidW', api.getLastError(), sid)
  return parsedSid
}

/** Resolve and validate an optional private temp directory against the sandbox writable roots. */
export const resolveSandboxTempDir = (writableDirs: readonly string[], mode: 'read-only' | 'workspace-write', tempDirOption: string | null | undefined): string | null => {
  const tempDir = mode === 'read-only' || tempDirOption === null ? null : tempDirOption
  /* v8 ignore next -- constructor validation requires workspace-write to supply
           an explicit temp directory or null; the other branches normalize to null. */
  if (tempDir === undefined) throw new Error('AclSandbox workspace-write temp directory was not resolved')
  if (tempDir !== null) {
    if (!existsSync(tempDir) || !statSync(tempDir).isDirectory()) {
      throw new Error(`AclSandbox temp dir does not exist or is not a directory: ${tempDir}`)
    }
    assertPrivateTempDisjoint(writableDirs, tempDir)
  }
  return tempDir
}

/** Apply standing workspace grants and record the revocable temp grant before applying it. */
export const applySandboxDaclGrants = (
  api: Win32Bindings,
  writableDirs: readonly string[],
  tempDir: string | null,
  writeSidPtr: NativePtr | undefined,
  tempWriteSidPtr: NativePtr | undefined,
  lowLabelSid: NativePtr,
  worldSid: NativePtr,
  grantedPaths: Array<{ path: string; sidPtr: NativePtr }>,
  manageDacls: boolean,
): void => {
  if (!manageDacls || writeSidPtr === undefined) return
  for (const path of writableDirs) {
    grantWrite(api, path, writeSidPtr, lowLabelSid, worldSid)
  }
  if (tempDir !== null && tempWriteSidPtr !== undefined) {
    // Record BEFORE granting: grantWrite can throw after a successful
    // apply (a LocalFree failure), and the fail-closed catch must still
    // revoke that path (revoking an ungranted path is a no-op merge).
    grantedPaths.push({ path: tempDir, sidPtr: tempWriteSidPtr })
    grantWrite(api, tempDir, tempWriteSidPtr, lowLabelSid, worldSid)
  }
}

/** Free one optional SID allocation without masking the primary init failure. */
export const freeSidBestEffort = (api: Win32Bindings, sidPtr: NativePtr | undefined, label: string, failures: unknown[]): void => {
  if (sidPtr === undefined) return
  try {
    const freed = api.localFree(sidPtr)
    if (!isNullPtr(freed)) throwLastError(api, 'LocalFree', label)
  } catch (error) {
    failures.push(error)
  }
}

/** Parameters and caller-owned allocations required to clean up a failed sandbox init. */
export interface FailedInitCleanup {
  api: Win32Bindings
  currentToken: NativePtr
  currentTokenOpen: boolean
  restrictedToken: NativePtr | undefined
  grantedPaths: Array<{ path: string; sidPtr: NativePtr }>
  writeSidPtr: NativePtr | undefined
  tempWriteSidPtr: NativePtr | undefined
  sidAllocations: NativePtr[]
}

/** Release every revocable grant and allocation left behind by a failed sandbox initialization. */
export const cleanupFailedSandboxInit = (state: FailedInitCleanup): unknown[] => {
  const { api } = state
  const cleanupFailures: unknown[] = []
  if (state.currentTokenOpen && api.closeHandle(state.currentToken) === 0) {
    cleanupFailures.push(new Win32Error('CloseHandle', api.getLastError(), 'current process token after init failure'))
  }
  if (state.restrictedToken !== undefined && api.closeHandle(state.restrictedToken) === 0) {
    cleanupFailures.push(new Win32Error('CloseHandle', api.getLastError(), 'restricted token after init failure'))
  }
  for (const grant of state.grantedPaths) {
    try {
      revokeWrite(api, grant.path, grant.sidPtr)
    } catch (cleanupError) {
      cleanupFailures.push(cleanupError)
    }
  }
  freeSidBestEffort(api, state.writeSidPtr, 'workspace write SID', cleanupFailures)
  freeSidBestEffort(api, state.tempWriteSidPtr, 'temp write SID', cleanupFailures)
  for (const sidPtr of state.sidAllocations.splice(0)) {
    freeSidBestEffort(api, sidPtr, 'init SID allocation', cleanupFailures)
  }
  return cleanupFailures
}

/** Build and configure the restricted token, recording its logon SID allocation for cleanup. */
export const createSandboxRestrictedToken = (
  api: Win32Bindings,
  currentToken: NativePtr,
  writeSidPtr: NativePtr | undefined,
  tempWriteSidPtr: NativePtr | undefined,
  lowLabelSid: NativePtr,
  worldSid: NativePtr,
  mode: 'read-only' | 'workspace-write',
  sidAllocations: NativePtr[],
): NativePtr => {
  const logonSid = findLogonSid(api, currentToken)
  sidAllocations.push(logonSid)
  const writeSids = [writeSidPtr, tempWriteSidPtr].filter((sid): sid is NativePtr => sid !== undefined)
  const restrictedToken = createRestrictedToken(api, currentToken, logonSid, writeSids, { world: worldSid }, mode)
  restrictTokenIntegrity(api, restrictedToken, lowLabelSid)
  // The restricted token's default DACL still names only the user's
  // ambient SIDs — none of the restricting SIDs. Every NEW object the
  // confined process creates (anonymous stdio pipes, sync objects) takes
  // its DACL from that default, so the write pass-2 check would deny
  // pipe creation (ERROR_ACCESS_DENIED; Node EPERM) and break every
  // piped-stdio grandchild spawn. Merge a full-access ACE for a
  // restricting SID (the PRIVATE temp SID when present, otherwise the
  // workspace SID, or Everyone under read-only): new-object creation
  // stays gated by the parent object's DACL, while the new object's own
  // DACL passes pass-2. Choosing the temp SID prevents default-DACL
  // objects in one session's temp tree from acquiring the shared
  // workspace capability.
  setTokenDefaultDaclGrant(api, restrictedToken, tempWriteSidPtr ?? writeSidPtr ?? worldSid)
  return restrictedToken
}

/** Resolved private temp directory and allocated security SIDs for one init attempt. */
export interface SandboxInitContext {
  tempDir: string | null
  lowLabelSid: NativePtr
  worldSid: NativePtr
}

/** Resolve the private temp directory and allocate the low-label/world SIDs recorded for cleanup. */
export const prepareSandboxLabels = (
  api: Win32Bindings,
  writableDirs: readonly string[],
  mode: 'read-only' | 'workspace-write',
  tempDirOption: string | null | undefined,
  sidAllocations: NativePtr[],
): SandboxInitContext => {
  const tempDir = resolveSandboxTempDir(writableDirs, mode, tempDirOption)
  const lowLabelSid = makeWellKnownSid(api, abi.WinLowLabelSid)
  const worldSid = makeWellKnownSid(api, abi.WinWorldSid)
  sidAllocations.push(lowLabelSid, worldSid)
  return { tempDir, lowLabelSid, worldSid }
}
