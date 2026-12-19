import { type GoalMutation, type GoalView, type TaskState, GoalStateSchema, goalToolSchemas } from '@workspace/shared/tasks'
import { type JsonValue, parseDto } from '@workspace/shared/common'
import { createHash } from 'node:crypto'
import { Type, type Static } from 'typebox'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import { GoalError, goalHost } from './goal-host.ts'
import type { ConversationState } from '../../sessions/conversation-store.ts'
import { ToolExecutionError, type ToolRegistry } from '../../execution/tools/tool-registry.ts'

type Resources = Pick<PiResources, 'conversations' | 'taskControl'>
type GoalUpdateInput = Static<typeof goalToolSchemas.update_goal>

const exact = { additionalProperties: false }
const output = {
  schema: Type.Union([
    Type.Object({ goal: Type.Null() }, exact),
    Type.Object({ goal: Type.Omit(GoalStateSchema, ['createdAt', 'updatedAt', 'lastOperation']), activation: Type.Enum(['armed', 'disarmed']) }, exact),
  ]),
  render: (_args: unknown, value: JsonValue): import('@workspace/shared/capabilities').ToolContent => [{ type: 'text', text: JSON.stringify(value) }],
}
const value = (goal?: GoalView): JsonValue =>
  goal
    ? {
        goal: {
          id: goal.id,
          revision: goal.revision,
          objective: goal.objective,
          phase: goal.phase,
          roundsStarted: goal.roundsStarted,
          maxGoalRounds: goal.maxGoalRounds,
          ...(goal.blockedReason ? { blockedReason: goal.blockedReason } : {}),
        },
        activation: goal.activation,
      }
    : { goal: null }

interface GoalAuthority {
  human: boolean
  current: GoalView | undefined
  automatic: boolean
}

const inspectGoalAuthority = (task: TaskState, session: ConversationState, goals: ReturnType<typeof goalHost>): GoalAuthority => {
  const ids = new Set(task.reservations?.filter((row) => row.actorId === task.taskId && row.turnId === task.agent!.execution!.turnId && row.attempt === task.attempt).map((row) => row.requestId))
  const included = session.turns.filter((row) => row.step?.taskId === task.taskId && row.included.some((request) => ids.has(request.requestId)))
  const human = included.some((row) => row.source.kind === 'user')
  const current = goals.get(session)
  const automatic =
    !!current && included.some((row) => row.source.kind === 'goal' && row.source.id === current.id && row.source.revision === current.revision && row.source.round === current.roundsStarted)
  return { human, current, automatic }
}

const createGoalChange = (args: unknown): GoalMutation => {
  const input = parseDto(goalToolSchemas.create_goal, args)
  return { operation: 'create', objective: input.objective, ...(input.max_goal_rounds !== undefined ? { maxGoalRounds: input.max_goal_rounds } : {}) }
}

const assertResumableGoal = (input: GoalUpdateInput, current: GoalView | undefined): void => {
  if (input.action === 'resume' && current?.id === input.goal_id && current.revision === input.revision && current.phase === 'paused')
    throw new ToolExecutionError('GOAL_TOOL_RESUME_PAUSED', 'The model cannot resume a paused goal; the user must resume it.')
}

const blockedGoalChange = (input: GoalUpdateInput, ref: { id: string; revision: number }, current: GoalView | undefined, human: boolean, automatic: boolean): GoalMutation => {
  if (!input.blocked_reason?.trim()) throw new ToolExecutionError('GOAL_TOOL_INVALID_UPDATE', 'blocked_reason is required with action blocked.')
  if (!human && automatic && current!.roundsStarted < 3) throw new ToolExecutionError('GOAL_TOOL_BLOCK_THRESHOLD', 'blocked requires at least 3 consecutive goal rounds.')
  return { operation: 'block', ref, reason: { code: 'model-reported', message: input.blocked_reason } }
}

const editGoalChange = (input: GoalUpdateInput, ref: { id: string; revision: number }): GoalMutation => ({
  operation: 'edit',
  ref,
  ...(input.objective ? { objective: input.objective } : {}),
  ...(input.max_goal_rounds ? { maxGoalRounds: input.max_goal_rounds } : {}),
})

const resolveGoalChange = (name: string, args: unknown, current: GoalView | undefined, human: boolean, automatic: boolean): GoalMutation => {
  if (name === 'create_goal') return createGoalChange(args)
  const input = parseDto(goalToolSchemas.update_goal, args)
  const ref = { id: input.goal_id, revision: input.revision }
  assertResumableGoal(input, current)
  if (input.action === 'blocked') return blockedGoalChange(input, ref, current, human, automatic)
  return input.action === 'edit' ? editGoalChange(input, ref) : { operation: input.action, ref }
}

const validateGoalAuthority = (human: boolean, automatic: boolean, change: GoalMutation): void => {
  if (!human && (!automatic || !['complete', 'block'].includes(change.operation)))
    throw new ToolExecutionError('GOAL_TOOL_AUTHORITY_REQUIRED', 'This operation requires a direct human Turn; complete/blocked also allow the current exact goal round.')
}

const sendGoalWrapup = async (resources: Resources, sessionId: string, taskId: string, callId: string, goal: GoalView, human: boolean, change: GoalMutation): Promise<void> => {
  if (human || (change.operation !== 'complete' && change.operation !== 'block')) return
  const id = createHash('sha256').update(`goal-wrapup/${taskId}/${callId}`).digest('hex')
  await resources.taskControl!.send(sessionId, {
    id,
    requestId: id,
    source: { kind: 'context', id: goal.id },
    target: 'next-step',
    wakeup: false,
    content: [
      {
        kind: 'text',
        text: `Objective: ${JSON.stringify(goal.objective)}. The goal is marked ${goal.phase}${goal.blockedReason ? `: ${goal.blockedReason.message}` : ''}. Write the closing message to the user now: state what was achieved and verified${goal.blockedReason ? ', and the concrete condition and user input needed to continue' : ''}. Report only what this Session and tool results establish. Do not call any more tools in this run; further work waits for the user's next instruction.`,
      },
    ],
  })
}

export const registerGoalTools = (registry: Pick<ToolRegistry, 'register'>): (() => void) => {
  const descriptions = {
    get_goal: 'Read the current Session goal, its exact id/revision, round count and automatic continuation permission.',
    create_goal: 'Create and arm a persisted goal for a continuing objective inferred from the direct human request. Optional max_goal_rounds defaults to 256.',
    update_goal:
      'Update the exact goal_id and revision. edit/pause/resume require a direct human turn; paused goals may only be resumed by the user UI. complete/blocked also allow this exact goal round; automatic blocked requires at least 3 rounds.',
  }
  const release = (Object.keys(goalToolSchemas) as (keyof typeof goalToolSchemas)[]).map((name) =>
    registry.register({
      name,
      description: descriptions[name],
      version: '1.0.0',
      parameters: goalToolSchemas[name],
      roles: ['main'],
      initial: true,
      output,
      execute: async (args, context) => context.builtin(name, args),
    }),
  )
  return (): void => release.reverse().forEach((dispose) => dispose())
}

/** Only Host-attested inputs included in this exact open Turn confer model mutation authority. */
export const executeGoalTool = async (resources: Resources, task: TaskState, name: string, args: unknown, callId: string, signal: AbortSignal, childId?: string): Promise<JsonValue> => {
  const session = resources.conversations.find(task.taskId)
  if (!session || childId || task.phase !== 'running' || !task.agent?.execution || task.agent.execution.outcome)
    throw new ToolExecutionError('GOAL_TOOL_DRIVER_REQUIRED', 'Goal tools require the live root agent inside its open Turn.')
  const goals = goalHost(resources.conversations)
  if (name === 'get_goal') return value(goals.get(session))
  const authority = inspectGoalAuthority(task, session, goals)
  const change = resolveGoalChange(name, args, authority.current, authority.human, authority.automatic)
  validateGoalAuthority(authority.human, authority.automatic, change)
  try {
    const goal = await goals.change(session, change, signal)
    await sendGoalWrapup(resources, session.id, task.taskId, callId, goal, authority.human, change)
    return value(goal)
  } catch (error: unknown) {
    if (error instanceof GoalError) throw new ToolExecutionError(error.code, error.message)
    throw error
  }
}
