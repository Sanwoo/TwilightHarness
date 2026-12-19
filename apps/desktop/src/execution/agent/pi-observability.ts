import { type ToolResult, ToolResultSchema } from '@workspace/shared/capabilities'
import { type PiView, type TaskState, toolRecoveryText, TOOL_NOT_STARTED } from '@workspace/shared/tasks'
import { parseDto } from '@workspace/shared/common'
import type { PiResources } from './pi-resources.ts'

type Metrics = NonNullable<PiView[number]['metrics']>
type ToolMetric = Metrics['tools'][number]
type ToolRow = TaskState['tools'][number]
type ReadArtifact = PiResources['readArtifact']

/** Decode only finite provider counters; message content and reasoning never enter observations. */
export const readReportedUsage = (text: string): Metrics['usage'] | undefined => {
  try {
    const value = JSON.parse(text) as { role?: unknown; usage?: Record<string, unknown> }
    if (value.role !== 'assistant' || !value.usage) return undefined
    const usage = { input: value.usage.input, output: value.usage.output, cacheRead: value.usage.cacheRead, cacheWrite: value.usage.cacheWrite }
    if (!Object.values(usage).every((count): boolean => Number.isSafeInteger(count) && (count as number) >= 0)) return undefined
    return usage as Metrics['usage']
  } catch {
    return undefined
  }
}

/** Project committed business facts and bounded tool outcomes; omit raw arguments, messages, source text and paths. */
export const piMetrics = (task: TaskState, read?: PiResources['readArtifact']): Metrics => {
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const row of task.reservations ?? []) for (const key of Object.keys(usage) as (keyof typeof usage)[]) usage[key] += row.usage?.[key] ?? 0
  return {
    elapsedMs: task.agent?.elapsedMs ?? 0,
    usage,
    usageKind: task.agent?.mode === 'fake' ? 'fake-placeholder' : 'provider-reported',
    unknownRequests: (task.reservations ?? []).filter((row): boolean => !row.usage).length,
    errors: (task.reservations ?? []).filter((row): boolean => row.status === 'failed').length + task.tools.filter((row): boolean => row.isError === true).length,
    runs: task.runs ?? [],
    tools: read ? piToolMetrics(task, read) : [],
  }
}

/** Read bounded tool outcomes only for an explicitly expanded, authenticated task. */
export const piToolMetrics = (task: TaskState, read: PiResources['readArtifact'], contentAllowed = false): Metrics['tools'] =>
  task.tools.map((row): Metrics['tools'][number] => buildToolMetric(task, row, read, contentAllowed))

const buildToolMetric = (task: TaskState, row: ToolRow, read: ReadArtifact, contentAllowed: boolean): ToolMetric => {
  const actorId = row.actorId ?? task.taskId
  const attempt = actorId === task.taskId ? task.attempt : task.children.find((child): boolean => child.id === actorId)?.attempt
  const observation = readToolObservation(task, row, read, contentAllowed)
  const result = row.recovery && !observation.unreadable ? toolRecoveryText(row.recovery) : observation.result
  return {
    id: row.id,
    actorId,
    runId: row.timing?.runId ?? null,
    name: observation.name,
    status: toolStatus(row, task, actorId, attempt, observation.unreadable, observation.failed),
    parameters: observation.parameters,
    elapsedMs: row.timing?.endedAt === undefined ? null : Math.max(0, row.timing.endedAt - row.timing.startedAt),
    result,
    ...(observation.structured ? { structured: observation.structured } : {}),
  }
}

interface ToolObservation {
  name: string
  parameters: string
  result: string
  failed: boolean
  unreadable: boolean
  structured: ToolResult | undefined
}

const readToolObservation = (task: TaskState, row: ToolRow, read: ReadArtifact, contentAllowed: boolean): ToolObservation => {
  let name = 'unavailable'
  let parameters = '参数未开放展示。'
  let unreadable = false
  let structured: ToolResult | undefined
  let failed = row.isError ?? false
  let result = row.result ? '结果已保存；内容仅在授权会话中查看。' : '尚无持久结果；不能推断已执行。'
  try {
    const intent = JSON.parse(read(task.projectId, row.intent)) as { name?: string; args?: string }
    name = intent.name ?? name
    // Only numeric controls and collection sizes are public; never paths, queries, prompts or source content.
    if (intent.args) {
      const args = JSON.parse(intent.args) as Record<string, unknown>
      const facts = Object.entries(args).flatMap(([key, value]): string[] =>
        ['limit', 'offset', 'maxChars', 'topK'].includes(key) && typeof value === 'number' && Number.isFinite(value)
          ? [`${key}: ${value}`]
          : ['fileIds', 'childIds'].includes(key) && Array.isArray(value)
            ? [`${key}: ${value.length} 项`]
            : [],
      )
      if (facts.length) parameters = facts.join(' · ').slice(0, 1000)
    }
    if (row.result) {
      const reply = JSON.parse(read(task.projectId, row.result)) as { text: string; isError: boolean; result?: ToolResult }
      if (contentAllowed && reply.result) structured = parseDto(ToolResultSchema, reply.result)
      failed ||= reply.isError
      if (reply.isError) result = '工具返回错误；需核验后继续。'
      else {
        // Only structural facts are visible here. File text is served only through the authorized resource API.
        try {
          const value = JSON.parse(reply.text) as Record<string, unknown>
          const facts = Object.entries(value).filter(([key, item]): boolean => ['total', 'bytes', 'version', 'count'].includes(key) && typeof item === 'number')
          const arrays = Object.entries(value).filter(([key, item]): boolean => ['childIds'].includes(key) && Array.isArray(item))
          const labels = [...facts.map(([key, item]): string => `${key}: ${item}`), ...arrays.map(([key, item]): string => `${key}: ${(item as unknown[]).length}`)]
          if (labels.length) result = labels.join(' · ').slice(0, 1000)
        } catch {
          /* Plain replies remain an explicitly bounded outcome. */
        }
      }
    }
  } catch {
    unreadable = true
    result = '结果文件不可读；保留引用供核验。'
  }
  return { name, parameters, result, failed, unreadable, structured }
}

const toolStatus = (row: ToolRow, task: TaskState, actorId: string, attempt: number | undefined, unreadable: boolean, failed: boolean): ToolMetric['status'] =>
  unreadable
    ? 'unknown'
    : row.recovery
      ? row.recovery.code === TOOL_NOT_STARTED
        ? 'not_started'
        : 'unknown'
      : row.result
        ? failed
          ? 'error'
          : 'completed'
        : task.phase === 'running' &&
            row.attempt === attempt &&
            task.runs?.some((run): boolean => run.runId === row.timing?.runId && run.actorId === actorId && run.attempt === attempt && run.endedAt === undefined && run.status === 'running')
          ? row.executionStartedAt === undefined
            ? 'preparing'
            : 'running'
          : 'unknown'
