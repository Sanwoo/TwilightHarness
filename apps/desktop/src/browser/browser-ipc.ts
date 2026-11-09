import { browserMethodChannels, browserInputs, browserOutputs, type BrowserScope, type BrowserView, parseDto } from '@workspace/shared'
import { ipcMain, type BrowserWindow } from 'electron'

import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import { desktopBrowserOwner, emptyBrowserView } from './browser-desktop.ts'
import { readConversationTask } from '../sessions/history-pin.ts'
import { resourceTaskIds, resourceToolFacts } from '../resources/workspace/resource-workspace.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import type { BrowserExecution } from './browser-session.ts'

/** Reuse B07's committed facts for history entries; persisted page refs never recreate a live browser. */
const browserHistory = (resources: ProfileResources, input: BrowserScope): Pick<BrowserView, 'screenshots' | 'downloads'> => {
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
  registration.input(browserMethodChannels.getBrowserView, browserInputs.getBrowserView, (input) =>
    controller.use((resources) => {
      resourceTaskIds(resources, input)
      const project = resources.projectSnapshot(input.projectId)
      if (!project?.permissions.browserAccess || !project.permissions.fileAccess) return emptyBrowserView()
      return parseDto(browserOutputs.getBrowserView, desktopBrowserOwner(resources, input)?.session.view() ?? { ...emptyBrowserView(), ...browserHistory(resources, input) })
    }),
  )
  registration.input(browserMethodChannels.getBrowserImage, browserInputs.getBrowserImage, (input) =>
    controller.use((resources) => {
      resourceTaskIds(resources, input)
      const project = resources.projectSnapshot(input.projectId)
      if (!project?.permissions.fileAccess || !project.permissions.browserAccess) throw new Error('截图授权不可用。')
      const current = desktopBrowserOwner(resources, input)?.session.view().screenshots ?? []
      const image = [...current, ...browserHistory(resources, input).screenshots].find((image) => image.fileId === input.id)
      if (!image) throw new Error('此会话未提供该截图。')
      const stored = resources.readImageAttachment(input.projectId, image)
      return parseDto(browserOutputs.getBrowserImage, { mediaType: stored.mediaType, data: stored.data.toString('base64') })
    }),
  )
  registration.input(browserMethodChannels.controlBrowser, browserInputs.controlBrowser, (input) =>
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
            const project = resources.projectSnapshot(input.projectId)
            if (!project?.permissions.browserAccess || !project.permissions.fileAccess || !resources.executionSettings().settings.browserEnabled) throw new Error('浏览器授权已撤销。')
          },
          saveImages: async (images) => (await resources.importChatImages({ ...resources.scope, projectId: input.projectId }, images)).map((file) => file.image!),
        }
        const observed = await owner.session.execute({ action: 'observe', page: tab.page }, execution)
        if (observed.status === 'observed') await owner.session.execute({ action: 'screenshot', page: observed.page, observation: observed.observation }, execution)
      }
      return parseDto(browserOutputs.controlBrowser, owner.session.view())
    }),
  )
  return registration.dispose
}
