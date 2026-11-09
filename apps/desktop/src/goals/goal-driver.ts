import { randomUUID } from 'node:crypto'
import { inboxDelivery, type InboxSend, type TaskState } from '@workspace/shared'
import { goalHost, GoalError } from './goal-host.ts'
import type { ProfileResources } from '../app/profile-services.ts'
import type { ConversationState } from '../sessions/conversation-store.ts'
import { actorActivations } from '../execution/agent/actor-activations.ts'
import { hasUnknownPiEffects } from '../execution/agent/pi-recovery.ts'

/** Coalesce wakeups; only Session children, owner admission and the public Inbox participate. */
export const createGoalDriver = (
  resources: ProfileResources,
  idle: (taskId: string) => boolean,
  available: () => boolean,
  send: (id: string, input: InboxSend) => Promise<unknown>,
): { request: () => void; close: () => Promise<void> } => {
  const goals = goalHost(resources.conversations)
  let requested = false
  let stopped = false
  let running: Promise<void> | undefined
  const ready = (state: ConversationState, task: TaskState): boolean =>
    !stopped &&
    available() &&
    idle(task.taskId) &&
    !state.held &&
    !state.pendingWorktree &&
    ['completed', 'cancelled', 'requires_review'].includes(task.phase) &&
    !hasUnknownPiEffects(task) &&
    !!resources.projectSnapshot(task.projectId) &&
    !resources.conversations.catalog().entries.some((row) => row.id === state.id && row.archived) &&
    actorActivations(resources.scope).parentAvailable(task, task.taskId) &&
    actorActivations(resources.scope).count(task) === 0 &&
    !state.turns.some((row) => ['waiting', 'claimed', 'processing'].includes(row.status) && row.wakeup)
  const drive = async (session: ConversationState): Promise<void> => {
    let task = resources.readTask(session.latestTaskId)
    await goals.settle(session, idle(task.taskId))
    let state = resources.conversations.find(session.rootTaskId)!
    let goal = goals.get(state)
    if (goal?.phase !== 'active' || goal.activation !== 'armed' || goals.runtime(state.id).attempt || !ready(state, task)) return
    await resources.conversations.flush(state.id)
    state = resources.conversations.find(session.rootTaskId)!
    task = resources.readTask(state.latestTaskId)
    const latest = goals.get(state)
    if (!ready(state, task) || latest?.id !== goal.id || latest.revision !== goal.revision || latest.activation !== 'armed' || latest.phase !== 'active') return
    goal = latest
    if (goal.roundsStarted >= goal.maxGoalRounds) {
      await goals.change(state, {
        operation: 'block',
        ref: { id: goal.id, revision: goal.revision },
        reason: { code: 'round-limit', message: `Goal reached its configured limit of ${goal.maxGoalRounds} rounds.` },
      })
      return
    }
    const round = goal.roundsStarted + 1
    const source = { kind: 'goal' as const, id: goal.id, revision: goal.revision, round }
    const id = randomUUID()
    const content = [
      {
        kind: 'text' as const,
        text: `<goal_round>\nObjective: ${JSON.stringify(goal.objective)}\nRound: ${round}/${goal.maxGoalRounds}\n\nContinue working toward the objective in this same session. Treat the current workspace, tool results, and durable session state as authoritative; inspect them instead of assuming earlier narration is still current. Make concrete progress and verify the result. Before claiming completion, gather evidence that the whole objective is achieved, read the current goal, and mark it complete. If work remains, leave the goal active for the next round. Follow the configured goal-tool policy before reporting a blocker.\n</goal_round>`,
      },
    ]
    const attempt = { source, messageId: id, content, phase: 'queued' as const, stale: false, cancelled: false }
    goals.runtime(state.id).attempt = attempt
    try {
      await send(state.id, { id, requestId: id, source, content, ...inboxDelivery('followup') })
    } catch (error: unknown) {
      if (attempt.stale || attempt.cancelled) {
        goals.notify()
        return
      }
      goals.runtime(state.id).attempt = undefined
      const current = resources.conversations.find(session.rootTaskId)!
      const value = goals.get(current)
      if (value?.id !== goal.id || value.revision !== goal.revision || value.phase !== 'active' || value.activation !== 'armed') return
      await goals.change(current, {
        operation: 'block',
        ref: { id: goal.id, revision: goal.revision },
        reason: { code: 'queue-failed', message: `Could not queue goal round ${round}: ${error instanceof Error ? error.message : String(error)}` },
      })
    }
  }
  const request = (): void => {
    if (stopped) return
    requested = true
    if (running) return
    running = (async (): Promise<void> => {
      while (requested && !stopped) {
        requested = false
        const sessions = goals.driving()
        for (const identity of resources.conversations.identities().filter((row) => sessions.has(row.id))) {
          if (stopped || !available()) return
          const state = resources.conversations.find(identity.rootTaskId)!
          if (!state.goal || !resources.findTask(state.latestTaskId)) continue
          try {
            await drive(state)
          } catch (error: unknown) {
            if (error instanceof GoalError && error.code === 'GOAL_STALE_REVISION') continue
            goals.disarm(state.id)
          }
        }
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
