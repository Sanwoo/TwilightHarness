import type { LocalScopeInput } from '@workspace/shared/shell'
import { scheduleMethods } from '@workspace/shared/schedules'
import { ipcMain, type BrowserWindow } from 'electron'

import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { ConversationResources, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { createScheduleGuarded, updateScheduleGuarded } from '../../app/privileged-actions/index.ts'

type ScheduleIpcResources = Pick<ProfileScopeResources, 'assertScope' | 'projectSnapshot'> & Pick<ConversationResources, 'conversations'>

const authorize = (resources: ScheduleIpcResources, input: LocalScopeInput & { projectId?: string; sessionId?: string }): void => {
  resources.assertScope(input)
  if (input.projectId && !resources.projectSnapshot(input.projectId)) throw new Error('项目不可用。')
  if (input.sessionId && !resources.conversations.identities().some((row) => row.id === input.sessionId && (!input.projectId || row.projectId === input.projectId))) throw new Error('会话不可用。')
}

export const registerScheduleIpc = (controller: ProfileController, window: BrowserWindow, url: string, trusted: TrustedConfirmation, options: { allowFakeModel?: boolean } = {}): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.method(scheduleMethods.getSchedules, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.list(input)
    }),
  )
  registration.method(scheduleMethods.createSchedule, (input) => createScheduleGuarded(controller, trusted, input, options))
  registration.method(scheduleMethods.updateSchedule, (input) => updateScheduleGuarded(controller, trusted, input, options))
  registration.method(scheduleMethods.deleteSchedule, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.delete(input, input.id)
    }),
  )
  registration.method(scheduleMethods.stopSessionSchedules, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.stopSession(input.sessionId)
    }),
  )
  return registration.dispose
}
