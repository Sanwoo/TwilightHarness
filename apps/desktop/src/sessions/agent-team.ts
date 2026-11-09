import { randomUUID } from 'node:crypto'
import {
  TeamError,
  teamMessageContent,
  teamMessageBytes,
  teamMessageLimit,
  emptyTeam,
  createTeamTask,
  updateTeamTask,
  projectTeamTask,
  type TeamState,
  type TeamMember,
  type TeamView,
  type TeamAction,
  type TeamReceipt,
  type TaskState,
  type SpawnTeammate,
  type TeamCreateTask,
  type TeamUpdateTask,
  type TeamTaskView,
} from '@workspace/shared'
import type { PiResources } from '../execution/agent/pi-resources.ts'
import type { ConversationState } from './conversation-store.ts'
import { subagentHost, subagentParent, verifySubagentResume, type SubagentParent } from '../execution/agent/subagent-host.ts'
import { actorActivations } from '../execution/agent/actor-activations.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { StorageRecoveryError } from '../storage/local-error.ts'

export interface TeamCaller extends SubagentParent {
  taskVersion: number
  attempt: number
}
export const teamCaller = (task: TaskState, childId?: string): TeamCaller => ({
  ...subagentParent(task, childId),
  taskVersion: task.version,
  attempt: childId ? task.children.find((child) => child.id === childId)!.attempt : task.attempt,
})
const fail: (code: string, message: string) => never = (code, message) => {
  throw new TeamError(code, message)
}

/** Ordinary children do not acquire Team authority just by sharing the Lead's task journal. */
export const teamIdentity = (resources: PiResources, task: TaskState, childId?: string): { role: 'lead' | 'teammate'; name: string } | undefined => {
  const saved = resources.conversations?.find(task.taskId)
  if (!saved) return undefined
  if (!childId) return { role: 'lead', name: 'lead' }
  const child = task.children.find((child) => child.id === childId)
  const member = saved.team?.members.find((member) => member.id === child?.work?.agent.sessionId && member.taskId === task.taskId && member.taskVersion === task.version && member.phase !== 'failed')
  return member && child?.work?.subagent?.parentSessionId === saved.id && !child.work.disposed ? { role: 'teammate', name: member.name } : undefined
}

/** Team facts use the Lead's existing Session commit owner; executions remain ordinary children. */
export interface TeamHost {
  read: (task: TaskState) => Promise<TeamView>
  list: (caller: TeamCaller) => TeamState
  spawn: (caller: TeamCaller, input: SpawnTeammate, signal?: AbortSignal, requestId?: string) => Promise<TeamMember>
  createTask: (caller: TeamCaller, input: TeamCreateTask, signal?: AbortSignal) => Promise<TeamTaskView>
  updateTask: (caller: TeamCaller, input: TeamUpdateTask, signal?: AbortSignal) => Promise<TeamTaskView>
  send: (caller: TeamCaller, target: string, message: string, signal?: AbortSignal, requestId?: string) => Promise<void>
  wait: (caller: TeamCaller, signal?: AbortSignal, timeoutMs?: number) => Promise<{ timedOut: boolean; noProgress?: string }>
  act: (task: TaskState, action: TeamAction) => Promise<TeamReceipt>
  subscribe: (listener: () => void) => () => void
}
export const createTeamHost = (resources: PiResources): TeamHost => {
  const conversations = resources.conversations
  const actors = actorActivations(resources.scope)
  const provisioning = new Set<string>()
  const listeners = new Set<() => void>()
  const notify = (): void => listeners.forEach((listener) => listener())
  const session = (task: TaskState): ConversationState => conversations?.find(task.taskId) ?? fail('TEAM_UNAVAILABLE', '团队需要持久 Session。')
  const facts = (saved: ConversationState): TeamState => saved.team ?? emptyTeam(saved.id)
  const authorize = (caller: TeamCaller, saved?: ConversationState): { task: TaskState; session: ConversationState; id: string; name: string; lead: boolean } => {
    const task = resources.readTask(caller.taskId)
    const conversation = saved ?? session(task)
    const child = task.children.find((child) => child.id === caller.id)
    const lead = caller.id === task.taskId
    const agent = lead ? task.agent : child?.work?.agent
    if (
      task.version !== caller.taskVersion ||
      (lead ? task.attempt : child?.attempt) !== caller.attempt ||
      agent?.sessionId !== caller.sessionId ||
      conversation.projectId !== task.projectId ||
      conversation.ownerDeviceId !== task.owner_device_id ||
      !resources.taskControl?.confirmed() ||
      !actors.parentAvailable(task, caller.id) ||
      conversations?.catalog().entries.some((entry) => entry.id === conversation.id && entry.archived)
    )
      fail('TEAM_CALLER_UNAVAILABLE', '调用者身份、执行权或 Session 已失效；请先恢复 Lead 会话。')
    verifyPiInputs(resources.registry, task, agent!, resources.projectSnapshot(task.projectId))
    if (lead) {
      if (caller.sessionId !== conversation.id || task.taskId !== conversation.latestTaskId) fail('TEAM_CALLER_UNAVAILABLE', 'Lead Turn 已变更。')
      return { task, session: conversation, id: conversation.id, name: 'lead', lead: true }
    }
    const member = facts(conversation).members.find((member) => member.id === caller.sessionId && member.taskId === task.taskId && member.taskVersion === task.version)
    if (!member || member.phase === 'failed' || child?.work?.disposed || child?.work?.parentId !== task.taskId || child.work.subagent?.parentSessionId !== conversation.id)
      fail('TEAM_NOT_MEMBER', '此子代理不属于该团队。')
    return { task, session: conversation, id: member.id, name: member.name, lead: false }
  }
  const commit = async (caller: TeamCaller, apply: (team: TeamState) => TeamState, signal?: AbortSignal): Promise<TeamState> => {
    const address = authorize(caller)
    const saved = await conversations!.update(
      address.session.id,
      (saved) => {
        authorize(caller, saved)
        const current = facts(saved)
        return { ...saved, team: { ...apply(current), revision: current.revision + 1 } }
      },
      () => {
        signal?.throwIfAborted()
        authorize(caller)
      },
    )
    notify()
    return facts(saved)
  }
  const childRecord = (member: TeamMember): { task: TaskState; child: TaskState['children'][number] } | undefined => {
    const task = resources.findTask?.(member.taskId) ?? resources.readTask(member.taskId)
    const child = task.children.find((child) => child.id === member.id && child.version === member.taskVersion && child.work?.agent.sessionId === member.id)
    return task.version === member.taskVersion && child?.work?.subagent && child.work.startRequestId === member.requestId ? { task, child } : undefined
  }
  const settle = async (id: string, member: TeamMember, phase: 'active' | 'failed', error?: string): Promise<void> => {
    await conversations!.update(id, (saved) => {
      const team = facts(saved)
      const current = team.members.find((row) => row.id === member.id)
      if (!current || current.phase !== 'provisioning' || current.revision !== member.revision) fail('TEAM_PROVISIONING_CONFLICT', '队友创建记录已变更。')
      return {
        ...saved,
        team: { ...team, revision: team.revision + 1, members: team.members.map((row) => (row.id === member.id ? { ...row, phase, revision: row.revision + 1, ...(error ? { error } : {}) } : row)) },
      }
    })
    notify()
  }
  const recover = async (saved: ConversationState): Promise<void> => {
    for (const member of facts(saved).members.filter((member) => member.phase === 'provisioning' && !provisioning.has(member.id))) {
      const current = conversations!.find(saved.rootTaskId)!
      if (current.team?.members.find((row) => row.id === member.id)?.phase !== 'provisioning') continue
      const record = childRecord(member)
      const valid = record?.child.work?.subagent?.parentSessionId === saved.id && record.child.work.parentId === record.task.taskId
      await settle(saved.id, member, valid ? 'active' : 'failed', valid ? undefined : '创建中断；未找到匹配的持久子代理。名称已保留。')
    }
  }
  const read = async (task: TaskState): Promise<TeamView> => {
    const initial = session(task)
    if (initial.projectId !== task.projectId || initial.ownerDeviceId !== task.owner_device_id || !task.agent) fail('TEAM_UNAVAILABLE', 'Lead Session 不可用。')
    verifyPiInputs(resources.registry, task, task.agent, resources.projectSnapshot(task.projectId))
    await recover(initial)
    const saved = session(task)
    const team = facts(saved)
    const head = resources.readTask(saved.latestTaskId)
    let reason: string | null = null
    try {
      authorize(teamCaller(head))
    } catch (error: unknown) {
      reason = error instanceof Error ? error.message : 'Lead 不可操作。'
    }
    return {
      id: team.id,
      revision: team.revision,
      mutable: reason === null,
      reason,
      members: [
        {
          id: saved.id,
          name: 'lead',
          role: 'lead',
          phase: 'active',
          status: head.phase === 'running' && !head.agent?.execution?.outcome ? 'running' : 'inactive',
          resident: actors.parentAvailable(head, head.taskId),
          reason,
          description: 'Lead',
          taskId: head.taskId,
          taskVersion: head.version,
          attempt: head.attempt,
        },
        ...team.members.map((member): TeamView['members'][number] => {
          const record = childRecord(member)
          let unavailable = member.error ?? null
          if (member.phase === 'active') {
            try {
              if (!record) throw new Error('队友执行记录不可用。')
              verifySubagentResume(resources, record.task, record.child)
            } catch (error: unknown) {
              unavailable = error instanceof Error ? error.message : '队友不可恢复。'
            }
          }
          const resident = !!record && actors.has(record.task, member.id)
          return {
            id: member.id,
            name: member.name,
            role: 'teammate',
            phase: member.phase,
            status: member.phase !== 'active' ? member.phase : resident && ['ready', 'running'].includes(record!.child.phase) ? 'running' : 'inactive',
            resident,
            reason: unavailable ?? (member.phase === 'provisioning' ? '队友创建中。' : !resident ? '队友离线；显式发送消息后按基础子代理规则恢复。' : null),
            description: member.description,
            taskId: member.taskId,
            taskVersion: member.taskVersion,
            attempt: record?.child.attempt ?? 0,
          }
        }),
      ],
      tasks: team.tasks.map((task) => projectTeamTask(team, task)),
    }
  }
  const spawn = async (caller: TeamCaller, input: SpawnTeammate, signal?: AbortSignal, requestId: string = randomUUID()): Promise<TeamMember> => {
    const address = authorize(caller)
    if (!address.lead) fail('TEAM_LEAD_REQUIRED', '只有 Lead 可创建命名队友。')
    if (input.name === 'lead' || !input.description.trim() || !input.prompt.trim()) fail('TEAM_INVALID_ARGUMENT', '请使用有效队友名称、说明和初始任务。')
    const member: TeamMember = {
      id: randomUUID(),
      name: input.name,
      description: input.description.trim(),
      context: input.context ?? 'fresh',
      phase: 'provisioning',
      revision: 1,
      taskId: address.task.taskId,
      taskVersion: address.task.version,
      requestId,
    }
    provisioning.add(member.id)
    try {
      await commit(
        caller,
        (team) => {
          if (team.revision !== input.expectedRevision) fail('TEAM_STALE_REVISION', `团队已更新，请刷新（当前 r${team.revision}）。`)
          if (team.members.some((row) => row.name === member.name)) fail('TEAM_MEMBER_NAME_TAKEN', '队友名称已被使用，不能重复创建。')
          if (team.members.length >= 32) fail('TEAM_MEMBER_LIMIT', '团队成员数已达上限。')
          return { ...team, members: [...team.members, member] }
        },
        signal,
      )
      try {
        await subagentHost(resources).start(caller, { prompt: input.prompt }, member.context === 'fork' ? 'fork' : 'spawn', signal, requestId, member.id)
      } catch (error: unknown) {
        if (error instanceof StorageRecoveryError) throw error
        await settle(address.session.id, member, 'failed', error instanceof Error ? error.message : '队友创建失败。')
        throw error
      }
      await settle(address.session.id, member, 'active')
      return { ...member, phase: 'active', revision: 2 }
    } finally {
      provisioning.delete(member.id)
    }
  }
  const createTask = async (caller: TeamCaller, input: TeamCreateTask, signal?: AbortSignal): Promise<TeamTaskView> => {
    let taskId = ''
    const team = await commit(
      caller,
      (team) => {
        const task = createTeamTask(team, input)
        taskId = task.id
        return { ...team, tasks: [...team.tasks, task] }
      },
      signal,
    )
    return projectTeamTask(
      team,
      team.tasks.find((task) => task.id === taskId)!,
    )
  }
  const updateTask = async (caller: TeamCaller, input: TeamUpdateTask, signal?: AbortSignal): Promise<TeamTaskView> => {
    const team = await commit(
      caller,
      (team) => {
        const task = updateTeamTask(team, authorize(caller).id, input)
        return { ...team, tasks: team.tasks.map((row) => (row.id === task.id ? task : row)) }
      },
      signal,
    )
    return projectTeamTask(
      team,
      team.tasks.find((task) => task.id === input.taskId)!,
    )
  }
  const list = (caller: TeamCaller): TeamState => facts(authorize(caller).session)
  const send = async (caller: TeamCaller, target: string, message: string, signal?: AbortSignal, requestId: string = randomUUID()): Promise<void> => {
    const address = authorize(caller)
    if (target === address.name) fail('TEAM_INVALID_TARGET', '不能向自己发送团队消息。')
    const content = teamMessageContent(address.name, message)
    if (teamMessageBytes(content) > teamMessageLimit) fail('TEAM_MESSAGE_TOO_LARGE', `完整团队消息不得超过 ${teamMessageLimit} UTF-8 字节。`)
    signal?.throwIfAborted()
    if (target === 'lead') {
      await subagentHost(resources).relayTeam(caller, undefined, content, signal, requestId)
      return
    }
    const member = facts(address.session).members.find((member) => member.name === target && member.phase === 'active')
    if (!member) fail('TEAM_MEMBER_NOT_FOUND', '队友不存在或尚未成功创建。')
    const head = resources.readTask(address.session.latestTaskId)
    // The authenticated Team caller may address a sibling through the real Lead's child service.
    await subagentHost(resources).relayTeam(subagentParent(head), member.id, content, signal, requestId)
    notify()
  }
  const wait = (caller: TeamCaller, signal?: AbortSignal, timeoutMs = 30000): Promise<{ timedOut: boolean; noProgress?: string }> => {
    const address = authorize(caller)
    const team = facts(address.session)
    const peers = team.members.filter((member) => member.id !== address.id)
    const active =
      peers.some(
        (member) =>
          member.phase === 'provisioning' ||
          (member.phase === 'active' &&
            (() => {
              const record = childRecord(member)
              return !!record && actors.has(record.task, member.id) && ['ready', 'running'].includes(record.child.phase)
            })()),
      ) ||
      (!address.lead &&
        (() => {
          const head = resources.readTask(address.session.latestTaskId)
          return head.phase === 'running' && !head.agent?.execution?.outcome
        })())
    if (!active) return Promise.resolve({ timedOut: false, noProgress: '没有其他运行中或创建中的成员；请先显式发送消息，再等待。' })
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        unsubscribe()
        stopSession()
        signal?.removeEventListener('abort', abort)
      }
      const finish = (): void => {
        cleanup()
        resolve({ timedOut: false })
      }
      const abort = (): void => {
        cleanup()
        reject(signal?.reason ?? new Error('Aborted'))
      }
      const unsubscribe = actors.subscribe(finish)
      const stopSession = conversations!.subscribe(address.session.id, finish)
      const timer = setTimeout(() => {
        cleanup()
        resolve({ timedOut: true })
      }, timeoutMs)
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  }
  const act = async (task: TaskState, action: TeamAction): Promise<TeamReceipt> => {
    const saved = session(task)
    const head = resources.readTask(saved.latestTaskId)
    const caller = teamCaller(head)
    authorize(caller)
    let changed: TeamTaskView | undefined
    let message: string
    if (action.kind === 'create') {
      changed = await createTask(caller, action)
      message = `已创建 ${changed.id} · r${changed.revision}`
    } else if (action.kind === 'update') {
      changed = await updateTask(caller, action)
      message = `${changed.id} · ${changed.status} · r${changed.revision}${action.action === 'reassign' ? '；仅任务记录已改派，旧 worker 继续，新 owner 未启动。请显式停止或发送消息协调。' : ''}`
    } else if (action.kind === 'spawn') {
      await spawn(caller, action)
      message = `队友 ${action.name} 已创建。`
    } else if (action.kind === 'message') {
      await send(caller, action.target, action.message)
      message = `消息已被 ${action.target} 的基础 Inbox 接收；不代表已处理。`
    } else {
      const target = facts(session(head)).members.find((member) => member.name === action.target && member.phase === 'active')
      if (!target) fail('TEAM_MEMBER_NOT_FOUND', '队友不存在。')
      await subagentHost(resources).interrupt(caller, target.id)
      message = `已请求中断 ${target.name} 的当前执行；任务 owner 保留。`
    }
    return { teamId: saved.id, revision: facts(session(head)).revision, message, ...(changed ? { task: changed } : {}) }
  }
  return {
    read,
    list,
    spawn,
    createTask,
    updateTask,
    send,
    wait,
    act,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      const unsubscribe = actors.subscribe(listener)
      return () => {
        listeners.delete(listener)
        unsubscribe()
      }
    },
  }
}
const hosts = new WeakMap<PiResources['scope'], TeamHost>()
export const teamHost = (resources: PiResources): TeamHost => {
  const existing = hosts.get(resources.scope)
  if (existing) return existing
  const host = createTeamHost(resources)
  hosts.set(resources.scope, host)
  return host
}
