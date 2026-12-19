/** Team view projection: Lead status, teammate availability and Team tasks derived from durable state. */
import { projectTeamTask, type TaskState, type TeamMember, type TeamView } from '@workspace/shared/tasks'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { verifySubagentResume } from '../execution/agent/subagent-host.ts'
import type { ConversationState } from './conversation-store.ts'
import { failTeam, recoverTeamMembers } from './agent-team-support.ts'
import type { TeamCaller, TeamContext } from './agent-team-contracts.ts'

type CallerFactory = (task: TaskState, childId?: string) => TeamCaller

const leadView = (context: TeamContext, saved: ConversationState, head: TaskState, reason: string | null): TeamView['members'][number] => ({
  id: saved.id,
  name: 'lead',
  role: 'lead',
  phase: 'active',
  status: head.phase === 'running' && !head.agent?.execution?.outcome ? 'running' : 'inactive',
  resident: context.actors.parentAvailable(head, head.taskId),
  reason,
  description: 'Lead',
  taskId: head.taskId,
  taskVersion: head.version,
  attempt: head.attempt,
})

const memberView = (context: TeamContext, member: TeamMember): TeamView['members'][number] => {
  const record = context.childRecord(member)
  let unavailable = member.error ?? null
  if (member.phase === 'active') {
    try {
      if (!record) throw new Error('队友执行记录不可用。')
      verifySubagentResume(context.resources, record.task, record.child)
    } catch (error: unknown) {
      unavailable = error instanceof Error ? error.message : '队友不可恢复。'
    }
  }
  const resident = !!record && context.actors.has(record.task, member.id)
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
}

const readTeamReason = (context: TeamContext, head: TaskState, callerOf: CallerFactory): string | null => {
  try {
    context.authorize(callerOf(head))
    return null
  } catch (error: unknown) {
    return error instanceof Error ? error.message : 'Lead 不可操作。'
  }
}

/** Project current Team and member state; unavailable or stale members stay visible with reasons. */
export const readTeamView = async (context: TeamContext, task: TaskState, callerOf: CallerFactory): Promise<TeamView> => {
  const initial = context.session(task)
  if (initial.projectId !== task.projectId || initial.ownerDeviceId !== task.owner_device_id || !task.agent) failTeam('TEAM_UNAVAILABLE', 'Lead Session 不可用。')
  verifyPiInputs(context.resources.registry, task, task.agent, context.resources.projectSnapshot(task.projectId))
  await recoverTeamMembers(context, initial)
  const saved = context.session(task)
  const team = context.facts(saved)
  const head = context.resources.readTask(saved.latestTaskId)
  const reason = readTeamReason(context, head, callerOf)
  return {
    id: team.id,
    revision: team.revision,
    mutable: reason === null,
    reason,
    members: [leadView(context, saved, head, reason), ...team.members.map((member): TeamView['members'][number] => memberView(context, member))],
    tasks: team.tasks.map((task) => projectTeamTask(team, task)),
  }
}
