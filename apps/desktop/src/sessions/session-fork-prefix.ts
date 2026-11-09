import { parseDto, TaskStateSchema, type ForkSessionRequest, type SessionEvent, type TaskState } from '@workspace/shared'
import type { ProfileResources } from '../app/profile-services.ts'
import { readConversationTask, ForkRecordSchema } from './history-pin.ts'
import { PersistedTaskSchema, ActorCheckpointSchema } from './session-task-store.ts'
import { replaySessionOperations } from './session-events.ts'
import { resolveSubagent } from '../execution/agent/subagent-access.ts'
import type { ConversationState } from './conversation-store.ts'

/** Reconstruct history from the selected Session's own log, including prefixes inherited from deleted sources. */
export const readForkPrefix = (
  resources: ProfileResources,
  input: ForkSessionRequest,
): { source: TaskState; events: SessionEvent[]; boundary: number; history: Map<string, TaskState>; workspace: Pick<ConversationState, 'cwd' | 'worktree'> } => {
  if (input.atSeq !== undefined && (!Number.isSafeInteger(input.atSeq) || input.atSeq < 0)) throw new Error('atSeq 必须是非负安全整数。')
  const addressed = readConversationTask(resources, input)
  if (!input.child && addressed.task.attempt !== input.attempt) throw new Error('来源轮次已改变，请刷新后重试。')
  const child = input.child ? resolveSubagent(resources, { ...input, child: input.child }) : undefined
  const sessionId = child?.child.id ?? input.conversationId
  const events = resources.sessionEvents(sessionId)
  const boundary = input.atSeq ?? latestCompletedPrefixBoundary(events)
  if (boundary === undefined) throw new Error('此会话没有已结束的轮次可供分支，请选择具体历史位置。')
  if (events[boundary]?.seq !== boundary) throw new Error(`分支截点 atSeq=${boundary} 不存在，最新事件为 ${events.at(-1)?.seq ?? '空'}。`)
  if (!child && addressed.inherited && addressed.boundary !== undefined && boundary > addressed.boundary && input.atSeq !== undefined) throw new Error('分支截点超出所选轮次已继承的历史。')
  const prefix = events.slice(0, boundary + 1)
  const values = new Map<string, unknown>()
  for (const event of prefix) values.set(event.key, replaySessionOperations(values.get(event.key), event.operations))
  const history = new Map<string, TaskState>()
  for (const [key, value] of values) {
    if (!key.startsWith('task:')) continue
    const { actorOrder, ...task } = parseDto(PersistedTaskSchema, value)
    history.set(key, parseDto(TaskStateSchema, { ...task, children: [], tools: actorOrder.tools.flatMap((id) => task.tools.filter((tool) => tool.id === id)) }))
  }
  const head = prefix.findLast((event) => event.key.startsWith('task:') && event.operations.some((operation) => operation.type === 'record/created'))
  const fork = values.has('fork:seed') ? parseDto(ForkRecordSchema, values.get('fork:seed')) : undefined
  const lastTask = head && prefix.findLast((event) => event.key === head.key)
  const forkEvent = prefix.findLast((event) => event.key === 'fork:seed')
  const actor = child ? parseDto(ActorCheckpointSchema, values.get(`actor:${child.child.id}`)) : undefined
  if (actor && actor.attempt !== child?.actor.attempt) throw new Error('所选截点不属于此子 Agent 轮次。')
  const source =
    actor && child
      ? {
          ...child.actor,
          revision: actor.revision,
          phase: actor.phase,
          agent: actor.agent,
          messages: actor.messages.slice(actor.work.messageStart),
          tools: actor.tools.map((tool) => ({ ...tool, actorId: child.actor.taskId })),
          runs: actor.runs?.map((run) => ({ ...run, actorId: child.actor.taskId })),
          reservations: actor.reservations?.map((reservation) => ({ ...reservation, actorId: child.actor.taskId })),
        }
      : fork && (forkEvent?.seq ?? -1) > (lastTask?.seq ?? -1)
        ? fork.task
        : head && history.get(head.key)
  if (!source?.agent || source.projectId !== input.projectId || source.owner_device_id !== addressed.task.owner_device_id) throw new Error('所选截点没有可读取的 Agent 历史。')
  const identity = resources.conversations.identities().find((row) => row.id === input.conversationId)
  const owner = identity && resources.conversations.find(identity.rootTaskId)
  if (owner?.pendingWorktree && !owner.worktree) throw new Error('来源工作区尚未就绪。')
  const cwd = actor ? (actor.work.subagent?.cwd ?? owner?.cwd) : (owner?.cwd ?? resources.workspace.cwd(input.projectId, addressed.task.taskId))
  return { source, events: prefix, boundary, history, workspace: { ...(cwd ? { cwd } : {}), ...(owner?.worktree ? { worktree: owner.worktree } : {}) } }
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
