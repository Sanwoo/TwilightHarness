/**
 * Module: sessions/conversation-validation
 * Responsibility: validate persisted conversation state identity, team ownership, inbox claims and receipts.
 * Boundary: pure schema and invariant validation over one ConversationState DTO.
 */
import { validateTeamGraph } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
import { ConversationStateSchema, type ConversationState } from './conversation-schema.ts'

const invalidTeam = (): never => {
  throw new Error('Invalid Team ownership record')
}

const validateTeam = (state: ConversationState, team: NonNullable<ConversationState['team']>): void => {
  if (team.id !== state.id) throw new Error('Invalid Team ownership record')
  if (new Set(team.members.map((row) => row.id)).size !== team.members.length) invalidTeam()
  if (new Set(team.members.map((row) => row.name)).size !== team.members.length) invalidTeam()
  if (team.members.some((row) => row.id === team.id || row.name === 'lead' || row.revision < 1)) invalidTeam()
  if (new Set(team.tasks.map((row) => row.id)).size !== team.tasks.length) invalidTeam()
  if (
    team.tasks.some(
      (row) =>
        row.revision < 1 ||
        (row.status === 'pending' && !!row.ownerId) ||
        (['in_progress', 'completed'].includes(row.status) && !row.ownerId) ||
        (row.ownerId && row.ownerId !== team.id && !team.members.some((member) => member.id === row.ownerId)),
    )
  )
    invalidTeam()
  validateTeamGraph(team.tasks)
}

const validateGoal = (state: ConversationState): void => {
  if (state.goal && ((state.goal.phase === 'blocked') !== !!state.goal.blockedReason || state.goal.roundsStarted > state.goal.maxGoalRounds)) throw new Error('Invalid Goal state')
}

const validateTurns = (state: ConversationState, tasks: Set<string>): void => {
  for (const turn of state.turns) {
    if (turn.step && turn.step.taskId !== state.rootTaskId && !tasks.has(turn.step.taskId)) throw new Error('Invalid Inbox claim target')
    if (turn.status === 'consumed' && (!turn.included.length || turn.consumedAt === undefined)) throw new Error('Inbox consumption has no request')
    if (turn.status !== 'waiting' && turn.status !== 'withdrawn' && !turn.step && !turn.taskId) throw new Error('Inbox claim has no Turn')
  }
}

/** Validate mailbox identity and dedupe independently of any task's terminal checkpoint. */
export const validateConversation = (value: unknown): ConversationState => {
  const state = parseDto(ConversationStateSchema, value)
  if (state.team) validateTeam(state, state.team)
  validateGoal(state)
  const taskIds = state.turns.flatMap((turn): string[] => (turn.taskId ? [turn.taskId] : []))
  const tasks = new Set(taskIds)
  if (tasks.size !== taskIds.length) throw new Error('Conversation identity conflict')
  if (new Set(state.turns.map((input) => input.requestId)).size !== state.turns.length) throw new Error('Duplicate Inbox request')
  validateTurns(state, tasks)
  if (state.latestTaskId !== state.rootTaskId && !tasks.has(state.latestTaskId)) throw new Error('Conversation head missing')
  if (new Set(state.turns.map((turn): string => turn.id)).size !== state.turns.length || new Set(state.receipts.map((receipt): string => receipt.command.command_id)).size !== state.receipts.length)
    throw new Error('Duplicate conversation operation')
  if (state.turns.filter((turn): boolean => !!turn.taskId && (turn.status === 'claimed' || turn.status === 'processing')).length > 1) throw new Error('Concurrent conversation execution')
  return state
}
