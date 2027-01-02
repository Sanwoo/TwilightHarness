import type { IPty } from 'node-pty'
import { spawn, type ChildProcess } from 'node:child_process'
import { Socket } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import timers from 'node:timers/promises'
import { matchesSchema } from '@workspace/shared/common'
import { readJsonLines } from './json-lines.ts'
import { processOutputByteLimit } from './output-ansi.ts'
import { createProcessOutputQueue, type ProcessOutputStream } from './process-output-queue.ts'
import { ProcessCommandSchema, ProgramCallSchema, type ProcessCommand, type ProcessEvent } from './process-protocol.ts'
import { markPtyReady, ptyEndInput, ptyEnvironment, ptyInput, waitForPtyPid } from './pty-adapter.ts'
import { createProcessTable, observeProcesses, type ProcessRow } from './process-table.ts'

let child: ChildProcess | undefined
let terminal: IPty | undefined
let control: Socket | undefined
let started = false
let ending = false
let stopping: Promise<void> | undefined
let heartbeat: NodeJS.Timeout | undefined
const identities = new Map<number, string>()
let rootPid: number | undefined
let rootExit: { exitCode: number | null; signal: string | null } | undefined
let spawnError: { code: string; message: string } | null = null
let cancelled = false
let windowsScope: Awaited<ReturnType<typeof import('../sandbox/windows-scope.ts').createWindowsScope>> | undefined
let cancellationReason: string | null = null
let closed: Promise<void> = Promise.resolve()
let maxOutputBytes = processOutputByteLimit
const output = createProcessOutputQueue({ maxBytes: () => maxOutputBytes })
let sending = false
let timer: NodeJS.Timeout | undefined
let retryTimer: NodeJS.Timeout | undefined
const CLEANUP_MAX_ATTEMPTS = 10
const CLEANUP_RETRY_DELAY_MS = 500
const CLEANUP_TIMEOUT_MS = 5000
let cleanupAttempts = 0
let cleanupStartedAt = 0
let cleanupFailed = false

const send = (event: ProcessEvent): Promise<void> =>
  new Promise((resolve): void => {
    if (!process.connected) return resolve()
    process.send!(event, (): void => resolve())
  })
// A single in-flight IPC write and a bounded tail prevent an output flood from filling main's queue.
const flush = async (): Promise<void> => {
  if (sending) return
  sending = true
  try {
    while (output.hasOutput()) {
      const next = output.shift()
      if (!next) break
      await send({ type: 'output', ...next })
    }
  } finally {
    sending = false
  }
}
const receive = (stream: ProcessOutputStream, text: string): void => {
  output.receive(stream, text)
  void flush()
}
const processTable = createProcessTable()
const observe = (rows: ProcessRow[]): ProcessRow[] => observeProcesses(rows, rootPid, identities)
const cleanup = (): Promise<void> => {
  // Reusing the cleanup promise must still clear any heartbeat left by startup.
  if (heartbeat) clearTimeout(heartbeat)
  heartbeat = undefined
  return (stopping ??= (async (): Promise<void> => {
    if (!rootPid) return
    if (process.platform === 'win32') {
      if (!windowsScope) throw new Error('Missing Windows process ownership Job')
      await windowsScope.cleanup()
      return
    }
    for (;;) {
      const live = observe(await processTable())
      try {
        process.kill(-rootPid, 'SIGKILL')
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
      live.forEach((row) => {
        try {
          process.kill(row.pid, 'SIGKILL')
        } catch (error: unknown) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      })
      if (!observe(await processTable()).length) break
      await timers.setTimeout(20)
    }
  })())
}
const withCleanupTimeout = async (work: Promise<void>): Promise<void> => {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      work,
      new Promise<never>((_, reject): void => {
        timer = setTimeout((): void => reject(new Error('Process cleanup timed out')), CLEANUP_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}
const clearFinishTimers = (): void => {
  if (retryTimer) clearTimeout(retryTimer)
  retryTimer = undefined
  if (timer) clearTimeout(timer)
}
const scheduleCleanupRetry = (error: unknown): boolean => {
  const detail = error instanceof Error ? error.message.slice(0, 1800) : 'Process cleanup failed'
  const exhausted = cleanupAttempts >= CLEANUP_MAX_ATTEMPTS || Date.now() - cleanupStartedAt >= CLEANUP_TIMEOUT_MS
  if (exhausted) {
    spawnError = { code: 'PROCESS_CLEANUP_FAILED', message: `Process cleanup failed after retries; child processes may remain: ${detail}`.slice(0, 2000) }
    cleanupFailed = true
    return false
  }
  ending = false
  stopping = undefined
  retryTimer = setTimeout((): void => {
    retryTimer = undefined
    void finish()
  }, CLEANUP_RETRY_DELAY_MS)
  return true
}
const drainOutput = async (): Promise<void> => {
  while (sending || output.hasOutput()) {
    await flush()
    if (sending) await timers.setTimeout(5)
  }
}
const finish = async (): Promise<void> => {
  if (ending) return
  ending = true
  clearFinishTimers()
  control?.destroy()
  cleanupStartedAt ||= Date.now()
  try {
    cleanupAttempts += 1
    await withCleanupTimeout(Promise.all([cleanup(), closed]).then((): void => {}))
  } catch (error: unknown) {
    if (scheduleCleanupRetry(error)) return
  }
  await drainOutput()
  await send({ type: 'exit', exitCode: rootExit?.exitCode ?? null, signal: rootExit?.signal ?? (cancelled ? 'SIGKILL' : null), error: spawnError, cancellationReason })
  child?.stdout?.destroy()
  child?.stderr?.destroy()
  if (process.connected) process.disconnect()
  // node-pty keeps a ConPTY worker thread alive on Windows; cleanup failure may leave descendants,
  // so report the exit event and terminate this supervisor instead of hanging main indefinitely.
  if (cleanupFailed || (process.platform === 'win32' && terminal)) process.exit(0)
}
const cancel = (reason = 'host-disconnected'): void => {
  cancelled = true
  cancellationReason ??= reason
  void finish()
}
process.on('disconnect', () => cancel())
process.on('SIGTERM', () => cancel('host-terminated'))
process.on('SIGINT', () => cancel('host-interrupted'))

process.on('message', (message: unknown): void => {
  if (!matchesSchema(ProcessCommandSchema, message)) {
    cancel()
    return
  }
  const command: ProcessCommand = message
  if (command.type === 'cancel') {
    cancel(command.reason)
    return
  }
  if (command.type === 'input') {
    if (!ending && !cancelled) {
      if (terminal) terminal.write(ptyInput(command.text))
      else child?.stdin?.write(command.text)
    }
    return
  }
  if (command.type === 'end') {
    if (!ending && !cancelled) {
      if (terminal) terminal.write(ptyEndInput())
      else child?.stdin?.end()
    }
    return
  }
  if (command.type === 'rpc-result') {
    if (!ending && !cancelled && control?.writable) control.write(`${JSON.stringify({ type: 'result', id: command.id, result: command.result })}\n`)
    return
  }
  if (started || cancelled) return
  started = true
  void (async (): Promise<void> => {
    const { launch } = command
    maxOutputBytes = command.maxOutputBytes ?? processOutputByteLimit
    if (!command.ownerDeadline) timer = setTimeout(() => cancel('timeout'), launch.timeoutMs)
    if (process.platform === 'win32') windowsScope = await (await import('../sandbox/windows-scope.ts')).createWindowsScope()
    if (cancelled) return finish()
    if (launch.pty) {
      if (command.control) throw new Error('The JSON control channel is available only with piped Node programs')
      const pty = await import('node-pty')
      if (cancelled) return finish()
      terminal = pty.spawn(command.executable, command.args, { cwd: launch.cwd, env: ptyEnvironment(command.env), cols: 100, rows: 30, name: 'xterm-256color' })
      terminal.onData((text) => receive('terminal', text))
      terminal.onExit(({ exitCode, signal }) => {
        rootExit = { exitCode, signal: signal ? String(signal) : null }
        void finish()
      })
      rootPid = await waitForPtyPid({ readPid: () => terminal!.pid, cancelled: () => cancelled, exited: () => !!rootExit })
      if (rootPid) markPtyReady(terminal)
    } else {
      child = spawn(command.executable, command.args, {
        cwd: launch.cwd,
        env: command.env,
        // Windows requires FILE_FLAG_OVERLAPPED for a full-duplex fd 7 pipe wrapped by the child's net.Socket.
        stdio: ['pipe', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', command.control ? 'overlapped' : 'ignore'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
      closed = new Promise((resolve) => child!.once('close', () => resolve()))
      rootPid = child.pid
      child.stdin!.on('error', () => {})
      const stdout = new StringDecoder('utf8')
      const stderr = new StringDecoder('utf8')
      child.stdout!.on('data', (bytes: Buffer) => receive('stdout', stdout.write(bytes)))
      child.stderr!.on('data', (bytes: Buffer) => receive('stderr', stderr.write(bytes)))
      child.stdout!.on('end', () => receive('stdout', stdout.end()))
      child.stderr!.on('end', () => receive('stderr', stderr.end()))
      child.once('error', (error: NodeJS.ErrnoException) => {
        spawnError = { code: error.code ?? 'PROCESS_SPAWN_FAILED', message: error.message.slice(0, 2000) }
        void finish()
      })
      child.once('exit', (exitCode, signal) => {
        rootExit = { exitCode, signal }
        void finish()
      })
      if (command.control) {
        // fd 7 survives /bin/bash -c and macOS sandbox-exec (covered by sandbox-runtime integration tests).
        // Linux bubblewrap has no preserve-fds support, so fd 7 is a known unsupported limitation there;
        // the Windows srt-win broker may not forward extra handles either (real-machine validation tracked by ADR-0043).
        const channel = child.stdio.at(7)
        if (!(channel instanceof Socket)) throw new Error('Missing Node JSON control pipe')
        control = channel
        let lastCall = 0
        const pending = new Set<number>()
        control.on('error', () => {})
        readJsonLines(
          control,
          command.maxMessageBytes ?? 65536,
          (line): void => {
            try {
              const value: unknown = JSON.parse(line)
              if (!matchesSchema(ProgramCallSchema, value)) throw new Error('Invalid tool request')
              if (value.id <= lastCall || pending.size >= (command.maxPendingCalls ?? 16)) throw new Error('Repeated or excessive tool request')
              lastCall = value.id
              pending.add(value.id)
              if (!ending && !cancelled) void send(value).then(() => pending.delete(value.id))
            } catch {
              spawnError = { code: 'PROCESS_CONTROL_INVALID', message: 'Only bounded JSON tool requests are accepted on fd 7' }
              cancel()
            }
          },
          (): void => {
            spawnError = { code: 'PROCESS_CONTROL_INVALID', message: 'JSON control frame exceeds its byte limit' }
            cancel()
          },
        )
      }
    }
    if (rootPid) await send({ type: 'started', pid: rootPid })
    if (process.platform !== 'win32') {
      observe(await processTable())
      const schedule = (): void => {
        if (cancelled || ending || stopping || !process.connected) return
        heartbeat = setTimeout((): void => {
          void processTable()
            .then(
              (rows): void => {
                if (!cancelled && !ending && !stopping) observe(rows)
              },
              () => {},
            )
            .finally(schedule)
        }, 100)
      }
      schedule()
    }
    if (launch.input !== undefined) {
      if (terminal) terminal.write(launch.input)
      else child?.stdin?.end(launch.input)
    }
    if (cancelled || !process.connected) cancel()
  })().catch((error: unknown): void => {
    spawnError = { code: 'PROCESS_SPAWN_FAILED', message: error instanceof Error ? error.message.slice(0, 2000) : 'Worker failed' }
    void finish()
  })
})
