/** Team caller authorization, durable commit helpers and recovery for Session-owned team facts. */
import { createChangeNotifier } from '@workspace/shared/common'
import { TeamError, emptyTeam, type TaskState, type TeamMember, type TeamState } from '@workspace/shared/tasks'
import { actorActivations } from '../execution/agent/actor-activations.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import type { ConversationState } from './conversation-store.ts'
import type { TeamAddress, TeamCaller, TeamContext, TeamResources } from './agent-team-contracts.ts'

/** Throw a Team domain error with the caller-visible code. */
export const failTeam: (code: string, message: string) => never = (code, message) => {
  throw new TeamError(code, message)
}

/** Resolve the durable Session that owns a Team task journal. */
export const sessionFor = (conversations: TeamResources['conversations'], task: TaskState): ConversationState =>
  conversations.find(task.taskId) ?? failTeam('TEAM_UNAVAILABLE', '团队需要持久 Session。')

/** Read Team facts or return the empty projection for a Session without Team state. */
export const teamFacts = (saved: ConversationState): TeamState => saved.team ?? emptyTeam(saved.id)

const callerMatches = (
  resources: TeamResources,
  conversations: TeamResources['conversations'],
  actors: ReturnType<typeof actorActivations>,
  caller: TeamCaller,
  task: TaskState,
  conversation: ConversationState,
  child: TaskState['children'][number] | undefined,
  lead: boolean,
  agent: NonNullable<TaskState['children'][number]['work']>['agent'] | undefined,
): boolean => {
  if (task.version !== caller.taskVersion) return false
  if ((lead ? task.attempt : child?.attempt) !== caller.attempt) return false
  if (agent?.sessionId !== caller.sessionId) return false
  if (conversation.projectId !== task.projectId) return false
  if (conversation.ownerDeviceId !== task.owner_device_id) return false
  if (!resources.taskControl?.confirmed()) return false
  if (!actors.parentAvailable(task, caller.id)) return false
  return !conversations.catalog().entries.some((entry) => entry.id === conversation.id && entry.archived)
}

const authorizeLead = (task: TaskState, conversation: ConversationState, caller: TeamCaller): TeamAddress => {
  if (caller.sessionId !== conversation.id || task.taskId !== conversation.latestTaskId) failTeam('TEAM_CALLER_UNAVAILABLE', 'Lead Turn 已变更。')
  return { task, session: conversation, id: conversation.id, name: 'lead', lead: true }
}

const authorizeMember = (team: TeamState, task: TaskState, conversation: ConversationState, caller: TeamCaller, child: TaskState['children'][number] | undefined): TeamAddress => {
  const member = team.members.find((member) => member.id === caller.sessionId && member.taskId === task.taskId && member.taskVersion === task.version)
  if (!member || member.phase === 'failed' || child?.work?.disposed || child?.work?.parentId !== task.taskId || child.work.subagent?.parentSessionId !== conversation.id)
    failTeam('TEAM_NOT_MEMBER', '此子代理不属于该团队。')
  return { task, session: conversation, id: member.id, name: member.name, lead: false }
}

/** Authorize one Lead or teammate caller against live Task, Session and actor ownership. */
const authorizeTeamCaller = (
  resources: TeamResources,
  conversations: TeamResources['conversations'],
  actors: ReturnType<typeof actorActivations>,
  session: (task: TaskState) => ConversationState,
  facts: (saved: ConversationState) => TeamState,
  caller: TeamCaller,
  saved?: ConversationState,
): TeamAddress => {
  const task = resources.readTask(caller.taskId)
  const conversation = saved ?? session(task)
  const child = task.children.find((child) => child.id === caller.id)
  const lead = caller.id === task.taskId
  const agent = lead ? task.agent : child?.work?.agent
  if (!callerMatches(resources, conversations, actors, caller, task, conversation, child, lead, agent)) failTeam('TEAM_CALLER_UNAVAILABLE', '调用者身份、执行权或 Session 已失效；请先恢复 Lead 会话。')
  verifyPiInputs(resources.registry, task, agent!, resources.projectSnapshot(task.projectId))
  if (lead) return authorizeLead(task, conversation, caller)
  return authorizeMember(facts(conversation), task, conversation, caller, child)
}

const childRecordFor = (resources: TeamResources, member: TeamMember): { task: TaskState; child: TaskState['children'][number] } | undefined => {
  const task = resources.findTask?.(member.taskId) ?? resources.readTask(member.taskId)
  const child = task.children.find((child) => child.id === member.id && child.version === member.taskVersion && child.work?.agent.sessionId === member.id)
  return task.version === member.taskVersion && child?.work?.subagent && child.work.startRequestId === member.requestId ? { task, child } : undefined
}

const settleTeamMember = async (context: Pick<TeamContext, 'conversations' | 'changes' | 'facts'>, id: string, member: TeamMember, phase: 'active' | 'failed', error?: string): Promise<void> => {
  await context.conversations.update(id, (saved) => {
    const team = context.facts(saved)
    const current = team.members.find((row) => row.id === member.id)
    if (!current || current.phase !== 'provisioning' || current.revision !== member.revision) failTeam('TEAM_PROVISIONING_CONFLICT', '队友创建记录已变更。')
    return {
      ...saved,
      team: {
        ...team,
        revision: team.revision + 1,
        members: team.members.map((row) => (row.id === member.id ? { ...row, phase, revision: row.revision + 1, ...(error ? { error } : {}) } : row)),
      },
    }
  })
  context.changes.notify()
}

const commitTeamState = async (
  context: Pick<TeamContext, 'authorize' | 'conversations' | 'changes' | 'facts'>,
  caller: TeamCaller,
  apply: (team: TeamState) => TeamState,
  signal?: AbortSignal,
): Promise<TeamState> => {
  const address = context.authorize(caller)
  const saved = await context.conversations.update(
    address.session.id,
    (saved) => {
      context.authorize(caller, saved)
      const current = context.facts(saved)
      return { ...saved, team: { ...apply(current), revision: current.revision + 1 } }
    },
    () => {
      signal?.throwIfAborted()
      context.authorize(caller)
    },
  )
  context.changes.notify()
  return context.facts(saved)
}

/** Recover provisioning members whose durable child record is missing or valid after restart. */
export const recoverTeamMembers = async (context: TeamContext, saved: ConversationState): Promise<void> => {
  for (const member of context.facts(saved).members.filter((member) => member.phase === 'provisioning' && !context.provisioning.has(member.id))) {
    const current = context.conversations.findById(saved.id)!
    if (current.team?.members.find((row) => row.id === member.id)?.phase !== 'provisioning') continue
    const record = context.childRecord(member)
    const valid = record?.child.work?.subagent?.parentSessionId === saved.id && record.child.work.parentId === record.task.taskId
    await context.settle(saved.id, member, valid ? 'active' : 'failed', valid ? undefined : '创建中断；未找到匹配的持久子代理。名称已保留。')
  }
}

/** Construct the shared context for one Team host without exposing mutable module state. */
export const createTeamContext = (resources: TeamResources): TeamContext => {
  const conversations = resources.conversations
  const actors = actorActivations(resources.scope)
  const provisioning = new Set<string>()
  const changes = createChangeNotifier()
  const session = (task: TaskState): ConversationState => sessionFor(conversations, task)
  const facts = (saved: ConversationState): TeamState => teamFacts(saved)
  const authorize = (caller: TeamCaller, saved?: ConversationState): TeamAddress => authorizeTeamCaller(resources, conversations, actors, session, facts, caller, saved)
  const childRecord = (member: TeamMember): { task: TaskState; child: TaskState['children'][number] } | undefined => childRecordFor(resources, member)
  const commitDeps = { conversations, changes, facts, authorize }
  return {
    resources,
    conversations,
    actors,
    provisioning,
    changes,
    session,
    facts,
    authorize,
    commit: (caller, apply, signal) => commitTeamState(commitDeps, caller, apply, signal),
    childRecord,
    settle: (id, member, phase, error) => settleTeamMember({ conversations, changes, facts }, id, member, phase, error),
  }
}
