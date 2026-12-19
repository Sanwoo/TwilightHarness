import type { ChildAddress, ChildState, TaskState } from '@workspace/shared/tasks'
import type { ConversationHistoryRequest, SubagentDirectory, SubagentDirectoryRequest } from '@workspace/shared/resources'
import type { ConversationResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../../kernel/contracts/profile.ts'
import { readConversationTask, readHistoryPin } from '../../sessions/history-pin.ts'
import { actorActivations } from './actor-activations.ts'

type Resources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
  Pick<TaskApi, 'readTask' | 'readTaskVersion' | 'findTask'> &
  Pick<WorkspaceResources, 'readArtifact'> &
  Pick<ConversationResources, 'conversations'>

/** Check every inherited file pin against current device grants before exposing an actor's text. */
export const authorizeSubagent = (resources: Pick<Resources, 'projectSnapshot' | 'readTaskVersion'> & Partial<Pick<Resources, 'readArtifact'>>, root: TaskState, child: ChildState): void => {
  const project = resources.projectSnapshot(root.projectId)
  const agents = [
    root.agent,
    child.work?.agent,
    ...(root.conversation?.history ?? []).map((pin) => {
      // The transient stream reader has no artifact I/O; new branch roots pin all inherited files themselves.
      if (pin.snapshot && !resources.readArtifact) return root.agent
      const old = pin.snapshot
        ? readHistoryPin({ readTaskVersion: resources.readTaskVersion, readArtifact: resources.readArtifact! }, root.projectId, pin)
        : resources.readTaskVersion(pin.taskId, pin.version)
      if (old.projectId !== root.projectId || old.version !== pin.version || old.owner_device_id !== root.owner_device_id) throw new Error('Subagent history ownership changed')
      return old.agent
    }),
  ]
  if (
    !project ||
    !root.agent?.inputs ||
    !child.work?.agent.inputs ||
    agents.some(
      (agent): boolean =>
        !!agent &&
        (!agent.inputs ||
          agent.inputs.files.some(
            (pin): boolean =>
              !project.permissions.fileAccess ||
              !project.files.some(
                (file): boolean =>
                  file.id === pin.fileId &&
                  file.version === pin.version &&
                  file.hash === pin.hash &&
                  file.readable &&
                  project.grants.some((grant): boolean => grant.id === file.grantId && grant.active),
              ),
          )),
    )
  )
    throw new Error('Subagent source permission revoked')
}

const resolveParent = (resources: Resources, input: SubagentDirectoryRequest): ReturnType<typeof readConversationTask> => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('Stale subagent scope')
  const addressed = readConversationTask(resources, input)
  const root = addressed.task
  if (
    root.taskId !== input.taskId ||
    root.version !== input.taskVersion ||
    root.projectId !== input.projectId ||
    (!addressed.inherited && (resources.conversations.find(root.taskId)?.id ?? root.conversation?.id ?? root.taskId) !== input.conversationId)
  )
    throw new Error('Subagent parent ownership changed')
  return addressed
}

/** Resolve parent membership and an exact child attempt without waking the scheduler or Runtime. */
export const resolveSubagent = (resources: Resources, input: SubagentDirectoryRequest & { child: ChildAddress }): { root: TaskState; actor: TaskState; child: ChildState; inherited: boolean } => {
  const addressed = resolveParent(resources, input)
  const root = addressed.task
  const child = root.children.find((row): boolean => row.id === input.child.id && row.version === input.taskVersion)
  if (!child?.work) throw new Error('Subagent unavailable')
  const prior = child.attempt === input.child.attempt ? undefined : child.work.attempts.find((row): boolean => row.attempt === input.child.attempt)
  if (child.attempt !== input.child.attempt && !prior) throw new Error('Subagent attempt history unavailable')
  const agent = prior?.agent ?? child.work.agent
  authorizeSubagent(resources, root, { ...child, work: { ...child.work, agent } })
  return {
    root,
    child,
    inherited: addressed.inherited,
    actor: {
      ...root,
      attempt: input.child.attempt,
      phase: prior?.phase ?? child.phase,
      agent,
      conversation: { id: input.conversationId, turnId: agent.sessionId, history: [] },
      children: [],
      messages: prior?.messages ?? child.work.messages.slice(child.work.messageStart),
      tools: root.tools.filter((row): boolean => row.actorId === child.id && row.attempt === input.child.attempt),
      ...(root.runs ? { runs: root.runs.filter((row): boolean => row.actorId === child.id && row.attempt === input.child.attempt) } : {}),
      ...(root.reservations
        ? {
            reservations: root.reservations.filter((row): boolean => row.actorId === child.id && row.attempt === input.child.attempt).map((row) => ({ ...row, actorId: root.taskId })),
          }
        : {}),
      ...(root.control
        ? {
            control: {
              ...root.control,
              receipts: root.control.receipts.filter((row): boolean => {
                const action = row.command.action
                if (action.kind !== 'continue_child' || action.childId !== child.id) return false
                const attempt = child.work!.subagent ? child.work!.inputs?.find((entry) => entry.requestId === action.requestId)?.attempt : action.childAttempt
                return attempt === input.child.attempt
              }),
            },
          }
        : {}),
    },
  }
}

/** A finished turn remains continuable; every new activation rechecks live ancestry and effects. */
export const childContinuationReason = (task: TaskState, child: ChildState): string | null => {
  if (!child.work) return '子代理没有可续接描述。'
  if (child.work.subagent) {
    if (child.work.disposed) return '子代理资源已释放，只能阅读。'
    if (child.phase !== 'running' && task.tools.some((row) => row.actorId === child.id && (!row.result || row.recovery?.code === 'TOOL_OUTCOME_UNKNOWN'))) return '仍有未知工具结果，请先核验。'
    return null
  }
  if (['cancelled', 'requires_review'].includes(child.phase)) return '子代理已停止或失败；请先核验并显式重试。'
  if (['cancelled', 'requires_review', 'ready'].includes(task.phase)) return '父代理当前不可用。'
  if (child.work.agent.status === 'waiting_human') return '请先在执行电脑完成人工交接。'
  if (child.phase !== 'running' && (task.tools.some((row) => row.actorId === child.id && !row.result) || task.reservations?.some((row) => row.actorId === child.id && row.status === 'reserved')))
    return '仍有在途请求或未知结果，请先核验。'
  if (child.work.dependencies.some((id) => !task.children.some((row) => row.id === id && row.phase === 'completed'))) return '依赖子代理尚未成功。'
  return null
}

/** Project local directory facts; unavailable history never falls back to a cached raw transcript. */
export const localSubagents = (resources: Resources, input: SubagentDirectoryRequest, controlReason: string | null): SubagentDirectory => {
  const addressed = resolveParent(resources, input)
  const task = addressed.task
  const head = addressed.inherited ? undefined : resources.readTask(input.taskId)
  return task.children
    .filter((child): child is ChildState & { work: NonNullable<ChildState['work']> } => !!child.work)
    .map((child): SubagentDirectory[number] => {
      let history = true
      try {
        authorizeSubagent(resources, task, child)
      } catch {
        history = false
      }
      const reason = addressed.inherited
        ? '这是分支继承的历史，只能阅读。'
        : !history
          ? '来源权限已撤销或记录不可用。'
          : task.version !== head!.version
            ? '这是旧执行版本，只能阅读。'
            : (controlReason ?? (!actorActivations(resources.scope).parentAvailable(task, child.work.parentId) ? '直属父代理未驻留，请先恢复父会话。' : childContinuationReason(task, child)))
      const requests = task.reservations?.filter((row): boolean => row.actorId === child.id && row.attempt === child.attempt) ?? []
      const runs = task.runs?.filter((row): boolean => row.actorId === child.id && row.attempt === child.attempt) ?? []
      return {
        id: child.id,
        attempt: child.attempt,
        role: child.work.role,
        ...(child.work.subagent ? { mode: child.work.subagent.mode } : {}),
        title: history ? child.work.goal : '子代理记录不可用',
        phase: child.phase,
        dependencies: child.work.dependencies,
        required: child.work.required,
        attempts: [...child.work.attempts.map((row): number => row.attempt), child.attempt],
        elapsedMs: runs.length && runs.every((run): boolean => run.endedAt !== undefined) ? runs.reduce((sum, run): number => sum + Math.max(0, run.endedAt! - run.startedAt), 0) : null,
        usage:
          requests.length && requests.every((row): boolean => !!row.usage)
            ? requests.reduce((sum, row) => ({ input: sum.input + row.usage!.input, output: sum.output + row.usage!.output }), { input: 0, output: 0 })
            : null,
        usageKind: child.work.agent.mode === 'fake' ? 'fake-placeholder' : 'provider-reported',
        capability: { history, continuable: reason === null, reason: reason ?? '发送后由当前 Host 接收并执行。', parentAttempt: task.attempt, revision: task.revision },
      }
    })
}

/** Build the history reader's actor address without weakening its existing page/cursor bounds. */
export const childHistoryInput = (input: ConversationHistoryRequest): SubagentDirectoryRequest & { child: ChildAddress } => {
  if (!input.child) throw new Error('Child address required')
  return { ...input, child: input.child }
}
