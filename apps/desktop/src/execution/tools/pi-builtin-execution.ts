import { type BlobRef, type JsonValue, parseDto } from '@workspace/shared/common'
import type { CapabilityState } from '@workspace/shared/capabilities'
import { type TaskState, type UserQuestionConfig, defaultExecutionSettings, piToolSchemas, subagentToolSchemas, teamToolSchemas } from '@workspace/shared/tasks'
import { scheduleToolSchemas } from '@workspace/shared/schedules'
import type { PiActorChange, PiActorState } from '../agent/pi-actor.ts'
import { executeCapabilityTool } from '../agent/pi-capabilities.ts'
import { DelegationError, delegateBatch, delegationKey } from '../agent/pi-delegation.ts'
import type { PiResources } from '../agent/pi-resources.ts'
import { SubagentError, subagentHost, subagentParent } from '../agent/subagent-host.ts'
import { userQuestions } from '../control/user-questions.ts'
import { readContextResource } from '../../resources/context-resources.ts'
import { teamIdentity } from '../../sessions/agent-team.ts'
import type { SkillProvider } from '../../extensions/skills/skill-provider.ts'
import type { CapabilityRole } from '../../extensions/skills/trusted-skills.ts'
import { webToolAvailable } from '../../capabilities/web/web-tools.ts'
import { executeTeamTool } from '../../sessions/agent-team-tools.ts'
import { executeGoalTool } from '../../automation/goals/goal-tools.ts'
import { contentReply, executeContentTool, type ContentOutput } from './pi-content-tools.ts'
import { executeScheduleTool } from '../../automation/schedules/schedule-tools.ts'
import { ToolExecutionError } from './tool-registry.ts'

import { actorActivations } from '../agent/actor-activations.ts'
import { captureInputs } from '../agent/input-dependencies.ts'
import { piLimits } from '../agent/pi-policy.ts'

export interface BuiltinEffects {
  concludeTurn?: boolean
  output?: Pick<ContentOutput, 'stop'>
  nextCapabilities?: CapabilityState
  draft: BlobRef | null
  invalidDraft: boolean
  sources: string[]
}
export interface BuiltinContext {
  resources: PiResources
  allowParallelInProgress: boolean
  task: TaskState
  allowedInputs: string[]
  blob: (text: string) => BlobRef
  corrections: () => number
  state: () => PiActorState
  rootState: () => TaskState
  save: (update: (value: PiActorState) => PiActorChange) => Promise<PiActorState>
  gate: () => Promise<void>
  permissions: () => { file: boolean; browser: boolean }
  skills: SkillProvider
  role: CapabilityRole
  step: number
  actorId: string
  actorAttempt: number
  activations: ReturnType<typeof actorActivations>
  callId: string
  childId?: string
  signal: AbortSignal
  questionConfig: UserQuestionConfig
}

type SubagentHost = ReturnType<typeof subagentHost>
type SubagentParent = ReturnType<typeof subagentParent>
interface StandardToolResult {
  output: ContentOutput
  nextCapabilities?: CapabilityState
  draft: BlobRef | null
  invalidDraft: boolean
  sources: string[]
}

/** Existing tool effects retain their authorization and atomic task operations behind registered executors. */
export const executeBuiltinTool = async (name: string, args: unknown, id: string, context: BuiltinContext, effects: BuiltinEffects): Promise<JsonValue> => {
  if (['get_goal', 'create_goal', 'update_goal'].includes(name)) {
    await context.gate()
    context.signal.throwIfAborted()
    return executeGoalTool(context.resources, context.rootState(), name, args, context.callId, context.signal, context.childId)
  }
  if (name in teamToolSchemas) {
    await context.gate()
    context.signal.throwIfAborted()
    return executeTeamTool(context.resources, context.rootState(), name, args, id, context.signal, context.childId)
  }
  if (name === 'read_context') return readContextResource(context.resources, context.state(), parseDto(piToolSchemas.read_context, args))
  if (name in scheduleToolSchemas) return executeScheduleTool(name, args, context)
  const intent = { name, id }
  if (name in subagentToolSchemas) return runSubagentTool(context, name, args, id)
  if (name === 'ask_user_question' || name === 'review') return runQuestionTool(context, name, args)
  const result = await executeStandardTool(context, intent, args)
  Object.assign(effects, { output: { stop: result.output.stop }, nextCapabilities: result.nextCapabilities, draft: result.draft, invalidDraft: result.invalidDraft, sources: result.sources })
  if (result.output.isError) throw new ToolExecutionError('TOOL_EXECUTION_FAILED', typeof result.output.value === 'string' ? result.output.value : JSON.stringify(result.output.value))
  return result.output.value
}

const runSubagentTool = async (context: BuiltinContext, name: string, args: unknown, id: string): Promise<JsonValue> => {
  const host = subagentHost(context.resources)
  const parent = subagentParent(context.rootState(), context.childId)
  try {
    return await dispatchSubagentTool(context, host, parent, name, args, id)
  } catch (error: unknown) {
    if (error instanceof SubagentError) throw new ToolExecutionError(error.code, error.message)
    throw error
  }
}

const dispatchSubagentTool = async (context: BuiltinContext, host: SubagentHost, parent: SubagentParent, name: string, args: unknown, id: string): Promise<JsonValue> => {
  if (name === 'spawn_agent' || name === 'fork_agent')
    return { ...(await host.start(parent, parseDto(subagentToolSchemas.spawn_agent, args), name === 'fork_agent' ? 'fork' : 'spawn', context.signal, id)) }
  if (name === 'send_agent' || name === 'followup_agent') {
    const input = parseDto(subagentToolSchemas.send_agent, args)
    return { ...(await host.send(parent, { ...input, delivery: input.delivery ?? (name === 'send_agent' ? 'steer' : 'queue') }, context.signal, id)) }
  }
  if (name === 'wait_agent') {
    const input = parseDto(subagentToolSchemas.wait_agent, args)
    return await host.wait(parent, input.childIds, context.signal, input.timeoutMs)
  }
  if (name === 'inspect_agents') return host.inspect(parent, parseDto(subagentToolSchemas.inspect_agents, args).childId)
  if (name === 'send_parent') await host.sendParent(parent, parseDto(subagentToolSchemas.send_parent, args).text, id)
  else {
    const { childId } = parseDto(subagentToolSchemas.interrupt_agent, args)
    if (name === 'interrupt_agent') await host.interrupt(parent, childId)
    else await host.dispose(parent, childId)
  }
  return { accepted: true }
}

const runQuestionTool = async (context: BuiltinContext, name: string, args: unknown): Promise<JsonValue> => {
  const request = { task: context.rootState(), callId: context.callId, childId: context.childId, signal: context.signal }
  if (name === 'review') return { ...(await userQuestions(context.resources).review(request, parseDto(piToolSchemas.review, args))) }
  const input = parseDto(piToolSchemas.ask_user_question, args)
  return {
    ...(await userQuestions(context.resources).ask({
      ...request,
      config: context.questionConfig,
      timeout: input.timeout,
      questions: input.questions.map(({ multi_select, ...question }) => ({ ...question, ...(multi_select !== undefined ? { multiSelect: multi_select } : {}) })),
    })),
  }
}

const executeStandardTool = async (context: BuiltinContext, intent: { id: string; name: string }, args: unknown): Promise<StandardToolResult> => {
  if (['read_skill', 'discover_tools', 'enable_tools'].includes(intent.name)) {
    const result = await executeCapabilityBuiltin(context, intent.name, args)
    return { output: contentReply(result.value, false, result.isError), nextCapabilities: result.state, draft: null, invalidDraft: false, sources: [] }
  }
  if (intent.name === 'delegate_batch') return { output: await executeDelegationBuiltin(context, intent, args), draft: null, invalidDraft: false, sources: [] }
  const content = executeContentTool(intent.name as keyof typeof piToolSchemas, args, {
    resources: context.resources,
    task: context.task,
    allowedInputs: context.allowedInputs,
    blob: context.blob,
    corrections: context.corrections(),
    correctionLimit: piLimits.corrections,
  })
  return { output: content.output, draft: content.draft, invalidDraft: content.invalidDraft, sources: content.sources }
}

const executeCapabilityBuiltin = async (context: BuiltinContext, name: string, args: unknown) => {
  const access = context.permissions()
  return executeCapabilityTool(
    name,
    args,
    context.state().agent!.capabilities!,
    context.role,
    context.skills,
    access.file,
    access.browser,
    context.resources.registry,
    context.allowParallelInProgress,
    (toolName) => webToolAvailable(toolName, context.resources.web) && (!(toolName in teamToolSchemas) || !!teamIdentity(context.resources, context.rootState(), context.childId)),
    context.signal,
  )
}

const executeDelegationBuiltin = async (context: BuiltinContext, intent: { id: string; name: string }, args: unknown): Promise<ContentOutput> => {
  try {
    const batch = parseDto(piToolSchemas.delegate_batch, args)
    const key = delegationKey(context.task, context.step, `${context.actorId}/${intent.id}`)
    const saved = await context.activations.admit(context.rootState(), async (reserve) => {
      const state = await context.save((value): PiActorState => {
        const liveInputs = context.resources
          .projectSnapshot(context.task.projectId)!
          .files.filter((file): boolean => file.readable && context.allowedInputs.includes(file.id))
          .map((file): string => file.id)
        const delegated = delegateBatch(value, batch, context.step, context.blob, liveInputs, {
          requestId: key,
          parentId: context.actorId,
          parentAttempt: context.actorAttempt,
          settings: context.resources.executionSettings?.().settings ?? defaultExecutionSettings(),
          reserve: (id) => reserve(id, context.actorId, 1, (context.resources.executionSettings?.().settings ?? defaultExecutionSettings()).maxActiveSubagents),
        })
        for (const child of delegated.children)
          if (child.work && !value.children.some((old): boolean => old.id === child.id))
            child.work.agent.inputs = captureInputs({ ...value, agent: child.work.agent }, context.resources.projectSnapshot(context.task.projectId), child.work.agent.inputIds)
        return {
          ...delegated,
          agent: { ...delegated.agent!, capabilities: { ...delegated.agent!.capabilities!, usedTools: [...new Set([...delegated.agent!.capabilities!.usedTools, intent.name])] } },
          control: { ...delegated.control!, in_flight: false },
        }
      })
      return { state, accepted: state.delegation!.batches.find((row) => row.key === key)!.children }
    })
    const admission = saved.delegation!.batches.find((row) => row.key === key)!
    return contentReply({ childIds: admission.children, rejected: admission.rejections ?? [] }, false, !admission.children.length)
  } catch (error: unknown) {
    // Persistence failures must freeze the run; only plan validation errors become tool feedback.
    if (!(error instanceof DelegationError)) throw error
    return contentReply(error.message, false, true)
  }
}
