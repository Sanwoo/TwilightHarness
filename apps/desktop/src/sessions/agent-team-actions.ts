/** Team mutation actions: named teammates, Team tasks, messages, waits and interrupts. */
import {
  createTeamTask,
  projectTeamTask,
  teamMessageBytes,
  teamMessageContent,
  teamMessageLimit,
  updateTeamTask,
  type SpawnTeammate,
  type TeamAction,
  type TeamCreateTask,
  type TeamMember,
  type TeamReceipt,
  type TeamState,
  type TeamTaskView,
  type TeamUpdateTask,
  type TaskState,
} from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { subagentHost, subagentParent } from '../execution/agent/subagent-host.ts'
import { StorageRecoveryError } from '../kernel/errors/domain-error.ts'
import { failTeam } from './agent-team-support.ts'
import type { TeamAddress, TeamCaller, TeamContext } from './agent-team-contracts.ts'

type CallerFactory = (task: TaskState, childId?: string) => TeamCaller

/** Current durable Team facts for one authorized caller. */
const listTeam = (context: TeamContext, caller: TeamCaller): TeamState => context.facts(context.authorize(caller).session)

/** Provision one named teammate and settle its durable record on success or failure. */
const spawnTeamMember = async (context: TeamContext, caller: TeamCaller, input: SpawnTeammate, signal?: AbortSignal, requestId: string = randomUUID()): Promise<TeamMember> => {
  const address = context.authorize(caller)
  if (!address.lead) failTeam('TEAM_LEAD_REQUIRED', '只有 Lead 可创建命名队友。')
  if (input.name === 'lead' || !input.description.trim() || !input.prompt.trim()) failTeam('TEAM_INVALID_ARGUMENT', '请使用有效队友名称、说明和初始任务。')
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
  context.provisioning.add(member.id)
  try {
    await context.commit(
      caller,
      (team) => {
        if (team.revision !== input.expectedRevision) failTeam('TEAM_STALE_REVISION', `团队已更新，请刷新（当前 r${team.revision}）。`)
        if (team.members.some((row) => row.name === member.name)) failTeam('TEAM_MEMBER_NAME_TAKEN', '队友名称已被使用，不能重复创建。')
        if (team.members.length >= 32) failTeam('TEAM_MEMBER_LIMIT', '团队成员数已达上限。')
        return { ...team, members: [...team.members, member] }
      },
      signal,
    )
    try {
      await subagentHost(context.resources).start(caller, { prompt: input.prompt }, member.context === 'fork' ? 'fork' : 'spawn', signal, requestId, member.id)
    } catch (error: unknown) {
      if (error instanceof StorageRecoveryError) throw error
      await context.settle(address.session.id, member, 'failed', error instanceof Error ? error.message : '队友创建失败。')
      throw error
    }
    await context.settle(address.session.id, member, 'active')
    return { ...member, phase: 'active', revision: 2 }
  } finally {
    context.provisioning.delete(member.id)
  }
}

const projectTask = (team: TeamState, taskId: string): TeamTaskView => {
  const task = team.tasks.find((row) => row.id === taskId)!
  return projectTeamTask(team, task)
}

const createTaskForTeam = async (context: TeamContext, caller: TeamCaller, input: TeamCreateTask, signal?: AbortSignal): Promise<TeamTaskView> => {
  let taskId = ''
  const team = await context.commit(
    caller,
    (team) => {
      const task = createTeamTask(team, input)
      taskId = task.id
      return { ...team, tasks: [...team.tasks, task] }
    },
    signal,
  )
  return projectTask(team, taskId)
}

const updateTaskForTeam = async (context: TeamContext, caller: TeamCaller, input: TeamUpdateTask, signal?: AbortSignal): Promise<TeamTaskView> => {
  const team = await context.commit(
    caller,
    (team) => {
      const task = updateTeamTask(team, context.authorize(caller).id, input)
      return { ...team, tasks: team.tasks.map((row) => (row.id === task.id ? task : row)) }
    },
    signal,
  )
  return projectTask(team, input.taskId)
}

/** Relay one authenticated Team message through the existing Lead or child subagent service. */
const sendTeamMessage = async (context: TeamContext, caller: TeamCaller, target: string, message: string, signal?: AbortSignal, requestId: string = randomUUID()): Promise<void> => {
  const address = context.authorize(caller)
  if (target === address.name) failTeam('TEAM_INVALID_TARGET', '不能向自己发送团队消息。')
  const content = teamMessageContent(address.name, message)
  if (teamMessageBytes(content) > teamMessageLimit) failTeam('TEAM_MESSAGE_TOO_LARGE', `完整团队消息不得超过 ${teamMessageLimit} UTF-8 字节。`)
  signal?.throwIfAborted()
  if (target === 'lead') {
    await subagentHost(context.resources).relayTeam(caller, undefined, content, signal, requestId)
    return
  }
  const member = context.facts(address.session).members.find((member) => member.name === target && member.phase === 'active')
  if (!member) failTeam('TEAM_MEMBER_NOT_FOUND', '队友不存在或尚未成功创建。')
  const head = context.resources.readTask(address.session.latestTaskId)
  // The authenticated Team caller may address a sibling through the real Lead's child service.
  await subagentHost(context.resources).relayTeam(subagentParent(head), member.id, content, signal, requestId)
  context.changes.notify()
}

const peerIsActive = (context: TeamContext, member: TeamMember): boolean => {
  if (member.phase === 'provisioning') return true
  if (member.phase !== 'active') return false
  const record = context.childRecord(member)
  return !!record && context.actors.has(record.task, member.id) && ['ready', 'running'].includes(record.child.phase)
}

const hasActivePeers = (context: TeamContext, address: TeamAddress): boolean => {
  if (context.facts(address.session).members.some((member) => member.id !== address.id && peerIsActive(context, member))) return true
  if (address.lead) return false
  const head = context.resources.readTask(address.session.latestTaskId)
  return head.phase === 'running' && !head.agent?.execution?.outcome
}

/** Wait for a peer or Lead activity change while respecting cancellation and timeout. */
const waitTeam = (context: TeamContext, caller: TeamCaller, signal?: AbortSignal, timeoutMs = 30000): Promise<{ timedOut: boolean; noProgress?: string }> => {
  const address = context.authorize(caller)
  if (!hasActivePeers(context, address)) return Promise.resolve({ timedOut: false, noProgress: '没有其他运行中或创建中的成员；请先显式发送消息，再等待。' })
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
    const unsubscribe = context.actors.subscribe(finish)
    const stopSession = context.conversations.subscribe(address.session.id, finish)
    const timer = setTimeout(() => {
      cleanup()
      resolve({ timedOut: true })
    }, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

/** Execute one Team tool action against the authenticated Lead turn. */
const actTeam = async (context: TeamContext, callerOf: CallerFactory, task: TaskState, action: TeamAction): Promise<TeamReceipt> => {
  const saved = context.session(task)
  const head = context.resources.readTask(saved.latestTaskId)
  const caller = callerOf(head)
  context.authorize(caller)
  let changed: TeamTaskView | undefined
  let message: string
  if (action.kind === 'create') {
    changed = await createTaskForTeam(context, caller, action)
    message = `已创建 ${changed.id} · r${changed.revision}`
  } else if (action.kind === 'update') {
    changed = await updateTaskForTeam(context, caller, action)
    message = `${changed.id} · ${changed.status} · r${changed.revision}${action.action === 'reassign' ? '；仅任务记录已改派，旧 worker 继续，新 owner 未启动。请显式停止或发送消息协调。' : ''}`
  } else if (action.kind === 'spawn') {
    await spawnTeamMember(context, caller, action)
    message = `队友 ${action.name} 已创建。`
  } else if (action.kind === 'message') {
    await sendTeamMessage(context, caller, action.target, action.message)
    message = `消息已被 ${action.target} 的基础 Inbox 接收；不代表已处理。`
  } else {
    const target = context.facts(context.session(head)).members.find((member) => member.name === action.target && member.phase === 'active')
    if (!target) failTeam('TEAM_MEMBER_NOT_FOUND', '队友不存在。')
    await subagentHost(context.resources).interrupt(caller, target.id)
    message = `已请求中断 ${target.name} 的当前执行；任务 owner 保留。`
  }
  return { teamId: saved.id, revision: context.facts(context.session(head)).revision, message, ...(changed ? { task: changed } : {}) }
}

/** Subscribe to Team state and actor availability changes. */
const subscribeTeam = (context: TeamContext, listener: () => void): (() => void) => {
  const stopChanges = context.changes.subscribe(listener)
  const unsubscribe = context.actors.subscribe(listener)
  return () => {
    stopChanges()
    unsubscribe()
  }
}

/** Bind context-explicit Team operations to the public host method names. */
export const createTeamActions = (context: TeamContext, callerOf: CallerFactory) => ({
  list: (caller: TeamCaller): TeamState => listTeam(context, caller),
  spawn: (caller: TeamCaller, input: SpawnTeammate, signal?: AbortSignal, requestId?: string): Promise<TeamMember> => spawnTeamMember(context, caller, input, signal, requestId),
  createTask: (caller: TeamCaller, input: TeamCreateTask, signal?: AbortSignal): Promise<TeamTaskView> => createTaskForTeam(context, caller, input, signal),
  updateTask: (caller: TeamCaller, input: TeamUpdateTask, signal?: AbortSignal): Promise<TeamTaskView> => updateTaskForTeam(context, caller, input, signal),
  send: (caller: TeamCaller, target: string, message: string, signal?: AbortSignal, requestId?: string): Promise<void> => sendTeamMessage(context, caller, target, message, signal, requestId),
  wait: (caller: TeamCaller, signal?: AbortSignal, timeoutMs?: number): Promise<{ timedOut: boolean; noProgress?: string }> => waitTeam(context, caller, signal, timeoutMs),
  act: (task: TaskState, action: TeamAction): Promise<TeamReceipt> => actTeam(context, callerOf, task, action),
  subscribe: (listener: () => void): (() => void) => subscribeTeam(context, listener),
})
