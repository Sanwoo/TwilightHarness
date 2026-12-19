/**
 * Module: execution/control/real-model-guard/goal
 * Responsibility: goal automation inspect/binding policy.
 * Boundary: read-only inspection of current main state.
 */
import { goalAutomationConfirmation } from '../../../kernel/policy/index.ts'
import { LocalOperationError } from '../../../storage/local-error.ts'
import { canonicalJson, realModelConversation, realModelRoute, type RealModelCommandGuardResources, type RealModelTurnBinding, type SendTaskCommandInput } from './shared.ts'

type ManageGoalAction = Extract<SendTaskCommandInput['command']['action'], { kind: 'manage_goal' }>
type GoalChange = ManageGoalAction['change']
type Goal = NonNullable<NonNullable<ReturnType<RealModelCommandGuardResources['conversations']['find']>>['goal']>

/** Inspect a goal automation command and build its confirmation binding against current main state. */
export const inspectRealModelGoal = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput, action: ManageGoalAction): RealModelTurnBinding | null => {
  resources.assertScope(input)
  const task = resources.findTask(input.command.task_id)
  if (!task) return null
  const { conversation, root, latest, conversationId } = realModelConversation(resources, task)
  if ((root?.agent?.mode ?? task.agent?.mode) !== 'real') return null
  const change = action.change
  if (!goalOperationAllowed(change)) return null
  const current = conversation?.goal
  if (!goalStateTransitionAllowed(current, change)) return null
  const project = resources.projectSnapshot(task.projectId)
  if (!project) throw new LocalOperationError('Local project required')
  if (!project.permissions.modelSend) throw new LocalOperationError('Model send is not authorized')
  const { routeState } = realModelRoute(resources, latest.agent?.model ?? task.agent?.model)
  const { objective, maxGoalRounds } = resolveGoalFields(change, current)
  const sessionId = latest.agent?.sessionId ?? task.agent?.sessionId
  const request = goalAutomationConfirmation({
    project: { id: project.id, name: project.name },
    conversationId,
    ...(sessionId ? { sessionId } : {}),
    operation: change.operation,
    objective,
    ...(change.operation === 'edit' && current && current.objective !== objective ? { previousObjective: current.objective } : {}),
    maxGoalRounds,
    route: routeState,
  })
  return {
    request,
    binding: canonicalJson({
      kind: 'goal-automation',
      conversationId,
      taskId: latest.taskId,
      taskVersion: latest.version,
      operation: change.operation,
      current: current
        ? { id: current.id, revision: current.revision, objective: current.objective, phase: current.phase, maxGoalRounds: current.maxGoalRounds, roundsStarted: current.roundsStarted }
        : null,
      objective,
      maxGoalRounds,
      routeState,
    }),
  }
}

const goalOperationAllowed = (change: GoalChange): change is Extract<GoalChange, { operation: 'create' | 'resume' | 'edit' }> =>
  change.operation === 'create' || change.operation === 'resume' || change.operation === 'edit'

const goalStateTransitionAllowed = (current: Goal | undefined, change: GoalChange): boolean => {
  if (change.operation === 'create' && current && current.phase !== 'complete') return false
  if ((change.operation === 'resume' || change.operation === 'edit') && !current) return false
  if (change.operation === 'resume' && (current!.phase === 'complete' || current!.roundsStarted >= current!.maxGoalRounds)) return false
  if (change.operation === 'edit' && current!.phase !== 'active') return false
  return true
}

const resolveGoalFields = (change: GoalChange, current: Goal | undefined): { objective: string; maxGoalRounds: number } => ({
  objective: change.operation === 'create' ? change.objective : change.operation === 'edit' ? (change.objective ?? current!.objective) : current!.objective,
  maxGoalRounds: change.operation === 'create' ? (change.maxGoalRounds ?? 256) : ((change.operation === 'edit' ? change.maxGoalRounds : undefined) ?? current!.maxGoalRounds),
})
