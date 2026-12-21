/** Conversation root advancement: stale turn reconciliation, claim verification and turn task startup. */
import type { ConversationTurn } from '@workspace/shared/sessions'
import { type TaskState, taskTerminal } from '@workspace/shared/tasks'
import { goalHost } from '../../automation/goals/goal-host.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { ModelUnavailableError } from '../../storage/local-error.ts'
import type { ConversationExecutionResources } from './conversation-execution.ts'
import { buildConversationTask, claimConversationTurn, hasReviewWake } from './conversation-turns.ts'

type Goals = ReturnType<typeof goalHost>

const staleStepTarget = (resources: ConversationExecutionResources, turn: ConversationTurn): TaskState | undefined => {
  if (turn.taskId || !turn.step) return undefined
  const target = resources.readTask(turn.step.taskId)
  if (!taskTerminal(target.phase)) return undefined
  if (turn.status === 'claimed' || (turn.status === 'consumed' && target.phase !== 'completed')) return target
  return undefined
}

const staleTurnNotice = (turn: ConversationTurn): string =>
  turn.consumedAt === undefined
    ? turn.included.length
      ? '请求已构建，模型提交未确认；记录已保留，请核验后显式重发。'
      : '输入尚未进入模型请求；原文与领取记录已保留，请核验后显式重发。'
    : '输入已提交请求，但本轮执行失败或停止；提交记录已保留，请核验后显式重发。'

const reconcileStaleTurn = (resources: ConversationExecutionResources, turn: ConversationTurn): ConversationTurn => {
  if (!staleStepTarget(resources, turn)) return turn
  return { ...turn, revision: turn.revision + 1, status: 'failed' as const, notice: staleTurnNotice(turn) }
}

const reconcileStaleTurns = async (resources: ConversationExecutionResources, conversation: ConversationState): Promise<ConversationState> => {
  if (!conversation.turns.some((turn) => !!staleStepTarget(resources, turn))) return conversation
  return resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    turns: saved.turns.map((turn) => reconcileStaleTurn(resources, turn)),
  }))
}

const finishProcessingTurn = async (resources: ConversationExecutionResources, conversation: ConversationState, isTurnIdle: (taskId: string) => boolean): Promise<ConversationState> => {
  const current = conversation.turns.find((turn): boolean => turn.status === 'processing')
  const executed = current?.taskId ? resources.findTask(current.taskId) : undefined
  if (!(current && executed && taskTerminal(executed.phase) && isTurnIdle(executed.taskId))) return conversation
  return resources.conversations.update(conversation.id, (saved) => ({
    ...saved,
    held: saved.held || (executed.phase !== 'completed' && executed.phase !== 'cancelled' && executed.agent?.execution?.outcome !== 'aborted' && !hasReviewWake(saved, executed)),
    turns: saved.turns.map((turn) =>
      turn.id === current.id
        ? {
            ...turn,
            revision: turn.revision + 1,
            status: executed.phase === 'completed' ? ('completed' as const) : ('failed' as const),
            notice: executed.phase === 'completed' ? '' : '执行已停止或需要核验；要求已保留。',
          }
        : turn,
    ),
  }))
}

const readyConversationTask = (resources: ConversationExecutionResources, conversation: ConversationState, root: TaskState, isTurnIdle: (taskId: string) => boolean): TaskState | undefined => {
  if (!isTurnIdle(conversation.latestTaskId) || resources.readTask(conversation.latestTaskId).phase === 'running' || conversation.held || !resources.projectSnapshot(root.projectId)) return undefined
  if (conversation.turns.some((turn): boolean => turn.status === 'processing')) return undefined
  if (!conversation.turns.some((turn): boolean => (turn.wakeup && turn.status === 'waiting') || (!!turn.taskId && turn.status === 'claimed'))) return undefined
  const latest = resources.readTask(conversation.latestTaskId)
  if (latest.phase !== 'completed' && !hasReviewWake(conversation, latest)) return undefined
  return latest
}

const claimReadyTurn = async (resources: ConversationExecutionResources, conversation: ConversationState, goals: Goals, wake: () => void): Promise<ConversationTurn | undefined> => {
  const turn = await claimConversationTurn(resources, conversation)
  if (!turn || turn.status === 'processing') return undefined
  if (turn.source.kind === 'goal' && !goals.valid(resources.conversations.findById(conversation.id)!, turn)) {
    wake()
    return undefined
  }
  return turn
}

const verifyClaimedTurn = async (resources: ConversationExecutionResources, conversation: ConversationState, turn: ConversationTurn, verify: () => Promise<void>, goals: Goals): Promise<boolean> => {
  try {
    await verify()
  } catch (error) {
    goals.fail(resources.conversations.findById(conversation.id)!, turn.source)
    await resources.conversations.update(conversation.id, (saved) => {
      const next = { ...saved, held: true }
      delete next.reviewWake
      return next
    })
    throw error
  }
  if (resources.readTask(turn.submittedTaskId).version !== turn.submittedTaskVersion || resources.revision() !== turn.projectVersion) {
    goals.fail(resources.conversations.findById(conversation.id)!, turn.source)
    await resources.conversations.update(conversation.id, (saved) => {
      const next = {
        ...saved,
        held: true,
        turns: saved.turns.map((row) => (row.id === turn.id ? { ...row, status: 'failed' as const, revision: row.revision + 1, notice: '授权或项目版本已改变；要求已保留，未启动。' } : row)),
      }
      delete next.reviewWake
      return next
    })
    return false
  }
  return true
}

const ensureTurnTask = async (resources: ConversationExecutionResources, conversation: ConversationState, turn: ConversationTurn, root: TaskState, goals: Goals): Promise<TaskState | undefined> => {
  const existing = resources.findTask(turn.taskId!)
  if (existing) return existing
  let candidate: TaskState
  try {
    candidate = buildConversationTask(resources, conversation, turn)
    if (candidate.agent?.mode === 'real') {
      await resources.models.prepare(candidate.agent.model)
      await resources.runtimeKey(resources.scope, root.projectId, candidate.agent.model)
    }
  } catch (error: unknown) {
    goals.fail(resources.conversations.findById(conversation.id)!, turn.source)
    await resources.conversations.update(conversation.id, (saved) => {
      const next = {
        ...saved,
        held: true,
        turns: saved.turns.map((row) =>
          row.id === turn.id
            ? { ...row, status: 'failed' as const, revision: row.revision + 1, notice: error instanceof ModelUnavailableError ? error.message : '历史、来源权限或上下文额度无法核验；要求已保留。' }
            : row,
        ),
      }
      delete next.reviewWake
      return next
    })
    return undefined
  }
  return resources.createTurnTask(candidate)
}

const startTurnTask = async (resources: ConversationExecutionResources, conversation: ConversationState, turn: ConversationTurn, next: TaskState): Promise<void> => {
  // The ready checkpoint is never runnable until its claim is durably associated with this head.
  await resources.conversations.update(conversation.id, (saved) => {
    const updated = {
      ...saved,
      latestTaskId: next.taskId,
      turns: saved.turns.map((row) => (row.id === turn.id ? { ...row, revision: row.revision + 1, status: 'processing' as const } : row)),
    }
    delete updated.reviewWake
    return updated
  })
  await resources.updateTask(next.taskId, (saved): TaskState => ({ ...saved, phase: 'running' }))
}

/** Advance one root while the controller retains serial admission and flight ownership. */
export const advanceConversation = async (
  resources: ConversationExecutionResources,
  root: TaskState,
  { isTurnIdle, verify, wake, allowFakeModel }: { isTurnIdle: (taskId: string) => boolean; verify: () => Promise<void>; wake: () => void; allowFakeModel?: boolean | undefined },
): Promise<void> => {
  if (root.agent?.mode === 'fake' && allowFakeModel !== true) return
  const goals = goalHost(resources.conversations)
  let conversation = resources.conversations.find(root.taskId)
  if (!conversation || conversation.rootTaskId !== root.taskId) return
  if (resources.readTask(conversation.latestTaskId).agent?.mode === 'fake' && allowFakeModel !== true) return
  conversation = await reconcileStaleTurns(resources, conversation)
  conversation = await finishProcessingTurn(resources, conversation, isTurnIdle)
  if (!readyConversationTask(resources, conversation, root, isTurnIdle)) return
  const turn = await claimReadyTurn(resources, conversation, goals, wake)
  if (!turn) return
  if (!(await verifyClaimedTurn(resources, conversation, turn, verify, goals))) return
  const next = await ensureTurnTask(resources, conversation, turn, root, goals)
  if (!next) return
  await startTurnTask(resources, conversation, turn, next)
  wake()
}
