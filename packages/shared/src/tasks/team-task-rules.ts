/**
 * Module: tasks/team-task-rules
 * Responsibility: pure team task transition rules, error type, readiness and write-scope validation.
 * Boundary: shared task domain logic; never persists or performs host authorization side effects.
 */
import type { TeamState, TeamTask, TeamUpdateTask } from './agent-team.js'

/** Error raised for invalid team task transitions and arguments. */
export class TeamError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/** A task is ready when every non-deleted dependency has completed. */
export const teamTaskReady = (team: TeamState, task: TeamTask): boolean => task.blockedBy.every((id) => team.tasks.some((other) => other.id === id && other.status === 'completed'))

/** Trim a required task title or description, rejecting blank input. */
export const required = (value: string): string => {
  if (!value.trim()) throw new TeamError('TEAM_INVALID_ARGUMENT', '任务标题和说明不能为空。')
  return value.trim()
}

/** Normalize and validate workspace-relative write scopes. */
export const writeScopes = (values: string[]): string[] => [
  ...new Set(
    values.map((value) => {
      const path = value.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
      if (!path || path.startsWith('/') || /^[a-z]:/iu.test(path) || path.split('/').some((part) => !part || part === '.' || part === '..'))
        throw new TeamError('TEAM_INVALID_WRITE_SCOPE', `写入范围须为工作区相对路径：${value}`)
      return path
    }),
  ),
]

const assertTeamTaskEditable = (team: TeamState, callerId: string, current: TeamTask, input: TeamUpdateTask): void => {
  if (current.revision !== input.expectedRevision) throw new TeamError('TEAM_TASK_STALE_REVISION', `任务已更新，请刷新（当前 r${current.revision}）。`)
  if (current.status === 'deleted') throw new TeamError('TEAM_TASK_DELETED', '任务已删除。')
  if (input.action !== 'claim' && input.action !== 'reassign' && callerId !== team.id && current.ownerId !== callerId) throw new TeamError('TEAM_TASK_UNAUTHORIZED', '此操作需要任务 owner 或 Lead。')
}

const claimTeamTask = (team: TeamState, current: TeamTask, callerId: string): TeamTask => {
  if (current.ownerId && current.ownerId !== callerId) throw new TeamError('TEAM_TASK_ALREADY_CLAIMED', '任务已有其他 owner。')
  if (current.status !== 'pending' || !teamTaskReady(team, current)) throw new TeamError('TEAM_TASK_BLOCKED', '任务当前不可认领；请核对状态与依赖。')
  return { ...current, status: 'in_progress', ownerId: callerId }
}

const releaseOrCompleteTeamTask = (current: TeamTask, action: 'release' | 'complete'): TeamTask => {
  if (current.status !== 'in_progress') throw new TeamError('TEAM_TASK_INVALID_TRANSITION', '只有进行中的任务可释放或完成。')
  const next: TeamTask = { ...current, status: action === 'release' ? 'pending' : 'completed' }
  if (action === 'release') delete next.ownerId
  return next
}

const reopenTeamTask = (current: TeamTask): TeamTask => {
  if (current.status !== 'completed') throw new TeamError('TEAM_TASK_INVALID_TRANSITION', '只有已完成任务可重新打开。')
  const next: TeamTask = { ...current, status: 'pending' }
  delete next.ownerId
  return next
}

const reassignTeamTask = (team: TeamState, current: TeamTask, input: TeamUpdateTask, lead: boolean): TeamTask => {
  if (!lead) throw new TeamError('TEAM_LEAD_REQUIRED', '只有 Lead 可改派任务。')
  if (!['pending', 'in_progress'].includes(current.status)) throw new TeamError('TEAM_TASK_INVALID_TRANSITION', '请先重新打开已完成任务。')
  const name = input.owner?.trim()
  if (!name) {
    const next: TeamTask = { ...current, status: 'pending' }
    delete next.ownerId
    return next
  }
  if (!teamTaskReady(team, current)) throw new TeamError('TEAM_TASK_BLOCKED', '任务依赖尚未完成。')
  const id = name === 'lead' ? team.id : team.members.find((member) => member.name === name && member.phase === 'active')?.id
  if (!id) throw new TeamError('TEAM_MEMBER_NOT_FOUND', '目标队友不存在或尚未成功创建。')
  return { ...current, ownerId: id, status: 'in_progress' }
}

const editTeamTask = (current: TeamTask, input: TeamUpdateTask): TeamTask => {
  if (input.subject === undefined && input.description === undefined && input.writeScopes === undefined) throw new TeamError('TEAM_INVALID_ARGUMENT', '请提供要修改的任务字段。')
  const next: TeamTask = { ...current }
  if (input.subject !== undefined) next.subject = required(input.subject)
  if (input.description !== undefined) next.description = required(input.description)
  if (input.writeScopes !== undefined) next.writeScopes = writeScopes(input.writeScopes)
  return next
}

const setTeamTaskDependencies = (current: TeamTask, input: TeamUpdateTask): TeamTask => {
  if (!input.blockedBy) throw new TeamError('TEAM_INVALID_ARGUMENT', '请提供完整的依赖列表。')
  return { ...current, blockedBy: input.blockedBy }
}

const deleteTeamTask = (team: TeamState, current: TeamTask): TeamTask => {
  if (team.tasks.some((task) => task.id !== current.id && task.status !== 'deleted' && task.blockedBy.includes(current.id))) throw new TeamError('TEAM_TASK_HAS_DEPENDENTS', '其他任务仍依赖此任务。')
  return { ...current, status: 'deleted' }
}

/** Apply one validated task action and return the unrevisioned next board record. */
export const applyTeamTaskUpdate = (team: TeamState, callerId: string, current: TeamTask, input: TeamUpdateTask): TeamTask => {
  assertTeamTaskEditable(team, callerId, current, input)
  const lead = callerId === team.id
  switch (input.action) {
    case 'claim':
      return claimTeamTask(team, current, callerId)
    case 'release':
    case 'complete':
      return releaseOrCompleteTeamTask(current, input.action)
    case 'reopen':
      return reopenTeamTask(current)
    case 'reassign':
      return reassignTeamTask(team, current, input, lead)
    case 'edit':
      return editTeamTask(current, input)
    case 'set_dependencies':
      return setTeamTaskDependencies(current, input)
    case 'delete':
      return deleteTeamTask(team, current)
  }
}
