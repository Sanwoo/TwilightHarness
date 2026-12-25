/** Scheduler batch joins, dependency merging and parent follow-up delivery. */
import { createHash, randomUUID } from 'node:crypto'
import { inboxDelivery } from '@workspace/shared/sessions'
import { type ChildState, emptyDependencies, mergeDependencies, type TaskState } from '@workspace/shared/tasks'
import { applyPiActorChange, projectPiActor, type PiActor, type PiActorState } from './pi-actor.ts'
import type { ConversationState } from '../../sessions/conversation-schema.ts'
import { verifyPiInputs } from './pi-verifier.ts'
import type { SchedulerRuntime } from './pi-scheduler-contract.ts'
import { schedulerBinding, schedulerBlob, schedulerTerminal } from './pi-scheduler-runtime.ts'

type FollowupInput = NonNullable<NonNullable<ChildState['work']>['inputs']>[number]
type JoinBatch = NonNullable<PiActorState['delegation']>['batches'][number]

const findJoinBatch = (root: TaskState, child?: ChildState): { actor: PiActor; batch: JoinBatch | undefined } => {
  const actor = schedulerBinding(child)
  const value = projectPiActor(root, actor)
  const batches = value.delegation?.batches
  if (!batches) return { actor, batch: undefined }
  const terminal = new Set(root.children.filter((row) => schedulerTerminal(row)).map((row): string => row.id))
  const batch = batches.find((batch) => !batch.join && (!batch.children.length || batch.children.some((id) => !batch.delivered?.includes(id) && terminal.has(id))))
  return { actor, batch }
}

const selectJoinChildren = (runtime: SchedulerRuntime, root: TaskState, child: ChildState | undefined, batch: JoinBatch): { children: ChildState[]; inbox: ConversationState | undefined } => {
  const children = root.children.filter((row) => batch.children.includes(row.id) && !batch.delivered?.includes(row.id) && schedulerTerminal(row))
  const inbox = !child && runtime.resources.taskControl ? runtime.resources.conversations.find(runtime.task.taskId) : undefined
  for (const item of children.filter((row) => row.phase === 'completed')) {
    if (!item.work?.agent.draft || !runtime.resources.readArtifact(runtime.task.projectId, item.work.agent.draft).trim()) throw new Error('Successful child has no reply')
    verifyPiInputs(runtime.resources.registry, root, item.work.agent, runtime.resources.projectSnapshot(runtime.task.projectId))
  }
  return { children, inbox }
}

const sendChildSteer = async (runtime: SchedulerRuntime, inbox: ConversationState, childId: string, id: string, text: string): Promise<void> => {
  await runtime.resources.taskControl!.send(inbox.id, {
    id,
    requestId: id,
    source: { kind: 'child', id: childId },
    content: [{ kind: 'text', text }],
    ...inboxDelivery('steer'),
  })
}

const sendJoinInbox = async (runtime: SchedulerRuntime, inbox: ConversationState | undefined, batch: JoinBatch, children: ChildState[]): Promise<void> => {
  if (!inbox) return
  for (const item of children) {
    const id = createHash('sha256').update(`${runtime.task.taskId}/${runtime.task.version}/${batch.key}/${item.id}/${item.attempt}`).digest('hex')
    await sendChildSteer(
      runtime,
      inbox,
      item.id,
      id,
      JSON.stringify({ event: 'children_joined', children: [{ id: item.id, attempt: item.attempt, role: item.work!.role, phase: item.phase, summary: item.work!.summary }] }),
    )
  }
}

const joinContent = (batch: JoinBatch, rows: ChildState[]): string =>
  JSON.stringify({
    event: 'children_joined',
    children: rows.map((row) => ({ id: row.id, attempt: row.attempt, role: row.work!.role, phase: row.phase, summary: row.work!.summary })),
    rejected: batch.rejections ?? [],
  })

const joinedParentStatus = (status: PiActorState['agent']['status'], inbox: ConversationState | undefined, phase: TaskState['phase']): PiActorState['agent']['status'] =>
  status === 'waiting_children' || (!inbox && phase === 'completed') ? 'idle' : status

const applyJoinedBatchUpdate = (
  runtime: SchedulerRuntime,
  saved: TaskState,
  child: ChildState | undefined,
  actor: PiActor,
  batch: JoinBatch,
  children: ChildState[],
  inbox: ConversationState | undefined,
): TaskState => {
  if (
    (child && saved.children.find((row) => row.id === child.id)?.attempt !== child.attempt) ||
    children.some((old) => !saved.children.some((live) => live.id === old.id && live.attempt === old.attempt && live.phase === old.phase))
  )
    return saved
  const parent = projectPiActor(saved, actor)
  const present = parent.delegation!.batches.find((row) => row.key === batch.key)!
  if (present.join) return saved
  const delivered = [...(present.delivered ?? []), ...children.map((row) => row.id)]
  const complete = batch.children.every((id) => delivered.includes(id))
  const successful = saved.children.filter((row) => children.some((child) => child.id === row.id) && row.phase === 'completed')
  const payload = schedulerBlob(runtime, joinContent(batch, children))
  const joinedPayload =
    complete && children.length !== batch.children.length
      ? schedulerBlob(
          runtime,
          joinContent(
            batch,
            saved.children.filter((row) => batch.children.includes(row.id)),
          ),
        )
      : payload
  const pendingInputs = children.length && !inbox ? [...parent.agent.pendingInputs, payload] : parent.agent.pendingInputs
  return applyPiActorChange(
    saved,
    actor,
    {
      ...parent,
      phase: !inbox && parent.phase === 'completed' ? 'running' : parent.phase,
      delegation: {
        ...parent.delegation!,
        step: parent.delegation!.step + 1,
        batches: parent.delegation!.batches.map((row) => (row.key === batch.key ? { ...row, delivered, join: complete ? { id: randomUUID(), payload: joinedPayload, consumed: true } : null } : row)),
      },
      agent: {
        ...parent.agent,
        inputs: mergeDependencies(parent.agent.inputs ?? emptyDependencies(), ...successful.map((row) => row.work!.agent.inputs ?? { ...emptyDependencies(), complete: false })),
        sources: [...new Set([...parent.agent.sources, ...successful.flatMap((row) => row.work!.agent.sources)])],
        pendingInputs,
        status: joinedParentStatus(parent.agent.status, inbox, parent.phase),
      },
    },
    0,
  )
}

/** Consume each direct-parent result once; source pins are merged before the next model request. */
export const joinScheduler = async (runtime: SchedulerRuntime, root: TaskState, child?: ChildState): Promise<boolean> => {
  const { actor, batch } = findJoinBatch(root, child)
  if (!batch) return false
  const { children, inbox } = selectJoinChildren(runtime, root, child, batch)
  await sendJoinInbox(runtime, inbox, batch, children)
  await runtime.resources.updateTask(runtime.task.taskId, (saved) => applyJoinedBatchUpdate(runtime, saved, child, actor, batch, children, inbox))
  return true
}

const findFollowupChild = (root: TaskState): ChildState | undefined =>
  root.children.find((row) => !row.work?.subagent && schedulerTerminal(row) && row.work?.inputs?.some((input) => !row.work!.repliedInputs?.includes(input.messageId)))

const followupPayload = (runtime: SchedulerRuntime, child: ChildState, inputs: FollowupInput[]): ReturnType<typeof schedulerBlob> =>
  schedulerBlob(
    runtime,
    JSON.stringify({
      event: 'children_joined',
      messageIds: inputs.map((input) => input.messageId),
      children: [{ id: child.id, attempt: child.attempt, role: child.work!.role, phase: child.phase, summary: child.work!.summary }],
    }),
  )

const sendFollowupInbox = async (
  runtime: SchedulerRuntime,
  inbox: ConversationState | undefined,
  child: ChildState,
  inputs: FollowupInput[],
  payload: ReturnType<typeof schedulerBlob>,
): Promise<void> => {
  if (!inbox) return
  for (const input of inputs) {
    const id = createHash('sha256').update(`${runtime.task.taskId}/${child.id}/${child.attempt}/${input.messageId}`).digest('hex')
    await sendChildSteer(runtime, inbox, child.id, id, runtime.resources.readArtifact(runtime.task.projectId, payload))
  }
}

const applyFollowupUpdate = (
  runtime: SchedulerRuntime,
  saved: TaskState,
  child: ChildState,
  inputs: FollowupInput[],
  payload: ReturnType<typeof schedulerBlob>,
  parent: ChildState | undefined,
  inbox: ConversationState | undefined,
): TaskState => {
  const actor = schedulerBinding(parent)
  const value = projectPiActor(saved, actor)
  const updated = inbox
    ? saved
    : applyPiActorChange(
        saved,
        actor,
        {
          ...value,
          phase: 'running',
          agent: {
            ...value.agent,
            pendingInputs: [...value.agent.pendingInputs, payload],
            status: ['stopped', 'waiting_children'].includes(value.agent.status) ? 'idle' : value.agent.status,
            draft: ['stopped', 'waiting_children'].includes(value.agent.status) ? null : value.agent.draft,
          },
        },
        0,
      )
  return {
    ...updated,
    children: updated.children.map((row) =>
      row.id === child.id ? { ...row, work: { ...row.work!, repliedInputs: [...(row.work!.repliedInputs ?? []), ...inputs.map((input) => input.messageId)] } } : row,
    ),
  }
}

/** Later child turns are new messages; an earlier batch join is immutable. */
export const deliverSchedulerFollowup = async (runtime: SchedulerRuntime, root: TaskState): Promise<boolean> => {
  const child = findFollowupChild(root)
  if (!child?.work) return false
  const inputs = child.work.inputs!.filter((input) => !child.work!.repliedInputs?.includes(input.messageId))
  const parent = child.work.parentId === root.taskId ? undefined : root.children.find((row) => row.id === child.work!.parentId)
  if (!runtime.activations.parentAvailable(root, child.work.parentId)) return false
  const payload = followupPayload(runtime, child, inputs)
  const inbox = !parent && runtime.resources.taskControl ? runtime.resources.conversations.find(runtime.task.taskId) : undefined
  await sendFollowupInbox(runtime, inbox, child, inputs, payload)
  await runtime.resources.updateTask(runtime.task.taskId, (saved) => applyFollowupUpdate(runtime, saved, child, inputs, payload, parent, inbox))
  return true
}
