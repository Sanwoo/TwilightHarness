import type { BlobRef, LifecycleEvent, TaskAck, TaskCommand, TaskState } from '@workspace/shared'
import { projectTurnExecution, safeCommandText } from '@workspace/shared/tasks'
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

/** Derive a command's state and receipt together; admission, aborts and persistence remain in main's queue. */
export const applyTaskCommand = (saved: TaskState, command: TaskCommand, context: CommandContext): TaskState => {
  const { rejected, message, unknownEffects, settling, childInterrupted, now } = context
  const action = command.action
  let next = saved
  if (!rejected) {
    switch (action.kind) {
      case 'stop': {
        const execution = saved.agent?.execution
        if (execution?.outcome || (!execution && !['ready', 'running', 'waiting', 'paused'].includes(saved.phase))) break
        const event: LifecycleEvent | undefined = execution
          ? {
              namespace: 'harness.lifecycle',
              id: command.command_id,
              sessionId: execution.sessionId,
              turnId: execution.turnId,
              ...(settling ? { type: 'turn/status', status: 'stopping' } : { type: 'turn/end', outcome: 'aborted' }),
            }
          : undefined
        next = {
          ...saved,
          phase: unknownEffects ? 'requires_review' : 'cancelled',
          ...(event && saved.agent ? { agent: { ...saved.agent, lifecycle: event, execution: projectTurnExecution(execution, event) } } : {}),
        }
        break
      }
      case 'cancel_child':
      case 'retry_child': {
        const parentId = saved.children.find((child) => child.id === action.childId)!.work!.parentId
        next = {
          ...saved,
          phase: saved.phase === 'waiting' && saved.agent?.status === 'waiting_children' ? 'running' : saved.phase,
          delegation: action.kind === 'retry_child' && parentId === saved.taskId ? resetChildDelivery(saved.delegation, action.childId) : saved.delegation,
          children: (childInterrupted ? saved : stopChildren(saved, 'cancelled', action.childId)).children.map((child) =>
            child.id === action.childId && action.kind === 'retry_child'
              ? retryChild(child, false)
              : action.kind === 'retry_child' && child.id === parentId
                ? { ...child, work: { ...child.work!, delegation: resetChildDelivery(child.work!.delegation, action.childId) } }
                : child,
          ),
        }
        break
      }
      case 'continue':
        next = {
          ...saved,
          phase: saved.control!.question_id ? 'waiting' : 'running',
          attempt: saved.phase === 'paused' ? saved.attempt + 1 : saved.attempt,
          children: saved.agent?.status === 'waiting_children' ? saved.children.map((child) => (child.phase === 'paused' ? { ...child, phase: 'ready' as const } : child)) : saved.children,
          control: { ...saved.control!, project_version: action.project_version },
        }
        break
      case 'continue_child': {
        const target = saved.children.find((child) => child.id === action.childId)
        if (target?.work?.inputs?.some((input) => input.requestId === action.requestId)) break
        if (!message) throw new Error('Child input must be persisted before continuation')
        next = {
          ...saved,
          phase: target?.work?.subagent ? saved.phase : 'running',
          attempt: saved.phase === 'paused' && !target?.work?.subagent ? saved.attempt + 1 : saved.attempt,
          control: { ...saved.control!, project_version: action.project_version },
          children: saved.children.map((child) =>
            child.id === action.childId && child.work?.subagent
              ? continueSubagent(child, message, action.requestId, action)
              : child.id === action.childId
                ? {
                    ...child,
                    phase: child.phase === 'running' ? child.phase : ('ready' as const),
                    work: {
                      ...child.work!,
                      inputs: [...(child.work!.inputs ?? []), { requestId: action.requestId, messageId: action.requestId, delivery: action.delivery, content: message }],
                      agent: {
                        ...child.work!.agent,
                        ...(child.phase === 'running' ? {} : { status: 'idle' as const, draft: null, completion: undefined }),
                        pendingInputs: [...child.work!.agent.pendingInputs, message],
                        notice: '',
                      },
                    },
                  }
                : child,
          ),
        }
        break
      }
    }
    if (message && action.kind !== 'continue_child') {
      next = saved.agent
        ? {
            ...next,
            agent: {
              ...saved.agent,
              pendingInputs: [...saved.agent.pendingInputs, message],
            },
          }
        : { ...next, messages: [...saved.messages, message] }
    }
  }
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

const resetChildDelivery = (delegation: TaskState['delegation'], childId: string): TaskState['delegation'] =>
  delegation && { ...delegation, batches: delegation.batches.map((batch) => (batch.join ? batch : { ...batch, delivered: batch.delivered?.filter((id) => id !== childId) })) }

/** Pure action rejection runs after ownership and conversation checks, before live authority checks. */
export const taskCommandRejection = (state: TaskState, command: TaskCommand): string | null => {
  if ('text' in command.action && !safeCommandText(command.action.text)) return 'sensitive_input'
  if (command.action.kind === 'cancel_child' || command.action.kind === 'retry_child') {
    const childId = command.action.childId
    const child = state.children.find((row): boolean => row.id === childId)
    if ((command.action.childAttempt !== undefined && command.action.childAttempt !== child?.attempt) || (command.action.parentAttempt !== undefined && command.action.parentAttempt !== state.attempt))
      return 'child_attempt_changed'
    if (!child?.work) return 'child_unavailable'
    if (command.action.kind === 'retry_child' && child.work.subagent) return 'use_child_followup'
    if (command.action.kind === 'retry_child' && child.work.role === 'browser') return 'local_browser_review_required'
    if (command.action.kind === 'retry_child' && state.tools.some((tool): boolean => !tool.result && (!tool.actorId || tool.actorId === childId))) return 'unknown_effect_requires_review'
    if (command.action.kind === 'retry_child' && !['requires_review', 'cancelled', 'paused'].includes(child.phase)) return 'child_not_retryable'
    if (command.action.kind === 'cancel_child' && ['completed', 'cancelled'].includes(child.phase)) return 'child_terminal'
  }
  return null
}

/** Continuation state checks follow child authorization and precede the project revision comparison. */
export const taskContinuationRejection = (state: TaskState, command: TaskCommand): string | null => {
  if (command.action.kind === 'continue' && hasUnknownPiEffects(state)) return 'unknown_effect_requires_review'
  if (command.action.kind === 'continue' && state.phase !== 'paused' && state.phase !== 'ready') return 'state_changed'
  return null
}
