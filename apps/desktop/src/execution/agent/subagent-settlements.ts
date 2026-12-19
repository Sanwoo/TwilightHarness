import { snapshotJsonValue } from '@workspace/shared/common'
import { subagentAttemptFinished, type ChildState, type SubagentResult, type SubagentSettlement, type TaskState } from '@workspace/shared/tasks'
import type { PiResources } from './pi-resources.ts'
import { authorizeSubagent } from './subagent-access.ts'

type Resources = Pick<PiResources, 'readTask' | 'readTaskVersion' | 'readArtifact' | 'projectSnapshot'>

const captured = (
  child: ChildState,
  attempt: number,
): { agent: NonNullable<ChildState['work']>['agent']; activation: NonNullable<NonNullable<ChildState['work']>['activation']>; phase: ChildState['phase'] } => {
  const work = child.work
  const saved = attempt === child.attempt ? undefined : work?.attempts.find((row) => row.attempt === attempt)
  const activation = attempt === child.attempt ? work?.activation : saved?.activation
  if (!work || !activation || (attempt !== child.attempt && !saved)) throw new Error('Subagent settlement activation unavailable')
  const phase = saved?.phase ?? child.phase
  if (!subagentAttemptFinished(phase)) throw new Error('Subagent settlement is not captured')
  return { agent: saved?.agent ?? work.agent, activation, phase }
}

/** Read the captured attempt; continuation must never redirect an earlier result to the latest draft. */
export const readSubagentResult = (resources: Pick<Resources, 'readArtifact'>, task: TaskState, child: ChildState, attempt = child.attempt): SubagentResult => {
  const { agent, activation, phase } = captured(child, attempt)
  const output = agent.draft ? resources.readArtifact(task.projectId, agent.draft) : agent.notice
  return {
    childId: child.id,
    attempt,
    activationId: activation.id,
    phase,
    output,
    ...(phase === 'completed' && activation.outputSchema && agent.draft ? { structured: snapshotJsonValue(JSON.parse(output)) } : {}),
  }
}

/** Only Host-owned input metadata reaches this resolver; model-authored address text grants no access. */
export const subagentSettlementText = (resources: Resources, recipient: TaskState, address: SubagentSettlement, parentId = recipient.taskId): string => {
  const source = loadSettlementSource(resources, recipient, address)
  const child = source.children.find((row) => row.id === address.childId && row.version === address.taskVersion)
  const work = child?.work
  const recipientAgent = parentId === recipient.taskId ? recipient.agent : recipient.children.find((row) => row.id === parentId)?.work?.agent
  assertDirectSettlement(source, recipient, parentId, child, work, recipientAgent)
  const saved = captured(child!, address.attempt)
  if (saved.activation.id !== address.activationId) throw new Error('Subagent settlement activation changed')
  authorizeSubagent(
    {
      ...resources,
      readTaskVersion: (taskId, version): TaskState => {
        const value = resources.readTaskVersion(taskId, version)
        if (value.taskId !== taskId || value.version !== version) throw new Error('Subagent settlement history unavailable')
        return value
      },
    },
    source,
    { ...child!, work: { ...work!, agent: saved.agent } },
  )
  return JSON.stringify({ event: 'subagent_settled', ...readSubagentResult(resources, source, child!, address.attempt) })
}

const loadSettlementSource = (resources: Resources, recipient: TaskState, address: SubagentSettlement): TaskState => {
  const head = resources.readTask(address.taskId)
  const source = head.version === address.taskVersion ? head : resources.readTaskVersion(address.taskId, address.taskVersion)
  if (!source || source.taskId !== address.taskId || source.version !== address.taskVersion || source.projectId !== recipient.projectId || source.owner_device_id !== recipient.owner_device_id)
    throw new Error('Subagent settlement task ownership changed')
  return source
}

const assertDirectSettlement = (
  source: TaskState,
  recipient: TaskState,
  parentId: string,
  child: ChildState | undefined,
  work: NonNullable<ChildState['work']> | undefined,
  recipientAgent: NonNullable<NonNullable<ChildState['work']>['agent']> | undefined,
): void => {
  if (
    !child ||
    !work?.subagent ||
    !recipientAgent ||
    work.subagent.parentSessionId !== recipientAgent.sessionId ||
    (parentId === recipient.taskId
      ? work.parentId !== source.taskId || (source.taskId !== recipient.taskId && (!source.conversation || source.conversation.id !== recipient.conversation?.id))
      : source.taskId !== recipient.taskId || work.parentId !== parentId)
  )
    throw new Error('Subagent settlement is not from this direct child Session')
}
