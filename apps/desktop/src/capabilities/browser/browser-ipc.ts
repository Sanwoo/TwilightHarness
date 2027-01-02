import { type BrowserScope, type BrowserView, browserMethods } from '@workspace/shared/capabilities'
import type { TaskState } from '@workspace/shared/tasks'
import { ipcMain, type BrowserWindow } from 'electron'

import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { PluginRuntime, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { resourceTaskIds, resourceToolFacts } from '../../resources/resource-service.ts'
import { readConversationTask } from '../../sessions/history-pin.ts'
import { desktopBrowserOwner, emptyBrowserView, type BrowserDesktopResources } from './browser-desktop.ts'
import type { BrowserExecution } from './browser-session.ts'

type BrowserIpcResources = BrowserDesktopResources & Pick<PluginRuntime, 'builtin'> & Pick<WorkspaceResources, 'importChatImages'>

const browserAuthorization = (resources: BrowserIpcResources, input: BrowserScope): TaskState['authorization'] => {
  const task = readConversationTask(resources, { ...input, taskId: input.taskId }).task
  const childId = input.owner && input.owner !== task.taskId ? input.owner : undefined
  return childId ? (task.children.find((child) => child.id === childId)?.work?.subagent?.authorization ?? task.authorization) : task.authorization
}

const browserFileAccess = (resources: BrowserIpcResources, input: BrowserScope): boolean =>
  !!resources.projectSnapshot(input.projectId)?.permissions.fileAccess && browserAuthorization(resources, input)?.fileAccess !== false

/** Reuse the tool broker's committed facts for history entries; persisted page refs never recreate a live browser. */
const browserHistory = (resources: BrowserIpcResources, input: BrowserScope): Pick<BrowserView, 'screenshots' | 'downloads'> => {
  const screenshots = new Map<string, BrowserView['screenshots'][number]>()
  const downloads = new Map<string, BrowserView['downloads'][number]>()
  for (const taskId of resourceTaskIds(resources, input)) {
    if (!resources.findTask(taskId)) continue
    const task = readConversationTask(resources, { ...input, taskId }).task
    for (const tool of resourceToolFacts(resources, task)) {
      if ((tool.actorId ?? taskId) !== (input.owner ?? taskId) || !('downloads' in tool.value)) continue
      const observed = tool.value
      if (observed.screenshot) screenshots.set(observed.screenshot.fileId, observed.screenshot)
      observed.downloads.forEach((file) => downloads.set(file.id, file))
    }
  }
  return { screenshots: [...screenshots.values()].slice(-20), downloads: [...downloads.values()].slice(-100) }
}

/** Native controls address an already-owned browser; they cannot launch arbitrary profiles or execute scripts. */
export const registerBrowserIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.method(browserMethods.getBrowserView, (input) =>
    controller.use((resources) => {
      resourceTaskIds(resources, input)
      if (!browserFileAccess(resources, input)) return emptyBrowserView()
      return desktopBrowserOwner(resources, input)?.session.view() ?? { ...emptyBrowserView(), ...browserHistory(resources, input) }
    }),
  )
  registration.method(browserMethods.getBrowserImage, (input) =>
    controller.use((resources) => {
      resourceTaskIds(resources, input)
      if (!browserFileAccess(resources, input)) throw new Error('截图授权不可用。')
      const current = desktopBrowserOwner(resources, input)?.session.view().screenshots ?? []
      const image = [...current, ...browserHistory(resources, input).screenshots].find((image) => image.fileId === input.id)
      if (!image) throw new Error('此会话未提供该截图。')
      const stored = resources.readImageAttachment(input.projectId, image)
      return { mediaType: stored.mediaType, data: stored.data.toString('base64') }
    }),
  )
  registration.method(browserMethods.controlBrowser, (input) =>
    controller.use(async (resources) => {
      resourceTaskIds(resources, input)
      const owner = desktopBrowserOwner(resources, input)
      if (!owner) throw new Error('浏览器不可用；请在新操作前重新观察。')
      if (input.action === 'close') await owner.session.close()
      else if (input.action === 'takeover') await owner.session.takeover()
      else if (input.action === 'resume') await owner.resume()
      else {
        const tab = owner.session.view().tabs.find((tab) => tab.active)
        if (!tab) throw new Error('请先观察浏览器页面。')
        const execution: BrowserExecution = {
          signal: new AbortController().signal,
          guard: async (): Promise<void> => {
            await controller.verify()
            if (!browserFileAccess(resources, input) || !resources.executionSettings().settings.browserEnabled) throw new Error('浏览器设置已关闭或文件访问不可用。')
          },
          saveImages: async (images) => (await resources.importChatImages({ ...resources.scope, projectId: input.projectId }, images)).map((file) => file.image!),
        }
        const observed = await owner.session.execute({ action: 'observe', page: tab.page }, execution)
        if (observed.status === 'observed') await owner.session.execute({ action: 'screenshot', page: observed.page, observation: observed.observation }, execution)
      }
      return owner.session.view()
    }),
  )
  return registration.dispose
}
