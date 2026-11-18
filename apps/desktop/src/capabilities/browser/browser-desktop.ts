import type { BrowserScope, BrowserView, LocalScopeInput, TaskState } from '@workspace/shared'
import type { MenuItemConstructorOptions } from 'electron'
import type { ProfileResources } from '../../app/profile-resources.ts'
import { actorActivations } from '../../execution/agent/actor-activations.ts'
import { BrowserError, retainPausedBrowser } from './browser-error.ts'
import { browserHandoff, resumeBrowserTask, saveBrowserHandoff, watchBrowserAuthority } from './browser-handoff.ts'
import { createBrowserSession, type BrowserSession } from './browser-session.ts'

interface BrowserOwner {
  task: TaskState
  childId?: string
  resources: ProfileResources
  session: BrowserSession
  resume: () => Promise<void>
}
const owners = new Map<string, BrowserOwner>()
const openings = new Map<string, Promise<BrowserSession>>()
let menuChanged = (): void => {}
const ownerKey = (resources: Pick<ProfileResources, 'scope' | 'conversations'>, task: TaskState, childId?: string): string => {
  const id = childId ? task.children.find((row) => row.id === childId)?.work?.agent.sessionId : (resources.conversations.find(task.taskId)?.id ?? task.agent?.sessionId)
  return `${resources.scope.scopeId}/${resources.scope.generation}/${task.projectId}/${id}`
}
export const onBrowserMenuChange = (listener: () => void): void => {
  menuChanged = listener
}
export const desktopBrowserMenu = (): MenuItemConstructorOptions[] =>
  [...owners.values()].map((owner) => ({
    label: `${owner.resources.projectSnapshot(owner.task.projectId)?.name ?? ''} / ${owner.childId ?? owner.task.conversation?.id ?? owner.task.taskId}`,
    submenu: [
      {
        label: '暂停并接管浏览器',
        enabled: !owner.session.diagnostics().closed,
        click: (): void => {
          void owner.session.takeover().catch(showFailure)
        },
      },
      {
        label: '交还控制',
        enabled: owner.session.diagnostics().paused && !owner.session.diagnostics().closed,
        click: (): void => {
          void owner.resume().catch(showFailure)
        },
      },
    ],
  }))
const showFailure = (error: unknown): void => {
  void import('electron').then(({ dialog }) => dialog.showErrorBox('浏览器保持暂停', error instanceof BrowserError ? error.message : '交接或权限核验失败，请检查本机会话。'))
}

/** Account changes, disabling the setting and exit drain both opening and retained contexts. */
export const closeDesktopBrowser = async (scope?: LocalScopeInput): Promise<void> => {
  await Promise.allSettled([...openings.values()])
  const selected = [...owners].filter(([, owner]) => !scope || (owner.resources.scope.scopeId === scope.scopeId && owner.resources.scope.generation === scope.generation))
  await Promise.all(
    selected.map(async ([key, owner]): Promise<void> => {
      await owner.session.close()
      owners.delete(key)
    }),
  )
  menuChanged()
}

/** Stop disposes this Session even when the current Turn has not called a browser tool yet. */
export const closeDesktopBrowserSession = async (resources: ProfileResources, task: TaskState, childId?: string): Promise<void> => {
  const key = ownerKey(resources, task, childId)
  await openings.get(key)?.catch((): void => {})
  const owner = owners.get(key)
  if (!owner) return
  owner.task = task
  owner.childId = childId
  await owner.session.close()
}

/** A continuous Session retains its context across Turns; task bindings are refreshed on every call. */
export const createDesktopBrowser = async (resources: ProfileResources, task: TaskState, childId: string | undefined, verify: () => Promise<void>, signal: AbortSignal): Promise<BrowserSession> => {
  const key = ownerKey(resources, task, childId)
  signal.throwIfAborted()
  const old = owners.get(key)
  if (old && !old.session.diagnostics().closed) {
    old.task = task
    old.childId = childId
    return old.session
  }
  const pending = openings.get(key)
  if (pending) return pending
  const owner: Omit<BrowserOwner, 'session' | 'resume'> = { resources, task, childId }
  const guard = async (): Promise<void> => {
    await verify()
    const current = resources.readTask(owner.task.taskId)
    const project = resources.projectSnapshot(current.projectId)
    const child = owner.childId ? current.children.find((row) => row.id === owner.childId) : undefined
    const authorization = child?.work?.subagent?.authorization ?? current.authorization
    if (
      current.version !== owner.task.version ||
      current.generation !== resources.scope.generation ||
      current.owner_device_id !== owner.task.owner_device_id ||
      current.attempt !== owner.task.attempt ||
      current.phase === 'cancelled' ||
      (owner.childId && (!child?.work || child.attempt !== owner.task.children.find((row) => row.id === owner.childId)?.attempt || child.phase === 'cancelled')) ||
      !project?.permissions.browserAccess ||
      !project.permissions.fileAccess ||
      authorization?.browserAccess === false ||
      authorization?.fileAccess === false ||
      !resources.executionSettings().settings.browserEnabled
    )
      throw new BrowserError('Browser owner or local permission changed')
  }
  const acquisition = new AbortController()
  const cancel = (): void => acquisition.abort()
  signal.addEventListener('abort', cancel, { once: true })
  const open = (async (): Promise<BrowserSession> => {
    await guard()
    const session = await createBrowserSession({
      signal: acquisition.signal,
      guard,
      accept: async (input, signal) => {
        await guard()
        return resources.acceptBrowserImport(owner.task, input, owner.childId, signal)
      },
      handoff: (detail) => saveBrowserHandoff(resources, owner.task, owner.childId, detail),
    })
    const stop = watchBrowserAuthority(async (): Promise<void> => {
      if (session.diagnostics().closed) {
        stop()
        menuChanged()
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
      menuChanged()
    }
    const resume = async (): Promise<void> => {
      await guard()
      const current = resources.readTask(owner.task.taskId)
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
        await resumeBrowserTask(resources, current.taskId, handoff, observed)
      } catch (error: unknown) {
        await session.takeover()
        throw error
      }
      menuChanged()
    }
    owners.set(key, Object.assign(owner, { session, resume }))
    if (childId) actorActivations(resources.scope).retainCleanup(task, childId, session.close)
    menuChanged()
    return session
  })().finally((): void => {
    signal.removeEventListener('abort', cancel)
    openings.delete(key)
  })
  openings.set(key, open)
  return open
}

/** A cold start records loss only. It never launches a browser or replays navigation or input. */
export const restoreDesktopBrowser = async (resources: ProfileResources): Promise<void> => {
  for (const task of resources.listTasks()) {
    for (const childId of [undefined, ...task.children.filter((child) => child.work?.browser).map((child) => child.id)]) {
      const handoff = browserHandoff(task, childId)
      if (!handoff || owners.has(ownerKey(resources, task, childId))) continue
      await saveBrowserHandoff(resources, task, childId, {
        ...handoff,
        status: 'requires_review',
        reason: 'session_lost',
        actionState: task.tools.some((tool) => (tool.actorId ?? task.taskId) === (childId ?? task.taskId) && !tool.result) ? 'unknown' : handoff.actionState,
      })
    }
  }
}

/** Resource operations can address only this authenticated conversation's already-owned context. */
export const desktopBrowserOwner = (resources: ProfileResources, input: BrowserScope): BrowserOwner | undefined => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new BrowserError('Browser resource Session mismatch')
  if (resources.conversations.find(input.taskId)?.id !== input.conversationId) return undefined
  const task = resources.readTask(input.taskId)
  if (task.projectId !== input.projectId) throw new BrowserError('Browser project mismatch')
  const childId = input.owner && input.owner !== task.taskId ? input.owner : undefined
  if (childId && !task.children.some((child) => child.id === childId)) throw new BrowserError('Browser owner unavailable')
  const owner = owners.get(ownerKey(resources, task, childId))
  const latestId = resources.conversations.find(input.taskId)?.latestTaskId
  if (owner && !childId && latestId) owner.task = resources.readTask(latestId)
  return owner
}
export const emptyBrowserView = (): BrowserView => ({ available: false, actionState: 'settled', paused: false, busy: false, reason: 'session_lost', tabs: [], downloads: [], screenshots: [] })
