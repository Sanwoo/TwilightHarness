/**
 * Module: capabilities/browser/browser-desktop-open
 * Responsibility: authenticated desktop browser session opening, authority guards and resume handoff.
 * Boundary: mutates only the injected owner map and browser session; Electron menu/dialog stays in browser-desktop.
 */
import type { TaskState } from '@workspace/shared/tasks'
import type { ConversationResources, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import { actorActivations } from '../../execution/agent/actor-activations.ts'
import { BrowserError, retainPausedBrowser } from './browser-error.ts'
import { browserHandoff, resumeBrowserTask, saveBrowserHandoff, watchBrowserAuthority } from './browser-handoff.ts'
import { createBrowserSession, type BrowserSession } from './browser-session.ts'
import type { BrowserDesktopResources } from './browser-desktop.ts'

/** Live ownership record for one authenticated browser context. */
export interface BrowserOwner {
  task: TaskState
  childId?: string | undefined
  resources: BrowserDesktopResources
  session: BrowserSession
  resume: () => Promise<void>
}

/** Shared desktop browser maps and menu notification hook. */
export interface BrowserDesktopRuntime {
  owners: Map<string, BrowserOwner>
  openings: Map<string, Promise<BrowserSession>>
  menuChanged: () => void
}

type BrowserOwnerBinding = Omit<BrowserOwner, 'session' | 'resume'>

/** Stable owner identity scoped to profile generation, project and conversation session. */
export const browserOwnerKey = (resources: Pick<ProfileScopeResources, 'scope'> & Pick<ConversationResources, 'conversations'>, task: TaskState, childId?: string): string => {
  const id = childId ? task.children.find((row) => row.id === childId)?.work?.agent.sessionId : (resources.conversations.find(task.taskId)?.id ?? task.agent?.sessionId)
  return `${resources.scope.scopeId}/${resources.scope.generation}/${task.projectId}/${id}`
}

const ownerBindingChanged = (resources: BrowserDesktopResources, owner: BrowserOwnerBinding, current: TaskState, child: TaskState['children'][number] | undefined): boolean =>
  current.version !== owner.task.version ||
  current.generation !== resources.scope.generation ||
  current.owner_device_id !== owner.task.owner_device_id ||
  current.attempt !== owner.task.attempt ||
  current.phase === 'cancelled' ||
  (!!owner.childId && (!child?.work || child.attempt !== owner.task.children.find((row) => row.id === owner.childId)?.attempt || child.phase === 'cancelled'))

const ownerPermissionsChanged = (resources: BrowserDesktopResources, project: ReturnType<BrowserDesktopResources['projectSnapshot']>, authorization: TaskState['authorization']): boolean =>
  !project?.permissions.browserAccess ||
  !project.permissions.fileAccess ||
  authorization?.browserAccess === false ||
  authorization?.fileAccess === false ||
  !resources.executionSettings().settings.browserEnabled

const guardBrowserOwner = async (resources: BrowserDesktopResources, owner: BrowserOwnerBinding, verify: () => Promise<void>): Promise<void> => {
  await verify()
  const current = resources.readTask(owner.task.taskId)
  const project = resources.projectSnapshot(current.projectId)
  const child = owner.childId ? current.children.find((row) => row.id === owner.childId) : undefined
  const authorization = child?.work?.subagent?.authorization ?? current.authorization
  if (ownerBindingChanged(resources, owner, current, child) || ownerPermissionsChanged(resources, project, authorization)) throw new BrowserError('Browser owner or local permission changed')
}

const attachBrowserAuthorityWatch = (runtime: BrowserDesktopRuntime, owner: BrowserOwnerBinding, guard: () => Promise<void>, session: BrowserSession): void => {
  const stop = watchBrowserAuthority(async (): Promise<void> => {
    if (session.diagnostics().closed) {
      stop()
      runtime.menuChanged()
      return
    }
    await guard().catch(async (error: unknown): Promise<void> => {
      if (!retainPausedBrowser(session.diagnostics().paused, error)) await session.close()
    })
  })
  const close = session.close
  session.close = async (): Promise<void> => {
    stop()
    await close()
    runtime.menuChanged()
  }
}

const resumeOwnerBrowser = async (runtime: BrowserDesktopRuntime, owner: BrowserOwnerBinding, session: BrowserSession, guard: () => Promise<void>): Promise<void> => {
  await guard()
  const current = owner.resources.readTask(owner.task.taskId)
  const handoff = browserHandoff(current, owner.childId)
  if (
    !handoff ||
    handoff.status !== 'waiting_human' ||
    handoff.actionState !== 'settled' ||
    current.tools.some((tool) => (tool.actorId ?? current.taskId) === (owner.childId ?? current.taskId) && !tool.result)
  )
    throw new BrowserError('Browser handoff is not ready')
  const observed = await session.resume()
  try {
    await resumeBrowserTask(owner.resources, current.taskId, handoff, observed)
  } catch (error: unknown) {
    await session.takeover()
    throw error
  }
  runtime.menuChanged()
}

const openOwnerSession = async (runtime: BrowserDesktopRuntime, owner: BrowserOwnerBinding, guard: () => Promise<void>, acquisition: AbortController, key: string): Promise<BrowserSession> => {
  await guard()
  const session = await createBrowserSession({
    signal: acquisition.signal,
    guard,
    accept: async (input, signal) => {
      await guard()
      return owner.resources.acceptBrowserImport(owner.task, input, owner.childId, signal)
    },
    handoff: (detail) => saveBrowserHandoff(owner.resources, owner.task, owner.childId, detail),
  })
  attachBrowserAuthorityWatch(runtime, owner, guard, session)
  const resume = (): Promise<void> => resumeOwnerBrowser(runtime, owner, session, guard)
  runtime.owners.set(key, Object.assign(owner, { session, resume }))
  if (owner.childId) actorActivations(owner.resources.scope).retainCleanup(owner.task, owner.childId, session.close)
  runtime.menuChanged()
  return session
}

/** Open or reuse one owner-scoped browser session with abortable handoff and authority guards. */
export const openDesktopBrowser = async (
  runtime: BrowserDesktopRuntime,
  resources: BrowserDesktopResources,
  task: TaskState,
  childId: string | undefined,
  verify: () => Promise<void>,
  signal: AbortSignal,
): Promise<BrowserSession> => {
  const key = browserOwnerKey(resources, task, childId)
  signal.throwIfAborted()
  const old = runtime.owners.get(key)
  if (old && !old.session.diagnostics().closed) {
    old.task = task
    old.childId = childId
    return old.session
  }
  const pending = runtime.openings.get(key)
  if (pending) return pending
  const owner: BrowserOwnerBinding = { resources, task, childId }
  const guard = (): Promise<void> => guardBrowserOwner(resources, owner, verify)
  const acquisition = new AbortController()
  const cancel = (): void => acquisition.abort()
  signal.addEventListener('abort', cancel, { once: true })
  const open = openOwnerSession(runtime, owner, guard, acquisition, key).finally((): void => {
    signal.removeEventListener('abort', cancel)
    runtime.openings.delete(key)
  })
  runtime.openings.set(key, open)
  return open
}
