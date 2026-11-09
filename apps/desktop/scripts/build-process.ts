import type { ChildProcess } from 'node:child_process'
import { execa } from 'execa'

/** Spawn a command in a known directory and reject nonzero completion. */
export const run = async (command: string, args: string[], cwd: string, started?: (child: ChildProcess) => void): Promise<void> => {
  const child = execa(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32', reject: false, cleanup: false, forceKillAfterDelay: false, windowsHide: false })
  started?.(child.nodeChildProcess)
  const result = await child
  if (result.exitCode === 0) return
  if (result.cause) throw result.cause
  throw new Error(`${command} failed: ${result.exitCode ?? result.signal}`)
}

/** Stop a development child, allowing Electron time to close its Runtime first. */
export const stop = async (child: ChildProcess): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((resolve): void => {
    /** Force termination only if graceful termination did not finish. */
    const timer = setTimeout((): void => {
      child.kill('SIGKILL')
      resolve()
    }, 6000)
    child.once('exit', (): void => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}
