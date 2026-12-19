/** Child-to-parent, parent-to-child and Team message delivery for the local subagent host. */
import { inboxDelivery, type ConversationTurn } from '@workspace/shared/sessions'
import { canonicalJson } from '@workspace/shared/common'
import type { ChildState, SubagentSend, SubagentSettlement, TaskState, TeamMessageContent } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import { sendSubagentContinuation, type SubagentParent, type SubagentReceipt } from './managed-subagent-continuation.ts'
import { fail, subagentParent, type SubagentHostContext } from './subagent-host-contract.ts'

const verifyAcceptedRoot = (accepted: ConversationTurn, child: ChildState, text: string, settlement?: SubagentSettlement): void => {
  if (
    accepted.source.kind !== 'child' ||
    accepted.source.id !== child.id ||
    canonicalJson(accepted.source.settlement ?? null) !== canonicalJson(settlement) ||
    canonicalJson(accepted.content) !== canonicalJson([{ kind: 'text', text }])
  )
    fail('INPUT_IDENTITY_REUSED', 'Settlement input identity was reused')
}

/** Enqueue a continuation request against the exact direct child member of an address. */
export const enqueueSubagent = async (
  context: SubagentHostContext,
  address: SubagentParent,
  input: SubagentSend,
  signal: AbortSignal | undefined,
  requestId: string,
  settlement?: SubagentSettlement,
): Promise<SubagentReceipt> =>
  sendSubagentContinuation(context.resources, { target: context.member(context.members(address), input.childId), input, signal, requestId, settlement, readParent: context.owner })

const deliverRoot = async (
  context: SubagentHostContext,
  task: TaskState,
  child: ChildState,
  parent: SubagentParent,
  text: string,
  requestId: string,
  settlement?: SubagentSettlement,
  team?: TeamMessageContent,
): Promise<void> => {
  const conversation = context.resources.conversations.find(task.taskId)
  if (!conversation || conversation.id !== parent.sessionId || !context.resources.taskControl?.confirmed()) fail('PARENT_UNAVAILABLE', 'Parent delivery requires its live Host')
  const head = context.resources.readTask(conversation.latestTaskId)
  const accepted = settlement ? conversation.turns.find((row) => row.requestId === requestId) : undefined
  if (accepted) {
    verifyAcceptedRoot(accepted, child, text, settlement)
    return
  }
  const running = head.phase === 'running' && !head.agent?.execution?.outcome && head.agent?.execution?.status !== 'stopping'
  const send = team ? context.resources.taskControl!.sendTeam : context.resources.taskControl!.send
  await send(conversation.id, {
    id: requestId,
    requestId,
    source: team ? { kind: 'team', id: child.id } : { kind: 'child', id: child.id, ...(settlement ? { settlement } : {}) },
    content: team ? team.map((part) => ({ kind: 'text', text: part.text })) : [{ kind: 'text', text }],
    ...inboxDelivery(running ? 'steer' : 'followup'),
  })
}

/** Deliver one child settlement or continuation to its direct parent or root Session inbox. */
export const deliverSubagent = async (
  context: SubagentHostContext,
  task: TaskState,
  child: ChildState,
  text: string,
  requestId: string,
  settlement?: SubagentSettlement,
  team?: TeamMessageContent,
): Promise<void> => {
  const work = child.work!
  const parent = { taskId: task.taskId, id: work.parentId, sessionId: work.subagent!.parentSessionId }
  context.owner(parent)
  if (parent.id === task.taskId) {
    await deliverRoot(context, task, child, parent, text, requestId, settlement, team)
    return
  }
  const target = task.children.find((row) => row.id === parent.id)!
  await enqueueSubagent(
    context,
    subagentParent(task, target.work!.parentId === task.taskId ? undefined : target.work!.parentId),
    { childId: parent.id, text, delivery: 'steer' },
    undefined,
    requestId,
    settlement,
  )
}

const residentChild = (context: SubagentHostContext, address: SubagentParent, task: TaskState): ChildState => {
  const child = task.children.find((row) => row.id === address.id && row.work?.agent.sessionId === address.sessionId)
  if (!child?.work?.subagent || child.version !== task.version || !context.actors.has(task, child.id)) fail('PARENT_UNAVAILABLE', 'Child sender is no longer resident')
  return child
}

/** Relay authenticated Team content to a direct child or through the child's parent Session. */
export const relayTeamMessage = async (
  context: SubagentHostContext,
  address: SubagentParent,
  childId: string | undefined,
  content: TeamMessageContent,
  signal?: AbortSignal,
  requestId: string = randomUUID(),
): Promise<void> => {
  signal?.throwIfAborted()
  const text = content.map((part) => part.text).join('\n')
  if (childId) {
    await enqueueSubagent(context, address, { childId, text, delivery: 'steer' }, signal, requestId)
    return
  }
  const task = context.resources.readTask(address.taskId)
  const child = residentChild(context, address, task)
  await deliverSubagent(context, task, child, text, requestId, undefined, content)
}

/** Send a resident child's message to its parent address. */
export const sendParentMessage = async (context: SubagentHostContext, address: SubagentParent, text: string, requestId: string = randomUUID()): Promise<void> => {
  const task = context.resources.readTask(address.taskId)
  const child = residentChild(context, address, task)
  await deliverSubagent(context, task, child, text, requestId)
}
