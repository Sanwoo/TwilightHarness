/**
 * Module: execution/control/real-model-guard
 * Responsibility: dispatch task commands to their real-model confirmation guards.
 * Boundary: pure dispatch over per-command inspectors.
 */
import { inspectRealModelGoal } from './goal.ts'
import { inspectRealModelTurn } from './turn.ts'
import { inspectRealModelChild, inspectRealModelChildRetry } from './child.ts'
import { inspectRealModelAnswer } from './answer.ts'
import { inspectRealModelContinue, inspectRealModelResumeQueue, inspectRealModelSteer } from './queue.ts'
import type { RealModelCommandGuardResources, RealModelTurnBinding, SendTaskCommandInput } from './shared.ts'

/** Dispatch each task command kind to its domain guard inspector; unknown kinds need no confirmation. */
export const inspectRealModelCommand = (resources: RealModelCommandGuardResources, input: SendTaskCommandInput): RealModelTurnBinding | null => {
  const action = input.command.action
  if (action.kind === 'manage_goal') return inspectRealModelGoal(resources, input, action)
  if (action.kind === 'submit_turn' || action.kind === 'edit_turn') return inspectRealModelTurn(resources, input)
  if (action.kind === 'continue_child') return inspectRealModelChild(resources, input, action)
  if (action.kind === 'submit_form') return inspectRealModelAnswer(resources, input, action)
  if (action.kind === 'retry_child') return inspectRealModelChildRetry(resources, input, action)
  if (action.kind === 'continue') return inspectRealModelContinue(resources, input, action)
  if (action.kind === 'resume_queue') return inspectRealModelResumeQueue(resources, input, action)
  if (action.kind === 'steer_turn') return inspectRealModelSteer(resources, input, action)
  return null
}

export { realModelChatContext } from './shared.ts'
