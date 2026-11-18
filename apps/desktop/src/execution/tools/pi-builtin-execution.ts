import type { BlobRef, CapabilityState, JsonValue, TaskState, UserQuestionConfig } from '@workspace/shared'
import { defaultExecutionSettings, piToolSchemas, subagentToolSchemas, teamToolSchemas } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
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

/** Existing tool effects retain their authorization and atomic task operations behind registered executors. */
export const executeBuiltinTool = async (name: string, args: unknown, id: string, context: BuiltinContext, effects: BuiltinEffects): Promise<JsonValue> => {
  const { resources, task, allowedInputs, blob, corrections, state, rootState, save, gate, permissions, skills, role, step, actorId, actorAttempt, activations } = context
  if (['get_goal', 'create_goal', 'update_goal'].includes(name)) {
    await gate()
    context.signal.throwIfAborted()
    return executeGoalTool(resources, rootState(), name, args, context.callId, context.signal, context.childId)
  }
  if (name in teamToolSchemas) {
    await gate()
    context.signal.throwIfAborted()
    return executeTeamTool(resources, rootState(), name, args, id, context.signal, context.childId)
  }
  if (name === 'read_context') return readContextResource(resources, state(), parseDto(piToolSchemas.read_context, args))
  if (name in scheduleToolSchemas) return executeScheduleTool(name, args, context)
  const intent = { name, id }
  if (name in subagentToolSchemas) {
    const host = subagentHost(resources)
    const parent = subagentParent(rootState(), context.childId)
    try {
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
    } catch (error: unknown) {
      if (error instanceof SubagentError) throw new ToolExecutionError(error.code, error.message)
      throw error
    }
  }
  if (name === 'ask_user_question' || name === 'review') {
    const request = { task: rootState(), callId: context.callId, childId: context.childId, signal: context.signal }
    if (name === 'review') return { ...(await userQuestions(resources).review(request, parseDto(piToolSchemas.review, args))) }
    const input = parseDto(piToolSchemas.ask_user_question, args)
    return {
      ...(await userQuestions(resources).ask({
        ...request,
        config: context.questionConfig,
        timeout: input.timeout,
        questions: input.questions.map(({ multi_select, ...question }) => ({ ...question, ...(multi_select !== undefined ? { multiSelect: multi_select } : {}) })),
      })),
    }
  }
  let output: ContentOutput | undefined
  let nextCapabilities: CapabilityState | undefined
  let draft: BlobRef | null = null
  let invalidDraft = false
  const sources: string[] = []
  if (['read_skill', 'discover_tools', 'enable_tools'].includes(intent.name)) {
    const access = permissions()
    const result = await executeCapabilityTool(
      intent.name,
      args,
      state().agent!.capabilities!,
      role,
      skills,
      access.file,
      access.browser,
      resources.registry,
      context.allowParallelInProgress,
      (name) => webToolAvailable(name, resources.web) && (!(name in teamToolSchemas) || !!teamIdentity(resources, rootState(), context.childId)),
      context.signal,
    )
    nextCapabilities = result.state
    output = contentReply(result.value, false, result.isError)
  } else if (intent.name === 'delegate_batch') {
    try {
      const batch = parseDto(piToolSchemas.delegate_batch, args)
      const key = delegationKey(task, step, `${actorId}/${intent.id}`)
      const saved = await activations.admit(rootState(), async (reserve) => {
        const state = await save((value): PiActorState => {
          const liveInputs = resources
            .projectSnapshot(task.projectId)!
            .files.filter((file): boolean => file.readable && allowedInputs.includes(file.id))
            .map((file): string => file.id)
          const delegated = delegateBatch(value, batch, step, blob, liveInputs, {
            requestId: key,
            parentId: actorId,
            parentAttempt: actorAttempt,
            settings: resources.executionSettings?.().settings ?? defaultExecutionSettings(),
            reserve: (id) => reserve(id, actorId, 1, (resources.executionSettings?.().settings ?? defaultExecutionSettings()).maxActiveSubagents),
          })
          for (const child of delegated.children)
            if (child.work && !value.children.some((old): boolean => old.id === child.id))
              child.work.agent.inputs = captureInputs({ ...value, agent: child.work.agent }, resources.projectSnapshot(task.projectId), child.work.agent.inputIds)
          return {
            ...delegated,
            agent: { ...delegated.agent!, capabilities: { ...delegated.agent!.capabilities!, usedTools: [...new Set([...delegated.agent!.capabilities!.usedTools, intent.name])] } },
            control: { ...delegated.control!, in_flight: false },
          }
        })
        return { state, accepted: state.delegation!.batches.find((row) => row.key === key)!.children }
      })
      const admission = saved.delegation!.batches.find((row) => row.key === key)!
      output = contentReply({ childIds: admission.children, rejected: admission.rejections ?? [] }, false, !admission.children.length)
    } catch (error: unknown) {
      // Persistence failures must freeze the run; only plan validation errors become tool feedback.
      if (!(error instanceof DelegationError)) throw error
      output = contentReply(error.message, false, true)
    }
  } else {
    const content = executeContentTool(intent.name as keyof typeof piToolSchemas, args, { resources, task, allowedInputs, blob, corrections: corrections(), correctionLimit: piLimits.corrections })
    output = content.output
    draft = content.draft
    invalidDraft = content.invalidDraft
    sources.push(...content.sources)
  }

  if (!output) throw new Error('Builtin did not produce a result')
  Object.assign(effects, { output: { stop: output.stop }, nextCapabilities, draft, invalidDraft, sources })
  if (output.isError) throw new ToolExecutionError('TOOL_EXECUTION_FAILED', typeof output.value === 'string' ? output.value : JSON.stringify(output.value))
  return output.value
}
