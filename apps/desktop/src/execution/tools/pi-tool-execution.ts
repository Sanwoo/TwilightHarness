import { type CapabilityState, type ToolResult } from '@workspace/shared/capabilities'
import { parseDto, snapshotJsonValue } from '@workspace/shared/common'

import { projectTodos, questionParameters, type TaskState, type TodoWriteEvent } from '@workspace/shared/tasks'

import { operationApprovals } from '../approvals/operation-approvals.ts'

import type { PiActorState } from '../agent/pi-actor.ts'
import { piLimits } from '../agent/pi-policy.ts'
import type { PiReply } from '../runtime/runtime-protocol.ts'
import { toolReply as reply } from './pi-content-tools.ts'

import { randomUUID } from 'node:crypto'
import { captureInputs } from '../agent/input-dependencies.ts'

import { recordToolProgress } from './tool-progress.ts'

import { dispatchTool, ToolExecutionError, toolFailure, type ToolContext, type ToolDefinition, type ToolRegistry } from './tool-registry.ts'

import type { PiLifecycle, RequestLifecycleContext } from '../agent/pi-lifecycle.ts'
import type { BuiltinContext, BuiltinEffects } from './pi-builtin-execution.ts'
import { createToolResources } from './tool-resources.ts'

import { completedPresentation } from '../../resources/present-tool.ts'
import { completedTodos } from './todo-tool.ts'

import type { PiEvaluationPolicy } from '../agent/pi-broker.ts'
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
export type Call = { id: string; name: string; arguments: unknown; rootCallId?: string; parentCallId?: string; signal?: AbortSignal }
export interface PreparedTool {
  call: Call
  intent: { id: string; name: string; args: string }
  tool?: ToolDefinition
  args: unknown
  context: ToolContext
  scope: symbol
  effects: BuiltinEffects
  immediate?: ToolResult
  executed: boolean
  approvalRequired?: boolean
  approvalPolicyId?: string
  nested: { accepting: boolean; work: Promise<void> }
  release: () => void
}
interface ToolPreparationOptions extends Pick<
  ToolExecutionOptions,
  'resources' | 'task' | 'save' | 'gate' | 'signal' | 'sessionId' | 'turnId' | 'registry' | 'permits' | 'lifecycle' | 'lifecycleContext'
> {
  childId?: string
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
  const { resources, task, save, gate, signal, sessionId, turnId, registry, permits, lifecycle, lifecycleContext, childId, actorId, actorAttempt, rootState, capabilities, questionConfig, stopped } =
    options
  const deny = async (immediate: ToolResult): Promise<PreparedTool> => {
    await save((value) => ({
      ...value,
      tools: value.tools.map((row) =>
        row.id === intent.id ? { ...row, policy: { outcome: immediate.error?.code === 'ABORTED_BEFORE_DISPATCH' ? 'aborted' : 'denied', decidedAt: Date.now() } } : row,
      ),
    }))
    return { ...prepared, immediate }
  }
  if (skip || callSignal.aborted || stopped()) return deny(toolFailure('ABORTED_BEFORE_DISPATCH', 'Tool call stopped before dispatch', 'AbortError'))
  if (childId && (call.name === 'ask_user_question' || call.name === 'review'))
    return deny(
      toolFailure(
        'DELEGATED_CALLER',
        "Human interaction is unavailable while this agent is owned by another live agent; include the unresolved question or decision in the child agent's final result for its parent.",
      ),
    )
  if (!tool || registry.get(call.name) !== tool) return deny(toolFailure('UNKNOWN_TOOL', `Unknown or withdrawn tool "${call.name}"`))
  prepared.release = registry.retain(tool)
  try {
    await gate()
    await capabilities()
    if (!permits(call.name)) throw new Error('Tool permission revoked or not admitted for this Step')
    prepared.args = snapshotJsonValue(parseDto(call.name === 'ask_user_question' ? questionParameters(questionConfig) : tool.parameters, call.arguments))
    await tool.authorize?.(prepared.args, context)
    await gate()
    if (!permits(call.name) || registry.get(call.name) !== tool) throw new Error('Tool permission changed before approval')
    const approval = await tool.approval?.(prepared.args, context)
    if (approval) {
      prepared.approvalRequired = true
      prepared.approvalPolicyId = operationApprovals(resources).policy(task.taskId, sessionId)?.id
      const outcome = await operationApprovals(resources).request({
        task: rootState(),
        sessionId,
        actorId,
        attempt: actorAttempt,
        turnId,
        stepId: context.stepId,
        callId: call.id,
        toolId: intent.id,
        toolName: call.name,
        args: prepared.args,
        request: approval,
        signal: callSignal,
      })
      if (outcome !== 'allowed-once' && call.name === 'native') await context.native?.denied()
      if (outcome !== 'allowed-once') throw new ToolExecutionError(`APPROVAL_${outcome.toUpperCase()}`, `Operation approval ${outcome}; the protected operation was not executed.`)
    }
    await gate()
    if (!permits(call.name) || registry.get(call.name) !== tool) throw new Error('Tool permission changed during approval')
  } catch (error: unknown) {
    return deny(
      toolFailure(
        call.name === 'run_code' && callSignal.aborted
          ? 'ABORTED_BEFORE_DISPATCH'
          : error instanceof ToolExecutionError
            ? error.code
            : callSignal.aborted
              ? 'ABORTED_BEFORE_DISPATCH'
              : 'TOOL_POLICY_REJECTED',
        error instanceof Error ? error.message : 'Tool policy rejected',
        callSignal.aborted ? 'AbortError' : undefined,
      ),
    )
  }
  await save((value) => ({ ...value, tools: value.tools.map((row) => (row.id === intent.id ? { ...row, policy: { outcome: 'allowed', decidedAt: Date.now() } } : row)) }))
  try {
    await lifecycle.beforeTool({ ...lifecycleContext(), tool: context, name: call.name, args: prepared.args })
    await gate()
    if (!permits(call.name) || registry.get(call.name) !== tool) throw new Error('Tool permission changed before dispatch')
    const artifacts = context.workspace?.artifacts() ?? []
    if (artifacts.length) await save((value) => ({ ...value, tools: value.tools.map((row) => (row.id === intent.id ? { ...row, artifacts } : row)) }))
  } catch (error: unknown) {
    return deny(
      toolFailure(
        signal.aborted ? 'ABORTED_BEFORE_DISPATCH' : error instanceof ToolExecutionError ? error.code : 'TOOL_PRE_EXECUTE_FAILED',
        error instanceof Error ? error.message : 'Tool preparation failed',
      ),
    )
  }
  return prepared
}
export const dispatchPiTool = async (prepared: PreparedTool, options: ToolExecutionOptions): Promise<ToolResult> => {
  const { gate, save, state, permits, registry, resources, task, sessionId, lifecycle, lifecycleContext } = options
  if (prepared.immediate) return prepared.immediate
  try {
    await gate()
    await save((value) => ({ ...value, tools: value.tools.map((row) => (row.id === prepared.intent.id ? { ...row, executionStartedAt: Date.now() } : row)) }))
    // No await between the final live checks and entering the tool body.
    prepared.context.signal.throwIfAborted()
    if (state().phase !== 'running' || !permits(prepared.call.name) || registry.get(prepared.call.name) !== prepared.tool) throw new Error('Tool authority changed before execution')
    const policy = prepared.approvalRequired ? operationApprovals(resources).policy(task.taskId, sessionId) : undefined
    if (prepared.approvalRequired && (policy?.policy !== 'ask' || policy.id !== prepared.approvalPolicyId))
      throw new ToolExecutionError('APPROVAL_REJECTED', 'Approval policy changed before execution')
  } catch (error: unknown) {
    return toolFailure(
      prepared.context.signal.aborted
        ? prepared.approvalRequired && prepared.call.name !== 'run_code'
          ? 'APPROVAL_CANCELLED'
          : 'ABORTED_BEFORE_DISPATCH'
        : error instanceof ToolExecutionError
          ? error.code
          : 'TOOL_POLICY_REJECTED',
      error instanceof Error ? error.message : 'Tool authority changed before execution',
    )
  }
  prepared.executed = true
  prepared.nested.accepting = true
  let outcome = await dispatchTool(prepared.tool!, prepared.args, prepared.context)
  prepared.nested.accepting = false
  await prepared.nested.work
  try {
    await lifecycle.afterTool({ ...lifecycleContext(), tool: prepared.context, name: prepared.call.name, args: prepared.args, result: outcome })
  } catch (error: unknown) {
    outcome = toolFailure('TOOL_POST_EXECUTE_FAILED', error instanceof Error ? error.message : 'Tool post-execution failed')
  }
  return outcome
}
export const completePiTool = async (prepared: PreparedTool, outcome: ToolResult, options: ToolExecutionOptions): Promise<PiReply> => {
  const { attachments, signal, state, evaluation, blob, sessionId, turnId, save, corrections, role, allowedInputs, resources, task } = options
  const { call, intent, effects, executed } = prepared
  const { nextCapabilities, invalidDraft, sources } = effects
  let modelContent: PiReply['modelContent']
  try {
    const projected = attachments.materialize(prepared.scope, outcome.content)
    outcome = { ...outcome, content: projected.content }
    modelContent = projected.modelContent
    sources.push(...projected.content.flatMap((part) => (part.type === 'file' && part.ref.kind !== 'handle' ? [part.ref.fileId] : [])))
  } catch (error: unknown) {
    outcome = toolFailure('INVALID_TOOL_RESOURCE', error instanceof Error ? error.message : 'Tool resource rejected')
    modelContent = outcome.content.flatMap((part) => (part.type === 'text' ? [part] : []))
  } finally {
    attachments.release(prepared.scope)
  }
  if (!outcome.error && outcome.value !== undefined && prepared.tool?.output.record) outcome = { ...outcome, value: prepared.tool.output.record(prepared.args, outcome.value, outcome.meta) }
  const draft = outcome.error ? null : effects.draft
  if (effects.concludeTurn && !outcome.error) options.conclude()
  const concluded = options.concluded()
  let output: PiReply = {
    ...reply(
      outcome.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
      concluded || (effects.output?.stop ?? (signal.aborted || state().phase !== 'running')),
      !!outcome.error,
    ),
    result: outcome,
    modelContent,
  }
  const resultValue: unknown = outcome.value ?? outcome.error
  const progress = recordToolProgress(state().agent!.progress, intent.name, intent.args, { result: resultValue, isError: output.isError })
  const stalled = progress.stalled && evaluation.stall !== 'budget-only'
  if (stalled && !output.stop) output = { ...output, stop: true }
  const result = blob(JSON.stringify(output))
  const artifacts = prepared.context.workspace?.artifacts() ?? []
  const presentation = completedPresentation(prepared.context, outcome)
  const presented = presentation ? { ...presentation, namespace: 'harness.deliverables' as const, type: 'deliverables/presented' as const, id: randomUUID(), sessionId, callId: call.id } : undefined
  const todos = completedTodos(prepared.context, outcome)
  const todoWrite: TodoWriteEvent | undefined = todos ? { namespace: 'harness.todo', type: 'todo/write', id: randomUUID(), sessionId, turnId, callId: call.id, todos: todos.todos } : undefined
  await save((saved): PiActorState => {
    const ended = saved.phase !== 'running' || signal.aborted
    const needsReview = stalled || (invalidDraft && corrections() >= piLimits.corrections)
    return {
      ...saved,
      phase: ended ? saved.phase : concluded ? 'completed' : needsReview ? 'requires_review' : saved.phase,
      tools: saved.tools.map((tool) =>
        tool.id === intent.id
          ? { ...tool, result, ...(artifacts.length ? { artifacts } : {}), isError: output!.isError, ...(tool.timing ? { timing: { ...tool.timing, endedAt: Date.now() } } : {}) }
          : tool,
      ),
      control: {
        ...saved.control!,
        in_flight: saved.tools.some((tool): boolean => tool.id !== intent.id && tool.result === null),
      },
      agent: {
        ...saved.agent!,
        ...(presented ? { presented: [...(saved.agent.presented ?? []), presented] } : {}),
        ...(todoWrite ? { todoWrite, todos: projectTodos(saved.agent.todos ?? null, todoWrite) } : {}),
        progress: progress.progress,
        notice: stalled ? '相同工具及规范化参数没有新结果；请调整方法或补充问题。' : saved.agent!.notice,
        capabilities: {
          ...(nextCapabilities ?? saved.agent!.capabilities!),
          usedTools: [...new Set([...(nextCapabilities ?? saved.agent!.capabilities!).usedTools, ...(executed ? [intent.name] : [])])],
        },
        sources: [...new Set([...saved.agent!.sources, ...sources])],
        ...(role === 'browser' && sources.length ? { inputIds: [...new Set(allowedInputs)] } : {}),
        inputs: captureInputs(saved, resources.projectSnapshot(task.projectId), sources, intent.name),
        draft: draft ?? saved.agent!.draft,
        corrections: saved.agent!.corrections + (invalidDraft && !needsReview ? 1 : 0),
        status: ended ? saved.agent!.status : concluded ? 'idle' : draft || needsReview ? 'stopped' : 'running',
      },
    }
  })
  return output
}
