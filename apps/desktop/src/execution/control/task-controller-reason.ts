/** Task control command rejection rules and maintenance admission checks. */
import { type ChildState, type TaskCommand, type TaskState, commandBoundaryRejection } from '@workspace/shared/tasks'
import { actorActivations } from '../agent/actor-activations.ts'
import { authorizeSubagent, childContinuationReason } from '../agent/subagent-access.ts'
import { SubagentError, verifySubagentResume } from '../agent/subagent-host.ts'
import { maintenanceRejection } from './task-state-transitions.ts'
import { taskCommandRejection, taskContinuationRejection } from './task-transition.ts'
import type { TaskControllerResources, TaskFlight } from './task-controller-types.ts'

/** Dependencies used to evaluate command legality against live durability and connectivity state. */
export interface TaskCommandReasonContext {
  resources: TaskControllerResources
  flights: Map<string, TaskFlight>
  isConnected: () => boolean
  deleted: (projectId: string) => boolean
}

type ContinueChildAction = Extract<TaskCommand['action'], { kind: 'continue_child' }>
type ContinueChildContext = Pick<TaskCommandReasonContext, 'resources'>

const preliminaryCommandRejection = (context: TaskCommandReasonContext, state: TaskState, command: TaskCommand): string | null => {
  if (!context.isConnected()) return 'disconnected'
  if (command.action.kind === 'submit_turn' && context.flights.get(state.taskId)?.maintenance) return 'model_maintenance_busy'
  if (context.deleted(state.projectId)) return 'project_deleted'
  const boundary = commandBoundaryRejection({ ...state, task_version: state.version }, command, Date.now())
  if (boundary) return boundary
  const conversation = context.resources.conversations.find(state.taskId)
  if (conversation?.pendingWorktree && command.action.kind !== 'stop') return 'worktree_setup_required'
  if (conversation && context.resources.conversations.catalog().entries.some((entry): boolean => entry.id === conversation.id && entry.archived)) return 'conversation_archived'
  const rejected = taskCommandRejection(state, command)
  if (rejected) return rejected
  return null
}

const acceptedChildInputRejection = (resources: TaskControllerResources, state: TaskState, action: ContinueChildAction, child: ChildState): string | null => {
  const accepted = child.work?.inputs?.find((row) => row.requestId === action.requestId)
  if (accepted && (accepted.delivery !== action.delivery || resources.readArtifact(state.projectId, accepted.content) !== action.text)) return 'input_identity_reused'
  return childContinuationReason(state, child)
}

const authorizeContinueChild = (context: ContinueChildContext, state: TaskState, child: ChildState): string | null => {
  try {
    authorizeSubagent(context.resources, state, child)
    if (child.work!.subagent) verifySubagentResume(context.resources, state, child)
    const project = context.resources.projectSnapshot(state.projectId)
    if (state.agent?.mode === 'real' && (!project?.permissions.modelSend || !state.authorization?.modelSend)) return 'model_permission_revoked'
  } catch (error: unknown) {
    return error instanceof SubagentError ? error.code.toLowerCase() : 'source_permission_revoked'
  }
  return null
}

const continueChildRejection = (context: TaskCommandReasonContext, state: TaskState, action: ContinueChildAction): string | null => {
  const child = state.children.find((row): boolean => row.id === action.childId)
  if (!child || child.version !== state.version || child.attempt !== action.childAttempt || state.attempt !== action.parentAttempt) return 'child_attempt_changed'
  if (!child.work) return 'child_unavailable'
  if (!actorActivations(context.resources.scope).parentAvailable(state, child.work.parentId)) return 'parent_unavailable'
  const inputRejected = acceptedChildInputRejection(context.resources, state, action, child)
  if (inputRejected) return inputRejected
  return authorizeContinueChild(context, state, child)
}

/** Reject commands against the local committed boundary; text never becomes a tool or permission request. */
export const taskCommandReason = (context: TaskCommandReasonContext, state: TaskState, command: TaskCommand): string | null => {
  const preliminary = preliminaryCommandRejection(context, state, command)
  if (preliminary) return preliminary
  const action = command.action
  if (action.kind === 'continue_child') {
    const childRejected = continueChildRejection(context, state, action)
    if (childRejected) return childRejected
  }
  if (action.kind === 'continue' || action.kind === 'continue_child') {
    const continuation = taskContinuationRejection(state, command)
    if (continuation) return continuation
    if (context.resources.revision() !== action.project_version) return 'project_version_changed'
  }
  return null
}

/** Dependencies used to decide whether context maintenance may start. */
export interface TaskMaintenanceReasonContext extends TaskCommandReasonContext {
  deviceId: string
}

/** Admit context maintenance only for connected, owned, idle sessions without active work. */
export const taskMaintenanceReason = (context: TaskMaintenanceReasonContext, task: TaskState, purpose?: 'workspace'): string | null => {
  const conversation = context.resources.conversations.find(task.taskId)
  return maintenanceRejection({
    task,
    ...(purpose ? { purpose } : {}),
    connected: context.isConnected(),
    ownerMatches: task.owner_device_id === context.deviceId,
    projectDeleted: context.deleted(task.projectId),
    flightActive: context.flights.has(task.taskId),
    ...(conversation ? { conversation } : {}),
  })
}
