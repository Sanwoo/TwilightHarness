import { executeTeamTool } from './agent-team-tools.ts'
import { teamIdentity } from '../sessions/agent-team.ts'
import { executeGoalTool } from './goal-tools.ts'
import { effectiveScheduleDepth } from '../schedules/schedule-host.ts'
import { readContextResource } from '../resources/context-resources.ts'
import { webToolAvailable } from '../web/web-tools.ts'
import {
  defaultExecutionSettings,
  parseDto,
  piToolSchemas,
  subagentToolSchemas,
  teamToolSchemas,
  scheduleToolSchemas,
  type TaskState,
  type CapabilityState,
  type JsonValue,
  type UserQuestionConfig,
} from '@workspace/shared'
import { subagentHost, subagentParent, SubagentError } from '../execution/agent/subagent-host.ts'
import { userQuestions } from '../execution/control/user-questions.ts'
import { ToolExecutionError } from './tool-registry.ts'
import type { PiResources } from '../execution/agent/pi-resources.ts'
import type { PiActorState, PiActorChange } from '../execution/agent/pi-actor.ts'
import { executeContentTool, contentReply, type ContentOutput } from './pi-content-tools.ts'
import { executeCapabilityTool } from '../execution/agent/pi-capabilities.ts'
import type { CapabilityRole } from '../skills/trusted-skills.ts'
import type { SkillProvider } from '../skills/skill-provider.ts'
import { DelegationError, delegateBatch, delegationKey } from '../execution/agent/pi-delegation.ts'
import type { BlobRef } from '../storage/local-schema.ts'
import { captureInputs } from '../execution/agent/input-dependencies.ts'
import { actorActivations } from '../execution/agent/actor-activations.ts'
import { piLimits } from '../execution/agent/pi-policy.ts'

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
  if (name in scheduleToolSchemas) {
    const sessionId = resources.conversations?.find(task.taskId)?.id ?? task.conversation?.id ?? task.taskId
    const child = context.childId ? rootState().children.find((row) => row.id === context.childId) : undefined
    if (!resources.sessionHeader || !resources.schedules) throw new ToolExecutionError('SCHEDULE_UNAVAILABLE', 'Schedule Host unavailable')
    const depth = effectiveScheduleDepth({ sessionHeader: resources.sessionHeader }, context.childId ?? sessionId, child?.work?.depth ?? (context.childId ? 1 : 0))
    if (depth > 0) throw new ToolExecutionError('subagent_session', '子 Agent 不能使用日程管理工具。')
    await gate()
    context.signal.throwIfAborted()
    const binding = { sessionId, projectId: task.projectId }
    if (name === 'schedule_create') return { ...(await resources.schedules.create(binding, parseDto(scheduleToolSchemas.schedule_create, args), context.signal)) }
    if (name === 'schedule_list')
      return resources.schedules
        .list(binding)
        .tasks.filter((row) => row.status === 'active')
        .map((row) => ({ ...row.record }))
    if (name === 'schedule_delete') {
      const input = parseDto(scheduleToolSchemas.schedule_delete, args)
      return { id: input.id, deleted: await resources.schedules.delete(binding, input.id, context.signal) }
    }
    const input = parseDto(scheduleToolSchemas.schedule_update, args)
    const selectors = [input.at, input.every_seconds, input.daily, input.weekly, input.cron].filter((value) => value !== undefined).length
    if (selectors > 1 || (!selectors && input.title === undefined && input.prompt === undefined)) throw new ToolExecutionError('invalid_selector', '请提供名称、内容或一种定时规则。')
    const current = resources.schedules.list(binding).tasks.find((row) => row.record.id === input.id)
    if (!current) throw new ToolExecutionError('schedule_not_found', '日程不存在。')
    const change =
      input.at !== undefined
        ? { kind: 'at' as const, at: input.at }
        : input.every_seconds !== undefined
          ? { kind: 'every' as const, every_seconds: input.every_seconds }
          : input.daily
            ? { kind: 'daily' as const, daily: input.daily }
            : input.weekly
              ? { kind: 'weekly' as const, weekly: input.weekly }
              : input.cron
                ? { kind: 'cron' as const, cron: input.cron }
                : undefined
    return {
      ...(await resources.schedules.update(
        binding,
        {
          id: input.id,
          expected: current.record,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
          ...(change ? { change } : {}),
        },
        context.signal,
      )),
    }
  }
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
      const reserved: string[] = []
      const saved = await save((value): PiActorState => {
        const liveInputs = resources
          .projectSnapshot(task.projectId)!
          .files.filter((file): boolean => file.readable && allowedInputs.includes(file.id))
          .map((file): string => file.id)
        const delegated = delegateBatch(value, batch, step, blob, liveInputs, {
          requestId: key,
          parentId: actorId,
          parentAttempt: actorAttempt,
          settings: resources.executionSettings?.().settings ?? defaultExecutionSettings(),
          reserve: (id) => {
            const accepted = activations.reserve(rootState(), id, actorId, 1, (resources.executionSettings?.().settings ?? defaultExecutionSettings()).maxActiveSubagents)
            if (accepted) reserved.push(id)
            return accepted
          },
        })
        for (const child of delegated.children)
          if (child.work && !value.children.some((old): boolean => old.id === child.id))
            child.work.agent.inputs = captureInputs({ ...value, agent: child.work.agent }, resources.projectSnapshot(task.projectId), child.work.agent.inputIds)
        return {
          ...delegated,
          agent: { ...delegated.agent!, capabilities: { ...delegated.agent!.capabilities!, usedTools: [...new Set([...delegated.agent!.capabilities!.usedTools, intent.name])] } },
          control: { ...delegated.control!, in_flight: false },
        }
      }).catch((error: unknown) => {
        activations.settleAdmission(task, reserved, false)
        throw error
      })
      activations.settleAdmission(task, reserved, true)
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
