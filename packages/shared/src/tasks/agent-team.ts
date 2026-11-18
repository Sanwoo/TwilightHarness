import { Type, type Static } from 'typebox'
import type { IpcMethod, IpcMethodsBridge } from '../common/ipc-contract.js'
import { LocalId, Revision } from '../common/identity.js'
import { ScopeInput } from '../common/ipc-contract.js'
import { teamMessageLimit } from './team-message.js'

const exact = { additionalProperties: false }
const text = (maxLength: number): ReturnType<typeof Type.String> => Type.String({ minLength: 1, maxLength })
export const TeamNameSchema = Type.String({ minLength: 1, maxLength: 64, pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' })
export const TeamMemberSchema = Type.Object(
  {
    id: LocalId,
    name: TeamNameSchema,
    description: text(200),
    context: Type.Enum(['fresh', 'fork']),
    phase: Type.Enum(['provisioning', 'active', 'failed']),
    revision: Revision,
    taskId: LocalId,
    taskVersion: Revision,
    requestId: LocalId,
    error: Type.Optional(Type.String()),
  },
  exact,
)
export const TeamTaskSchema = Type.Object(
  {
    id: LocalId,
    revision: Revision,
    subject: text(200),
    description: text(16384),
    status: Type.Enum(['pending', 'in_progress', 'completed', 'deleted']),
    ownerId: Type.Optional(LocalId),
    blockedBy: Type.Array(LocalId, { uniqueItems: true }),
    writeScopes: Type.Array(text(4096), { uniqueItems: true }),
  },
  exact,
)
export const TeamStateSchema = Type.Object({ id: LocalId, revision: Revision, members: Type.Array(TeamMemberSchema), tasks: Type.Array(TeamTaskSchema) }, exact)
export type TeamMember = Static<typeof TeamMemberSchema>
export type TeamTask = Static<typeof TeamTaskSchema>
export type TeamState = Static<typeof TeamStateSchema>
export const TeamTaskViewSchema = Type.Object(
  {
    ...TeamTaskSchema.properties,
    ownerName: Type.Optional(TeamNameSchema),
    ready: Type.Boolean(),
    writeScopeWarnings: Type.Array(Type.String()),
  },
  exact,
)
export type TeamTaskView = Static<typeof TeamTaskViewSchema>
export const TeamViewSchema = Type.Object(
  {
    id: LocalId,
    revision: Revision,
    mutable: Type.Boolean(),
    reason: Type.Union([Type.String(), Type.Null()]),
    members: Type.Array(
      Type.Object(
        {
          id: LocalId,
          name: TeamNameSchema,
          role: Type.Enum(['lead', 'teammate']),
          phase: Type.Enum(['provisioning', 'active', 'failed']),
          status: Type.Enum(['running', 'inactive', 'provisioning', 'failed']),
          resident: Type.Boolean(),
          reason: Type.Union([Type.String(), Type.Null()]),
          description: Type.String(),
          taskId: LocalId,
          taskVersion: Revision,
          attempt: Revision,
        },
        exact,
      ),
    ),
    tasks: Type.Array(TeamTaskViewSchema),
  },
  exact,
)
export type TeamView = Static<typeof TeamViewSchema>
export const SpawnTeammateSchema = Type.Object(
  {
    expectedRevision: Revision,
    name: TeamNameSchema,
    description: text(200),
    prompt: text(8000),
    context: Type.Optional(Type.Enum(['fresh', 'fork'])),
  },
  exact,
)
export type SpawnTeammate = Static<typeof SpawnTeammateSchema>
export const TeamCreateTaskSchema = Type.Object(
  {
    expectedRevision: Revision,
    subject: text(200),
    description: text(16384),
    blockedBy: Type.Optional(Type.Array(LocalId, { uniqueItems: true })),
    writeScopes: Type.Optional(Type.Array(text(4096))),
  },
  exact,
)
export type TeamCreateTask = Static<typeof TeamCreateTaskSchema>
export const TeamUpdateTaskSchema = Type.Object(
  {
    taskId: LocalId,
    expectedRevision: Revision,
    action: Type.Enum(['claim', 'release', 'edit', 'set_dependencies', 'complete', 'reopen', 'reassign', 'delete']),
    subject: Type.Optional(text(200)),
    description: Type.Optional(text(16384)),
    blockedBy: Type.Optional(Type.Array(LocalId, { uniqueItems: true })),
    writeScopes: Type.Optional(Type.Array(text(4096))),
    owner: Type.Optional(Type.String({ maxLength: 64 })),
  },
  exact,
)
export type TeamUpdateTask = Static<typeof TeamUpdateTaskSchema>
export const TeamMessageSchema = Type.Object({ target: TeamNameSchema, message: text(teamMessageLimit) }, exact)
export const teamToolSchemas = {
  spawn_teammate: SpawnTeammateSchema,
  list_agents: Type.Object({}, exact),
  send_message: TeamMessageSchema,
  team_wait: Type.Object({ timeoutMs: Type.Optional(Type.Integer({ minimum: 10000, maximum: 60000 })) }, exact),
  team_task_create: TeamCreateTaskSchema,
  team_task_get: Type.Object({ taskId: LocalId }, exact),
  team_task_list: Type.Object({}, exact),
  team_task_update: TeamUpdateTaskSchema,
} as const
export const TeamAddressSchema = Type.Object({ ...ScopeInput.properties, projectId: LocalId, conversationId: LocalId }, exact)
export type TeamAddress = Static<typeof TeamAddressSchema>
export const TeamActionSchema = Type.Union([
  Type.Object({ kind: Type.Literal('spawn'), ...SpawnTeammateSchema.properties }, exact),
  Type.Object({ kind: Type.Literal('create'), ...TeamCreateTaskSchema.properties }, exact),
  Type.Object({ kind: Type.Literal('update'), ...TeamUpdateTaskSchema.properties }, exact),
  Type.Object({ kind: Type.Literal('message'), ...TeamMessageSchema.properties }, exact),
  Type.Object({ kind: Type.Literal('interrupt'), target: TeamNameSchema }, exact),
])
export type TeamAction = Static<typeof TeamActionSchema>
export const TeamActionInput = Type.Object({ ...TeamAddressSchema.properties, action: TeamActionSchema }, exact)
export type TeamActionRequest = Static<typeof TeamActionInput>
export const TeamReceiptSchema = Type.Object(
  {
    teamId: LocalId,
    revision: Revision,
    message: Type.String(),
    task: Type.Optional(TeamTaskViewSchema),
  },
  exact,
)
export type TeamReceipt = Static<typeof TeamReceiptSchema>
export const teamChannels = { read: 'team:read', act: 'team:act', changed: 'team:changed' } as const
export interface TeamBridge extends IpcMethodsBridge<typeof teamMethods> {
  onTeamChanged: (listener: () => void) => () => void
}

export class TeamError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}
export const emptyTeam = (id: string): TeamState => ({ id, revision: 0, members: [], tasks: [] })
export const teamTaskReady = (team: TeamState, task: TeamTask): boolean => task.blockedBy.every((id) => team.tasks.some((other) => other.id === id && other.status === 'completed'))

/** Validate the whole current DAG, including edits made to an already assigned task. */
export const validateTeamGraph = (tasks: TeamTask[]): void => {
  const rows = new Map(tasks.filter((task) => task.status !== 'deleted').map((task) => [task.id, task]))
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): void => {
    if (visiting.has(id)) throw new TeamError('TEAM_TASK_DEPENDENCY_CYCLE', `任务依赖形成循环：${id}`)
    if (visited.has(id)) return
    const task = rows.get(id)
    if (!task) throw new TeamError('TEAM_TASK_NOT_FOUND', `依赖任务不存在或已删除：${id}`)
    visiting.add(id)
    task.blockedBy.forEach(visit)
    visiting.delete(id)
    visited.add(id)
  }
  rows.forEach((task) => visit(task.id))
}
const required = (value: string): string => {
  if (!value.trim()) throw new TeamError('TEAM_INVALID_ARGUMENT', '任务标题和说明不能为空。')
  return value.trim()
}
const writeScopes = (values: string[]): string[] => [
  ...new Set(
    values.map((value) => {
      const path = value.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
      if (!path || path.startsWith('/') || /^[a-z]:/iu.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..'))
        throw new TeamError('TEAM_INVALID_WRITE_SCOPE', `写入范围须为工作区相对路径：${value}`)
      return path
    }),
  ),
]
export const projectTeamTask = (team: TeamState, task: TeamTask): TeamTaskView => ({
  ...task,
  ...(task.ownerId ? { ownerName: task.ownerId === team.id ? 'lead' : team.members.find((member) => member.id === task.ownerId)!.name } : {}),
  ready: task.status === 'pending' && teamTaskReady(team, task),
  writeScopeWarnings: team.tasks
    .filter((other) => other.id !== task.id && other.status === 'in_progress' && task.writeScopes.some((a) => other.writeScopes.some((b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`))))
    .map((other) => `写入范围与 ${other.id} 重叠；此提示不建立文件锁或写权限。`),
})
export const createTeamTask = (team: TeamState, input: TeamCreateTask): TeamTask => {
  if (input.expectedRevision !== team.revision) throw new TeamError('TEAM_STALE_REVISION', `团队已更新，请刷新（当前 r${team.revision}）。`)
  if (team.tasks.filter((task) => task.status !== 'deleted').length >= 500) throw new TeamError('TEAM_TASK_LIMIT', '团队任务数已达上限。')
  const task: TeamTask = {
    id: `task-${team.tasks.length + 1}`,
    revision: 1,
    subject: required(input.subject),
    description: required(input.description),
    status: 'pending',
    blockedBy: input.blockedBy ?? [],
    writeScopes: writeScopes(input.writeScopes ?? []),
  }
  validateTeamGraph([...team.tasks, task])
  return task
}

/** Pure transition rules; the Host calls this inside the Lead Session's durable commit. */
export const updateTeamTask = (team: TeamState, callerId: string, input: TeamUpdateTask): TeamTask => {
  const current = team.tasks.find((task) => task.id === input.taskId)
  if (!current) throw new TeamError('TEAM_TASK_NOT_FOUND', '团队任务不存在。')
  if (current.revision !== input.expectedRevision) throw new TeamError('TEAM_TASK_STALE_REVISION', `任务已更新，请刷新（当前 r${current.revision}）。`)
  if (current.status === 'deleted') throw new TeamError('TEAM_TASK_DELETED', '任务已删除。')
  const lead = callerId === team.id
  if (input.action !== 'claim' && input.action !== 'reassign' && !lead && current.ownerId !== callerId) throw new TeamError('TEAM_TASK_UNAUTHORIZED', '此操作需要任务 owner 或 Lead。')
  let next = { ...current }
  switch (input.action) {
    case 'claim':
      if (current.ownerId && current.ownerId !== callerId) throw new TeamError('TEAM_TASK_ALREADY_CLAIMED', '任务已有其他 owner。')
      if (current.status !== 'pending' || !teamTaskReady(team, current)) throw new TeamError('TEAM_TASK_BLOCKED', '任务当前不可认领；请核对状态与依赖。')
      next = { ...current, status: 'in_progress', ownerId: callerId }
      break
    case 'release':
    case 'complete':
      if (current.status !== 'in_progress') throw new TeamError('TEAM_TASK_INVALID_TRANSITION', '只有进行中的任务可释放或完成。')
      next.status = input.action === 'release' ? 'pending' : 'completed'
      if (input.action === 'release') delete next.ownerId
      break
    case 'reopen':
      if (current.status !== 'completed') throw new TeamError('TEAM_TASK_INVALID_TRANSITION', '只有已完成任务可重新打开。')
      next.status = 'pending'
      delete next.ownerId
      break
    case 'reassign': {
      if (!lead) throw new TeamError('TEAM_LEAD_REQUIRED', '只有 Lead 可改派任务。')
      if (!['pending', 'in_progress'].includes(current.status)) throw new TeamError('TEAM_TASK_INVALID_TRANSITION', '请先重新打开已完成任务。')
      const name = input.owner?.trim()
      if (!name) {
        next.status = 'pending'
        delete next.ownerId
        break
      }
      if (!teamTaskReady(team, current)) throw new TeamError('TEAM_TASK_BLOCKED', '任务依赖尚未完成。')
      const id = name === 'lead' ? team.id : team.members.find((member) => member.name === name && member.phase === 'active')?.id
      if (!id) throw new TeamError('TEAM_MEMBER_NOT_FOUND', '目标队友不存在或尚未成功创建。')
      next = { ...current, ownerId: id, status: 'in_progress' }
      break
    }
    case 'edit':
      if (input.subject === undefined && input.description === undefined && input.writeScopes === undefined) throw new TeamError('TEAM_INVALID_ARGUMENT', '请提供要修改的任务字段。')
      if (input.subject !== undefined) next.subject = required(input.subject)
      if (input.description !== undefined) next.description = required(input.description)
      if (input.writeScopes !== undefined) next.writeScopes = writeScopes(input.writeScopes)
      break
    case 'set_dependencies':
      if (!input.blockedBy) throw new TeamError('TEAM_INVALID_ARGUMENT', '请提供完整的依赖列表。')
      next.blockedBy = input.blockedBy
      break
    case 'delete':
      if (team.tasks.some((task) => task.id !== current.id && task.status !== 'deleted' && task.blockedBy.includes(current.id)))
        throw new TeamError('TEAM_TASK_HAS_DEPENDENTS', '其他任务仍依赖此任务。')
      next.status = 'deleted'
      break
  }
  next.revision++
  validateTeamGraph(team.tasks.map((task) => (task.id === next.id ? next : task)))
  return next
}

export const teamPolicy = `Agent Teams uses the existing child Host and Lead Session. The Lead and named teammates share the same workspace. writeScopes only warn about overlaps; they grant no permission or file lock. Task revisions guard board records only, never filesystem effects. Use list_agents and team_task_list/get, then claim with the current task revision before working and complete explicitly. Failed, inactive or interrupted workers retain task ownership. Only the Lead may reassign. Reassign changes the board only: it never stops the old worker or starts the new owner. Coordinate explicitly with interrupt_agent (childId from list_agents), send_message or the basic child controls. spawn_teammate and team_task_create require expectedRevision from list_agents/team_task_list's teamRevision. Member provisioning/active/failed describes creation; running/inactive describes execution, independently of task status. send_message frames the actual sender and uses the target's basic Inbox. Accepted does not mean processed. Sending to an inactive teammate explicitly resumes it under the basic child rules. team_wait observes future changes only and never starts work; re-list after wake or timeout. No active peers returns noProgress. wait_agent retains its basic direct-child result-wait contract. Required teammate work must settle before the Lead's final response.`

export const teamMethods = {
  getTeam: { channel: teamChannels.read, input: TeamAddressSchema, output: TeamViewSchema },
  actOnTeam: { channel: teamChannels.act, input: TeamActionInput, output: TeamReceiptSchema },
} as const satisfies Record<string, IpcMethod>
