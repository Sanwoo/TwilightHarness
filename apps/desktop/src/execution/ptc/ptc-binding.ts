/** PTC execution binding: authorization snapshot, policy guard, one-time approval and execution dispatch. */
import { canonicalJson } from '@workspace/shared/common'
import { defaultPtcSettings, validatePtcSettings, type PtcRunResult, type RunCodeInput } from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import { ToolExecutionError } from '../tools/tool-registry.ts'
import { executePtcBinding } from './ptc-execute.ts'
import type { PtcBindingInput, PtcBindingState, PtcExecution, PtcHostContext } from './ptc-types.ts'

const guardPtcBinding = (context: PtcHostContext, state: PtcBindingState): void => {
  const input = state.input
  input.signal.throwIfAborted()
  if (context.isClosed() || !input.authorized()) throw new ToolExecutionError('PTC_ACCESS_DENIED', 'PTC owner or file authority is unavailable')
  if (
    input.authority() !== state.authority ||
    canonicalJson(context.workspace.processPolicy(input.projectId, input.taskId, input.sessionId)) !== canonicalJson(state.standing) ||
    canonicalJson(context.settings()) !== canonicalJson(state.config)
  )
    throw new ToolExecutionError('PTC_POLICY_CHANGED', 'PTC directory, configuration or authority changed before dispatch')
}

const createPtcBindingState = (context: PtcHostContext, input: PtcBindingInput): PtcBindingState => {
  const state: PtcBindingState = {
    input,
    config: defaultPtcSettings(),
    temporary: false,
    justification: '',
    guard: (): void => {},
  }
  state.guard = (): void => guardPtcBinding(context, state)
  return state
}

const authorizePtcBinding = (context: PtcHostContext, state: PtcBindingState, args: RunCodeInput): void => {
  state.config = context.settings()
  validatePtcSettings(state.config)
  state.standing = context.workspace.processPolicy(state.input.projectId, state.input.taskId, state.input.sessionId)
  const ranks = { 'read-only': 0, 'workspace-write': 1, 'danger-full-access': 2 }
  if (args.sandbox_permissions && ranks[args.sandbox_permissions] <= ranks[state.standing.policy.mode])
    throw new ToolExecutionError('PTC_INVALID_ESCALATION', 'Request a strictly wider sandbox mode or omit sandbox_permissions')
  if (args.sandbox_permissions && !args.justification?.trim()) throw new ToolExecutionError('PTC_INVALID_ESCALATION', 'A one-time sandbox escalation requires justification')
  state.temporary = !!args.sandbox_permissions
  state.justification = args.justification ?? ''
  state.launch = { ...state.standing, policy: { ...state.standing.policy, mode: args.sandbox_permissions ?? state.standing.policy.mode } }
  state.authority = state.input.authority()
  state.guard()
}

const approvalPtcBinding = (state: PtcBindingState): OperationApprovalScope | undefined => {
  if (!state.temporary) return undefined
  const launch = state.launch!
  const standing = state.standing!
  return {
    operation: '单次扩大 Node 程序沙箱权限',
    target: launch.cwd,
    scope: `Session ${state.input.sessionId}; ${standing.policy.mode} → ${launch.policy.mode}`,
    permissions: [`sandbox:${launch.policy.mode}`],
    reason: `${state.justification}\n仅本次准确程序；使用独立环境，内层工具仍需各自授权与审批。`.slice(0, 2000),
  }
}

/** Bind one actor session to a stateful authorization and execution handle. */
export const createPtcBinding = (context: PtcHostContext, input: PtcBindingInput): PtcExecution => {
  const state = createPtcBindingState(context, input)
  return {
    authorize: async (args): Promise<void> => {
      authorizePtcBinding(context, state, args)
    },
    approval: (): OperationApprovalScope | undefined => approvalPtcBinding(state),
    execute: (args, toolContext): Promise<PtcRunResult> => executePtcBinding(context, state, args, toolContext),
  }
}
