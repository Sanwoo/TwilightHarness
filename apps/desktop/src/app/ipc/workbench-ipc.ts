import { registerOperationApprovalIpc } from '../../execution/approvals/operation-approval-ipc.ts'
import { registerJobIpc } from '../../automation/jobs/job-ipc.ts'
import { registerScheduleIpc } from '../../automation/schedules/schedule-ipc.ts'
import { registerTeamIpc } from '../../sessions/agent-team-ipc.ts'
import { registerChatIpc } from '../../sessions/chat-ipc.ts'
import { registerSessionIpc } from '../../sessions/session-ipc.ts'
import { registerWorkflowIpc } from '../../automation/workflows/workflow-ipc.ts'
import { createConversationHistory } from '../../sessions/conversation-history.ts'
import { registerTaskStreamWatch } from '../../sessions/task-stream-ipc.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'

import { ipcMain, type BrowserWindow } from 'electron'

import type { ProfileController } from '../profile-controller.ts'
import type { RuntimeHost } from '../../execution/runtime/runtime-process-host.ts'
import type { TrustedConfirmation } from '../../kernel/policy/index.ts'
import { registerWorkbenchQueries } from './workbench-ipc-methods.ts'

/** Recover the workspace from committed main snapshots, with a separately identified service connection. */
export const registerWorkbenchIpc = (
  controller: ProfileController,
  window: BrowserWindow,
  url: string,
  readStream: RuntimeHost['taskStream'],
  watchStream: RuntimeHost['onTaskStream'],
  trusted: TrustedConfirmation,
  options: { allowFakeModel?: boolean } = {},
): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const domains = {
    chat: registerChatIpc(controller, window, url),
    schedules: registerScheduleIpc(controller, window, url, trusted, options),
    teams: registerTeamIpc(controller, window, url, options),
    workflows: registerWorkflowIpc(controller, window, url),
    jobs: registerJobIpc(controller, window, url, options),
    approvals: registerOperationApprovalIpc(controller, window, url, trusted, options),
  }
  const history = createConversationHistory()
  const disposeSessions = registerSessionIpc(controller, window, url, history, options)
  registerWorkbenchQueries(controller, registration, history, readStream)
  const disposeStream = registerTaskStreamWatch(controller, window, url, watchStream)
  const disposers: (() => void | Promise<void>)[] = [
    () => history.dispose(),
    domains.teams,
    domains.workflows,
    domains.jobs,
    domains.schedules,
    domains.approvals,
    domains.chat,
    disposeStream,
    disposeSessions,
    registration.dispose,
  ]
  return async (): Promise<void> => {
    for (const dispose of disposers) await dispose()
  }
}
