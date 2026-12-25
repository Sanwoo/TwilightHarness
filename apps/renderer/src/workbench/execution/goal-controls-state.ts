/** Goal mode resolution, trigger labels and draft shape for goal controls. */
import type { GoalRef, GoalView } from '@workspace/shared/tasks'
import type { Draft } from '../../app/session-draft.ts'

/** Retained draft shape for goal creation and revision-bound editing. */
export interface GoalDraft {
  editor: GoalRef | 'create' | null
  objective: string
  maxRounds: string
}

/** Display labels for goal lifecycle phases. */
export const phases: Record<GoalView['phase'], string> = { active: '进行中', paused: '已暂停', blocked: '受阻', complete: '已完成' }

/** Draft values populated for a revision-bound edit of the current goal. */
export const goalEditDraft = (goal: GoalView): Partial<GoalDraft> => ({ editor: { id: goal.id, revision: goal.revision }, objective: goal.objective, maxRounds: String(goal.maxGoalRounds) })

/** Resolve editor identity, revision conflict and create mode for the current goal draft. */
export const resolveGoalMode = (goal: GoalView | undefined, draft: Draft<GoalDraft>) => {
  const { editor } = draft.value
  const editRef = editor && editor !== 'create' ? editor : undefined
  const editing = !!editRef && goal?.id === editRef.id
  const conflict = !!(editing && editRef && goal && goal.revision !== editRef.revision)
  const creating = !goal || (editor === 'create' && goal.phase === 'complete')
  return { editRef, editing, conflict, creating }
}

/** Trigger label describing the current goal phase and round usage. */
export const goalLabel = (goal: GoalView | undefined): string => (goal ? `目标 · ${phases[goal.phase]} · ${goal.roundsStarted}/${goal.maxGoalRounds}` : '持续目标')
