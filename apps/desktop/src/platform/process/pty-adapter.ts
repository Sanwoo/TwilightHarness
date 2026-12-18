import timers from 'node:timers/promises'
import type { IPty } from 'node-pty'

/** Normalize terminal writer semantics that differ between POSIX PTYs and Windows ConPTY. */
export const ptyInput = (text: string, platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? text.replaceAll(/\r?\n/gu, '\r') : text)

/** Keep terminal type explicit on every platform; Windows ConPTY does not derive TERM from node-pty's name option. */
export const ptyEnvironment = (env: Record<string, string>): Record<string, string> => ({ ...env, TERM: 'xterm-256color' })

/** Windows ConPTY assigns its inner PID asynchronously; wait until the pipe is actually owned or the launch ends. */
export const waitForPtyPid = async ({
  readPid,
  cancelled,
  exited,
  retryMs = 10,
}: {
  readPid: () => number
  cancelled: () => boolean
  exited: () => boolean
  retryMs?: number
}): Promise<number | undefined> => {
  while (!readPid() && !cancelled() && !exited()) await timers.setTimeout(retryMs)
  const pid = readPid()
  return pid > 0 && !cancelled() && !exited() ? pid : undefined
}

/**
 * node-pty defers Windows writes until its first output chunk. Once the ConPTY PID is assigned the input socket
 * is connected, so a silent interactive child must be marked ready or writes wait forever for output that needs input.
 */
export const markPtyReady = (terminal: Pick<IPty, 'pid'> | object, platform: NodeJS.Platform = process.platform): void => {
  if (platform === 'win32') (terminal as { _isReady?: boolean })._isReady = true
}

/** ConPTY receives EOF as Ctrl+Z followed by Enter, matching Windows console input conventions. */
export const ptyEndInput = (platform: NodeJS.Platform = process.platform): string => (platform === 'win32' ? '\u001a\r' : '\u0004')
