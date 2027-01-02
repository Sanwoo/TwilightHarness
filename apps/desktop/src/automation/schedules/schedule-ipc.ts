import type { LocalScopeInput } from '@workspace/shared/shell'
import { scheduleMethods } from '@workspace/shared/schedules'
import { ipcMain, type BrowserWindow } from 'electron'

import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import type { ConversationResources, ProfileScopeResources } from '../../kernel/contracts/profile.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { LocalOperationError } from '../../storage/local-error.ts'
import {
  cleanupScheduleWorktreeGuarded,
  createScheduleEventTriggerGuarded,
  createScheduleGroupGuarded,
  createScheduleGuarded,
  deleteScheduleEventTriggerGuarded,
  deleteScheduleGroupGuarded,
  getScheduleGroupGuarded,
  reconfirmScheduleGuarded,
  runScheduleGuarded,
  updateScheduleEventTriggerGuarded,
  updateScheduleGroupGuarded,
  updateScheduleGuarded,
} from '../../app/privileged-actions/index.ts'

type ScheduleIpcResources = Pick<ProfileScopeResources, 'assertScope' | 'projectSnapshot'> & Pick<ConversationResources, 'conversations'>

const authorize = (resources: ScheduleIpcResources, input: LocalScopeInput & { projectId?: string; sessionId?: string }): void => {
  resources.assertScope(input)
  if (input.projectId && !resources.projectSnapshot(input.projectId)) throw new LocalOperationError('项目不存在或不可访问，请刷新工作区后重试。')
  if (input.sessionId && !resources.conversations.identities().some((row) => row.id === input.sessionId && (!input.projectId || row.projectId === input.projectId)))
    throw new LocalOperationError('会话不存在或不属于当前项目，请刷新工作区后重试。')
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
      return resources.schedules!.delete({ projectId: input.projectId }, input.id)
    }),
  )
  registration.method(scheduleMethods.pauseSchedule, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.pause({ projectId: input.projectId }, input.id)
    }),
  )
  registration.method(scheduleMethods.reconfirmSchedule, (input) => reconfirmScheduleGuarded(controller, trusted, input, options))
  registration.method(scheduleMethods.runSchedule, (input) => runScheduleGuarded(controller, trusted, input, options))
  registration.method(scheduleMethods.stopSessionSchedules, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.stopSession(input.sessionId)
    }),
  )
  registration.method(scheduleMethods.listScheduleRuns, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.listRuns(input)
    }),
  )
  registration.method(scheduleMethods.updateScheduleRun, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.updateRun(input)
    }),
  )
  registration.method(scheduleMethods.markAllScheduleRunsRead, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.markAllScheduleRunsRead(input)
    }),
  )
  registration.method(scheduleMethods.cleanupScheduleWorktree, (input) => cleanupScheduleWorktreeGuarded(controller, trusted, input))
  registration.method(scheduleMethods.createScheduleGroup, (input) => createScheduleGroupGuarded(controller, trusted, input))
  registration.method(scheduleMethods.getScheduleGroup, (input) => getScheduleGroupGuarded(controller, input))
  registration.method(scheduleMethods.updateScheduleGroup, (input) => updateScheduleGroupGuarded(controller, trusted, input))
  registration.method(scheduleMethods.deleteScheduleGroup, (input) => deleteScheduleGroupGuarded(controller, trusted, input))
  registration.method(scheduleMethods.getScheduleEventTriggers, (input) =>
    controller.use((resources) => {
      authorize(resources, input)
      return resources.schedules!.listEventTriggers(input.projectId ? { projectId: input.projectId } : undefined)
    }),
  )
  registration.method(scheduleMethods.createScheduleEventTrigger, (input) => createScheduleEventTriggerGuarded(controller, trusted, input, options))
  registration.method(scheduleMethods.updateScheduleEventTrigger, (input) => updateScheduleEventTriggerGuarded(controller, trusted, input, options))
  registration.method(scheduleMethods.deleteScheduleEventTrigger, (input) => deleteScheduleEventTriggerGuarded(controller, trusted, input))
  return registration.dispose
}
