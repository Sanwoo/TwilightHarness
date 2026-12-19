/** Session-owned Team host: identity binding, view projection and delegated Team operations. */
import { type TaskState } from '@workspace/shared/tasks'
import { subagentParent } from '../execution/agent/subagent-host.ts'
import { createTeamActions } from './agent-team-actions.ts'
import type { TeamCaller, TeamHost, TeamResources } from './agent-team-contracts.ts'
import { createTeamContext } from './agent-team-support.ts'
import { readTeamView } from './agent-team-view.ts'
export type { TeamCaller, TeamHost } from './agent-team-contracts.ts'

/** Pin a caller identity to its task version and child attempt. */
export const teamCaller = (task: TaskState, childId?: string): TeamCaller => ({
  ...subagentParent(task, childId),
  taskVersion: task.version,
  attempt: childId ? task.children.find((child) => child.id === childId)!.attempt : task.attempt,
})

/** Ordinary children do not acquire Team authority just by sharing the Lead's task journal. */
export const teamIdentity = (resources: Pick<TeamResources, 'conversations'>, task: TaskState, childId?: string): { role: 'lead' | 'teammate'; name: string } | undefined => {
  const saved = resources.conversations.find(task.taskId)
  if (!saved) return undefined
  if (!childId) return { role: 'lead', name: 'lead' }
  const child = task.children.find((child) => child.id === childId)
  const member = saved.team?.members.find((member) => member.id === child?.work?.agent.sessionId && member.taskId === task.taskId && member.taskVersion === task.version && member.phase !== 'failed')
  return member && child?.work?.subagent?.parentSessionId === saved.id && !child.work.disposed ? { role: 'teammate', name: member.name } : undefined
}

const createTeamHost = (resources: TeamResources): TeamHost => {
  const context = createTeamContext(resources)
  const actions = createTeamActions(context, teamCaller)
  return {
    read: (task): ReturnType<TeamHost['read']> => readTeamView(context, task, teamCaller),
    ...actions,
  }
}

const hosts = new WeakMap<TeamResources['scope'], TeamHost>()
/** Return the cached Team host bound to the current profile scope. */
export const teamHost = (resources: TeamResources): TeamHost => {
  const existing = hosts.get(resources.scope)
  if (existing) return existing
  const host = createTeamHost(resources)
  hosts.set(resources.scope, host)
  return host
}
