import { ipcMain, type BrowserWindow } from 'electron'
import { workflowChannel, WorkflowListInput, WorkflowDirectorySchema, parseDto } from '@workspace/shared'
import { createIpcRegistration } from '../ipc/ipc-registration.ts'
import type { ProfileController } from '../app/profile-controller.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'

export const registerWorkflowIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.input(workflowChannel, WorkflowListInput, (input) =>
    controller.use((resources) => {
      resources.loadPreferences(input)
      if (!resources.conversations.identities().some((entry) => entry.id === input.conversationId && entry.projectId === input.projectId)) throw new Error('Workflow Session unavailable')
      const rows = resources.workflowHistory.list(input.projectId, input.conversationId)
      rows.forEach(({ record }) => {
        const task = resources.readTaskVersion(record.source.taskId, record.source.taskVersion)
        const child = record.source.childId ? task.children.find((row) => row.id === record.source.childId) : undefined
        const agent = child?.work?.agent ?? task.agent
        if (!resources.projectSnapshot(input.projectId)?.permissions.fileAccess || !agent || (child?.work?.subagent?.authorization ?? task.authorization)?.fileAccess === false)
          throw new Error('Workflow history authority unavailable')
        verifyPiInputs(resources.registry, task, agent, resources.projectSnapshot(task.projectId))
      })
      return parseDto(WorkflowDirectorySchema, rows)
    }),
  )
  return registration.dispose
}
