/**
 * Module: platform/sandbox/sandbox-session-process
 * Responsibility: best-effort process-group termination for sandbox session host children.
 * Boundary: process cleanup only; session protocol and policy live elsewhere.
 */
import type { ChildProcess } from 'node:child_process'

/** Terminate a detached POSIX session-host group; no-op on Windows or already-gone groups. */
export const killSessionGroup = (child: ChildProcess): void => {
  if (process.platform === 'win32' || !child.pid || child.pid <= 1 || child.pid === process.pid) return
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // The detached group may already be gone (ESRCH); cleanup stays best-effort.
  }
}

/** Terminate the session-host group when possible, falling back to the direct child. */
export const killSessionTree = (child: ChildProcess): void => {
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGKILL')
      return
    } catch {
      // Fall through to direct child termination when the process group is already gone.
    }
  }
  child.kill('SIGKILL')
}
