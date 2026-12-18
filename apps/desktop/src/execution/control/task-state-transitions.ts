import type { TaskState } from '@workspace/shared/tasks'
import { taskTerminal } from '@workspace/shared/tasks'
import { stopChildren } from '../agent/pi-delegation.ts'
import { hasUnknownPiEffects } from '../agent/pi-recovery.ts'

/** Pure task phase transitions; controllers own persistence, ownership and flight aborts. */

export const pauseTaskState = (state: TaskState): TaskState => ({
  ...stopChildren(state, 'paused'),
  phase: hasUnknownPiEffects(state)
    ? 'requires_review'
    : state.agent?.browser?.status === 'waiting_human' || state.children.some((child) => child.phase === 'waiting' && child.work?.browser?.status === 'waiting_human')
      ? 'waiting'
      : 'paused',
})

/** An executor that never started may pause a matching task, leaving newer attempts untouched. */
export const stepFailurePauseState = (saved: TaskState, expected: Pick<TaskState, 'version' | 'attempt'>): TaskState =>
  saved.version !== expected.version || saved.attempt !== expected.attempt ? saved : { ...stopChildren(saved, 'paused'), phase: 'paused' }

/** An interrupted executor preserves terminal phases and unknown effects, and surfaces pending human waits. */
export const stepInterruptionState = (saved: TaskState, expected: Pick<TaskState, 'version' | 'attempt'>): TaskState => {
  if (saved.version !== expected.version || saved.attempt !== expected.attempt) return saved
  const waitingHuman = saved.agent?.browser?.status === 'waiting_human' || saved.children.some((child) => child.phase === 'waiting' && child.work?.browser?.status === 'waiting_human')
  return {
    ...saved,
    phase: waitingHuman && !taskTerminal(saved.phase) ? 'waiting' : hasUnknownPiEffects(saved) ? 'requires_review' : taskTerminal(saved.phase) ? saved.phase : 'paused',
  }
}

/** Maintenance is allowed only when the session is idle and belongs to the current device/profile. */
export const maintenanceRejection = ({
  task,
  purpose,
  connected,
  ownerMatches,
  projectDeleted,
  flightActive,
  conversation,
}: {
  task: TaskState
  purpose?: 'workspace'
  connected: boolean
  ownerMatches: boolean
  projectDeleted: boolean
  flightActive: boolean
  conversation?: { latestTaskId: string; turns: readonly { status: string }[] }
}): string | null => {
  if (!connected || !task.agent || !ownerMatches || projectDeleted) return 'maintenance_unavailable'
  if (flightActive || (purpose === 'workspace' ? task.phase === 'running' : !taskTerminal(task.phase)) || (task.agent.execution && !task.agent.execution.outcome) || task.control?.in_flight)
    return 'compact_busy'
  if (conversation && (conversation.latestTaskId !== task.taskId || conversation.turns.some((row) => ['waiting', 'claimed', 'processing'].includes(row.status)))) return 'compact_busy'
  if (hasUnknownPiEffects(task)) return 'unknown_effect_requires_review'
  return null
}
