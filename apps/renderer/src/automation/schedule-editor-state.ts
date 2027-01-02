/** Schedule editor draft, preview clock and save controller hooks. */
import type { ModelSelection } from '@workspace/shared/capabilities'
import { canonicalJson } from '@workspace/shared/common'
import type { LocalScopeInput } from '@workspace/shared/shell'
import {
  type ScheduleCommandTarget,
  type SchedulePolicy,
  type ScheduleTargetWish,
  type ScheduleTask,
  formatScheduleLocalDateTime,
  resolveScheduleTiming,
  scheduleSelector,
  scheduleTargetNetworkAllowlist,
  type ScheduleTimingIntent,
} from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { parseNetworkAllowlistDraft } from '../app/network-allowlist.ts'
import { useLocalView } from '../app/local-state.ts'
import { useReadingVisible } from '../hooks/reading-visibility.ts'
import { availableModelSelection } from './schedule-model-options.ts'
import {
  buildExecutionPolicy,
  errorText,
  oneShotKind,
  parsePolicyDraft,
  parseWorktreeDraft,
  previewOccurrence,
  scheduleTiming,
  type ExecutionPolicyChoice,
  type ScheduleDraft,
} from './schedule-utils.ts'
import { desktopClient } from '../app/clients/automation.ts'
import { settleAsync } from '../app/async-result.ts'

const scheduleDrafts = createSessionDraft<ScheduleDraft>()

interface SaveScheduleInput {
  scope: LocalScopeInput
  projectId: string
  projectIds: string[]
  target: ScheduleTargetWish
  task: ScheduleTask | undefined
  intent: ScheduleTimingIntent
  title: string
  prompt: string
  policy: SchedulePolicy | undefined
  policyChanged: boolean
}

const newSessionTargetFieldsKey = (target: { model?: ModelSelection | undefined; executionPolicy?: { permissionPreset: string; approvalPolicy: string } | undefined }): string =>
  canonicalJson({
    model: target.model ? { provider: target.model.provider, model: target.model.model, reasoningEffort: target.model.reasoningEffort ?? null } : null,
    executionPolicy: target.executionPolicy ? { permissionPreset: target.executionPolicy.permissionPreset, approvalPolicy: target.executionPolicy.approvalPolicy } : null,
  })

const saveSchedule = async ({ scope, projectId, projectIds, target, task, intent, title, prompt, policy, policyChanged }: SaveScheduleInput): Promise<void> => {
  if ('timing' in intent) {
    const request = { title, prompt, ...scheduleSelector(intent.timing), ...(policy ? { policy } : {}) }
    if (target.kind === 'new-session' && projectIds.length > 1) {
      await desktopClient.createScheduleGroup({
        ...scope,
        projectIds,
        target: {
          kind: 'new-session',
          model: target.model,
          ...(target.executionPolicy ? { executionPolicy: target.executionPolicy } : {}),
          ...(target.networkAllowlist !== undefined ? { networkAllowlist: target.networkAllowlist } : {}),
        },
        request,
      })
    } else {
      await desktopClient.createSchedule({ ...scope, projectId, target, request })
    }
    return
  }
  if (!task) return
  const { current } = intent
  const shouldSendPolicy = policyChanged
  const request = {
    id: current.id,
    expected: { record: current, target: task.target },
    title,
    prompt,
    ...(intent.change ? { change: intent.change } : {}),
    ...(shouldSendPolicy ? { policy: policy ?? {} } : {}),
  }
  if (task.groupId) {
    if (target.kind !== 'new-session' || task.target.kind !== 'new-session') throw new Error('多项目组日程仅支持新建会话目标。')
    const allowlistExplicit = target.networkAllowlist !== undefined
    const targetChanged = allowlistExplicit || newSessionTargetFieldsKey(target) !== newSessionTargetFieldsKey(task.target)
    const groupTarget = {
      kind: 'new-session' as const,
      model: target.model,
      ...(target.executionPolicy ? { executionPolicy: target.executionPolicy } : {}),
      ...(allowlistExplicit && target.networkAllowlist !== undefined ? { networkAllowlist: target.networkAllowlist } : {}),
    }
    await desktopClient.updateScheduleGroup({
      ...scope,
      sourceProjectId: task.projectId,
      groupId: task.groupId,
      request: { ...request, ...(targetChanged ? { target: groupTarget } : {}) },
    })
  } else {
    await desktopClient.updateSchedule({
      ...scope,
      projectId,
      request: { ...request, ...(task.target.kind === 'new-session' || task.target.kind === 'command' || task.target.kind === 'script' ? { target } : {}) },
    })
  }
}

const useSchedulePreviewClock = (visible: boolean, preview: ReturnType<typeof previewOccurrence>, previewNow: number, setPreviewNow: (now: number) => void): void => {
  useEffect(() => {
    if (!visible || preview.retained || !preview.at) return
    const delay = Math.min(2147483647, Date.parse(preview.at) - Date.now() + 1)
    if (delay <= 0) {
      void Promise.resolve().then(() => setPreviewNow(Date.now()))
      return
    }
    const timer = setTimeout(() => setPreviewNow(Date.now()), delay)
    return () => clearTimeout(timer)
  }, [visible, preview.at, preview.retained, previewNow, setPreviewNow])
}

/** Own draft retention, derived timing intent and preview clock for one schedule editor. */
export const useScheduleEditorState = ({
  scope,
  sessions,
  task,
  groupTasks,
  selected,
  selectedProjectId,
}: {
  scope: LocalScopeInput
  sessions: SessionEntry[]
  task?: ScheduleTask | undefined
  groupTasks?: ScheduleTask[] | undefined
  selected?: string | undefined
  selectedProjectId?: string | undefined
}) => {
  const local = useLocalView((state) => state.snapshot)
  const models = local?.models
  const projects = local?.projects ?? []
  const record = task?.record
  const preferredSelection = task?.target.kind === 'new-session' ? task.target.model : models?.selection
  const [previewNow, setPreviewNow] = useState(Date.now)
  const visible = useReadingVisible()
  const [localZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [initial] = useState((): ScheduleDraft => {
    const target = task?.target
    const targetKind = target?.kind ?? (selected ? 'session' : 'new-session')
    const defaultProjectId = selectedProjectId ?? projects[0]?.id
    const sessionId = target?.kind === 'session' ? target.sessionId : (selected ?? sessions.find((entry) => !defaultProjectId || entry.projectId === defaultProjectId)?.id ?? sessions[0]?.id ?? '')
    const session = sessions.find((entry) => entry.id === sessionId)
    const initialProjectId = task?.projectId ?? (targetKind === 'session' ? session?.projectId : defaultProjectId) ?? session?.projectId ?? projects[0]?.id ?? ''
    const groupProjectIds = [...new Set((groupTasks ?? []).flatMap((groupTask) => [groupTask.projectId]))]
    const model = availableModelSelection(models, preferredSelection)
    const zone = record && 'timeZone' in record ? record.timeZone : localZone
    const initialNetworkAllowlist = target ? scheduleTargetNetworkAllowlist(target) : undefined
    return {
      targetKind,
      projectIds: groupProjectIds.length ? groupProjectIds : initialProjectId ? [initialProjectId] : [],
      sessionId,
      model,
      worktreeEnabled: target?.kind === 'new-session' && !!target.worktree,
      worktreeRepository: target?.kind === 'new-session' ? (target.worktree?.repository ?? '') : '',
      worktreeFrom: target?.kind === 'new-session' ? (target.worktree?.from ?? 'HEAD') : 'HEAD',
      worktreeCleanupAfterDays: target?.kind === 'new-session' && target.worktree?.cleanupAfterDays !== undefined ? String(target.worktree.cleanupAfterDays) : '',
      executionPolicy: target?.kind === 'new-session' ? (target.executionPolicy?.permissionPreset ?? 'inherit') : 'inherit',
      networkAllowlistMode: task?.groupId || initialNetworkAllowlist === undefined ? 'inherit' : 'custom',
      networkAllowlist: initialNetworkAllowlist?.join('\n') ?? '',
      commandCwd: target?.kind === 'command' ? (target.cwd ?? '') : '',
      commandTimeoutSeconds: target?.kind === 'command' ? String(target.timeoutSeconds) : '300',
      commandPermissionPreset: target?.kind === 'command' ? target.permissionPreset : 'workspace-write',
      scriptTimeoutSeconds: target?.kind === 'script' ? String(target.timeoutSeconds) : '300',
      scriptPermissionPreset: target?.kind === 'script' ? target.permissionPreset : 'workspace-write',
      policyJitterSeconds: task?.policy?.jitterSeconds !== undefined ? String(task.policy.jitterSeconds) : '',
      policyExpiresAt: task?.policy?.expiresAt ? formatScheduleLocalDateTime(task.policy.expiresAt, localZone) : '',
      policyMaxRuns: task?.policy?.maxRuns !== undefined ? String(task.policy.maxRuns) : '',
      policyOverlap: task?.policy?.overlap === 'parallel' ? 'parallel' : 'skip',
      policyRetryMaxRetries: task?.policy?.retry ? String(task.policy.retry.maxRetries) : '',
      policyRetryBackoffSeconds: task?.policy?.retry ? String(task.policy.retry.backoffSeconds) : '',
      title: record?.title ?? '',
      prompt: record?.prompt ?? '',
      kind: record?.kind === 'after' ? 'at' : (record?.kind ?? 'after'),
      seconds: record?.kind === 'every' ? record.everySeconds : 60,
      zone,
      time: record && 'time' in record ? record.time : '09:00:00',
      at: record?.kind === 'rrule' ? formatScheduleLocalDateTime(record.dtstart, zone) : formatScheduleLocalDateTime(record?.scheduledAt ?? new Date(previewNow + 3600000).toISOString(), zone),
      weekdays: record?.kind === 'weekly' ? record.weekdays : [1],
      expression: record?.kind === 'cron' ? record.expression : '0 9 * * 1-5',
      rruleExpression: record?.kind === 'rrule' ? record.expression : 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    }
  })
  const initialTimingKey = JSON.stringify(scheduleTiming(initial))
  const draft = scheduleDrafts.useDraft(
    scope,
    JSON.stringify([task ? (task.target.kind === 'session' ? task.target.sessionId : task.projectId) : `${selectedProjectId ?? ''}:${selected ?? 'new'}`, task?.record.id ?? null]),
    initial,
  )
  const value = { ...initial, ...draft.value }
  const {
    targetKind,
    projectIds,
    sessionId,
    model: draftModel,
    worktreeEnabled,
    worktreeRepository,
    worktreeFrom,
    worktreeCleanupAfterDays,
    executionPolicy,
    networkAllowlistMode,
    networkAllowlist,
    commandCwd,
    commandTimeoutSeconds,
    commandPermissionPreset,
    scriptTimeoutSeconds,
    scriptPermissionPreset,
    title,
    prompt,
    kind,
    seconds,
    zone,
    time,
    at,
    weekdays,
    expression,
    rruleExpression,
    policyJitterSeconds,
    policyExpiresAt,
    policyMaxRuns,
    policyOverlap,
    policyRetryMaxRetries,
    policyRetryBackoffSeconds,
  } = value
  const model = availableModelSelection(models, draftModel)
  useEffect((): void => {
    if (draftModel) {
      if (!model) return
      if (model.provider === draftModel.provider && model.model === draftModel.model && model.reasoningEffort === draftModel.reasoningEffort) return
      draft.change({ model })
      return
    }
    const backfilled = availableModelSelection(models, preferredSelection)
    if (backfilled) draft.change({ model: backfilled })
  }, [draft, draftModel, model, models, preferredSelection])
  const policyResult = parsePolicyDraft(value, localZone, task?.policy?.overlap)
  const policy = policyResult.policy
  const policyChanged = canonicalJson(policy ?? {}) !== canonicalJson(task?.policy ?? {})
  const policyError = policyResult.error || (policy?.expiresAt !== undefined && Date.parse(policy.expiresAt) <= previewNow && (task === undefined || policyChanged) ? '过期时间必须晚于当前时间。' : '')
  const networkAllowlistResult = targetKind === 'session' ? undefined : parseNetworkAllowlistDraft(networkAllowlistMode, networkAllowlist)
  const networkAllowlistError = networkAllowlistResult?.error ?? ''
  const networkAllowlistValue = networkAllowlistResult?.allowlist
  const timing = scheduleTiming(value)
  const timingKey = JSON.stringify(timing)
  // An unchanged local clock reading may denote either instant during a DST overlap.
  const change = record && timing.kind !== 'after' && timingKey !== initialTimingKey ? timing : undefined
  const intent: ScheduleTimingIntent = record ? { current: record, ...(change ? { change } : {}) } : { timing }
  const preview = previewOccurrence(intent, previewNow)
  useSchedulePreviewClock(visible, preview, previewNow, setPreviewNow)
  const previewZone = kind === 'after' || kind === 'every' ? localZone : zone
  const oneShot = oneShotKind('current' in intent ? (intent.change?.kind ?? intent.current.kind) : intent.timing.kind)
  const updateDraft: typeof draft.change = (update) => {
    const change = typeof update === 'function' ? update(value) : update
    if (JSON.stringify(scheduleTiming({ ...value, ...change })) !== timingKey) setPreviewNow(Date.now())
    draft.change(change)
  }
  return {
    draft,
    models,
    projects,
    record,
    targetKind,
    projectIds,
    sessionId,
    model,
    worktreeEnabled,
    worktreeRepository,
    worktreeFrom,
    worktreeCleanupAfterDays,
    executionPolicy,
    networkAllowlistMode,
    networkAllowlist,
    networkAllowlistError,
    networkAllowlistValue,
    commandCwd,
    commandTimeoutSeconds,
    commandPermissionPreset,
    scriptTimeoutSeconds,
    scriptPermissionPreset,
    title,
    prompt,
    kind,
    seconds,
    zone,
    time,
    at,
    weekdays,
    expression,
    rruleExpression,
    policyJitterSeconds,
    policyExpiresAt,
    policyMaxRuns,
    policyOverlap,
    policyRetryMaxRetries,
    policyRetryBackoffSeconds,
    policy,
    policyError,
    policyChanged,
    localZone,
    preview,
    previewZone,
    intent,
    oneShot,
    updateDraft,
  }
}

/** Track the busy/error state and submit the current schedule intent. */
export const useScheduleSubmission = ({
  scope,
  task,
  targetKind,
  projectIds,
  session,
  sessionId,
  model,
  worktreeEnabled,
  worktreeRepository,
  worktreeFrom,
  worktreeCleanupAfterDays,
  executionPolicy,
  networkAllowlistValue,
  networkAllowlistError,
  commandCwd,
  commandTimeoutSeconds,
  commandPermissionPreset,
  scriptTimeoutSeconds,
  scriptPermissionPreset,
  policy,
  policyChanged,
  policyError,
  intent,
  title,
  prompt,
  draft,
  done,
}: {
  scope: LocalScopeInput
  task?: ScheduleTask | undefined
  targetKind: ScheduleDraft['targetKind']
  projectIds: string[]
  session?: SessionEntry | undefined
  sessionId: string
  model: ModelSelection | undefined
  worktreeEnabled: boolean
  worktreeRepository: string
  worktreeFrom: string
  worktreeCleanupAfterDays: string
  executionPolicy: ExecutionPolicyChoice
  networkAllowlistValue: string[] | undefined
  networkAllowlistError: string
  commandCwd: string
  commandTimeoutSeconds: string
  commandPermissionPreset: ScheduleCommandTarget['permissionPreset']
  scriptTimeoutSeconds: string
  scriptPermissionPreset: ScheduleCommandTarget['permissionPreset']
  policy: SchedulePolicy | undefined
  policyChanged: boolean
  policyError: string
  intent: ScheduleTimingIntent
  title: string
  prompt: string
  draft: Draft<ScheduleDraft>
  done: () => void
}) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const grouped = !!task?.groupId || (targetKind === 'new-session' && projectIds.length > 1)
  const submit = async (): Promise<void> => {
    if (busy) return
    if (targetKind === 'session' ? !session : targetKind === 'command' || targetKind === 'script' ? projectIds.length === 0 : projectIds.length === 0 || !model) return
    setBusy(true)
    setError('')
    const input = { ...scope }
    const projectId = task?.projectId ?? (targetKind === 'session' ? session!.projectId : (projectIds[0] ?? ''))
    const validation = await settleAsync(async (): Promise<{ target: ScheduleTargetWish; savedPrompt: string }> => {
      resolveScheduleTiming(intent, Date.now())
      if (policyError) throw new Error(policyError)
      if (policy?.expiresAt !== undefined && Date.parse(policy.expiresAt) <= Date.now() && (task === undefined || policyChanged)) throw new Error('过期时间必须晚于当前时间。')
      if (networkAllowlistError) throw new Error(networkAllowlistError)
      if (targetKind === 'command') {
        if (!prompt.trim()) throw new Error('命令不能为空。')
        const timeoutText = commandTimeoutSeconds.trim()
        if (!/^\d+$/.test(timeoutText)) throw new Error('超时秒数必须为 1-300 的整数。')
        const timeoutSeconds = Number(timeoutText)
        if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 300) throw new Error('超时秒数必须为 1-300 的整数。')
        const cwd = commandCwd.trim()
        if (cwd.length > 2048) throw new Error('工作目录不能超过 2048 个字符。')
        return {
          target: {
            kind: 'command',
            ...(cwd ? { cwd } : {}),
            timeoutSeconds,
            permissionPreset: commandPermissionPreset,
            ...(networkAllowlistValue !== undefined ? { networkAllowlist: networkAllowlistValue } : {}),
          },
          savedPrompt: prompt.trim(),
        }
      }
      if (targetKind === 'script') {
        if (!prompt.trim()) throw new Error('脚本内容不能为空。')
        const timeoutText = scriptTimeoutSeconds.trim()
        if (!/^\d+$/.test(timeoutText)) throw new Error('超时秒数必须为 1-300 的整数。')
        const timeoutSeconds = Number(timeoutText)
        if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 300) throw new Error('超时秒数必须为 1-300 的整数。')
        return {
          target: {
            kind: 'script',
            timeoutSeconds,
            permissionPreset: scriptPermissionPreset,
            ...(networkAllowlistValue !== undefined ? { networkAllowlist: networkAllowlistValue } : {}),
          },
          savedPrompt: prompt.trim(),
        }
      }
      if (targetKind === 'session') return { target: { kind: 'session', sessionId }, savedPrompt: prompt }
      if (!grouped && worktreeEnabled && executionPolicy === 'read-only') {
        throw new Error('只读执行策略不能使用 Worktree，请清除 Worktree 或更改执行策略。')
      }
      const worktree = !grouped && worktreeEnabled ? parseWorktreeDraft({ worktreeRepository, worktreeFrom, worktreeCleanupAfterDays }) : undefined
      const executionPolicyValue = buildExecutionPolicy(executionPolicy)
      return {
        target: {
          kind: 'new-session',
          model: model!,
          ...(worktree ? { worktree } : {}),
          ...(executionPolicyValue ? { executionPolicy: executionPolicyValue } : {}),
          ...(networkAllowlistValue !== undefined ? { networkAllowlist: networkAllowlistValue } : {}),
        },
        savedPrompt: prompt,
      }
    })
    if (!validation.ok) {
      setBusy(false)
      setError(validation.error instanceof Error ? validation.error.message : '请检查日程设置。')
      return
    }
    const outcome = await settleAsync(() =>
      saveSchedule({ scope: input, projectId, projectIds, target: validation.value.target, task, intent, title, prompt: validation.value.savedPrompt, policy, policyChanged }),
    )
    setBusy(false)
    if (!outcome.ok) {
      toast.error(errorText(outcome.error, '日程未保存，请刷新后重试。'), { id: 'schedule-save' })
      return
    }
    draft.reset(draft.value)
    done()
    toast.success(task ? '日程已保存。' : '日程已创建。', { id: 'schedule-save' })
  }
  return { busy, error, submit }
}
