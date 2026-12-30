import type { ModelSelection } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import {
  DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS,
  type RecurringScheduleRecord,
  type ScheduleCommandTarget,
  type ScheduleExecutionPolicy,
  type SchedulePolicy,
  type ScheduleRecord,
  type ScheduleRunSource,
  type ScheduleTarget,
  type ScheduleTiming,
  type ScheduleTimingIntent,
  type ScheduleWorktree,
  isRecurringScheduleRecord,
  parseAtInput,
  resolveRecurringOccurrence,
  resolveScheduleTiming,
} from '@workspace/shared/schedules'
import { ipcErrorMessage } from '../app/ipc-error.ts'

export const kinds: Record<ScheduleRecord['kind'], string> = {
  after: '延时一次',
  at: '指定时间',
  every: '固定间隔',
  daily: '每天',
  weekly: '每周',
  cron: 'Cron',
  rrule: 'RRULE 高级规则',
}
export const timeText = (value: string, timeZone?: string): string =>
  new Date(value).toLocaleString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short', timeZone })
export const errorText = (error: unknown): string => ipcErrorMessage(error, '保存未确认，请刷新后重试。')
export const statuses: Record<string, string> = {
  waiting: '等待执行',
  claimed: '已领取',
  processing: '执行中',
  consumed: '已被请求使用',
  completed: '执行已完成',
  failed: '执行失败 / 需核验',
  stopped: '执行已停止',
  withdrawn: '已撤回',
}
export const runStatuses: Record<string, string> = {
  launched: '已启动',
  failed: '启动失败',
  skipped: '已跳过',
}
export const runSources: Record<ScheduleRunSource, string> = {
  timer: '定时',
  manual: '手动',
  'mcp-event': 'MCP事件',
  api: 'API 触发',
}
export const targetLabels: Record<ScheduleTarget['kind'], string> = { session: '已有会话', 'new-session': '新建会话', command: '固定命令（Shell）', script: '定时脚本（JS）' }
export const commandPermissionLabels: Record<ScheduleCommandTarget['permissionPreset'], string> = {
  'read-only': '只读（read-only）',
  'workspace-write': '工作区写入（workspace-write）',
}

export const modelSelectionLabel = (model: ModelSelection): string => `${model.provider}/${model.model}${model.reasoningEffort ? ` · ${model.reasoningEffort}` : ''}`

export interface ScheduleModelOption {
  value: string
  label: string
  selection: ModelSelection
  reasoning: boolean
}

/** Keyed catalog models from ready catalogs that can be chosen for a new-session schedule or event trigger target. */
export const scheduleModelOptions = (models: LocalSnapshot['models'] | undefined): ScheduleModelOption[] =>
  (models?.providers ?? []).flatMap((provider) =>
    provider.hasKey && provider.catalog.status === 'ready'
      ? provider.catalog.models.map((entry) => ({
          value: JSON.stringify([provider.id, entry.id]),
          label: `${provider.name} / ${entry.name}`,
          selection: { provider: provider.id, model: entry.id },
          reasoning: entry.reasoning,
        }))
      : [],
  )

/** Only a selection that still exists in the available catalog options may be prefilled or submitted. */
export const modelSelectionAvailable = (options: readonly ScheduleModelOption[], selection: ModelSelection | null | undefined): selection is ModelSelection =>
  !!selection && options.some((option) => option.selection.provider === selection.provider && option.selection.model === selection.model)

/** Resolve a usable fallback/saved selection; stale selections return undefined instead of becoming pseudo options. */
export const availableModelSelection = (models: LocalSnapshot['models'] | undefined, selection: ModelSelection | null | undefined): ModelSelection | undefined => {
  const options = scheduleModelOptions(models)
  return modelSelectionAvailable(options, selection) ? selection : undefined
}
export const oneShotKind = (kind: ScheduleRecord['kind'] | ScheduleTiming['kind']): boolean => kind === 'after' || kind === 'at'

export type ExecutionPolicyChoice = 'inherit' | ScheduleExecutionPolicy['permissionPreset']
export const executionPolicyLabels: Record<ExecutionPolicyChoice, string> = {
  inherit: '继承默认',
  'read-only': '无人值守：只读 + 不询问',
  'workspace-write': '无人值守：工作区写入 + 不询问',
}
export const executionPolicyLabel = (policy: ScheduleExecutionPolicy | undefined): string => (policy === undefined ? executionPolicyLabels.inherit : executionPolicyLabels[policy.permissionPreset])

export const worktreeText = (worktree: ScheduleWorktree): string => `${worktree.repository} @ ${worktree.from} · ${worktree.cleanupAfterDays ?? DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS} 天后清理`

export const parseWorktreeDraft = (draft: { worktreeRepository: string; worktreeFrom: string; worktreeCleanupAfterDays: string }): ScheduleWorktree => {
  const repository = draft.worktreeRepository.trim()
  const from = draft.worktreeFrom.trim()
  if (!repository || !from) throw new Error('请填写完整的 Worktree 仓库路径与起点。')
  const cleanupText = draft.worktreeCleanupAfterDays.trim()
  if (!cleanupText) return { repository, from }
  const cleanupAfterDays = Number(cleanupText)
  if (!Number.isInteger(cleanupAfterDays) || cleanupAfterDays < 1 || cleanupAfterDays > 90) {
    throw new Error('Worktree 清理天数必须为 1-90 的整数。')
  }
  return { repository, from, cleanupAfterDays }
}

export const buildExecutionPolicy = (choice: ExecutionPolicyChoice): ScheduleExecutionPolicy | undefined => (choice === 'inherit' ? undefined : { permissionPreset: choice, approvalPolicy: 'never' })

export interface PolicyDraftFields {
  targetKind: ScheduleTarget['kind']
  policyJitterSeconds: string
  policyExpiresAt: string
  policyMaxRuns: string
  policyOverlap: 'skip' | 'parallel'
  policyRetryMaxRetries: string
  policyRetryBackoffSeconds: string
}

export interface ParsedPolicyDraft {
  policy?: SchedulePolicy
  error: string
}

const parseBoundedInteger = (raw: string, label: string, minimum: number, maximum: number): number => {
  if (!/^-?\d+$/.test(raw)) throw new Error(`${label}必须为 ${minimum}-${maximum} 的整数。`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`${label}必须为 ${minimum}-${maximum} 的整数。`)
  return value
}

const parsePolicyExpiresAt = (raw: string, localZone: string): string | undefined => {
  const text = raw.trim()
  if (!text) return undefined
  try {
    return new Date(parseAtInput(localAtInput(text, localZone))).toISOString()
  } catch (error: unknown) {
    throw new Error(`过期时间无效：${error instanceof Error ? error.message : '请检查日期与时间。'}`, { cause: error })
  }
}

/** Parse optional policy fields into the shared SchedulePolicy shape; an empty draft yields no policy. */
export const parsePolicyDraft = (draft: PolicyDraftFields, localZone: string, originalOverlap?: SchedulePolicy['overlap']): ParsedPolicyDraft => {
  try {
    const jitterText = draft.policyJitterSeconds.trim()
    const jitterSeconds = jitterText ? parseBoundedInteger(jitterText, '随机延迟秒数', 0, 3600) : undefined
    const maxRunsText = draft.policyMaxRuns.trim()
    const maxRuns = maxRunsText ? parseBoundedInteger(maxRunsText, '最大执行次数', 1, 1_000_000) : undefined
    const expiresAt = parsePolicyExpiresAt(draft.policyExpiresAt, localZone)
    const overlap =
      draft.targetKind !== 'command' && draft.targetKind !== 'script' && (draft.policyOverlap === 'parallel' || (draft.policyOverlap === 'skip' && originalOverlap === 'skip'))
        ? draft.policyOverlap
        : undefined
    let retry: SchedulePolicy['retry']
    if (draft.targetKind !== 'command' && draft.targetKind !== 'script') {
      const maxRetriesText = draft.policyRetryMaxRetries.trim()
      const backoffText = draft.policyRetryBackoffSeconds.trim()
      if (maxRetriesText || backoffText) {
        if (!maxRetriesText || !backoffText) throw new Error('重试次数与退避秒数需同时填写。')
        retry = {
          maxRetries: parseBoundedInteger(maxRetriesText, '重试次数', 0, 5),
          backoffSeconds: parseBoundedInteger(backoffText, '重试退避秒数', 30, 86400),
        }
      }
    }
    const policy: SchedulePolicy = {
      ...(jitterSeconds !== undefined ? { jitterSeconds } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(maxRuns !== undefined ? { maxRuns } : {}),
      ...(overlap ? { overlap } : {}),
      ...(retry ? { retry } : {}),
    }
    return Object.keys(policy).length ? { policy, error: '' } : { error: '' }
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : '调度策略无效。' }
  }
}

/** Event trigger policies only support expiresAt and maxRuns. */
export const parseEventPolicyDraft = (expiresAtInput: string, maxRunsInput: string, localZone: string): ParsedPolicyDraft => {
  try {
    const expiresAt = parsePolicyExpiresAt(expiresAtInput, localZone)
    const maxRunsText = maxRunsInput.trim()
    const maxRuns = maxRunsText ? parseBoundedInteger(maxRunsText, '最大执行次数', 1, 1_000_000) : undefined
    const policy: SchedulePolicy = {
      ...(expiresAt ? { expiresAt } : {}),
      ...(maxRuns !== undefined ? { maxRuns } : {}),
    }
    return Object.keys(policy).length ? { policy, error: '' } : { error: '' }
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : '触发器策略无效。' }
  }
}

export interface ScheduleDraft extends PolicyDraftFields {
  projectIds: string[]
  sessionId: string
  model: ModelSelection | undefined
  worktreeEnabled: boolean
  worktreeRepository: string
  worktreeFrom: string
  worktreeCleanupAfterDays: string
  executionPolicy: ExecutionPolicyChoice
  commandCwd: string
  commandTimeoutSeconds: string
  commandPermissionPreset: ScheduleCommandTarget['permissionPreset']
  scriptTimeoutSeconds: string
  scriptPermissionPreset: ScheduleCommandTarget['permissionPreset']
  title: string
  prompt: string
  kind: ScheduleRecord['kind']
  seconds: number
  zone: string
  time: string
  at: string
  weekdays: number[]
  expression: string
  rruleExpression: string
}

const localAtInput = (at: string, zone: string): { date: string; time: string; time_zone: string } => {
  const [date, time = ''] = at.split('T')
  return { date: date!, time: time.length === 5 ? `${time}:00` : time, time_zone: zone }
}

export const scheduleTiming = ({
  kind,
  seconds,
  zone,
  time,
  at,
  weekdays,
  expression,
  rruleExpression,
}: Pick<ScheduleDraft, 'kind' | 'seconds' | 'zone' | 'time' | 'at' | 'weekdays' | 'expression' | 'rruleExpression'>): ScheduleTiming => {
  const localTime = time.length === 5 ? `${time}:00` : time
  switch (kind) {
    case 'after':
      return { kind, after_seconds: seconds }
    case 'at':
      return { kind, at: localAtInput(at, zone) }
    case 'every':
      return { kind, every_seconds: seconds }
    case 'daily':
      return { kind, daily: { time: localTime, time_zone: zone } }
    case 'weekly':
      return { kind, weekly: { time: localTime, time_zone: zone, weekdays } }
    case 'cron':
      return { kind, cron: { expression, time_zone: zone } }
    case 'rrule':
      return { kind, rrule: { expression: rruleExpression, time_zone: zone, start_at: localAtInput(at, zone) } }
  }
}

export interface SchedulePreview {
  at?: string
  occurrences: string[]
  relative?: string
  retained?: boolean
  error?: string
}

/** Upcoming occurrence instants (at most three) for the current draft timing. */
const upcomingOccurrences = (timing: ScheduleRecord, now: number, count: number): string[] => {
  const occurrences = [timing.scheduledAt]
  if (!isRecurringScheduleRecord(timing)) return occurrences
  let current: RecurringScheduleRecord = timing
  while (occurrences.length < count) {
    const next = resolveRecurringOccurrence(current, Math.max(now, Date.parse(current.scheduledAt))).nextScheduledAt
    if (!next || next === current.scheduledAt) break
    occurrences.push(next)
    current = { ...current, scheduledAt: next }
  }
  return occurrences
}

export const previewOccurrence = (intent: ScheduleTimingIntent, now: number): SchedulePreview => {
  try {
    const { timing, retained } = resolveScheduleTiming(intent, now)
    const record = { id: 'preview', title: 'preview', prompt: 'preview', ...timing } as ScheduleRecord
    if (timing.kind === 'after') return { occurrences: [timing.scheduledAt], relative: `保存后 ${timing.afterSeconds} 秒执行。`, retained }
    if (timing.kind === 'every') {
      return {
        at: timing.scheduledAt,
        occurrences: upcomingOccurrences(record, now, 3),
        relative: `首次执行：保存后 ${timing.everySeconds} 秒；之后每 ${timing.everySeconds} 秒执行。`,
        retained,
      }
    }
    const occurrences = upcomingOccurrences(record, now, 3)
    return { at: occurrences[0]!, occurrences, retained }
  } catch (error: unknown) {
    return { occurrences: [], error: error instanceof Error ? error.message : '请补全有效的时间规则。' }
  }
}

export interface SchedulePreset {
  id: string
  label: string
  apply: Partial<Pick<ScheduleDraft, 'kind' | 'seconds' | 'time' | 'weekdays'>>
}

export const schedulePresets: readonly SchedulePreset[] = [
  { id: 'hour', label: '1 小时后', apply: { kind: 'after', seconds: 3600 } },
  { id: 'hourly', label: '每小时', apply: { kind: 'every', seconds: 3600 } },
  { id: 'daily', label: '每天 09:00', apply: { kind: 'daily', time: '09:00:00' } },
  { id: 'weekday', label: '工作日 09:00', apply: { kind: 'weekly', time: '09:00:00', weekdays: [1, 2, 3, 4, 5] } },
]
