import { type InboxSend, inboxDelivery } from '@workspace/shared/sessions'
import { type GoalSource, type GoalView, type TaskState, taskTerminal } from '@workspace/shared/tasks'
import { randomUUID } from 'node:crypto'
import type { ConversationResources, ProfileScopeResources, TaskApi } from '../../kernel/contracts/profile.ts'
import { actorActivations } from '../../execution/agent/actor-activations.ts'
import { hasUnknownPiEffects } from '../../execution/agent/pi-recovery.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { GoalError, goalHost } from './goal-host.ts'

type GoalDriverResources = Pick<ConversationResources, 'conversations'> & Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> & Pick<TaskApi, 'findTask' | 'readTask'>

interface GoalDriverContext {
  resources: GoalDriverResources
  goals: ReturnType<typeof goalHost>
  idle: (taskId: string) => boolean
  available: () => boolean
  send: (id: string, input: InboxSend) => Promise<unknown>
  stopped: () => boolean
}

const goalReady = (context: GoalDriverContext, state: ConversationState, task: TaskState): boolean => {
  const { resources } = context
  return (
    !context.stopped() &&
    context.available() &&
    context.idle(task.taskId) &&
    !state.held &&
    !state.pendingWorktree &&
    taskTerminal(task.phase) &&
    !hasUnknownPiEffects(task) &&
    !!resources.projectSnapshot(task.projectId) &&
    !resources.conversations.catalog().entries.some((row) => row.id === state.id && row.archived) &&
    actorActivations(resources.scope).parentAvailable(task, task.taskId) &&
    actorActivations(resources.scope).count(task) === 0 &&
    !state.turns.some((row) => ['waiting', 'claimed', 'processing'].includes(row.status) && row.wakeup)
  )
}

const goalStartable = (context: GoalDriverContext, state: ConversationState, task: TaskState, goal: GoalView | undefined): goal is GoalView =>
  goal?.phase === 'active' && goal.activation === 'armed' && !context.goals.runtime(state.id).attempt && goalReady(context, state, task)

const blockGoal = (context: GoalDriverContext, state: ConversationState, goal: GoalView, reason: { code: 'round-limit' | 'queue-failed'; message: string }): Promise<GoalView> =>
  context.goals.change(state, {
    operation: 'block',
    ref: { id: goal.id, revision: goal.revision },
    reason,
  })

const queueGoalRound = async (context: GoalDriverContext, session: ConversationState, goal: GoalView): Promise<void> => {
  const round = goal.roundsStarted + 1
  const source: GoalSource = { kind: 'goal', id: goal.id, revision: goal.revision, round }
  const id = randomUUID()
  const content = [
    {
      kind: 'text' as const,
      text: `<goal_round>\nObjective: ${JSON.stringify(goal.objective)}\nRound: ${round}/${goal.maxGoalRounds}\n\nContinue working toward the objective in this same session. Treat the current workspace, tool results, and durable session state as authoritative; inspect them instead of assuming earlier narration is still current. Make concrete progress and verify the result. Before claiming completion, gather evidence that the whole objective is achieved, read the current goal, and mark it complete. If work remains, leave the goal active for the next round. Follow the configured goal-tool policy before reporting a blocker.\n</goal_round>`,
    },
  ]
  const attempt = { source, messageId: id, content, phase: 'queued' as const, stale: false, cancelled: false }
  context.goals.runtime(session.id).attempt = attempt
  try {
    await context.send(session.id, { id, requestId: id, source, content, ...inboxDelivery('followup') })
  } catch (error: unknown) {
    if (attempt.stale || attempt.cancelled) {
      context.goals.notify()
      return
    }
    context.goals.runtime(session.id).attempt = undefined
    const current = context.resources.conversations.findById(session.id)!
    const value = context.goals.get(current)
    if (value?.id !== goal.id || value.revision !== goal.revision || value.phase !== 'active' || value.activation !== 'armed') return
    await blockGoal(context, current, goal, {
      code: 'queue-failed',
      message: `Could not queue goal round ${round}: ${error instanceof Error ? error.message : String(error)}`,
    })
  }
}

const driveGoal = async (context: GoalDriverContext, session: ConversationState): Promise<void> => {
  const { resources, goals } = context
  let task = resources.readTask(session.latestTaskId)
  await goals.settle(session, context.idle(task.taskId))
  let state = resources.conversations.findById(session.id)!
  let goal = goals.get(state)
  if (!goalStartable(context, state, task, goal)) return
  await resources.conversations.flush(state.id)
  state = resources.conversations.findById(session.id)!
  task = resources.readTask(state.latestTaskId)
  const latest = goals.get(state)
  if (!goalReady(context, state, task) || latest?.id !== goal.id || latest.revision !== goal.revision || latest.activation !== 'armed' || latest.phase !== 'active') return
  goal = latest
  if (goal.roundsStarted >= goal.maxGoalRounds) {
    await blockGoal(context, state, goal, { code: 'round-limit', message: `Goal reached its configured limit of ${goal.maxGoalRounds} rounds.` })
    return
  }
  await queueGoalRound(context, state, goal)
}

const driveGoalSessions = async (context: GoalDriverContext, sessions: Set<string>, stopped: () => boolean): Promise<void> => {
  for (const identity of context.resources.conversations.identities().filter((row) => sessions.has(row.id))) {
    if (stopped() || !context.available()) return
    const state = context.resources.conversations.findById(identity.id)!
    if (!state.goal || !context.resources.findTask(state.latestTaskId)) continue
    try {
      await driveGoal(context, state)
    } catch (error: unknown) {
      if (error instanceof GoalError && error.code === 'GOAL_STALE_REVISION') continue
      context.goals.disarm(state.id)
    }
  }
}

/** Coalesce wakeups; only Session children, owner admission and the public Inbox participate. */
export const createGoalDriver = (
  resources: GoalDriverResources,
  idle: (taskId: string) => boolean,
  available: () => boolean,
  send: (id: string, input: InboxSend) => Promise<unknown>,
): { request: () => void; close: () => Promise<void> } => {
  const goals = goalHost(resources.conversations)
  let requested = false
  let stopped = false
  let running: Promise<void> | undefined
  const context: GoalDriverContext = { resources, goals, idle, available, send, stopped: () => stopped }
  const request = (): void => {
    if (stopped) return
    requested = true
    if (running) return
    running = (async (): Promise<void> => {
      while (requested && !stopped) {
        requested = false
        await driveGoalSessions(context, goals.driving(), () => stopped)
      }
    })()
      .catch(() => goals.disarm())
      .finally(() => {
        running = undefined
        if (requested && !stopped) request()
      })
  }
  return {
    request,
    close: async (): Promise<void> => {
      stopped = true
      goals.disarm()
      await running
    },
  }
}
