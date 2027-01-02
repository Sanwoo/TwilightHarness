import { TeamError, teamChannels, teamMethods } from '@workspace/shared/tasks'
import { ipcMain, type BrowserWindow } from 'electron'
import { isTrustedDocument } from '../platform/electron/window-policy.ts'
import type { ProfileController } from '../kernel/contracts/controller.ts'
import { SubagentError } from '../execution/agent/subagent-host.ts'
import { createIpcRegistration } from '../platform/ipc/ipc-registration.ts'
import { LocalOperationError, localErrorMessage } from '../storage/local-error.ts'
import { teamHost, type TeamHost } from './agent-team.ts'

export const registerTeamIpc = (controller: ProfileController, window: BrowserWindow, url: string, options: { allowFakeModel?: boolean } = {}): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url, {
    fallback: '团队操作失败，请检查项目权限、团队状态或本机存储后重试。',
    message: (error) =>
      error instanceof TeamError || error instanceof SubagentError ? `${error.code}: ${error.message}` : localErrorMessage(error, '团队操作失败，请检查项目权限、团队状态或本机存储后重试。'),
    preserveCause: true,
  })
  let current: TeamHost | undefined
  let unsubscribe: (() => void) | undefined
  const publish = (): void => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url)) window.webContents.send(teamChannels.changed)
  }
  registration.method(teamMethods.getTeam, (input) =>
    controller.use(async (resources) => {
      resources.assertScope(input)
      const identity = resources.conversations.identities().find((entry) => entry.id === input.conversationId && entry.projectId === input.projectId)
      if (!identity) throw new LocalOperationError('团队会话不存在或不属于当前项目，请刷新团队后重试。')
      const host = teamHost(resources)
      if (current !== host) {
        unsubscribe?.()
        current = host
        unsubscribe = host.subscribe(publish)
      }
      return host.read(resources.readTask(identity.latestTaskId))
    }),
  )
  registration.method(teamMethods.actOnTeam, (input) =>
    controller.use(async (resources) => {
      resources.assertScope(input)
      const identity = resources.conversations.identities().find((entry) => entry.id === input.conversationId && entry.projectId === input.projectId)
      if (!identity) throw new LocalOperationError('团队会话不存在或不属于当前项目，请刷新团队后重试。')
      const task = resources.readTask(identity.latestTaskId)
      if (task.agent?.mode === 'fake' && options.allowFakeModel !== true) throw new LocalOperationError('演示会话仅用于开发与测试，不能继续执行。')
      return teamHost(resources).act(task, input.action)
    }),
  )
  return () => {
    registration.dispose()
    unsubscribe?.()
  }
}
