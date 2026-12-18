import type { IPty } from 'node-pty'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { Socket } from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import timers from 'node:timers/promises'
import { promisify } from 'node:util'
import { Value } from 'typebox/value'
import { readJsonLines } from './json-lines.ts'
import { ProcessCommandSchema, ProgramCallSchema, type ProcessCommand, type ProcessEvent } from './process-protocol.ts'

const execute = promisify(execFile)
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
let windowsScope: Awaited<ReturnType<typeof import('../sandbox/windows/scope.ts').createWindowsScope>> | undefined
let cancellationReason: string | null = null
let closed: Promise<void> = Promise.resolve()
const output: { stream: 'stdout' | 'stderr' | 'terminal'; text: string; truncated: boolean }[] = []
let outputBytes = 0
let maxOutputBytes = 131072
let sending = false
let timer: NodeJS.Timeout | undefined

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
    while (output.length) {
      const next = output.shift()!
      outputBytes -= Buffer.byteLength(next.text)
      await send({ type: 'output', ...next })
    }
  } finally {
    sending = false
  }
}
const receive = (stream: 'stdout' | 'stderr' | 'terminal', text: string): void => {
  for (let offset = 0; offset < text.length;) {
    let end = Math.min(offset + 8192, text.length)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    const chunk = text.slice(offset, end)
    offset = end
    output.push({ stream, text: chunk, truncated: false })
    outputBytes += Buffer.byteLength(chunk)
    while (outputBytes > maxOutputBytes || output.length > Math.ceil(maxOutputBytes / 8192)) {
      outputBytes -= Buffer.byteLength(output.shift()!.text)
      if (output[0]) output[0].truncated = true
    }
  }
  void flush()
}
interface ProcessRow {
  pid: number
  parent: number
  group: number
  stamp: string
  zombie: boolean
}
let sampling: Promise<ProcessRow[]> | undefined
const processTable = (): Promise<ProcessRow[]> =>
  (sampling ??= readProcessTable().finally((): void => {
    sampling = undefined
  }))
const readProcessTable = async (): Promise<ProcessRow[]> => {
  const { stdout } = await execute('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,lstart=,stat='], { timeout: 3000, maxBuffer: 4000000, env: { PATH: '/usr/bin:/bin' } })
  return stdout
    .trim()
    .split('\n')
    .flatMap((line): ProcessRow[] => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.{24})\s+(\S+)/u.exec(line)
      return match ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), stamp: match[4]!, zombie: match[5]!.startsWith('Z') }] : []
    })
}
const observe = (rows: ProcessRow[]): ProcessRow[] => {
  const owned = new Set<number>(rootPid ? [rootPid] : [])
  rows.forEach((row) => {
    if (identities.get(row.pid) === row.stamp || row.group === rootPid) owned.add(row.pid)
  })
  let previous = -1
  while (previous !== owned.size) {
    previous = owned.size
    rows.forEach((row) => {
      if (owned.has(row.parent)) owned.add(row.pid)
    })
  }
  const found = rows.filter((row) => owned.has(row.pid) && !row.zombie)
  found.forEach((row) => identities.set(row.pid, row.stamp))
  return found
}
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
const finish = async (): Promise<void> => {
  if (ending) return
  ending = true
  if (timer) clearTimeout(timer)
  control?.destroy()
  try {
    await cleanup()
    await closed
  } catch (error: unknown) {
    spawnError = { code: 'PROCESS_CLEANUP_FAILED', message: error instanceof Error ? error.message.slice(0, 2000) : 'Process cleanup failed' }
    // Retain the worker and its ownership until cleanup can be retried; no settled-success event.
    ending = false
    stopping = undefined
    setTimeout(() => {
      void finish()
    }, 500)
    return
  }
  while (sending || output.length) {
    await flush()
    if (sending) await timers.setTimeout(5)
  }
  await send({ type: 'exit', exitCode: rootExit?.exitCode ?? null, signal: rootExit?.signal ?? (cancelled ? 'SIGKILL' : null), error: spawnError, cancellationReason })
  child?.stdout?.destroy()
  child?.stderr?.destroy()
  if (process.connected) process.disconnect()
  // node-pty keeps a ConPTY worker thread alive on Windows, so terminate after reporting the exit event.
  if (process.platform === 'win32' && terminal) process.exit(0)
}
const cancel = (reason = 'host-disconnected'): void => {
  cancelled = true
  cancellationReason ??= reason
  void cleanup().then(finish, (): void => {
    void finish()
  })
}
process.on('disconnect', () => cancel())
process.on('SIGTERM', () => cancel('host-terminated'))
process.on('SIGINT', () => cancel('host-interrupted'))

process.on('message', (message: unknown): void => {
  if (!Value.Check(ProcessCommandSchema, message)) {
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
      if (terminal) terminal.write(process.platform === 'win32' ? command.text.replaceAll(/\r?\n/gu, '\r') : command.text)
      else child?.stdin?.write(command.text)
    }
    return
  }
  if (command.type === 'end') {
    if (!ending && !cancelled) {
      if (terminal) terminal.write(process.platform === 'win32' ? '\u001a\r' : '\u0004')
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
    maxOutputBytes = command.maxOutputBytes ?? 131072
    if (!command.ownerDeadline) timer = setTimeout(() => cancel('timeout'), launch.timeoutMs)
    if (process.platform === 'win32') windowsScope = await (await import('../sandbox/windows/scope.ts')).createWindowsScope()
    if (cancelled) return finish()
    if (launch.pty) {
      if (command.control) throw new Error('The JSON control channel is available only with piped Node programs')
      const pty = await import('node-pty')
      if (cancelled) return finish()
      terminal = pty.spawn(command.executable, command.args, { cwd: launch.cwd, env: { ...command.env, TERM: 'xterm-256color' }, cols: 100, rows: 30, name: 'xterm-256color' })
      terminal.onData((text) => receive('terminal', text))
      terminal.onExit(({ exitCode, signal }) => {
        rootExit = { exitCode, signal: signal ? String(signal) : null }
        void finish()
      })
      // Windows ConPTY assigns the terminal pid asynchronously after the agent connects.
      while (!terminal.pid && !cancelled && !rootExit) await timers.setTimeout(10)
      rootPid = terminal.pid || undefined
      // node-pty defers Windows writes until first output; flush writes once the ConPTY pipe is ready.
      if (process.platform === 'win32' && rootPid) (terminal as unknown as { _isReady?: boolean })._isReady = true
    } else {
      child = spawn(command.executable, command.args, {
        cwd: launch.cwd,
        env: command.env,
        stdio: ['pipe', 'pipe', 'pipe', 'ignore', 'ignore', 'ignore', 'ignore', command.control ? 'pipe' : 'ignore'],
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
              if (!Value.Check(ProgramCallSchema, value)) throw new Error('Invalid tool request')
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
