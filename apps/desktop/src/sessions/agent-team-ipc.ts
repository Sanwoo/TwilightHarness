import { ipcMain, type BrowserWindow } from 'electron'
import { TeamError, teamChannels, TeamAddressSchema, TeamActionInput, TeamViewSchema, TeamReceiptSchema, parseDto } from '@workspace/shared'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import { teamHost, type TeamHost } from './agent-team.ts'
import { SubagentError } from '../execution/agent/subagent-host.ts'
import { localErrorMessage } from '../storage/local-error.ts'
import { isTrustedDocument } from '../app/policy.ts'

export const registerTeamIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  let current: TeamHost | undefined
  let unsubscribe: (() => void) | undefined
  const publish = (): void => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedDocument(window.webContents.getURL(), url)) window.webContents.send(teamChannels.changed)
  }
  const checked = async <T>(action: () => Promise<T>): Promise<T> => {
    try {
      return await action()
    } catch (error: unknown) {
      const message =
        error instanceof TeamError || error instanceof SubagentError ? `${error.code}: ${error.message}` : localErrorMessage(error, '团队操作未确认，请刷新并核对本机 Session、权限和存储。')
      throw new Error(message, { cause: error })
    }
  }
  registration.input(teamChannels.read, TeamAddressSchema, (input) =>
    checked(() =>
      controller.use(async (resources) => {
        resources.loadPreferences(input)
        const identity = resources.conversations.identities().find((entry) => entry.id === input.conversationId && entry.projectId === input.projectId)
        if (!identity) throw new Error('团队 Session 不存在或不属于此项目。')
        const host = teamHost(resources)
        if (current !== host) {
          unsubscribe?.()
          current = host
          unsubscribe = host.subscribe(publish)
        }
        return parseDto(TeamViewSchema, await host.read(resources.readTask(identity.latestTaskId)))
      }),
    ),
  )
  registration.input(teamChannels.act, TeamActionInput, (input) =>
    checked(() =>
      controller.use(async (resources) => {
        resources.loadPreferences(input)
        const identity = resources.conversations.identities().find((entry) => entry.id === input.conversationId && entry.projectId === input.projectId)
        if (!identity) throw new Error('团队 Session 不存在或不属于此项目。')
        return parseDto(TeamReceiptSchema, await teamHost(resources).act(resources.readTask(identity.latestTaskId), input.action))
      }),
    ),
  )
  return () => {
    registration.dispose()
    unsubscribe?.()
  }
}
