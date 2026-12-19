import type { BlobRef } from '@workspace/shared/common'
import { type LifecycleEvent, type TaskAck, type TaskCommand, type TaskState, projectTurnExecution, safeCommandText } from '@workspace/shared/tasks'
import { hasUnknownPiEffects } from '../agent/pi-recovery.ts'

import { retryChild, stopChildren } from '../agent/pi-delegation.ts'
import { continueSubagent } from '../agent/managed-subagent-continuation.ts'

interface CommandContext {
  rejected: TaskAck['reason']
  message: BlobRef | null
  unknownEffects: boolean
  settling: boolean
  childInterrupted: boolean
  now: number
}
type ChildCommandAction = Extract<TaskCommand['action'], { kind: 'cancel_child' | 'retry_child' }>

/** Derive a command's state and receipt together; admission, aborts and persistence remain in main's queue. */
export const applyTaskCommand = (saved: TaskState, command: TaskCommand, context: CommandContext): TaskState => {
  const { rejected, message } = context
  const action = command.action
  let next = saved
  if (!rejected) {
    switch (action.kind) {
      case 'stop':
        next = applyStopCommand(saved, command, context)
        break
      case 'cancel_child':
      case 'retry_child':
        next = applyChildCommand(saved, action, context)
        break
      case 'continue':
        next = applyContinueCommand(saved, action)
        break
      case 'continue_child':
        next = applyContinueChildCommand(saved, action, message)
        break
    }
    next = appendCommandMessage(saved, next, action, message)
  }
  return withCommandReceipt(next, saved, command, action, rejected, context.now)
}

const applyStopCommand = (saved: TaskState, command: TaskCommand, context: CommandContext): TaskState => {
  const execution = saved.agent?.execution
  if (execution?.outcome || (!execution && !['ready', 'running', 'waiting', 'paused'].includes(saved.phase))) return saved
  const event: LifecycleEvent | undefined = execution
    ? {
        namespace: 'harness.lifecycle',
        id: command.command_id,
        sessionId: execution.sessionId,
        turnId: execution.turnId,
        ...(context.settling ? { type: 'turn/status', status: 'stopping' } : { type: 'turn/end', outcome: 'aborted' }),
      }
    : undefined
  return {
    ...saved,
    phase: context.unknownEffects ? 'requires_review' : 'cancelled',
    ...(event && saved.agent ? { agent: { ...saved.agent, lifecycle: event, execution: projectTurnExecution(execution, event) } } : {}),
  }
}

const applyChildCommand = (saved: TaskState, action: ChildCommandAction, context: CommandContext): TaskState => {
  const parentId = saved.children.find((child) => child.id === action.childId)!.work!.parentId
  return {
    ...saved,
    phase: saved.phase === 'waiting' && saved.agent?.status === 'waiting_children' ? 'running' : saved.phase,
    ...(action.kind === 'retry_child' && parentId === saved.taskId && saved.delegation ? { delegation: resetChildDelivery(saved.delegation, action.childId) } : {}),
    children: [...(context.childInterrupted ? saved : stopChildren(saved, 'cancelled', action.childId)).children].map((child) =>
      child.id === action.childId && action.kind === 'retry_child'
        ? retryChild(child, false)
        : action.kind === 'retry_child' && child.id === parentId
          ? {
              ...child,
              work: {
                ...child.work!,
                ...(child.work!.delegation ? { delegation: resetChildDelivery(child.work!.delegation, action.childId) } : {}),
              },
            }
          : child,
    ),
  }
}

const applyContinueCommand = (saved: TaskState, action: Extract<TaskCommand['action'], { kind: 'continue' }>): TaskState => ({
  ...saved,
  phase: saved.control!.question_id ? 'waiting' : 'running',
  attempt: saved.phase === 'paused' ? saved.attempt + 1 : saved.attempt,
  children: saved.agent?.status === 'waiting_children' ? saved.children.map((child) => (child.phase === 'paused' ? { ...child, phase: 'ready' as const } : child)) : saved.children,
  control: { ...saved.control!, project_version: action.project_version },
})

const applyContinueChildCommand = (saved: TaskState, action: Extract<TaskCommand['action'], { kind: 'continue_child' }>, message: BlobRef | null): TaskState => {
  const target = saved.children.find((child) => child.id === action.childId)
  if (target?.work?.inputs?.some((input) => input.requestId === action.requestId)) return saved
  if (!message) throw new Error('Child input must be persisted before continuation')
  return {
    ...saved,
    phase: target?.work?.subagent ? saved.phase : 'running',
    attempt: saved.phase === 'paused' && !target?.work?.subagent ? saved.attempt + 1 : saved.attempt,
    control: { ...saved.control!, project_version: action.project_version },
    children: saved.children.map((child) => {
      if (child.id !== action.childId) return child
      if (child.work?.subagent) return continueSubagent(child, message, action.requestId, action)
      const work = child.work!
      const { completion: _completion, ...retainedAgent } = work.agent
      return {
        ...child,
        phase: child.phase === 'running' ? child.phase : ('ready' as const),
        work: {
          ...work,
          inputs: [...(work.inputs ?? []), { requestId: action.requestId, messageId: action.requestId, delivery: action.delivery, content: message }],
          agent: {
            ...(child.phase === 'running' ? work.agent : { ...retainedAgent, status: 'idle' as const, draft: null }),
            pendingInputs: [...work.agent.pendingInputs, message],
            notice: '',
          },
        },
      }
    }),
  }
}

const appendCommandMessage = (saved: TaskState, next: TaskState, action: TaskCommand['action'], message: BlobRef | null): TaskState => {
  if (!message || action.kind === 'continue_child') return next
  return saved.agent ? { ...next, agent: { ...saved.agent, pendingInputs: [...saved.agent.pendingInputs, message] } } : { ...next, messages: [...saved.messages, message] }
}

const withCommandReceipt = (next: TaskState, saved: TaskState, command: TaskCommand, action: TaskCommand['action'], rejected: TaskAck['reason'], now: number): TaskState => {
  const result: TaskAck = {
    ...(action.kind === 'continue_child' && !rejected ? { messageId: action.requestId } : {}),
    command_id: command.command_id,
    status: rejected ? 'rejected' : 'applied',
    reason: rejected,
    applied_at: now,
    revision: saved.revision + 1,
    phase: next.phase,
  }
  return { ...next, control: { ...next.control!, receipts: [...saved.control!.receipts, { command, result }] } }
}

const resetChildDelivery = (delegation: NonNullable<TaskState['delegation']>, childId: string): NonNullable<TaskState['delegation']> => ({
  ...delegation,
  batches: delegation.batches.map((batch) => (batch.join || !batch.delivered ? batch : { ...batch, delivered: batch.delivered.filter((id) => id !== childId) })),
})

/** Pure action rejection runs after ownership and conversation checks, before live authority checks. */
export const taskCommandRejection = (state: TaskState, command: TaskCommand): string | null => {
  if ('text' in command.action && !safeCommandText(command.action.text)) return 'sensitive_input'
  if (command.action.kind === 'cancel_child' || command.action.kind === 'retry_child') return childCommandRejection(state, command.action)
  return null
}

const childCommandRejection = (state: TaskState, action: ChildCommandAction): string | null => {
  const childId = action.childId
  const child = state.children.find((row): boolean => row.id === childId)
  if ((action.childAttempt !== undefined && action.childAttempt !== child?.attempt) || (action.parentAttempt !== undefined && action.parentAttempt !== state.attempt)) return 'child_attempt_changed'
  if (!child?.work) return 'child_unavailable'
  if (action.kind === 'retry_child') return retryChildRejection(state, childId, child)
  if (['completed', 'cancelled'].includes(child.phase)) return 'child_terminal'
  return null
}

const retryChildRejection = (state: TaskState, childId: string, child: TaskState['children'][number]): string | null => {
  if (child.work!.subagent) return 'use_child_followup'
  if (child.work!.role === 'browser') return 'local_browser_review_required'
  if (state.tools.some((tool): boolean => !tool.result && (!tool.actorId || tool.actorId === childId))) return 'unknown_effect_requires_review'
  if (!['requires_review', 'cancelled', 'paused'].includes(child.phase)) return 'child_not_retryable'
  return null
}

/** Continuation state checks follow child authorization and precede the project revision comparison. */
export const taskContinuationRejection = (state: TaskState, command: TaskCommand): string | null => {
  if (command.action.kind === 'continue' && hasUnknownPiEffects(state)) return 'unknown_effect_requires_review'
  if (command.action.kind === 'continue' && state.phase !== 'paused' && state.phase !== 'ready') return 'state_changed'
  return null
}
