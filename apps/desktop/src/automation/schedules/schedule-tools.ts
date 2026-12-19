import { type JsonValue, parseDto } from '@workspace/shared/common'
import type { TaskState } from '@workspace/shared/tasks'
import { type ScheduleUpdate, scheduleToolSchemas } from '@workspace/shared/schedules'
import type { Static } from 'typebox'
import type { PiResources } from '../../execution/agent/pi-resources.ts'
import { effectiveScheduleDepth } from './schedule-host.ts'
import { ToolExecutionError } from '../../execution/tools/tool-registry.ts'

type ScheduleUpdateToolInput = Static<typeof scheduleToolSchemas.schedule_update>
type ScheduleService = NonNullable<PiResources['schedules']>

interface ScheduleToolContext {
  resources: Pick<PiResources, 'conversations' | 'sessionHeader' | 'schedules'>
  task: TaskState
  childId?: string
  rootState: () => TaskState
  gate: () => Promise<void>
  signal: AbortSignal
}

const scheduleUpdateChange = (input: ScheduleUpdateToolInput): ScheduleUpdate['change'] =>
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

const updateSchedule = async (schedules: ScheduleService, binding: { sessionId: string; projectId: string }, args: unknown, signal: AbortSignal): Promise<JsonValue> => {
  const input = parseDto(scheduleToolSchemas.schedule_update, args)
  const selectors = [input.at, input.every_seconds, input.daily, input.weekly, input.cron].filter((value) => value !== undefined).length
  if (selectors > 1 || (!selectors && input.title === undefined && input.prompt === undefined)) throw new ToolExecutionError('invalid_selector', '请提供名称、内容或一种定时规则。')
  const current = schedules.list(binding).tasks.find((row) => row.record.id === input.id)
  if (!current) throw new ToolExecutionError('schedule_not_found', '日程不存在。')
  const change = scheduleUpdateChange(input)
  return {
    ...(await schedules.update(
      binding,
      {
        id: input.id,
        expected: current.record,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
        ...(change ? { change } : {}),
      },
      signal,
    )),
  }
}

export const executeScheduleTool = async (name: string, args: unknown, context: ScheduleToolContext): Promise<JsonValue> => {
  const { resources, task, rootState, gate } = context
  const sessionId = resources.conversations.find(task.taskId)?.id ?? task.conversation?.id ?? task.taskId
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
  return updateSchedule(resources.schedules, binding, args, context.signal)
}
