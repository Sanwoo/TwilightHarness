/**
 * Module: platform/sandbox/sandbox-session-types
 * Responsibility: public and internal state shapes shared by sandbox session host/manager modules.
 * Boundary: type declarations only; no runtime policy or lifecycle behavior.
 */
import type { ChildProcess } from 'node:child_process'
import type { ProcessResult } from '@workspace/shared/capabilities'
import type { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

export interface ConfineOptions {
  privateTempDir?: string | undefined
  /** Controlled PATH from ProcessHost; merged with the session PATH before session initialization. */
  path?: string | undefined
  /** Windows srt-win ignores the caller environment and only applies explicit `--env` overlays. */
  env?: Record<string, string> | undefined
}

export interface SandboxOptions {
  sessionWorkerPath?: string | undefined
  idleTimeoutMs?: number | undefined
  initTimeoutMs?: number | undefined
  wrapTimeoutMs?: number | undefined
  /** Home used for built-in read denies and srt convenience-write denies; defaults to the host user. */
  home?: string | undefined
  /** Base directory for per-domain temp roots; defaults to the OS temp directory. */
  tempRootBase?: string | undefined
  /** Profile directory whose built-in sensitive paths are denied for every restricted launch. */
  profileDirectory?: string | undefined
}

export interface ConfinedProcess {
  args: string[]
  runner: ProcessResult['runner']
  enforcement: ProcessResult['enforcement']
  executable: string
  denialSignatures: readonly string[]
  failureSignatures: readonly string[]
  failureExit?: number
  release?: () => Promise<void>
  onSessionFailure?: (listener: (error: ToolExecutionError) => void) => () => void
}

export interface PendingWrap {
  resolve: (argv: string[]) => void
  reject: (error: ToolExecutionError) => void
  timer: NodeJS.Timeout
}

export interface PendingCleanup {
  resolve: () => void
  timer: NodeJS.Timeout
}

export interface Session {
  key: string
  child: ChildProcess
  tempRoot: string
  initialized: boolean
  failed: boolean
  closing: boolean
  destroying: Promise<void> | undefined
  leases: number
  idleTimer: NodeJS.Timeout | undefined
  nextId: number
  pending: Map<number, PendingWrap>
  pendingCleanups: Map<number, PendingCleanup>
  failureListeners: Set<(error: ToolExecutionError) => void>
  init: PromiseWithResolvers<void>
  exited: Promise<void>
  markExited: () => void
  stderr: string
}

export interface SandboxState {
  idleTimeoutMs: number
  initTimeoutMs: number
  wrapTimeoutMs: number
  home: string
  tempRootBase: string
  sessionWorkerPath?: string | undefined
  builtinReadDenyPaths: string[]
  sessions: Map<string, Session>
  tempRoots: Map<string, Promise<string>>
  tempRootUses: Map<string, number>
  closed: boolean
  closeWork: Promise<void> | undefined
}
