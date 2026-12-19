import { randomUUID } from 'node:crypto'
import type { GoalActivation, GoalMutation, GoalState, GoalView, TaskState, GoalSource } from '@workspace/shared/tasks'
import type { ConversationTurn } from '@workspace/shared/sessions'
import type { ConversationState, ConversationStore } from '../../sessions/conversation-store.ts'
import { LocalOperationError } from '../../storage/local-error.ts'

export class GoalError extends LocalOperationError {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
export interface GoalAttempt {
  source: GoalSource
  content: import('@workspace/shared/sessions').InboxSend['content']
  messageId: string
  phase: 'queued' | 'claimed' | 'admitted'
  stale: boolean
  cancelled: boolean
}
interface Runtime {
  epoch: number
  activation: GoalActivation
  ref?: { id: string; revision: number }
  attempt?: GoalAttempt | undefined
}

/** Session state is durable; this exact Host alone owns the permission to continue it. */
class GoalHost {
  private readonly states = new Map<string, Runtime>()
  notify = (): void => {}

  private readonly conversations: ConversationStore
  constructor(conversations: ConversationStore) {
    this.conversations = conversations
  }

  runtime = (id: string): Runtime => {
    let state = this.states.get(id)
    if (!state) {
      state = { epoch: 0, activation: 'disarmed' }
      this.states.set(id, state)
    }
    return state
  }
  get = (state: ConversationState): GoalView | undefined => {
    const goal = state.goal
    if (!goal) return undefined
    const live = this.runtime(state.id)
    return { ...goal, activation: live.ref?.id === goal.id && live.ref.revision === goal.revision ? live.activation : 'disarmed' }
  }
  driving = (): Set<string> => new Set([...this.states].filter(([, state]) => state.activation === 'armed' || state.attempt).map(([id]) => id))
  disarm = (id?: string): void => {
    const states = id ? [this.runtime(id)] : [...this.states.values()]
    states.forEach((state) => {
      state.epoch++
      state.activation = 'disarmed'
    })
  }
  apply = (state: ConversationState, change: GoalMutation): GoalState => {
    const current = state.goal
    const now = Math.max(Date.now(), current?.updatedAt ?? 0)
    if (change.operation === 'create') {
      if (current && current.phase !== 'complete') throw new GoalError('GOAL_ALREADY_EXISTS', '当前目标尚未完成，请修改或恢复当前目标。')
      const objective = change.objective.trim()
      if (!objective) throw new GoalError('GOAL_INVALID_OBJECTIVE', '请输入目标。')
      return {
        id: `goal-${randomUUID()}`,
        revision: 1,
        objective,
        phase: 'active',
        maxGoalRounds: change.maxGoalRounds ?? 256,
        roundsStarted: 0,
        createdAt: now,
        updatedAt: now,
        lastOperation: 'create',
      }
    }
    if (!current) throw new GoalError('GOAL_NOT_FOUND', '当前会话没有目标。')
    if (current.id !== change.ref.id || current.revision !== change.ref.revision) throw new GoalError('GOAL_STALE_REVISION', '目标已更新，请刷新后重试。')
    const next = { ...current, revision: current.revision + 1, updatedAt: now, lastOperation: change.operation }
    if (change.operation === 'edit') {
      if (change.objective === undefined && change.maxGoalRounds === undefined) throw new GoalError('GOAL_INVALID_EDIT', '请提供目标内容或轮数上限。')
      if (change.objective !== undefined && !change.objective.trim()) throw new GoalError('GOAL_INVALID_OBJECTIVE', '请输入目标。')
      if (change.maxGoalRounds !== undefined && change.maxGoalRounds < current.roundsStarted) throw new GoalError('GOAL_INVALID_MAX_ROUNDS', '轮数上限不能小于已启动轮数。')
      return { ...next, ...(change.objective !== undefined ? { objective: change.objective.trim() } : {}), ...(change.maxGoalRounds !== undefined ? { maxGoalRounds: change.maxGoalRounds } : {}) }
    }
    if (
      change.operation === 'pause' || change.operation === 'block'
        ? current.phase !== 'active'
        : change.operation === 'complete'
          ? current.phase === 'complete'
          : current.phase === 'complete' || (current.phase === 'active' && this.get(state)?.activation === 'armed') || current.roundsStarted >= current.maxGoalRounds
    )
      throw new GoalError('GOAL_INVALID_TRANSITION', '当前目标阶段或轮数不允许此操作；达到上限后请先增加轮数再恢复。')
    if (change.operation === 'block' && !change.reason.message.trim()) throw new GoalError('GOAL_INVALID_BLOCK_REASON', '请提供具体阻塞理由。')
    delete next.blockedReason
    return change.operation === 'block'
      ? { ...next, phase: 'blocked', blockedReason: { code: change.reason.code, message: change.reason.message.trim() } }
      : { ...next, phase: change.operation === 'resume' ? 'active' : change.operation === 'pause' ? 'paused' : 'complete' }
  }
  activationAfter = (state: ConversationState, change: GoalMutation): GoalActivation =>
    change.operation === 'create' || change.operation === 'resume' ? 'armed' : change.operation === 'edit' ? (this.get(state)?.activation ?? 'disarmed') : 'disarmed'

  /** A Stop or owner teardown during the write cannot be undone by its late acknowledgement. */
  committed = (state: ConversationState, activation: GoalActivation, epoch: number): void => {
    const live = this.runtime(state.id)
    if (live.epoch !== epoch || !state.goal) return
    const current = this.conversations.findById(state.id)?.goal
    if (current?.id !== state.goal.id || current.revision !== state.goal.revision) return
    live.ref = { id: current.id, revision: current.revision }
    live.activation = activation
    this.notify()
  }
  change = async (session: ConversationState, change: GoalMutation, signal?: AbortSignal): Promise<GoalView> => {
    const epoch = this.runtime(session.id).epoch
    let activation: GoalActivation = 'disarmed'
    const saved = await this.conversations.update(
      session.id,
      (state) => {
        activation = this.activationAfter(state, change)
        const next = { ...state, goal: this.apply(state, change) }
        return change.operation === 'resume' ? this.resumeState(next) : next
      },
      () => signal?.throwIfAborted(),
    )
    this.committed(saved, activation, epoch)
    return this.get(saved)!
  }
  resumeState = (state: ConversationState, task?: TaskState): ConversationState => {
    const reviewWake = task && ['requires_review', 'cancelled'].includes(task.phase) ? { taskId: task.taskId, version: task.version, attempt: task.attempt } : state.reviewWake
    return {
      ...state,
      held: false,
      ...(reviewWake !== undefined ? { reviewWake } : {}),
      turns: state.turns.map((row) =>
        row.source.kind === 'goal' && !row.goalAdmission && ['waiting', 'claimed'].includes(row.status)
          ? { ...row, status: 'withdrawn' as const, revision: row.revision + 1, notice: '旧进程或旧版本的目标续轮已撤销。' }
          : row,
      ),
    }
  }
  fail = (state: ConversationState, source: import('@workspace/shared/sessions').InboxSource): void => {
    const goal = this.get(state)
    if (source.kind === 'goal' && goal?.id === source.id && goal.revision === source.revision) this.disarm(state.id)
  }
  compete = (state: ConversationState): void => {
    const attempt = this.runtime(state.id).attempt
    if (attempt && attempt.phase !== 'admitted' && state.turns.some((row) => row.id !== attempt.messageId && row.status === 'waiting' && row.wakeup && row.source.kind !== 'goal')) attempt.stale = true
  }
  valid = (state: ConversationState, input: ConversationTurn): boolean => {
    const goal = this.get(state)
    const attempt = this.runtime(state.id).attempt
    this.compete(state)
    return (
      !!attempt &&
      !attempt.cancelled &&
      !attempt.stale &&
      attempt.messageId === input.id &&
      input.source.kind === 'goal' &&
      JSON.stringify(attempt.source) === JSON.stringify(input.source) &&
      JSON.stringify(attempt.content) === JSON.stringify(input.content) &&
      goal?.phase === 'active' &&
      goal.activation === 'armed' &&
      goal.id === input.source.id &&
      goal.revision === input.source.revision &&
      input.source.round === goal.roundsStarted + 1 &&
      input.source.round <= goal.maxGoalRounds
    )
  }
  claim = (state: ConversationState, input: ConversationTurn): boolean => {
    if (!this.valid(state, input)) return false
    this.runtime(state.id).attempt!.phase = 'claimed'
    return true
  }
  /** Count one admitted first Step, never queue insertion, task allocation or provider retry. */
  admit = async (task: TaskState, stepId: string, signal: AbortSignal): Promise<boolean> => {
    const session = this.conversations.find(task.taskId)
    const input = session?.turns.find((row) => row.taskId === task.taskId)
    if (!session || input?.source.kind !== 'goal') return true
    if (input.goalAdmission) return true
    let admitted = false
    await this.conversations.update(
      session.id,
      (state) => {
        const row = state.turns.find((row) => row.id === input.id)!
        if (!this.valid(state, row)) {
          row.status = 'withdrawn'
          row.notice = '目标续轮已失效，未进入模型请求。'
          row.revision++
          // A rejected automatic Step must return its other unsubmitted claims to the Inbox.
          state.turns = state.turns.map((other) => {
            if (other.taskId || other.step?.taskId !== task.taskId || other.status !== 'claimed' || other.included.length || other.consumedAt !== undefined) return other
            const restored = { ...other, status: 'waiting' as const, revision: other.revision + 1 }
            delete restored.step
            delete restored.claimedAt
            return restored
          })
          if (state.turns.some((other) => other.source.kind !== 'goal' && other.status === 'waiting' && other.wakeup))
            state.reviewWake = { taskId: task.taskId, version: task.version, attempt: task.attempt }
          return state
        }
        state.goal = { ...state.goal!, roundsStarted: row.source.kind === 'goal' ? row.source.round : state.goal!.roundsStarted }
        row.goalAdmission = { stepId, at: Date.now() }
        admitted = true
        return state
      },
      () => signal.throwIfAborted(),
    )
    if (admitted) this.runtime(session.id).attempt!.phase = 'admitted'
    return admitted
  }
  /** Automatic Stop keeps authority until idle so only the exact reservation can be paused. */
  stop = (state: ConversationState): string | undefined => {
    const live = this.runtime(state.id)
    const attempt = live.attempt
    const input = attempt && state.turns.find((row) => row.id === attempt.messageId)
    if (attempt && !attempt.stale && (!input || ['waiting', 'claimed', 'processing'].includes(input.status))) {
      attempt.cancelled = true
      return input?.taskId
    }
    this.disarm(state.id)
    return undefined
  }
  settle = async (state: ConversationState, idle: boolean): Promise<void> => {
    const live = this.runtime(state.id)
    const attempt = live.attempt
    if (!attempt || !idle) return
    const input = state.turns.find((row) => row.id === attempt.messageId)
    if (!attempt.cancelled && !attempt.stale && input && ['waiting', 'claimed', 'processing'].includes(input.status)) return
    live.attempt = undefined
    if (attempt.cancelled) {
      const epoch = live.epoch
      let paused = false
      const saved = await this.conversations.update(state.id, (current) => {
        const goal = this.get(current)
        if (goal?.id !== attempt.source.id || goal.revision !== attempt.source.revision || goal.phase !== 'active' || goal.activation !== 'armed') return current
        paused = true
        return { ...current, goal: this.apply(current, { operation: 'pause', ref: { id: goal.id, revision: goal.revision } }) }
      })
      if (paused) this.committed(saved, 'disarmed', epoch)
    }
    if (input && !input.goalAdmission && input.status !== 'withdrawn')
      await this.conversations.update(state.id, (saved) => ({
        ...saved,
        turns: saved.turns.map((row) => (row.id === input.id ? { ...row, status: 'withdrawn' as const, revision: row.revision + 1, notice: '目标续轮已取消，未执行。' } : row)),
      }))
  }
}
const hosts = new WeakMap<ConversationStore, GoalHost>()
export const goalHost = (conversations: ConversationStore): GoalHost => {
  let host = hosts.get(conversations)
  if (!host) {
    host = new GoalHost(conversations)
    hosts.set(conversations, host)
  }
  return host
}
