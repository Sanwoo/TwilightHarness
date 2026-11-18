import type { JsonValue, TaskState } from '@workspace/shared'
import { parseDto } from '@workspace/shared/common'
import { projectTeamTask, TeamError, teamToolSchemas } from '@workspace/shared/tasks'
import { SubagentError } from '../execution/agent/subagent-host.ts'
import { teamCaller, teamHost } from './agent-team.ts'
import { ToolExecutionError } from '../execution/tools/tool-registry.ts'

export const executeTeamTool = async (
  resources: Parameters<typeof teamHost>[0],
  task: TaskState,
  name: string,
  args: unknown,
  requestId: string,
  signal: AbortSignal,
  childId?: string,
): Promise<JsonValue> => {
  const host = teamHost(resources)
  const caller = teamCaller(task, childId)
  try {
    if (name === 'spawn_teammate') return { ...(await host.spawn(caller, parseDto(teamToolSchemas.spawn_teammate, args), signal, requestId)) }
    if (name === 'send_message') {
      const input = parseDto(teamToolSchemas.send_message, args)
      await host.send(caller, input.target, input.message, signal, requestId)
      return { accepted: true, processed: false }
    }
    if (name === 'team_wait') return { ...(await host.wait(caller, signal, parseDto(teamToolSchemas.team_wait, args).timeoutMs)) }
    if (name === 'team_task_create') return { ...(await host.createTask(caller, parseDto(teamToolSchemas.team_task_create, args), signal)) }
    if (name === 'team_task_update') return { ...(await host.updateTask(caller, parseDto(teamToolSchemas.team_task_update, args), signal)) }
    const team = host.list(caller)
    if (name === 'team_task_get') {
      const input = parseDto(teamToolSchemas.team_task_get, args)
      const task = team.tasks.find((task) => task.id === input.taskId)
      if (!task) throw new TeamError('TEAM_TASK_NOT_FOUND', '团队任务不存在。')
      return { ...projectTeamTask(team, task) }
    }
    if (name === 'team_task_list') return { teamRevision: team.revision, tasks: team.tasks.filter((task) => task.status !== 'deleted').map((task) => ({ ...projectTeamTask(team, task) })) }
    const view = await host.read(task)
    return { teamRevision: view.revision, members: view.members.map((member) => ({ ...member, target: member.name, childId: member.role === 'teammate' ? member.id : null })) }
  } catch (error: unknown) {
    if (error instanceof TeamError || error instanceof SubagentError) throw new ToolExecutionError(error.code, error.message)
    throw error
  }
}
