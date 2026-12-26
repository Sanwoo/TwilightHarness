import { type CapabilityState, type ToolResult } from '@workspace/shared/capabilities'
import { parseDto, snapshotJsonValue } from '@workspace/shared/common'

import { type TaskState, questionParameters } from '@workspace/shared/tasks'

import type { PiReply } from '../runtime/runtime-protocol.ts'
import { toolFailure, type ToolContext, type ToolDefinition, type ToolRegistry } from './tool-registry.ts'
import type { PiLifecycle, RequestLifecycleContext } from '../agent/pi-lifecycle.ts'
import type { BuiltinContext, BuiltinEffects } from './pi-builtin-execution.ts'
import { createToolResources } from './tool-resources.ts'
import { hookToolAliasesFor, hookToolInput } from '../../extensions/plugins/plugin-hooks.ts'

import type { PiEvaluationPolicy } from '../agent/pi-broker.ts'
import {
  applyOutputRecord,
  assertToolAdmitted,
  assertToolStillAllowed,
  createCompletionOutput,
  denyPreparedTool,
  dispatchFailure,
  enterToolExecution,
  executeDispatchedTool,
  finalizeTurnEffects,
  materializeToolOutcome,
  preExecuteFailure,
  preparationFailure,
  requestToolApproval,
  resolveHookUpdatedArgs,
  runToolBeforeExecute,
  saveCompletedTool,
  toolHookWorkingDirectory,
} from './pi-tool-execution-steps.ts'

export interface ToolExecutionOptions extends Pick<BuiltinContext, 'resources' | 'task' | 'state' | 'save' | 'gate' | 'signal' | 'corrections' | 'role' | 'allowedInputs' | 'blob'> {
  sessionId: string
  turnId: string
  registry: ToolRegistry
  permits: (name: string) => boolean
  lifecycle: PiLifecycle
  lifecycleContext: () => RequestLifecycleContext
  evaluation: PiEvaluationPolicy
  attachments: ReturnType<typeof createToolResources>
  concluded: () => boolean
  conclude: () => void
}
export type Call = { id: string; name: string; arguments: unknown; rootCallId?: string | undefined; parentCallId?: string | undefined; signal?: AbortSignal | undefined }
export interface PreparedTool {
  call: Call
  intent: { id: string; name: string; args: string }
  tool?: ToolDefinition | undefined
  args: unknown
  context: ToolContext
  scope: symbol
  effects: BuiltinEffects
  immediate?: ToolResult | undefined
  executed: boolean
  approvalRequired?: boolean | undefined
  approvalPolicyId?: string | undefined
  nested: { accepting: boolean; work: Promise<void> }
  release: () => void
  hookContext?: string[] | undefined
}
/** Preparation options requiring live policy, resource acquisition and capability checks. */
export interface ToolPreparationOptions extends Pick<
  ToolExecutionOptions,
  'resources' | 'task' | 'save' | 'gate' | 'signal' | 'sessionId' | 'turnId' | 'registry' | 'permits' | 'lifecycle' | 'lifecycleContext'
> {
  childId?: string | undefined
  actorId: string
  actorAttempt: number
  rootState: () => TaskState
  capabilities: () => Promise<CapabilityState>
  questionConfig: BuiltinContext['questionConfig']
  stopped: () => boolean
}

/** Check live policy and acquire execution resources without owning the Broker's queue. */
export const preparePiTool = async (prepared: PreparedTool, skip: boolean, options: ToolPreparationOptions): Promise<PreparedTool> => {
  const { call, intent, tool, context } = prepared
  const callSignal = context.signal
  const { save, gate, registry, capabilities, questionConfig, stopped } = options
  if (skip || callSignal.aborted || stopped()) return denyPreparedTool(prepared, save, toolFailure('ABORTED_BEFORE_DISPATCH', 'Tool call stopped before dispatch', 'AbortError'))
  if (options.childId && (call.name === 'ask_user_question' || call.name === 'review'))
    return denyPreparedTool(
      prepared,
      save,
      toolFailure(
        'DELEGATED_CALLER',
        "Human interaction is unavailable while this agent is owned by another live agent; include the unresolved question or decision in the child agent's final result for its parent.",
      ),
    )
  if (!tool || registry.get(call.name) !== tool) return denyPreparedTool(prepared, save, toolFailure('UNKNOWN_TOOL', `Unknown or withdrawn tool "${call.name}"`))
  prepared.release = registry.retain(tool)
  try {
    await gate()
    await capabilities()
    assertToolAdmitted(call.name, options.permits)
    prepared.args = snapshotJsonValue(parseDto(call.name === 'ask_user_question' ? questionParameters(questionConfig) : tool.parameters, call.arguments))
    await tool.authorize?.(prepared.args, context)
    await gate()
    assertToolStillAllowed(prepared, options, 'Tool permission changed before approval')
    const hookCwd = toolHookWorkingDirectory(options)
    if (options.resources.plugins) {
      try {
        const hookOutcome = await options.resources.plugins.runHooks(
          'PreToolUse',
          {
            session_id: options.sessionId,
            cwd: hookCwd,
            tool_use_id: call.id,
            tool_name: call.name,
            tool_input: hookToolInput(call.name, prepared.args),
            tool_aliases: hookToolAliasesFor(call.name),
          },
          { signal: context.signal },
        )
        if (hookOutcome.deniedReason !== undefined) {
          return await denyPreparedTool(prepared, save, toolFailure('HOOK_DENIED', `插件 Hook 拒绝了该工具调用：${hookOutcome.deniedReason}`.slice(0, 2000)))
        }
        if (hookOutcome.updatedInput !== undefined) {
          const mapped = await resolveHookUpdatedArgs(
            call.name,
            tool,
            context,
            prepared.args,
            hookOutcome.updatedInput,
            call.name === 'ask_user_question' ? questionParameters(questionConfig) : tool.parameters,
          )
          if (!mapped.ok) {
            return await denyPreparedTool(prepared, save, toolFailure('HOOK_DENIED', `插件 Hook 的 updatedInput 无法安全映射到 ${call.name}：${mapped.message}`.slice(0, 2000)))
          }
          prepared.args = mapped.args
        }
        if (hookOutcome.additionalContext.length) prepared.hookContext = hookOutcome.additionalContext
      } catch (error: unknown) {
        if (context.signal.aborted) throw error
        // Hook runtime failures are fail-open (matching Codex semantics); diagnostics are returned by the manager layer.
      }
    }
    await gate()
    assertToolStillAllowed(prepared, options, 'Tool permission changed before approval')
    const approval = await tool.approval?.(prepared.args, context)
    if (approval) await requestToolApproval(prepared, options, approval)
    await gate()
    assertToolStillAllowed(prepared, options, 'Tool permission changed during approval')
  } catch (error: unknown) {
    return denyPreparedTool(prepared, save, preparationFailure(prepared, error))
  }
  await save((value) => ({ ...value, tools: value.tools.map((row) => (row.id === intent.id ? { ...row, policy: { outcome: 'allowed', decidedAt: Date.now() } } : row)) }))
  try {
    await runToolBeforeExecute(prepared, options)
  } catch (error: unknown) {
    return denyPreparedTool(prepared, save, preExecuteFailure(prepared, error, options.signal))
  }
  return prepared
}
export const dispatchPiTool = async (prepared: PreparedTool, options: ToolExecutionOptions): Promise<ToolResult> => {
  if (prepared.immediate) return prepared.immediate
  try {
    await enterToolExecution(prepared, options)
  } catch (error: unknown) {
    return dispatchFailure(prepared, error)
  }
  return executeDispatchedTool(prepared, options)
}
export const completePiTool = async (prepared: PreparedTool, outcome: ToolResult, options: ToolExecutionOptions): Promise<PiReply> => {
  const materialized = materializeToolOutcome(prepared, outcome, options.attachments, prepared.effects.sources)
  const finalized = applyOutputRecord(prepared, materialized.outcome)
  const turn = finalizeTurnEffects(prepared, finalized, options)
  const completion = createCompletionOutput(prepared, finalized, options, materialized.modelContent, turn.concluded)
  await saveCompletedTool(prepared, finalized, options, { ...completion, draft: turn.draft, concluded: turn.concluded })
  return completion.output
}
