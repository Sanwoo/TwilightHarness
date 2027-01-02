import { workflowMethods } from '@workspace/shared/capabilities'
import { ipcMain, type BrowserWindow } from 'electron'
import type { ProfileController } from '../../kernel/contracts/controller.ts'
import { verifyPiInputs } from '../../execution/agent/pi-verifier.ts'
import { createIpcRegistration } from '../../platform/ipc/ipc-registration.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'

export const registerWorkflowIpc = (controller: ProfileController, window: BrowserWindow, url: string): (() => void) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  registration.method(workflowMethods.getWorkflows, (input) =>
    controller.use((resources) => {
      resources.assertScope(input)
      if (!resources.conversations.identities().some((entry) => entry.id === input.conversationId && entry.projectId === input.projectId))
        throw new LocalOperationError('Workflow 所属的会话不存在或不属于当前项目，请刷新后重试。')
      const rows = resources.workflowHistory.list(input.projectId, input.conversationId)
      rows.forEach(({ record }) => {
        const task = resources.readTaskVersion(record.source.taskId, record.source.taskVersion)
        const child = record.source.childId ? task.children.find((row) => row.id === record.source.childId) : undefined
        const agent = child?.work?.agent ?? task.agent
        if (!resources.projectSnapshot(input.projectId)?.permissions.fileAccess || !agent || (child?.work?.subagent?.authorization ?? task.authorization)?.fileAccess === false)
          throw new LocalOperationError('Workflow 历史需要项目文件访问权限，请核验授权后重试。')
        verifyPiInputs(resources.registry, task, agent, resources.projectSnapshot(task.projectId))
      })
      return rows
    }),
  )
  return registration.dispose
}
