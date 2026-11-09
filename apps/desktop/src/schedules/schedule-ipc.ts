import { scheduleMethodChannels, scheduleInputs, type LocalScopeInput } from '@workspace/shared'
import { ipcMain, type BrowserWindow } from 'electron'

import type { ProfileResources } from '../app/profile-services.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'

const authorize = (resources: ProfileResources, input: LocalScopeInput & { projectId?: string; sessionId?: string }): void => {
  resources.loadPreferences(input)
  if (input.projectId && !resources.projectSnapshot(input.projectId)) throw new Error('项目不可用。')
  if (input.sessionId && !resources.conversations.identities().some((row) => row.id === input.sessionId && (!input.projectId || row.projectId === input.projectId))) throw new Error('会话不可用。')
}

export const registerScheduleIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.input(scheduleMethodChannels.getSchedules, scheduleInputs.getSchedules, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.list(input)
    }),
  )
  registration.input(scheduleMethodChannels.createSchedule, scheduleInputs.createSchedule, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.create(input, input.request)
    }),
  )
  registration.input(scheduleMethodChannels.updateSchedule, scheduleInputs.updateSchedule, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.update(input, input.request)
    }),
  )
  registration.input(scheduleMethodChannels.deleteSchedule, scheduleInputs.deleteSchedule, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.delete(input, input.id)
    }),
  )
  registration.input(scheduleMethodChannels.stopSessionSchedules, scheduleInputs.stopSessionSchedules, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.stopSession(input.sessionId)
    }),
  )
  return registration.dispose
}
