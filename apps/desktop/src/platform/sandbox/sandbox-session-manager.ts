/**
 * Module: platform/sandbox/sandbox-session-manager
 * Responsibility: admit restricted launches, manage domain session leases and reclaim per-domain temp roots.
 * Boundary: main owns admission/session lifecycle; each worker owns one initialized SandboxManager and proxy.
 */
import { mkdir, realpath, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { ProcessLaunch, ProcessPolicy, SandboxSupport } from '@workspace/shared/capabilities'
import type { SandboxSessionRequest } from './sandbox-session-protocol.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'
import { buildSandboxInvocation } from './sandbox-command.ts'
import { mergeSessionPath } from './sandbox-executable.ts'
import { sandboxSessionKey } from './sandbox-policy.ts'
import { denialSignatures, failureSignatures, collectSupport } from './sandbox-support.ts'
import { SANDBOX_FAILURE_MESSAGE, unavailable } from './sandbox-session-errors.ts'
import { clearIdle, destroySession, ensureSession, scheduleIdle } from './sandbox-session-host.ts'
import { removeRoot, removeTempRootIfIdle, releaseTempRoot, retainTempRoot, tempRootFor } from './sandbox-temp-roots.ts'
import type { ConfineOptions, ConfinedProcess, SandboxOptions, SandboxState, Session } from './sandbox-session-types.ts'
import { sensitiveReadPaths } from './sensitive-paths.ts'

export type { ConfinedProcess, ConfineOptions, SandboxOptions } from './sandbox-session-types.ts'

const validateLaunchRoots = async (launch: ProcessLaunch): Promise<void> => {
  for (const root of [launch.cwd, launch.policy.workspaceRoot, ...launch.policy.additionalWritableRoots]) {
    if (!isAbsolute(root) || (await realpath(root)) !== resolve(root) || !(await stat(root)).isDirectory())
      throw new ToolExecutionError('SANDBOX_INVALID_ROOT', `Sandbox directories must be existing physical paths: ${root}`)
  }
}

const isPathInside = (root: string, candidate: string): boolean => {
  const relativePath = relative(resolve(root), resolve(candidate))
  return relativePath !== '' && relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)
}

const createRelease = (state: SandboxState, session: Session, wrapId: number): (() => Promise<void>) => {
  let released = false
  return async (): Promise<void> => {
    if (released) return
    released = true
    await requestCleanup(session, wrapId)
    session.leases = Math.max(0, session.leases - 1)
    if (session.leases !== 0) return
    if (session.failed) void destroySession(state, session)
    else scheduleIdle(state, session)
  }
}

const createSessionFailureSubscriber = (session: Session): ((listener: (error: ToolExecutionError) => void) => () => void) => {
  return (listener: (error: ToolExecutionError) => void): (() => void) => {
    if (session.failed) {
      listener(new ToolExecutionError('SANDBOX_SESSION_FAILED', SANDBOX_FAILURE_MESSAGE))
      return (): void => {}
    }
    session.failureListeners.add(listener)
    return (): void => {
      session.failureListeners.delete(listener)
    }
  }
}

const requestWrap = (state: SandboxState, session: Session, request: Extract<SandboxSessionRequest, { type: 'wrap' }>): Promise<string[]> =>
  new Promise((resolve, reject): void => {
    if (session.failed || session.closing || !session.initialized) {
      reject(unavailable(SANDBOX_FAILURE_MESSAGE))
      return
    }
    clearIdle(session)
    const timer = setTimeout((): void => {
      const pending = session.pending.get(request.id)
      if (!pending) return
      session.pending.delete(request.id)
      pending.reject(unavailable('Sandbox wrap request timed out'))
      scheduleIdle(state, session)
    }, state.wrapTimeoutMs)
    timer.unref?.()
    session.pending.set(request.id, { resolve, reject, timer })
    if (!session.child.connected) {
      clearTimeout(timer)
      session.pending.delete(request.id)
      reject(unavailable('Sandbox session host is not connected'))
      scheduleIdle(state, session)
      return
    }
    session.child.send(request, (error): void => {
      if (!error) return
      const pending = session.pending.get(request.id)
      if (!pending) return
      clearTimeout(pending.timer)
      session.pending.delete(request.id)
      pending.reject(unavailable(`Sandbox session host request failed: ${error.message}`))
      scheduleIdle(state, session)
    })
  })

const requestCleanup = (session: Session, id: number): Promise<void> =>
  new Promise((resolve): void => {
    if (session.failed || session.closing || !session.initialized || !session.child.connected) {
      resolve()
      return
    }
    const timer = setTimeout((): void => {
      session.pendingCleanups.delete(id)
      resolve()
    }, 5000)
    timer.unref?.()
    session.pendingCleanups.set(id, { resolve, timer })
    const request: SandboxSessionRequest = { type: 'cleanup', id }
    session.child.send(request, (error): void => {
      if (!error) return
      const pending = session.pendingCleanups.get(id)
      if (!pending) return
      clearTimeout(pending.timer)
      session.pendingCleanups.delete(id)
      pending.resolve()
    })
  })

const wrapLaunch = async (state: SandboxState, session: Session, launch: ProcessLaunch, privateTempDir: string | undefined, env: Record<string, string> | undefined): Promise<ConfinedProcess> => {
  if (!session.initialized || session.failed) throw unavailable(SANDBOX_FAILURE_MESSAGE)
  const invocation = buildSandboxInvocation(launch.executable, launch.args)
  const wrapId = session.nextId++
  const argv = await requestWrap(state, session, {
    type: 'wrap',
    id: wrapId,
    command: invocation.command,
    binShell: invocation.binShell,
    cwd: launch.cwd,
    ...(privateTempDir ? { privateTempDir } : {}),
    ...(env ? { env } : {}),
  })
  if (!argv.length) throw unavailable('Sandbox wrapper returned an empty argv')
  session.leases += 1
  const [executable, ...args] = argv
  return {
    executable: executable!,
    args,
    runner: 'sandbox-runtime',
    enforcement: process.platform === 'win32' ? 'partial' : 'full',
    denialSignatures: denialSignatures(),
    failureSignatures: failureSignatures(),
    release: createRelease(state, session, wrapId),
    onSessionFailure: createSessionFailureSubscriber(session),
  }
}

const confineWorkspaceWrite = async (state: SandboxState, launch: ProcessLaunch, nodePath: string, path: string, confineOptions: ConfineOptions): Promise<ConfinedProcess> => {
  const key = sandboxSessionKey(launch.policy)
  retainTempRoot(state, key)
  try {
    const sessionRoot = await tempRootFor(state, launch.policy)
    const privateTempDir = confineOptions.privateTempDir
    if (!privateTempDir || !isPathInside(sessionRoot, privateTempDir)) throw new ToolExecutionError('SANDBOX_INVALID_ROOT', 'Process temp directory must be inside the sandbox temp root')
    await mkdir(privateTempDir, { recursive: true, mode: 0o700 })
    const session = await ensureSession(state, launch.policy, nodePath, path, sessionRoot)
    const wrapped = await wrapLaunch(state, session, launch, privateTempDir, confineOptions.env)
    return wrapped
  } finally {
    releaseTempRoot(state, key)
    void removeTempRootIfIdle(state, key)
  }
}

const confineProcess = async (state: SandboxState, launch: ProcessLaunch, nodePath: string, _control: boolean, confineOptions: ConfineOptions): Promise<ConfinedProcess> => {
  if (launch.policy.mode === 'danger-full-access') return { runner: 'unrestricted', enforcement: 'none', executable: launch.executable, args: launch.args, denialSignatures: [], failureSignatures: [] }
  await validateLaunchRoots(launch)
  if (process.platform !== 'darwin' && process.platform !== 'linux' && process.platform !== 'win32') throw unavailable('platform is unsupported')
  const path = mergeSessionPath(confineOptions.path)
  if (launch.policy.mode === 'workspace-write') return confineWorkspaceWrite(state, launch, nodePath, path, confineOptions)
  const session = await ensureSession(state, launch.policy, nodePath, path, '')
  return wrapLaunch(state, session, launch, confineOptions.privateTempDir, confineOptions.env)
}

const closeSandboxWork = async (state: SandboxState): Promise<void> => {
  await Promise.allSettled([...state.sessions.values()].map((session) => destroySession(state, session)))
  const roots = [...state.tempRoots.values()]
  state.tempRoots.clear()
  state.tempRootUses.clear()
  await Promise.allSettled(roots.map(removeRoot))
}

const closeSandbox = (state: SandboxState): Promise<void> => {
  state.closed = true
  state.closeWork ??= closeSandboxWork(state)
  return state.closeWork
}

/** Main-side manager for one process host's sandbox sessions and per-domain temp roots. */
export const createSandbox = (options: SandboxOptions = {}) => {
  const home = options.home ?? homedir()
  const state: SandboxState = {
    idleTimeoutMs: options.idleTimeoutMs ?? 30_000,
    initTimeoutMs: options.initTimeoutMs ?? 120_000,
    wrapTimeoutMs: options.wrapTimeoutMs ?? 60_000,
    home,
    tempRootBase: options.tempRootBase ?? tmpdir(),
    sessionWorkerPath: options.sessionWorkerPath,
    builtinReadDenyPaths: sensitiveReadPaths(options.profileDirectory ?? '', home),
    sessions: new Map(),
    tempRoots: new Map(),
    tempRootUses: new Map(),
    closed: false,
    closeWork: undefined,
  }
  return {
    confine: (launch: ProcessLaunch, nodePath: string, control: boolean, confineOptions: ConfineOptions = {}): Promise<ConfinedProcess> =>
      confineProcess(state, launch, nodePath, control, confineOptions),
    support: (): Promise<SandboxSupport> => collectSupport(),
    tempRoot: (policy: ProcessPolicy): Promise<string> => tempRootFor(state, policy),
    close: (): Promise<void> => closeSandbox(state),
  }
}
