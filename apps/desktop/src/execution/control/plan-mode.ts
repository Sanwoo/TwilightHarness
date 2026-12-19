import { type PlanState, type TaskState, ExitPlanModeResultSchema, ExitPlanModeSchema, selectPlanMode } from '@workspace/shared/tasks'
import { defineTool, ToolExecutionError, type ToolRegistry } from '../tools/tool-registry.ts'
import type { PiResources } from '../agent/pi-resources.ts'
import { userQuestions } from './user-questions.ts'

type Resources = Pick<PiResources, 'conversations' | 'taskControl' | 'readTask' | 'revision' | 'scope' | 'updateTask'>

/** Review through B08; only the next accepted pre-step may commit the approved exit. */
export const reviewPlan = async (
  resources: Resources,
  task: TaskState,
  callId: string,
  plan: string,
  signal: AbortSignal,
  guard: () => Promise<void>,
  conclude: () => void,
): Promise<{ approved: boolean }> => {
  const session = resources.conversations.find(task.taskId)
  if (!session?.plan?.active) throw new ToolExecutionError('PLAN_INACTIVE', 'exit_plan_mode is only available in active plan mode.')
  if (!/^#\s+\S/.test(plan.trim())) throw new ToolExecutionError('INVALID_PLAN', 'The Markdown plan must start with a # heading.')
  if (!resources.taskControl?.confirmed()) throw new ToolExecutionError('NO_PROVIDER', 'No interactive review channel is available; the user can leave with /plan off.')
  const result = await userQuestions(resources).review({ task, callId, signal, tool: 'exit_plan_mode' }, { label: 'Plan review', body: plan })
  signal.throwIfAborted()
  await guard()
  if (result.decision === 'skipped') {
    conclude()
    return { approved: false }
  }
  if (result.decision !== 'approve') {
    const feedback = result.answers[0]?.custom
    throw new ToolExecutionError('KEEP_PLANNING', feedback ? `The user chose to keep planning; their feedback: ${feedback}` : 'The user chose to keep planning; revise the plan and present it again.')
  }
  await resources.conversations.update(
    session.id,
    (state) => {
      const question = state.questions?.find((item) => item.callId === callId && item.tool === 'exit_plan_mode')
      if (!state.plan?.active || question?.status !== 'answered') throw new ToolExecutionError('PLAN_REVIEW_EXPIRED', 'This plan review is no longer active; present the plan again.')
      return { ...state, plan: selectPlanMode(state.plan, false, true) }
    },
    () => signal.throwIfAborted(),
  )
  return { approved: true }
}

export const registerPlanModeTool = (registry: Pick<ToolRegistry, 'register'>): (() => void) =>
  registry.register(
    defineTool({
      name: 'exit_plan_mode',
      description:
        'In plan mode, present the complete Markdown plan for user review. Approval requests an exit from the next step; Keep planning returns feedback. Plan approval never grants operation permissions.',
      version: '1.0.0',
      parameters: ExitPlanModeSchema,
      roles: ['main'],
      initial: true,
      output: {
        schema: ExitPlanModeResultSchema,
        render: (_args, value) => [
          {
            type: 'text',
            text: value.approved
              ? 'Plan approved. Plan mode will exit at the next step; carry out the plan from that step under existing permissions.'
              : 'The user closed the plan review to reply in their own words. Plan mode remains active; this turn has ended.',
          },
        ],
      },
      execute: async (args, context) => {
        if (!context.exitPlanMode) throw new ToolExecutionError('PLAN_UNAVAILABLE', 'Plan review is unavailable for this agent.')
        return context.exitPlanMode(args.plan)
      },
    }),
  )

/** Commit a requested mode change only at the next accepted main-agent Step. */
export const preparePlanStep = async (resources: Pick<PiResources, 'conversations'>, taskId: string, child: boolean, commit: boolean, signal: AbortSignal): Promise<PlanState | undefined> => {
  if (child) return undefined
  let session = resources.conversations.find(taskId)
  if (commit && session?.plan?.pending)
    session = await resources.conversations.update(
      session.id,
      (saved) => ({
        ...saved,
        ...(saved.plan?.pending ? { plan: selectPlanMode(saved.plan, !saved.plan.active, false) } : saved.plan ? { plan: saved.plan } : {}),
      }),
      () => signal.throwIfAborted(),
    )
  return session?.plan
}
