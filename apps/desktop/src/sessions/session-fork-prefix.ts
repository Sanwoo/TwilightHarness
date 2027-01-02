import type { ForkSessionRequest, SessionEvent } from '@workspace/shared/sessions'
import { type TaskState, parseTaskState } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
import type { Static } from 'typebox'
import type { ConversationResources, ExecutionPolicyResources, ProfileScopeResources, TaskApi, WorkspaceResources } from '../kernel/contracts/profile.ts'
import { resolveSubagent } from '../execution/agent/subagent-access.ts'
import { LocalOperationError } from '../kernel/errors/domain-error.ts'
import type { ConversationState } from './conversation-store.ts'
import { readConversationTask, parseForkRecord } from './history-pin.ts'
import { replaySessionOperations } from './session-events.ts'
import { ActorCheckpointSchema, PersistedTaskSchema } from './session-task-store.ts'

export type ForkPrefixResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
  Pick<ExecutionPolicyResources, 'executionPolicy'> &
  Pick<TaskApi, 'readTask' | 'readTaskVersion' | 'findTask'> &
  Pick<ConversationResources, 'conversations' | 'sessionEvents'> &
  Pick<WorkspaceResources, 'readArtifact' | 'workspace'>

type ActorCheckpoint = Static<typeof ActorCheckpointSchema>
type ForkRecord = ReturnType<typeof parseForkRecord>
type ResolvedChild = ReturnType<typeof resolveSubagent>
type AddressedTask = ReturnType<typeof readConversationTask>

const assertForkAtSeq = (atSeq: number | undefined): void => {
  if (atSeq !== undefined && (!Number.isSafeInteger(atSeq) || atSeq < 0)) throw new LocalOperationError('分支截点必须是非负整数。')
}

/** Validate the explicit or latest completed boundary against the selected history. */
const resolveForkBoundary = (input: ForkSessionRequest, addressed: AddressedTask, events: SessionEvent[], child: ResolvedChild | undefined): number => {
  const boundary = input.atSeq ?? latestCompletedPrefixBoundary(events)
  if (boundary === undefined) throw new LocalOperationError('此会话没有已结束的轮次可供分支，请选择具体历史位置。')
  if (events[boundary]?.seq !== boundary) throw new LocalOperationError(`分支截点 atSeq=${boundary} 不存在，最新事件为 ${events.at(-1)?.seq ?? '空'}。`)
  if (!child && addressed.inherited && addressed.boundary !== undefined && boundary > addressed.boundary && input.atSeq !== undefined)
    throw new LocalOperationError('分支截点超出所选轮次已继承的历史。')
  return boundary
}

const replayForkValues = (prefix: SessionEvent[]): Map<string, unknown> => {
  const values = new Map<string, unknown>()
  for (const event of prefix) values.set(event.key, replaySessionOperations(values.get(event.key), event.operations))
  return values
}

/** Rehydrate each committed task version, including its ordered tools and reservations. */
const buildForkHistory = (values: Map<string, unknown>): Map<string, TaskState> => {
  const history = new Map<string, TaskState>()
  for (const [key, value] of values) {
    if (!key.startsWith('task:')) continue
    const { actorOrder, ...task } = parseDto(PersistedTaskSchema, value)
    history.set(key, parseTaskState({ ...task, children: [], tools: actorOrder.tools.flatMap((id) => task.tools.filter((tool) => tool.id === id)) }))
  }
  return history
}

/** Reattach the selected child checkpoint with its attempt-scoped tools and reservations. */
const actorForkSource = (child: ResolvedChild | undefined, actor: ActorCheckpoint | undefined): TaskState | undefined => {
  if (!actor || !child) return undefined
  const task: TaskState = {
    ...child.actor,
    revision: actor.revision,
    phase: actor.phase,
    messages: actor.messages.slice(actor.work.messageStart),
    tools: actor.tools.map((tool) => ({ ...tool, actorId: child.actor.taskId })),
  }
  if (actor.agent === undefined) delete task.agent
  else task.agent = actor.agent
  if (actor.runs === undefined) delete task.runs
  else task.runs = actor.runs.map((run) => ({ ...run, actorId: child.actor.taskId }))
  if (actor.reservations === undefined) delete task.reservations
  else task.reservations = actor.reservations.map((reservation) => ({ ...reservation, actorId: child.actor.taskId }))
  return task
}

const seedOrHistorySource = (
  fork: ForkRecord | undefined,
  forkEvent: SessionEvent | undefined,
  lastTask: SessionEvent | undefined,
  head: SessionEvent | undefined,
  history: Map<string, TaskState>,
): TaskState | undefined => {
  if (!fork || (forkEvent?.seq ?? -1) <= (lastTask?.seq ?? -1)) return head && history.get(head.key)
  return fork.task
}

/** Resolve the frozen task source at the selected boundary from actor, seed or task log. */
const resolveForkSource = (
  input: ForkSessionRequest,
  addressed: AddressedTask,
  values: Map<string, unknown>,
  history: Map<string, TaskState>,
  prefix: SessionEvent[],
  child: ResolvedChild | undefined,
): { source: TaskState; actor: ActorCheckpoint | undefined } => {
  const head = prefix.findLast((event) => event.key.startsWith('task:') && event.operations.some((operation) => operation.type === 'record/created'))
  const fork = values.has('fork:seed') ? parseForkRecord(values.get('fork:seed')) : undefined
  const lastTask = head && prefix.findLast((event) => event.key === head.key)
  const forkEvent = prefix.findLast((event) => event.key === 'fork:seed')
  const actor = child ? parseDto(ActorCheckpointSchema, values.get(`actor:${child.child.id}`)) : undefined
  if (actor && actor.attempt !== child?.actor.attempt) throw new LocalOperationError('所选截点不属于此子 Agent 轮次。')
  const source = actorForkSource(child, actor) ?? seedOrHistorySource(fork, forkEvent, lastTask, head, history)
  if (!source?.agent || source.projectId !== input.projectId || source.owner_device_id !== addressed.task.owner_device_id) throw new LocalOperationError('所选截点没有可读取的 Agent 历史。')
  return { source, actor }
}

/** Keep the source workspace identity and refuse to fork a pending worktree. */
const resolveForkWorkspace = (resources: ForkPrefixResources, input: ForkSessionRequest, addressed: AddressedTask, actor: ActorCheckpoint | undefined): Pick<ConversationState, 'cwd' | 'worktree'> => {
  const owner = resources.conversations.findById(input.conversationId)
  if (owner?.pendingWorktree && !owner.worktree) throw new LocalOperationError('来源工作区尚未就绪，请稍后重试。')
  const cwd = actor ? (actor.work.subagent?.cwd ?? owner?.cwd) : (owner?.cwd ?? resources.workspace.cwd(input.projectId, addressed.task.taskId))
  return { ...(cwd ? { cwd } : {}), ...(owner?.worktree ? { worktree: owner.worktree } : {}) }
}

/** Reconstruct history from the selected Session's own log, including prefixes inherited from deleted sources. */
export const readForkPrefix = (
  resources: ForkPrefixResources,
  input: ForkSessionRequest,
): { source: TaskState; events: SessionEvent[]; boundary: number; history: Map<string, TaskState>; workspace: Pick<ConversationState, 'cwd' | 'worktree'> } => {
  assertForkAtSeq(input.atSeq)
  const addressed = readConversationTask(resources, input)
  if (!input.child && addressed.task.attempt !== input.attempt) throw new LocalOperationError('来源轮次已改变，请刷新后重试。')
  const child = input.child ? resolveSubagent(resources, { ...input, child: input.child }) : undefined
  const sessionId = child?.child.id ?? input.conversationId
  const events = resources.sessionEvents(sessionId)
  const boundary = resolveForkBoundary(input, addressed, events, child)
  const prefix = events.slice(0, boundary + 1)
  const values = replayForkValues(prefix)
  const history = buildForkHistory(values)
  const { source, actor } = resolveForkSource(input, addressed, values, history, prefix, child)
  return { source, events: prefix, boundary, history, workspace: resolveForkWorkspace(resources, input, addressed, actor) }
}

/** Keep log-only checkpoints after a Turn ends, stopping before the next admitted input or Turn. */
const latestCompletedPrefixBoundary = (events: SessionEvent[]): number | undefined => {
  const end = events.findLast((event) =>
    event.operations.some((operation) => operation.type === 'domain/event' && operation.data.namespace === 'harness.lifecycle' && operation.data.type === 'turn/end'),
  )
  if (!end) return undefined
  const next = events
    .slice(end.seq + 1)
    .find((event) =>
      event.operations.some(
        (operation) =>
          (operation.type === 'domain/event' && operation.data.namespace === 'harness.lifecycle' && operation.data.type === 'turn/start') ||
          (operation.type === 'record/created' && (event.key.startsWith('task:') || event.key.startsWith('input:'))) ||
          (operation.type === 'conversation/record' && (operation.data as { record?: { status?: string } }).record?.status === 'waiting'),
      ),
    )
  return next ? next.seq - 1 : events.at(-1)!.seq
}
