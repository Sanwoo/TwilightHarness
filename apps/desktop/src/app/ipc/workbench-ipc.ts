import { projectFileAccessFields } from '@workspace/shared/shell'
import { workbenchMethods, type SubagentDirectory, type TaskStream, type TaskTools, type WorkbenchDetails, type WorkbenchSnapshot } from '@workspace/shared/resources'
import { type TaskState } from '@workspace/shared/tasks'
import { registerOperationApprovalIpc } from '../../execution/approvals/operation-approval-ipc.ts'
import { authorizeSubagent, localSubagents, resolveSubagent } from '../../execution/agent/subagent-access.ts'
import { registerJobIpc } from '../../automation/jobs/job-ipc.ts'
import { registerScheduleIpc } from '../../automation/schedules/schedule-ipc.ts'
import { registerTeamIpc } from '../../sessions/agent-team-ipc.ts'
import { registerChatIpc } from '../../sessions/chat-ipc.ts'
import { readConversationTask } from '../../sessions/history-pin.ts'
import { registerSessionIpc } from '../../sessions/session-ipc.ts'
import { registerWorkflowIpc } from '../../automation/workflows/workflow-ipc.ts'

import { createHash } from 'node:crypto'
import { piToolMetrics } from '../../execution/agent/pi-observability.ts'
import { verifyPiInputs } from '../../execution/agent/pi-verifier.ts'
import { projectPiView } from '../../execution/control/pi-view.ts'
import { createConversationHistory } from '../../sessions/conversation-history.ts'
import { sessionDirectory } from '../../sessions/session-manager.ts'
import { registerTaskStreamWatch } from '../../sessions/task-stream-ipc.ts'
import { createIpcRegistration } from './ipc-registration.ts'

import { ipcMain, type BrowserWindow } from 'electron'

import type { ProfileController } from '../profile-controller.ts'
import type { RuntimeHost } from '../../execution/runtime/runtime-process-host.ts'
import type { TrustedConfirmation } from '../authorization-policy.ts'

/** Recover the workspace from committed main snapshots, with a separately identified service connection. */
export const registerWorkbenchIpc = (
  controller: ProfileController,
  window: BrowserWindow,
  url: string,
  readStream: RuntimeHost['taskStream'],
  watchStream: RuntimeHost['onTaskStream'],
  trusted: TrustedConfirmation,
): (() => Promise<void>) => {
  const registration = createIpcRegistration(ipcMain, window, url)
  const domains = {
    chat: registerChatIpc(controller, window, url),
    schedules: registerScheduleIpc(controller, window, url, trusted),
    teams: registerTeamIpc(controller, window, url),
    workflows: registerWorkflowIpc(controller, window, url),
    jobs: registerJobIpc(controller, window, url),
    approvals: registerOperationApprovalIpc(controller, window, url, trusted),
  }
  const history = createConversationHistory()
  const disposeSessions = registerSessionIpc(controller, window, url, history)
  registration.method(workbenchMethods.getSubagents, async (input): Promise<SubagentDirectory> =>
    controller.use((resources): SubagentDirectory => {
      const task = readConversationTask(resources, input).task
      const session = resources.conversations.find(task.taskId)
      const project = resources.projectSnapshot(task.projectId)
      const controlReason = !resources.taskControl?.confirmed()
        ? '执行设备连接尚未确认。'
        : resources.conversations.catalog().entries.some((entry): boolean => entry.id === session?.id && entry.archived)
          ? '会话已归档，请先取消归档。'
          : task.agent?.mode === 'real' &&
              (!project?.permissions.modelSend ||
                !task.authorization?.modelSend ||
                !resources.models
                  .view()
                  .providers.some((provider) => provider.id === task.agent?.model?.provider && provider.hasKey && provider.catalog.models.some((model) => model.id === task.agent?.model?.model)))
            ? '本机模型授权或凭据不可用。'
            : null
      return localSubagents(resources, input, controlReason)
    }),
  )
  const disposeStream = registerTaskStreamWatch(controller, window, url, watchStream)
  registration.method(workbenchMethods.getWorkbenchSnapshot, async (input): Promise<WorkbenchSnapshot> => {
    return controller.use(async (resources): Promise<WorkbenchSnapshot> => {
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Stale workspace')
      const directory = await sessionDirectory(resources)
      const requested = input.taskId ?? directory.entries.find((entry) => !input.projectId || entry.projectId === input.projectId)?.taskId
      const conversation = resources.conversations.identities().find((row) => row.rootTaskId === requested || row.taskIds.includes(requested ?? ''))
      const selected = conversation?.latestTaskId ?? requested
      const view = selected ? ((await resources.taskControl?.view(selected)) ?? null) : null
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Stale workspace')
      const snapshot = resources.snapshot()
      return {
        ...resources.scope,
        revision: resources.revision(),
        sessions: directory,
        projects: snapshot.projects.map(({ id, name }) => ({ id, name })),
        projectAccess: Object.fromEntries(
          snapshot.projects.map((row): [string, string] => {
            return [
              row.id,
              createHash('sha256')
                .update(JSON.stringify(projectFileAccessFields(row)))
                .digest('hex'),
            ]
          }),
        ),
        connected: resources.taskControl?.confirmed() ?? false,
        control: view,
        localTasks: resources.taskSummaries().filter((row) => row.taskId === selected || row.phase === 'running'),
      }
    })
  })
  registration.method(workbenchMethods.getWorkbenchDetails, async (input): Promise<WorkbenchDetails> =>
    controller.use((resources): WorkbenchDetails => {
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || !resources.projectSnapshot(input.projectId)) throw new Error('Stale workspace selection')
      const task = input.taskId ? resources.findTask(input.taskId) : undefined
      if (task && task.projectId !== input.projectId) throw new Error('Task project mismatch')
      const localConversation = input.taskId ? resources.conversations.find(input.taskId) : undefined
      const taskIds = new Set([input.taskId, localConversation?.rootTaskId, ...(localConversation?.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : [])) ?? [])])
      return {
        ...input,
        pi: projectPiView(task ? [task] : [], resources.readArtifact),
        operationApprovals: localConversation?.operationApprovals?.slice(-100),
        approvalPolicies: localConversation?.approvalPolicies?.slice(-100),
        ...(task ? { conversation: history.overview(resources, task) } : {}),
        failedSubmissions: [...resources.conversations.drafts(), ...(localConversation?.receipts.filter((row): boolean => row.result.status === 'rejected').map((row) => row.command) ?? [])]
          .filter((command, index, all): boolean => taskIds.has(command.task_id) && all.findIndex((other): boolean => other.command_id === command.command_id) === index)
          .slice(-100),
        pendingSubmissions: resources.conversations
          .outgoing()
          .filter((command): boolean => taskIds.has(command.task_id))
          .slice(-100),
      }
    }),
  )
  registration.method(workbenchMethods.getTaskTools, async (input): Promise<TaskTools> =>
    controller.use((resources): TaskTools => {
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || !resources.projectSnapshot(input.projectId)) throw new Error('Stale workspace selection')
      let task = input.conversationId
        ? readConversationTask(resources, { ...input, conversationId: input.conversationId }).task
        : input.taskVersion === undefined
          ? resources.readTask(input.taskId)
          : resources.readTaskVersion(input.taskId, input.taskVersion)
      if (task.projectId !== input.projectId) throw new Error('Task project mismatch')
      if (input.child) {
        const { actor, root } = resolveSubagent(resources, {
          ...input,
          taskVersion: input.taskVersion ?? task.version,
          conversationId: input.conversationId ?? resources.conversations.find(task.taskId)?.id ?? task.conversation?.id ?? task.taskId,
          child: input.child,
        })
        task = { ...actor, children: root.children }
      }
      let contentAllowed = false
      try {
        if (task.agent) {
          verifyPiInputs(resources.registry, task, task.agent, resources.projectSnapshot(task.projectId))
          contentAllowed = true
        }
      } catch {
        /* Revoked inputs retain safe structural outcomes only. */
      }
      return piToolMetrics(task, resources.readArtifact, contentAllowed)
    }),
  )
  registration.method(workbenchMethods.getTaskStream, async (input): Promise<TaskStream> =>
    controller.readTransient(input, (resources): TaskStream => {
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Stale workspace selection')
      const project = resources.projectSnapshot(input.projectId)
      const task = resources.findTask(input.taskId)
      if (!project || !task || task.projectId !== project.id || task.version !== input.taskVersion) return null
      if (input.conversationId && input.conversationId !== (task.conversation?.id ?? task.taskId)) return null
      if (input.child) {
        try {
          const child = task.children.find((row): boolean => row.id === input.child!.id && row.attempt === input.child!.attempt && row.version === input.taskVersion)
          if (!child || child.phase !== 'running' || task.phase !== 'running') return null
          authorizeSubagent(
            {
              projectSnapshot: resources.projectSnapshot,
              readTaskVersion: (id, version): TaskState => {
                const ancestor = resources.findTask(id)
                if (!ancestor || ancestor.version !== version) throw new Error('Historical authority unavailable')
                return ancestor
              },
            },
            task,
            child,
          )
          return readStream(task.taskId, task.version, child.attempt, child.id)
        } catch {
          return null
        }
      }
      const pins = task.agent?.inputs?.files ?? []
      if (
        pins.some(
          (pin): boolean =>
            !project.permissions.fileAccess || !project.files.some((file): boolean => file.readable && file.id === pin.fileId && file.version === pin.version && file.hash === pin.hash),
        )
      )
        return null
      for (const pin of task.conversation?.history ?? []) {
        // Branch roots capture inherited file pins; transient reads must not consult a newer parent.
        if (pin.snapshot) continue
        const ancestor = resources.findTask(pin.taskId)
        if (!ancestor || ancestor.version !== pin.version || ancestor.projectId !== task.projectId || !ancestor.agent?.inputs) return null
        if (
          ancestor.agent.inputs.files.some(
            (source): boolean =>
              !project.permissions.fileAccess || !project.files.some((file): boolean => file.readable && file.id === source.fileId && file.version === source.version && file.hash === source.hash),
          )
        )
          return null
      }
      return readStream(task.taskId, task.version, task.attempt)
    }),
  )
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
