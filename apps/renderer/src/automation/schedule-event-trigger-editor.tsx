import type { JsonValue } from '@workspace/shared/common'
import { canonicalJson, snapshotJsonValue } from '@workspace/shared/common'
import type { LocalScopeInput } from '@workspace/shared/shell'
import { SCHEDULE_EVENT_FILTER_MAX_LENGTH, formatScheduleLocalDateTime, scheduleTargetNetworkAllowlist, type ScheduleEventTargetWish, type ScheduleEventTrigger } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { DialogFooter } from '@workspace/ui/components/dialog'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Textarea } from '@workspace/ui/components/textarea'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { useEffect, useState, type ReactElement } from 'react'
import { toast } from 'sonner'
import { desktopClient } from '../app/clients/automation.ts'
import { settleAsync } from '../app/async-result.ts'
import { parseNetworkAllowlistDraft, type NetworkAllowlistMode } from '../app/network-allowlist.ts'
import { useLocalView } from '../app/local-state.ts'
import { CommandTargetFields, NewSessionFields, ScriptTargetFields } from './schedule-editor-fields.tsx'
import { availableModelSelection } from './schedule-model-options.ts'
import { buildExecutionPolicy, errorText, parseEventPolicyDraft, parseWorktreeDraft, targetLabels, type ExecutionPolicyChoice, type ScheduleDraft } from './schedule-utils.ts'

type TriggerTargetKind = ScheduleDraft['targetKind']

interface TriggerDraft {
  targetKind: TriggerTargetKind
  sessionId: string
  model: ScheduleDraft['model']
  worktreeEnabled: boolean
  worktreeRepository: string
  worktreeFrom: string
  worktreeCleanupAfterDays: string
  executionPolicy: ExecutionPolicyChoice
  networkAllowlistMode: NetworkAllowlistMode
  networkAllowlist: string
  commandCwd: string
  commandTimeoutSeconds: string
  commandPermissionPreset: ScheduleDraft['commandPermissionPreset']
  scriptTimeoutSeconds: string
  scriptPermissionPreset: ScheduleDraft['scriptPermissionPreset']
  policyExpiresAt: string
  policyMaxRuns: string
  title: string
  prompt: string
  serverName: string
  method: string
  filterText: string
  status: 'active' | 'inactive'
}

interface FilterResult {
  filter?: JsonValue
  error: string
}

const parseFilterText = (text: string): FilterResult => {
  if (!text.trim()) return { error: '' }
  if (text.length > SCHEDULE_EVENT_FILTER_MAX_LENGTH) return { error: `过滤 JSON 过长（最多 ${SCHEDULE_EVENT_FILTER_MAX_LENGTH} 字符）。` }
  try {
    const parsed: unknown = JSON.parse(text)
    return { filter: snapshotJsonValue(parsed), error: '' }
  } catch (error: unknown) {
    return { error: `过滤 JSON 无效：${error instanceof Error ? error.message : '请检查格式。'}` }
  }
}

const EventTriggerPolicyFields = ({
  expiresAt,
  maxRuns,
  policyError,
  busy,
  onChange,
}: {
  expiresAt: string
  maxRuns: string
  policyError: string
  busy: boolean
  onChange: (update: { policyExpiresAt?: string; policyMaxRuns?: string }) => void
}): ReactElement => (
  <>
    {policyError ? (
      <p role="alert" className="text-destructive text-sm">
        {policyError}
      </p>
    ) : null}
    <Disclosure summary="触发器策略（可选）" triggerClassName="cursor-pointer text-sm font-medium">
      <div className="mt-3 grid gap-4">
        <Field>
          <FieldLabel htmlFor="event-policy-expires">过期时间（本机时区，可留空）</FieldLabel>
          <Input id="event-policy-expires" type="datetime-local" step="0.001" value={expiresAt} disabled={busy} onChange={(event): void => onChange({ policyExpiresAt: event.target.value })} />
          <p className="text-muted-foreground text-xs">提交时转换并保存为 UTC 时间；过期后该触发器不再执行。</p>
        </Field>
        <Field>
          <FieldLabel htmlFor="event-policy-max-runs">最大自动执行次数（1-1000000，可留空）</FieldLabel>
          <Input
            id="event-policy-max-runs"
            type="number"
            min={1}
            max={1_000_000}
            step={1}
            value={maxRuns}
            disabled={busy}
            placeholder="1-1000000"
            onChange={(event): void => onChange({ policyMaxRuns: event.target.value })}
          />
          <p className="text-muted-foreground text-xs">事件触发器策略仅支持过期时间与最大执行次数，不支持 jitter、overlap 或 retry。</p>
        </Field>
      </div>
    </Disclosure>
  </>
)

/** Create or edit one MCP event trigger with session/new-session/command/script target, policy, notice method and optional JSON filter. */
export const ScheduleEventTriggerEditor = ({
  scope,
  projectId,
  sessions,
  trigger,
  enabledServers,
  serverCatalogReady,
  done,
  close,
}: {
  scope: LocalScopeInput
  projectId: string
  sessions: SessionEntry[]
  trigger?: ScheduleEventTrigger | undefined
  enabledServers: string[]
  serverCatalogReady: boolean
  done: () => void
  close: () => void
}): ReactElement => {
  const local = useLocalView((state) => state.snapshot)
  const models = local?.models
  const fallbackModel = availableModelSelection(models, models?.selection)
  const preferredSelection = trigger?.target.kind === 'new-session' ? trigger.target.model : models?.selection
  const project = (local?.projects ?? []).find((entry) => entry.id === projectId)
  const [localZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [nowMs] = useState(Date.now)
  const [draft, setDraft] = useState((): TriggerDraft => {
    const target = trigger?.target
    const targetKind: TriggerTargetKind = target?.kind ?? (sessions.length ? 'session' : 'new-session')
    const initialNetworkAllowlist = target && target.kind !== 'session' ? scheduleTargetNetworkAllowlist(target) : undefined
    return {
      targetKind,
      sessionId: target?.kind === 'session' ? target.sessionId : (sessions[0]?.id ?? ''),
      model: target?.kind === 'new-session' ? availableModelSelection(models, target.model) : fallbackModel,
      worktreeEnabled: target?.kind === 'new-session' && !!target.worktree,
      worktreeRepository: target?.kind === 'new-session' ? (target.worktree?.repository ?? '') : '',
      worktreeFrom: target?.kind === 'new-session' ? (target.worktree?.from ?? 'HEAD') : 'HEAD',
      worktreeCleanupAfterDays: target?.kind === 'new-session' && target.worktree?.cleanupAfterDays !== undefined ? String(target.worktree.cleanupAfterDays) : '',
      executionPolicy: target?.kind === 'new-session' ? (target.executionPolicy?.permissionPreset ?? 'inherit') : 'inherit',
      networkAllowlistMode: initialNetworkAllowlist === undefined ? 'inherit' : 'custom',
      networkAllowlist: initialNetworkAllowlist?.join('\n') ?? '',
      commandCwd: target?.kind === 'command' ? (target.cwd ?? '') : '',
      commandTimeoutSeconds: target?.kind === 'command' ? String(target.timeoutSeconds) : '300',
      commandPermissionPreset: target?.kind === 'command' ? target.permissionPreset : 'workspace-write',
      scriptTimeoutSeconds: target?.kind === 'script' ? String(target.timeoutSeconds) : '300',
      scriptPermissionPreset: target?.kind === 'script' ? target.permissionPreset : 'workspace-write',
      policyExpiresAt: trigger?.policy?.expiresAt ? formatScheduleLocalDateTime(trigger.policy.expiresAt, localZone) : '',
      policyMaxRuns: trigger?.policy?.maxRuns !== undefined ? String(trigger.policy.maxRuns) : '',
      title: trigger?.title ?? '',
      prompt: trigger?.prompt ?? '',
      serverName: trigger?.serverName ?? '',
      method: trigger?.method ?? 'notifications/message',
      filterText: trigger?.filter !== undefined ? JSON.stringify(trigger.filter, null, 2) : '',
      status: trigger?.status ?? 'active',
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const update = (change: Partial<TriggerDraft>): void => setDraft((state) => ({ ...state, ...change }))
  const model = availableModelSelection(models, draft.model)
  useEffect((): (() => void) => {
    let active = true
    queueMicrotask((): void => {
      if (!active) return
      setDraft((state) => {
        if (!state.model) {
          const backfilled = availableModelSelection(models, preferredSelection)
          return backfilled ? { ...state, model: backfilled } : state
        }
        const normalized = availableModelSelection(models, state.model)
        if (!normalized) return state
        if (normalized.provider === state.model.provider && normalized.model === state.model.model && normalized.reasoningEffort === state.model.reasoningEffort) return state
        return { ...state, model: normalized }
      })
    })
    return (): void => {
      active = false
    }
  }, [models, preferredSelection])
  const pendingLaunch = !!trigger?.pendingLaunch
  const inputDisabled = busy || pendingLaunch
  const filterResult = parseFilterText(draft.filterText)
  const policyResult = parseEventPolicyDraft(draft.policyExpiresAt, draft.policyMaxRuns, localZone)
  const policy = policyResult.policy
  const policyChanged = canonicalJson(policy ?? {}) !== canonicalJson(trigger?.policy ?? {})
  const policyError = policyResult.error || (policy?.expiresAt !== undefined && Date.parse(policy.expiresAt) <= nowMs && (trigger === undefined || policyChanged) ? '过期时间必须晚于当前时间。' : '')
  const session = sessions.find((entry) => entry.id === draft.sessionId)
  const serverName = draft.serverName.trim()
  const serverInvalid = serverCatalogReady && serverName.length > 0 && !enabledServers.includes(serverName)
  const cleanupText = draft.worktreeCleanupAfterDays.trim()
  const cleanupDays = Number(cleanupText)
  const cleanupInvalid = cleanupText.length > 0 && (!Number.isInteger(cleanupDays) || cleanupDays < 1 || cleanupDays > 90)
  const readOnlyWorktreeConflict = draft.targetKind === 'new-session' && draft.worktreeEnabled && draft.executionPolicy === 'read-only'
  const worktreeIncomplete = draft.targetKind === 'new-session' && draft.worktreeEnabled && (!draft.worktreeRepository.trim() || !draft.worktreeFrom.trim() || cleanupInvalid)
  const worktreeHint = readOnlyWorktreeConflict
    ? '只读执行策略不能使用 Worktree，请清除 Worktree 或更改执行策略。'
    : worktreeIncomplete
      ? cleanupInvalid
        ? 'Worktree 清理天数必须为 1-90 的整数。'
        : '请填写完整的 Worktree 仓库路径与起点。'
      : ''
  const commandTimeoutText = draft.commandTimeoutSeconds.trim()
  const commandTimeout = Number(commandTimeoutText)
  const commandTimeoutInvalid = draft.targetKind === 'command' && (!/^\d+$/.test(commandTimeoutText) || !Number.isInteger(commandTimeout) || commandTimeout < 1 || commandTimeout > 300)
  const commandCwdInvalid = draft.targetKind === 'command' && draft.commandCwd.trim().length > 2048
  const scriptTimeoutText = draft.scriptTimeoutSeconds.trim()
  const scriptTimeout = Number(scriptTimeoutText)
  const scriptTimeoutInvalid = draft.targetKind === 'script' && (!/^\d+$/.test(scriptTimeoutText) || !Number.isInteger(scriptTimeout) || scriptTimeout < 1 || scriptTimeout > 300)
  const executionHint = commandTimeoutInvalid || scriptTimeoutInvalid ? '超时秒数必须为 1-300 的整数。' : commandCwdInvalid ? '工作目录不能超过 2048 个字符。' : ''
  const networkAllowlistResult = draft.targetKind === 'session' ? undefined : parseNetworkAllowlistDraft(draft.networkAllowlistMode, draft.networkAllowlist)
  const networkAllowlistError = networkAllowlistResult?.error ?? ''
  const networkAllowlistValue = networkAllowlistResult?.allowlist
  const targetIncomplete = draft.targetKind === 'session' ? !session : draft.targetKind === 'new-session' ? !model : false
  const submitInvalid =
    pendingLaunch ||
    targetIncomplete ||
    worktreeIncomplete ||
    readOnlyWorktreeConflict ||
    commandTimeoutInvalid ||
    commandCwdInvalid ||
    scriptTimeoutInvalid ||
    !!networkAllowlistError ||
    serverInvalid ||
    !!filterResult.error ||
    !!policyError ||
    !draft.title.trim() ||
    !draft.prompt.trim() ||
    !serverName ||
    !draft.method.trim()
  const submit = async (): Promise<void> => {
    if (busy || submitInvalid) return
    setBusy(true)
    setError('')
    const validation = await settleAsync(async (): Promise<ScheduleEventTargetWish> => {
      if (policy?.expiresAt !== undefined && Date.parse(policy.expiresAt) <= Date.now() && (trigger === undefined || policyChanged)) throw new Error('过期时间必须晚于当前时间。')
      const executionPolicyValue = draft.targetKind === 'new-session' ? buildExecutionPolicy(draft.executionPolicy) : undefined
      const allowlistFields = networkAllowlistValue !== undefined ? { networkAllowlist: networkAllowlistValue } : {}
      return draft.targetKind === 'session'
        ? { kind: 'session', sessionId: draft.sessionId }
        : draft.targetKind === 'new-session'
          ? {
              kind: 'new-session',
              model: model!,
              ...(draft.worktreeEnabled ? { worktree: parseWorktreeDraft(draft) } : {}),
              ...(executionPolicyValue ? { executionPolicy: executionPolicyValue } : {}),
              ...allowlistFields,
            }
          : draft.targetKind === 'command'
            ? {
                kind: 'command',
                ...(draft.commandCwd.trim() ? { cwd: draft.commandCwd.trim() } : {}),
                timeoutSeconds: commandTimeout,
                permissionPreset: draft.commandPermissionPreset,
                ...allowlistFields,
              }
            : { kind: 'script', timeoutSeconds: scriptTimeout, permissionPreset: draft.scriptPermissionPreset, ...allowlistFields }
    })
    if (!validation.ok) {
      setBusy(false)
      setError(validation.error instanceof Error ? validation.error.message : '请检查触发器设置。')
      return
    }
    const target = validation.value
    const outcome = await settleAsync(async () => {
      const common = {
        ...scope,
        projectId,
        title: draft.title.trim(),
        prompt: draft.prompt.trim(),
        serverName,
        method: draft.method.trim(),
      }
      const hasFilter = draft.filterText.trim().length > 0
      const filterFields = filterResult.filter !== undefined ? { filter: filterResult.filter } : {}
      if (trigger) {
        await desktopClient.updateScheduleEventTrigger({
          ...common,
          id: trigger.id,
          target,
          status: draft.status,
          ...(policyChanged ? { policy: policy ?? {} } : {}),
          ...(hasFilter ? filterFields : trigger.filter !== undefined ? { clearFilter: true } : {}),
        })
      } else {
        await desktopClient.createScheduleEventTrigger({ ...common, target, ...(policy ? { policy } : {}), ...(hasFilter ? filterFields : {}) })
      }
    })
    setBusy(false)
    if (!outcome.ok) {
      toast.error(errorText(outcome.error, '事件触发器未保存，请刷新后重试。'), { id: 'event-trigger-save' })
      return
    }
    done()
    toast.success(trigger ? '触发器已保存。' : '触发器已创建。', { id: 'event-trigger-save' })
  }
  const promptLabel = draft.targetKind === 'command' ? '命令' : draft.targetKind === 'script' ? '脚本内容' : '提示词'
  const promptPlaceholder = draft.targetKind === 'command' ? 'echo hello' : draft.targetKind === 'script' ? "console.log('hello')" : undefined
  return (
    <form
      className="flex min-w-0 flex-col gap-6"
      onSubmit={(event): void => {
        event.preventDefault()
        void submit()
      }}
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="event-target-kind">触发器目标</FieldLabel>
          <SelectControl
            id="event-target-kind"
            triggerClassName="w-full"
            value={draft.targetKind}
            disabled={inputDisabled}
            onValueChange={(value): void => {
              const targetKind = value as TriggerTargetKind
              const currentModel = availableModelSelection(models, draft.model)
              update({
                targetKind,
                ...(targetKind === 'new-session' ? { model: currentModel ?? fallbackModel } : {}),
                ...(targetKind === 'session' && !draft.sessionId && sessions[0] ? { sessionId: sessions[0].id } : {}),
                ...(targetKind === 'session' || draft.targetKind === 'session' ? { networkAllowlistMode: 'inherit' as const } : {}),
              })
            }}
            options={(Object.keys(targetLabels) as TriggerTargetKind[]).map((value) => ({ value, label: targetLabels[value] }))}
          />
        </Field>
        {draft.targetKind === 'session' ? (
          <Field>
            <FieldLabel htmlFor="event-session">投递到会话</FieldLabel>
            <SelectControl
              id="event-session"
              triggerClassName="w-full"
              placeholder="请选择会话"
              value={draft.sessionId}
              disabled={inputDisabled}
              onValueChange={(sessionId): void => update({ sessionId })}
              options={sessions.map((entry) => ({ value: entry.id, label: entry.title }))}
            />
          </Field>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">项目：{project?.name ?? projectId}</p>
            {draft.targetKind === 'new-session' ? (
              <NewSessionFields
                model={model}
                models={models}
                worktreeEnabled={draft.worktreeEnabled}
                worktreeRepository={draft.worktreeRepository}
                worktreeFrom={draft.worktreeFrom}
                worktreeCleanupAfterDays={draft.worktreeCleanupAfterDays}
                executionPolicy={draft.executionPolicy}
                networkAllowlistMode={draft.networkAllowlistMode}
                networkAllowlist={draft.networkAllowlist}
                networkAllowlistError={networkAllowlistError}
                networkAllowlistContext="event-trigger"
                grouped={false}
                defaultWorktreeRepository={project?.folder?.path ?? ''}
                busy={inputDisabled}
                onChange={update}
              />
            ) : draft.targetKind === 'command' ? (
              <CommandTargetFields
                commandCwd={draft.commandCwd}
                commandTimeoutSeconds={draft.commandTimeoutSeconds}
                commandPermissionPreset={draft.commandPermissionPreset}
                networkAllowlistMode={draft.networkAllowlistMode}
                networkAllowlist={draft.networkAllowlist}
                networkAllowlistError={networkAllowlistError}
                networkAllowlistContext="event-trigger"
                busy={inputDisabled}
                onChange={update}
              />
            ) : (
              <ScriptTargetFields
                scriptTimeoutSeconds={draft.scriptTimeoutSeconds}
                scriptPermissionPreset={draft.scriptPermissionPreset}
                networkAllowlistMode={draft.networkAllowlistMode}
                networkAllowlist={draft.networkAllowlist}
                networkAllowlistError={networkAllowlistError}
                networkAllowlistContext="event-trigger"
                busy={inputDisabled}
                onChange={update}
              />
            )}
          </>
        )}
        <Field>
          <FieldLabel htmlFor="event-title">触发器标题</FieldLabel>
          <Input id="event-title" value={draft.title} maxLength={120} required disabled={inputDisabled} onChange={(event): void => update({ title: event.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor="event-prompt">{promptLabel}</FieldLabel>
          <Textarea
            id="event-prompt"
            className={draft.targetKind === 'command' || draft.targetKind === 'script' ? 'font-mono' : undefined}
            value={draft.prompt}
            maxLength={6000}
            placeholder={promptPlaceholder}
            required
            disabled={inputDisabled}
            onChange={(event): void => update({ prompt: event.target.value })}
          />
          {draft.targetKind === 'command' ? (
            <p className="text-muted-foreground text-xs">命令会去除首尾空白后按原样在受监督沙箱 Shell 中执行；不会发送给模型，也不会自动批准高风险操作。</p>
          ) : draft.targetKind === 'script' ? (
            <p className="text-muted-foreground text-xs">脚本会去除首尾空白后在受监督 Node 沙箱中执行且不经过 shell；不会发送给模型，也不会自动批准高风险操作。</p>
          ) : null}
        </Field>
        <EventTriggerPolicyFields expiresAt={draft.policyExpiresAt} maxRuns={draft.policyMaxRuns} policyError={policyError} busy={inputDisabled} onChange={update} />
        <Field>
          <FieldLabel htmlFor="event-server-name">MCP 服务器名称</FieldLabel>
          <Input
            id="event-server-name"
            list="event-server-options"
            value={draft.serverName}
            maxLength={200}
            required
            disabled={inputDisabled}
            placeholder="已启用的 MCP serverName"
            onChange={(event): void => update({ serverName: event.target.value })}
          />
          <datalist id="event-server-options">
            {enabledServers.map((serverName) => (
              <option key={serverName} value={serverName} />
            ))}
          </datalist>
          <p className="text-muted-foreground text-xs">已启用的 MCP 服务器（仅支持已启用的服务器）：{enabledServers.length ? enabledServers.join('、') : '无'}</p>
          {serverInvalid ? (
            <p role="alert" className="text-destructive text-sm">
              MCP 服务器“{serverName}”未启用或不存在，仅支持已启用的 MCP 服务器。
            </p>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor="event-method">通知方法</FieldLabel>
          <Input
            id="event-method"
            value={draft.method}
            maxLength={256}
            required
            disabled={inputDisabled}
            placeholder="notifications/message"
            onChange={(event): void => update({ method: event.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="event-filter">可选过滤 JSON</FieldLabel>
          <Textarea id="event-filter" value={draft.filterText} disabled={inputDisabled} placeholder='{"level":"error"}' onChange={(event): void => update({ filterText: event.target.value })} />
          <p className="text-muted-foreground text-xs">过滤按 JSON 深度相等匹配通知参数；留空匹配全部，最多 {SCHEDULE_EVENT_FILTER_MAX_LENGTH} 字符。</p>
          {filterResult.error ? (
            <p role="alert" className="text-destructive text-sm">
              {filterResult.error}
            </p>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor="event-status">状态</FieldLabel>
          <SelectControl
            id="event-status"
            triggerClassName="w-full"
            value={draft.status}
            disabled={inputDisabled || !trigger}
            onValueChange={(value): void => update({ status: value === 'inactive' ? 'inactive' : 'active' })}
            options={[
              { value: 'active', label: '已启用' },
              { value: 'inactive', label: '已暂停' },
            ]}
          />
          {!trigger ? <p className="text-muted-foreground text-xs">创建后默认启用，可在编辑中暂停。</p> : null}
        </Field>
        {executionHint ? (
          <p role="alert" className="text-destructive text-sm">
            {executionHint}
          </p>
        ) : null}
        {worktreeHint ? (
          <p role="alert" className="text-destructive text-sm">
            {worktreeHint}
          </p>
        ) : null}
        {pendingLaunch ? (
          <p role="alert" className="text-destructive text-sm">
            触发器正在启动，暂不能修改或切换状态。
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={close}>
          取消
        </Button>
        <Button type="submit" disabled={busy || submitInvalid}>
          {busy ? '保存中…' : '保存触发器'}
        </Button>
      </DialogFooter>
    </form>
  )
}
