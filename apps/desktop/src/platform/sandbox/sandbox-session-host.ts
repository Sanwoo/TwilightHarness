/**
 * Module: platform/sandbox/sandbox-session-host
 * Responsibility: own one sandbox session host process: init, wrap RPC, cleanup, leases and failure teardown.
 * Boundary: main-side session transport only; policy translation and confinement admission stay outside.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { ProcessPolicy } from '@workspace/shared/capabilities'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { unpackedPath } from '../../storage/asar-path.ts'
import { workerResources } from '../resources/packaged-resources.ts'
import { sandboxSessionKey } from './sandbox-policy.ts'
import { sessionEnvironment } from './sandbox-support.ts'
import { SANDBOX_FAILURE_MESSAGE, sanitizeDetail, unavailable } from './sandbox-session-errors.ts'
import { parseSandboxSessionResponse, type SandboxSessionRequest, type SandboxSessionResponse } from './sandbox-session-protocol.ts'
import { killSessionGroup, killSessionTree } from './sandbox-session-process.ts'
import { removeTempRootIfIdle } from './sandbox-temp-roots.ts'
import type { SandboxState, Session } from './sandbox-session-types.ts'

const workerEntry = (state: SandboxState): string => state.sessionWorkerPath ?? unpackedPath(fileURLToPath(new URL(`../../${workerResources.sandboxSession.file}`, import.meta.url)))

const createSessionHost = (child: ChildProcess): Session => {
  const session: Session = {
    key: '',
    child,
    tempRoot: '',
    initialized: false,
    failed: false,
    closing: false,
    destroying: undefined,
    leases: 0,
    idleTimer: undefined,
    nextId: 1,
    pending: new Map(),
    pendingCleanups: new Map(),
    failureListeners: new Set(),
    init: Promise.withResolvers<void>(),
    exited: Promise.resolve(),
    markExited: (): void => {},
    stderr: '',
  }
  session.exited = new Promise((resolve): void => {
    session.markExited = resolve
  })
  return session
}

export const clearIdle = (session: Session): void => {
  if (session.idleTimer) clearTimeout(session.idleTimer)
  session.idleTimer = undefined
}

const notifyFailure = (session: Session, error: ToolExecutionError): void => {
  const listeners = [...session.failureListeners]
  session.failureListeners.clear()
  for (const listener of listeners) listener(error)
}

const rejectPending = (session: Session, error: ToolExecutionError): void => {
  for (const pending of session.pending.values()) {
    clearTimeout(pending.timer)
    pending.reject(error)
  }
  session.pending.clear()
  for (const pending of session.pendingCleanups.values()) {
    clearTimeout(pending.timer)
    pending.resolve()
  }
  session.pendingCleanups.clear()
}

export const failSession = (state: SandboxState, session: Session, reason: string): void => {
  if (session.failed) return
  session.failed = true
  session.closing = true
  clearIdle(session)
  if (session.key && state.sessions.get(session.key) === session) state.sessions.delete(session.key)
  const initError = unavailable(sanitizeDetail(reason || session.stderr))
  session.init.reject(initError)
  rejectPending(session, initError)
  notifyFailure(session, new ToolExecutionError('SANDBOX_SESSION_FAILED', SANDBOX_FAILURE_MESSAGE))
  if (session.child.exitCode === null && !session.child.killed) killSessionTree(session.child)
  void removeTempRootIfIdle(state, session.key)
}

export const scheduleIdle = (state: SandboxState, session: Session): void => {
  clearIdle(session)
  if (state.closed || session.failed || session.closing || session.leases > 0 || session.pending.size > 0) return
  session.idleTimer = setTimeout((): void => {
    session.idleTimer = undefined
    if (!state.closed && !session.failed && !session.closing && session.leases === 0 && session.pending.size === 0) void destroySession(state, session)
  }, state.idleTimeoutMs)
  session.idleTimer.unref?.()
}

const waitForExit = async (session: Session, timeoutMs: number): Promise<void> => {
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      session.exited,
      new Promise<void>((resolve): void => {
        timer = setTimeout(resolve, timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const destroySessionChild = async (session: Session): Promise<void> => {
  const running = session.child.exitCode === null
  if (running) {
    if (session.child.connected) {
      const request: SandboxSessionRequest = { type: 'shutdown' }
      session.child.send(request, (): void => {})
    }
    await waitForExit(session, 5000)
    if (session.child.exitCode === null) {
      killSessionTree(session.child)
      await waitForExit(session, 1000)
    }
  }
  // A clean host exit can still leave bridged helpers in its detached process group.
  if (running) killSessionGroup(session.child)
}

const rejectDestroyedSession = (session: Session): void => {
  if (session.failed) return
  const error = new ToolExecutionError('SANDBOX_SESSION_FAILED', SANDBOX_FAILURE_MESSAGE)
  if (!session.initialized) session.init.reject(unavailable('Sandbox host is closed'))
  if (session.leases > 0 || session.pending.size > 0) {
    rejectPending(session, error)
    notifyFailure(session, error)
  }
}

const destroySessionWork = async (state: SandboxState, session: Session): Promise<void> => {
  try {
    await destroySessionChild(session)
  } catch {
    // Teardown remains best-effort; the session has already been detached from the domain map.
  } finally {
    await removeTempRootIfIdle(state, session.key)
  }
}

export const destroySession = (state: SandboxState, session: Session): Promise<void> => {
  if (session.destroying) return session.destroying
  session.closing = true
  clearIdle(session)
  if (session.key && state.sessions.get(session.key) === session) state.sessions.delete(session.key)
  rejectDestroyedSession(session)
  session.destroying = destroySessionWork(state, session)
  return session.destroying
}

const settleCleanup = (session: Session, id: number): void => {
  const cleanup = session.pendingCleanups.get(id)
  if (!cleanup) return
  clearTimeout(cleanup.timer)
  session.pendingCleanups.delete(id)
  cleanup.resolve()
}

const resolveWrapMessage = (state: SandboxState, session: Session, message: Extract<SandboxSessionResponse, { type: 'wrapped' | 'error' }>): void => {
  const pending = session.pending.get(message.id)
  if (!pending) {
    settleCleanup(session, message.id)
    return
  }
  clearTimeout(pending.timer)
  session.pending.delete(message.id)
  if (message.type === 'wrapped') {
    pending.resolve(message.argv)
    return
  }
  pending.reject(unavailable(message.message))
  if (session.leases === 0 && session.pending.size === 0) scheduleIdle(state, session)
}

const handleMessage = (state: SandboxState, session: Session, raw: unknown): void => {
  if (session.failed || session.closing) return
  const message = parseSandboxSessionResponse(raw)
  if (!message) {
    failSession(state, session, 'Sandbox session host returned an invalid response')
    return
  }
  if (message.type === 'ready') {
    if (session.initialized) failSession(state, session, 'Sandbox session host initialized twice')
    else {
      session.initialized = true
      session.init.resolve()
    }
    return
  }
  if (message.type === 'fatal') {
    failSession(state, session, message.message || session.stderr || 'Sandbox session host reported a fatal error')
    return
  }
  if (message.type === 'cleaned') {
    settleCleanup(session, message.id)
    return
  }
  resolveWrapMessage(state, session, message)
}

const attachSessionProcess = (state: SandboxState, session: Session): void => {
  const child = session.child
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (text: string): void => {
    session.stderr = `${session.stderr}${text}`.slice(-4000)
  })
  child.on('message', (message: unknown): void => {
    handleMessage(state, session, message)
  })
  child.once('error', (error: NodeJS.ErrnoException): void => {
    failSession(state, session, `Sandbox session host could not start: ${error.message}`)
  })
  child.once('exit', (code, signal): void => {
    session.markExited()
    killSessionGroup(child)
    if (!session.closing && !session.failed) failSession(state, session, `Sandbox session host exited (${code ?? signal ?? 'unknown'})`)
  })
  child.once('exit', (): void => {
    if (!session.initialized && !session.failed && !session.closing) failSession(state, session, session.stderr || 'Sandbox session host exited during initialization')
  })
}

const spawnSession = (state: SandboxState, key: string, policy: ProcessPolicy, sessionTempRoot: string, nodePath: string, path: string): Session => {
  let child: ChildProcess
  try {
    child = spawn(nodePath, [workerEntry(state)], {
      cwd: tmpdir(),
      env: sessionEnvironment(state.home),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    })
  } catch (error: unknown) {
    throw unavailable(error instanceof Error ? error.message : String(error))
  }
  const session = createSessionHost(child)
  session.key = key
  session.tempRoot = sessionTempRoot
  attachSessionProcess(state, session)
  state.sessions.set(key, session)
  const request: SandboxSessionRequest = { type: 'init', policy, sessionTempRoot, path, home: state.home, builtinReadDenyPaths: state.builtinReadDenyPaths }
  const sendInit = (): void => {
    if (session.failed || session.closing) return
    if (!child.connected) {
      failSession(state, session, 'Sandbox session host channel is unavailable')
      return
    }
    child.send(request, (error): void => {
      if (error) failSession(state, session, `Sandbox session host request failed: ${error.message}`)
    })
  }
  child.once('spawn', sendInit)
  return session
}

export const ensureSession = async (state: SandboxState, policy: ProcessPolicy, nodePath: string, path: string, sessionTempRoot: string): Promise<Session> => {
  if (state.closed) throw new ToolExecutionError('SANDBOX_UNAVAILABLE', 'Sandbox host is closed; restricted execution was refused')
  const key = sandboxSessionKey(policy)
  const existing = state.sessions.get(key)
  if (existing && !existing.failed && !existing.closing) {
    await existing.init.promise
    return existing
  }
  const session = spawnSession(state, key, policy, sessionTempRoot, nodePath, path)
  const timeout = setTimeout((): void => {
    if (!session.initialized && !session.failed) failSession(state, session, 'Sandbox runtime initialization timed out')
  }, state.initTimeoutMs)
  timeout.unref?.()
  try {
    await session.init.promise
  } catch (error: unknown) {
    if (error instanceof ToolExecutionError) throw error
    throw unavailable(error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timeout)
  }
  return session
}
