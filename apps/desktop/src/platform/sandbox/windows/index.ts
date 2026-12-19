// Adapted from DeepSeek Harness f3803c96974ad4a94195fb97e5c637e9c2a3afe3 (MIT); see LICENSE.
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { revokeWrite } from './acl.ts'
import { throwLastError, win32, type NativePtr, type Win32Bindings } from './ffi.ts'
import { applySandboxDaclGrants, cleanupFailedSandboxInit, createSandboxRestrictedToken, freeSidBestEffort, parseSandboxSid, prepareSandboxLabels } from './acl-sandbox-init.ts'
import { drainPipe, spawnSandboxed, spawnSandboxedInherited, waitForExit } from './spawn.ts'
import { openCurrentProcessToken } from './token.ts'
export { assertTempRootOutsideWorkspace } from './path-boundary.ts'
export interface AclSandboxOptions {
  writableDirs: readonly string[]
  tempDir?: string | null
  writeSid?: string
  tempWriteSid?: string
  mode: 'read-only' | 'workspace-write'
  manageDacls?: boolean
}
export interface AclSandboxSpawnOptions {
  command: string
  args?: readonly string[]
  cwd?: string
  stdio?: 'pipe' | 'inherit'
  controlFileDescriptor?: 7
}
export interface AclSandboxChildResult {
  stdout: Buffer
  stderr: Buffer
  exitCode: number
}
export interface AclSandboxChild {
  pid: number
  wait(): Promise<AclSandboxChildResult>
}
export class AclSandbox {
  readonly writableDirs: string[]
  readonly writeSid: string | undefined
  readonly tempWriteSid: string | undefined
  readonly mode: 'read-only' | 'workspace-write'
  private readonly tempDirOption: string | null | undefined
  private readonly manageDacls: boolean
  private tempDirResolved: string | null | undefined
  private api: Win32Bindings | undefined
  private token: NativePtr | undefined
  private writeSidPtr: NativePtr | undefined
  private tempWriteSidPtr: NativePtr | undefined
  private sidAllocations: NativePtr[] = []
  private grantedPaths: Array<{
    path: string
    sidPtr: NativePtr
  }> = []
  constructor(options: AclSandboxOptions) {
    this.mode = options.mode
    this.manageDacls = options.manageDacls ?? true
    this.writableDirs = options.writableDirs.map((directory) => {
      const absolute = resolve(directory)
      if (!existsSync(absolute) || !statSync(absolute).isDirectory()) {
        throw new Error(`AclSandbox writable dir does not exist or is not a directory: ${absolute}`)
      }
      return absolute
    })
    this.tempDirOption = options.tempDir
    this.writeSid = options.writeSid
    this.tempWriteSid = options.tempWriteSid
    if (this.mode === 'workspace-write' && this.writeSid === undefined) {
      throw new Error('AclSandbox workspace-write requires a write SID — derive it from the workspace via workspaceWriteSid()')
    }
    if (this.mode === 'workspace-write' && this.tempDirOption === undefined) {
      throw new Error('AclSandbox workspace-write requires an explicit private temp directory or null')
    }
    if (this.mode === 'read-only' && this.tempDirOption !== undefined && this.tempDirOption !== null) {
      throw new Error('AclSandbox read-only does not accept a temp directory')
    }
    if (this.mode === 'read-only' && (this.writeSid !== undefined || this.tempWriteSid !== undefined)) {
      throw new Error('AclSandbox read-only does not accept write SIDs')
    }
    if (this.mode === 'workspace-write' && this.tempDirOption !== null && this.tempWriteSid === undefined) {
      throw new Error('AclSandbox workspace-write with temp requires a temp write SID — derive it via tempWriteSid()')
    }
    if (this.tempDirOption === null && this.tempWriteSid !== undefined) {
      throw new Error('AclSandbox temp write SID requires a temp directory')
    }
    if (this.writeSid !== undefined && this.tempWriteSid === this.writeSid) {
      throw new Error('AclSandbox workspace and temp write SIDs must be distinct')
    }
  }
  get tempDir(): string | null | undefined {
    return this.tempDirResolved
  }
  async init(): Promise<void> {
    if (this.api !== undefined) throw new Error('AclSandbox is already initialized')
    const api = await win32()
    const currentToken = openCurrentProcessToken(api)
    let currentTokenOpen = true
    let restrictedToken: NativePtr | undefined
    try {
      this.writeSidPtr = this.writeSid === undefined ? undefined : parseSandboxSid(api, this.writeSid)
      this.tempWriteSidPtr = this.tempWriteSid === undefined ? undefined : parseSandboxSid(api, this.tempWriteSid)
      const { tempDir, lowLabelSid, worldSid } = prepareSandboxLabels(api, this.writableDirs, this.mode, this.tempDirOption, this.sidAllocations)
      this.tempDirResolved = tempDir
      applySandboxDaclGrants(api, this.writableDirs, tempDir, this.writeSidPtr, this.tempWriteSidPtr, lowLabelSid, worldSid, this.grantedPaths, this.manageDacls)
      restrictedToken = createSandboxRestrictedToken(api, currentToken, this.writeSidPtr, this.tempWriteSidPtr, lowLabelSid, worldSid, this.mode, this.sidAllocations)
      this.token = restrictedToken
      if (api.closeHandle(currentToken) === 0) throwLastError(api, 'CloseHandle', 'current process token')
      currentTokenOpen = false
      this.api = api
    } catch (error) {
      // Fail-closed cleanup: never leave a revocable (temp) grant or SID
      // allocation behind a failed init. Standing workspace ACEs are NOT
      // revoked — they are the intended end state (the reuse cache), not an
      // error artifact.
      const cleanupFailures = cleanupFailedSandboxInit({
        api,
        currentToken,
        currentTokenOpen,
        restrictedToken,
        grantedPaths: this.grantedPaths,
        writeSidPtr: this.writeSidPtr,
        tempWriteSidPtr: this.tempWriteSidPtr,
        sidAllocations: this.sidAllocations,
      })
      this.token = undefined
      this.writeSidPtr = undefined
      this.tempWriteSidPtr = undefined
      this.tempDirResolved = undefined
      this.grantedPaths = []
      if (cleanupFailures.length > 0) {
        throw new AggregateError([error, ...cleanupFailures], `AclSandbox init failed and ${cleanupFailures.length} cleanup operation(s) also failed`, { cause: error })
      }
      throw error
    }
  }
  spawn(options: AclSandboxSpawnOptions): AclSandboxChild {
    const api = this.api
    const token = this.token
    if (api === undefined || token === undefined) throw new Error('AclSandbox is not initialized: call init() first')
    if (options.controlFileDescriptor !== undefined && options.stdio !== 'inherit') {
      throw new Error('control pipe requires inherited stdio')
    }
    const args = options.args ?? []
    const cwd = options.cwd ?? process.cwd()
    if (options.stdio === 'inherit') {
      const native = spawnSandboxedInherited(api, token, {
        command: options.command,
        args,
        cwd,
        ...(options.controlFileDescriptor === undefined ? {} : { controlFileDescriptor: options.controlFileDescriptor }),
      })
      let exitCodePromise: Promise<number> | undefined
      return {
        pid: native.pid,
        wait: async () => {
          exitCodePromise ??= Promise.resolve(waitForExit(api, native.process))
          const exitCode = await exitCodePromise
          if (api.closeHandle(native.job) === 0) throwLastError(api, 'CloseHandle', 'kill-on-close job')
          return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), exitCode }
        },
      }
    }
    const native = spawnSandboxed(api, token, { command: options.command, args, cwd })
    const stdout = drainPipe(api, native.stdoutRead)
    const stderr = drainPipe(api, native.stderrRead)
    // waitForExit is deliberately NOT started here: WaitForSingleObject blocks
    // the thread and would starve the drains while the child is still running
    // (pipe-buffer deadlock). The drains resolve only after the child closed
    // its pipe ends — by then the wait returns immediately.
    let exitCodePromise: Promise<number> | undefined
    return {
      pid: native.pid,
      wait: async () => {
        const stdoutBuffer = await stdout
        const stderrBuffer = await stderr
        exitCodePromise ??= Promise.resolve(waitForExit(api, native.process))
        return { stdout: stdoutBuffer, stderr: stderrBuffer, exitCode: await exitCodePromise }
      },
    }
  }
  dispose(): void {
    const api = this.api
    if (api === undefined) return
    const failures: unknown[] = []
    if (this.manageDacls) {
      for (const grant of this.grantedPaths) {
        try {
          revokeWrite(api, grant.path, grant.sidPtr)
        } catch (error) {
          failures.push(error)
        }
      }
    }
    for (const [label, sidPtr] of [
      ['workspace write SID', this.writeSidPtr],
      ['temp write SID', this.tempWriteSidPtr],
    ] as const) {
      freeSidBestEffort(api, sidPtr, label, failures)
    }
    const token = this.token
    /* v8 ignore next -- init assigns this.api only after this.token, so an initialized instance always
           has its token; the guard mirrors the write-SID guard. */
    if (token !== undefined) {
      try {
        if (api.closeHandle(token) === 0) throwLastError(api, 'CloseHandle', 'restricted token')
      } catch (error) {
        failures.push(error)
      }
    }
    for (const sidPtr of this.sidAllocations.splice(0)) {
      freeSidBestEffort(api, sidPtr, 'init SID allocation', failures)
    }
    this.api = undefined
    this.token = undefined
    this.writeSidPtr = undefined
    this.tempWriteSidPtr = undefined
    this.grantedPaths = []
    if (failures.length > 0) {
      throw new AggregateError(failures, `AclSandbox dispose completed with ${failures.length} cleanup failure(s)`)
    }
  }
}
