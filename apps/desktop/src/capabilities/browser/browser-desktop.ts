import type { BrowserScope, BrowserView } from '@workspace/shared/capabilities'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskState } from '@workspace/shared/tasks'
import type { MenuItemConstructorOptions } from 'electron'
import type { TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import { BrowserError } from './browser-error.ts'
import { browserHandoff, saveBrowserHandoff } from './browser-handoff.ts'
import type { BrowserSession } from './browser-session.ts'
import { browserOwnerKey, openDesktopBrowser, type BrowserOwner } from './browser-desktop-open.ts'

export type BrowserDesktopResources = PiResources & Pick<TaskApi, 'listTasks'> & Pick<WorkspaceResources, 'acceptBrowserImport'>

const owners = new Map<string, BrowserOwner>()
const openings = new Map<string, Promise<BrowserSession>>()
let menuChanged = (): void => {}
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
export const closeDesktopBrowserSession = async (resources: BrowserDesktopResources, task: TaskState, childId?: string): Promise<void> => {
  const key = browserOwnerKey(resources, task, childId)
  await openings.get(key)?.catch((): void => {})
  const owner = owners.get(key)
  if (!owner) return
  owner.task = task
  owner.childId = childId
  await owner.session.close()
}

/** A continuous Session retains its context across Turns; task bindings are refreshed on every call. */
export const createDesktopBrowser = async (
  resources: BrowserDesktopResources,
  task: TaskState,
  childId: string | undefined,
  verify: () => Promise<void>,
  signal: AbortSignal,
): Promise<BrowserSession> => openDesktopBrowser({ owners, openings, menuChanged: () => menuChanged() }, resources, task, childId, verify, signal)

/** A cold start records loss only. It never launches a browser or replays navigation or input. */
export const restoreDesktopBrowser = async (resources: BrowserDesktopResources): Promise<void> => {
  for (const task of resources.listTasks()) {
    for (const childId of [undefined, ...task.children.filter((child) => child.work?.browser).map((child) => child.id)]) {
      const handoff = browserHandoff(task, childId)
      if (!handoff || owners.has(browserOwnerKey(resources, task, childId))) continue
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
export const desktopBrowserOwner = (resources: BrowserDesktopResources, input: BrowserScope): BrowserOwner | undefined => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new BrowserError('Browser resource Session mismatch')
  const conversation = resources.conversations.find(input.taskId)
  if (conversation?.id !== input.conversationId) return undefined
  const task = resources.readTask(input.taskId)
  if (task.projectId !== input.projectId) throw new BrowserError('Browser project mismatch')
  const childId = input.owner && input.owner !== task.taskId ? input.owner : undefined
  if (childId && !task.children.some((child) => child.id === childId)) throw new BrowserError('Browser owner unavailable')
  const owner = owners.get(browserOwnerKey(resources, task, childId))
  const latestId = conversation.latestTaskId
  if (owner && !childId && latestId) owner.task = resources.readTask(latestId)
  return owner
}
export const emptyBrowserView = (): BrowserView => ({ available: false, actionState: 'settled', paused: false, busy: false, reason: 'session_lost', tabs: [], downloads: [], screenshots: [] })
