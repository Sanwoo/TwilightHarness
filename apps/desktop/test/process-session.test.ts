import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createProcessHandle, createProcessSession, type ProcessSessionInput } from '../src/platform/process/process-session.ts'

const createSupervisor = (): { child: ProcessSessionInput['child']; kills: string[] } => {
  const kills: string[] = []
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    connected: false,
    kill: (signal?: string): boolean => {
      kills.push(signal ?? 'SIGTERM')
      return true
    },
  }) as unknown as ProcessSessionInput['child']
  return { child, kills }
}

const createSession = async (child: ProcessSessionInput['child']) => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-process-session-'))
  return {
    directory,
    session: createProcessSession({
      context: {} as ProcessSessionInput['context'],
      id: 'watchdog-test',
      launch: { pty: false } as ProcessSessionInput['launch'],
      confined: {
        runner: 'sandbox-runtime',
        enforcement: 'full',
        executable: '/bin/bash',
        args: ['-c', 'true'],
        denialSignatures: [],
        failureSignatures: [],
      },
      directory,
      env: {},
      child,
      signal: new AbortController().signal,
    }),
  }
}

test('cancel watchdog kills the detached POSIX process group before the supervisor', { skip: process.platform === 'win32' }, async (context: TestContext): Promise<void> => {
  const groupChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
  assert.ok(groupChild.pid)
  const groupPid = groupChild.pid
  const { child, kills } = createSupervisor()
  const { session, directory } = await createSession(child)
  try {
    child.emit('message', { type: 'started', pid: groupPid })
    const handle = createProcessHandle(session)
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const result = handle.cancel('watchdog-timeout')
    context.mock.timers.tick(10_000)
    context.mock.timers.reset()
    assert.deepEqual(kills, ['SIGKILL'])
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        once(groupChild, 'exit'),
        new Promise<never>((_, reject): void => {
          timer = setTimeout((): void => reject(new Error('detached process group was not killed')), 2000)
          timer.unref?.()
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
    child.emit('close')
    assert.equal((await result).cancellationReason, 'watchdog-timeout')
  } finally {
    context.mock.timers.reset()
    try {
      process.kill(-groupPid, 'SIGKILL')
    } catch {
      // The watchdog already terminated the group.
    }
    child.emit('close')
    await rm(directory, { recursive: true, force: true })
  }
})

test('cancel watchdog ignores an absent process group and still kills the supervisor', { skip: process.platform === 'win32' }, async (context: TestContext): Promise<void> => {
  const { child, kills } = createSupervisor()
  const { session, directory } = await createSession(child)
  try {
    child.emit('message', { type: 'started', pid: 2_000_000_000 })
    const handle = createProcessHandle(session)
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const result = handle.cancel('watchdog-missing-group')
    context.mock.timers.tick(10_000)
    context.mock.timers.reset()
    assert.deepEqual(kills, ['SIGKILL'])
    child.emit('close')
    assert.equal((await result).cancellationReason, 'watchdog-missing-group')
  } finally {
    context.mock.timers.reset()
    child.emit('close')
    await rm(directory, { recursive: true, force: true })
  }
})
