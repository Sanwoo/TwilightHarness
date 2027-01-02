/**
 * Module: app/ipc/workbench-ipc-methods
 * Responsibility: register the workbench query and task stream IPC handlers with serialized profile authority.
 * Boundary: app-layer IPC helper; uses domain contracts and shared DTOs without owning window registration.
 */
import { projectFileAccessFields } from '@workspace/shared/shell'
import { workbenchMethods, type SubagentDirectory, type TaskStream, type TaskTools, type WorkbenchDetails, type WorkbenchSnapshot } from '@workspace/shared/resources'
import { type TaskState } from '@workspace/shared/tasks'
import { createHash } from 'node:crypto'
import { piToolMetrics } from '../../execution/agent/pi-observability.ts'
import { verifyPiInputs } from '../../execution/agent/pi-verifier.ts'
import { authorizeSubagent, localSubagents, resolveSubagent } from '../../execution/agent/subagent-access.ts'
import { projectPiView } from '../../execution/control/pi-view.ts'
import type { RuntimeHost } from '../../execution/runtime/runtime-process-host.ts'
import { LocalOperationError } from '../../kernel/errors/domain-error.ts'
import { readConversationTask } from '../../sessions/history-pin.ts'
import { sessionDirectory } from '../../sessions/session-manager.ts'
import type { ProfileController } from '../profile-controller.ts'

type WorkbenchIpcRegistration = ReturnType<(typeof import('../../platform/ipc/ipc-registration.ts'))['createIpcRegistration']>
type ConversationHistory = ReturnType<(typeof import('../../sessions/conversation-history.ts'))['createConversationHistory']>

const registerSubagentsQuery = (controller: ProfileController, registration: WorkbenchIpcRegistration): void => {
  registration.method(workbenchMethods.getSubagents, async (input): Promise<SubagentDirectory> =>
    controller.use((resources): SubagentDirectory => {
      const task = readConversationTask(resources, input).task
      const session = resources.conversations.find(task.taskId)
      const controlReason = !resources.taskControl?.confirmed()
        ? '执行设备尚未连接，请等待连接确认后重试。'
        : resources.conversations.catalog().entries.some((entry): boolean => entry.id === session?.id && entry.archived)
          ? '会话已归档，请先取消归档。'
          : task.agent?.mode === 'real' &&
              !resources.models
                .view()
                .providers.some((provider) => provider.id === task.agent?.model?.provider && provider.hasKey && provider.catalog.models.some((model) => model.id === task.agent?.model?.model))
            ? '本机模型凭据不可用，请检查模型服务与 Key。'
            : null
      return localSubagents(resources, input, controlReason)
    }),
  )
}

const registerSnapshotQuery = (controller: ProfileController, registration: WorkbenchIpcRegistration): void => {
  registration.method(workbenchMethods.getWorkbenchSnapshot, async (input): Promise<WorkbenchSnapshot> => {
    return controller.use(async (resources): Promise<WorkbenchSnapshot> => {
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new LocalOperationError('工作区状态已变化，请刷新后重试。')
      const directory = await sessionDirectory(resources)
      const requested = input.taskId ?? directory.entries.find((entry) => !input.projectId || entry.projectId === input.projectId)?.taskId
      const conversation = resources.conversations.identities().find((row) => row.rootTaskId === requested || row.taskIds.includes(requested ?? ''))
      const selected = conversation?.latestTaskId ?? requested
      const view = selected ? ((await resources.taskControl?.view(selected)) ?? null) : null
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new LocalOperationError('工作区状态已变化，请刷新后重试。')
      const snapshot = resources.snapshot()
      return {
        ...resources.scope,
        revision: resources.revision(),
        sessions: directory,
        projects: snapshot.projects.map(({ id, name }) => ({ id, name })),
        projectAccess: Object.fromEntries(
          snapshot.projects.map((row): [string, string] => [
            row.id,
            createHash('sha256')
              .update(JSON.stringify(projectFileAccessFields(row)))
              .digest('hex'),
          ]),
        ),
        connected: resources.taskControl?.confirmed() ?? false,
        control: view,
        localTasks: resources.taskSummaries().filter((row) => row.taskId === selected || row.phase === 'running'),
      }
    })
  })
}

const registerDetailsQuery = (controller: ProfileController, registration: WorkbenchIpcRegistration, history: ConversationHistory): void => {
  registration.method(workbenchMethods.getWorkbenchDetails, async (input): Promise<WorkbenchDetails> =>
    controller.use((resources): WorkbenchDetails => {
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || !resources.projectSnapshot(input.projectId))
        throw new LocalOperationError('工作区或项目已变化，请刷新后重试。')
      const task = input.taskId ? resources.findTask(input.taskId) : undefined
      if (task && task.projectId !== input.projectId) throw new LocalOperationError('任务不属于当前项目，请刷新工作区后重试。')
      const localConversation = input.taskId ? resources.conversations.find(input.taskId) : undefined
      const taskIds = new Set([input.taskId, localConversation?.rootTaskId, ...(localConversation?.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : [])) ?? [])])
      const seenSubmissions = new Set<string>()
      const failedSubmissions = [...resources.conversations.drafts(), ...(localConversation?.receipts.filter((row): boolean => row.result.status === 'rejected').map((row) => row.command) ?? [])]
        .filter((command): boolean => {
          if (seenSubmissions.has(command.command_id)) return false
          seenSubmissions.add(command.command_id)
          return taskIds.has(command.task_id)
        })
        .slice(-100)
      return {
        ...input,
        pi: projectPiView(task ? [task] : [], resources.readArtifact),
        ...(localConversation?.operationApprovals !== undefined ? { operationApprovals: localConversation.operationApprovals.slice(-100) } : {}),
        ...(localConversation?.approvalPolicies !== undefined ? { approvalPolicies: localConversation.approvalPolicies.slice(-100) } : {}),
        ...(task ? { conversation: history.overview(resources, task) } : {}),
        failedSubmissions,
        pendingSubmissions: resources.conversations
          .outgoing()
          .filter((command): boolean => taskIds.has(command.task_id))
          .slice(-100),
      }
    }),
  )
}

const registerTaskToolsQuery = (controller: ProfileController, registration: WorkbenchIpcRegistration): void => {
  registration.method(workbenchMethods.getTaskTools, async (input): Promise<TaskTools> =>
    controller.use((resources): TaskTools => {
      const project = input.scopeId === resources.scope.scopeId && input.generation === resources.scope.generation ? resources.projectSnapshot(input.projectId) : undefined
      if (!project) throw new LocalOperationError('工作区或项目已变化，请刷新后重试。')
      let task = input.conversationId
        ? readConversationTask(resources, { ...input, conversationId: input.conversationId }).task
        : input.taskVersion === undefined
          ? resources.readTask(input.taskId)
          : resources.readTaskVersion(input.taskId, input.taskVersion)
      if (task.projectId !== input.projectId) throw new LocalOperationError('任务不属于当前项目，请刷新工作区后重试。')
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
          verifyPiInputs(resources.registry, task, task.agent, project)
          contentAllowed = true
        }
      } catch {
        /* Revoked inputs retain safe structural outcomes only. */
      }
      return piToolMetrics(task, resources.readArtifact, contentAllowed)
    }),
  )
}

const registerTaskStreamQuery = (controller: ProfileController, registration: WorkbenchIpcRegistration, readStream: RuntimeHost['taskStream']): void => {
  registration.method(workbenchMethods.getTaskStream, async (input): Promise<TaskStream> =>
    controller.readTransient(input, (resources): TaskStream => {
      if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new LocalOperationError('工作区或项目已变化，请刷新后重试。')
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
}

/** Register all workbench methods against one window-owned IPC registration. */
export const registerWorkbenchQueries = (controller: ProfileController, registration: WorkbenchIpcRegistration, history: ConversationHistory, readStream: RuntimeHost['taskStream']): void => {
  registerSubagentsQuery(controller, registration)
  registerSnapshotQuery(controller, registration)
  registerDetailsQuery(controller, registration, history)
  registerTaskToolsQuery(controller, registration)
  registerTaskStreamQuery(controller, registration, readStream)
}
