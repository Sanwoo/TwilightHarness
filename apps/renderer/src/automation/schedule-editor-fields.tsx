/** Controlled fields and preview status for the schedule editor form. */
import type { ModelSelection } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS, type ScheduleRecord } from '@workspace/shared/schedules'
import type { SessionEntry } from '@workspace/shared/sessions'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Disclosure } from '@workspace/ui/composites/disclosure'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { Textarea } from '@workspace/ui/components/textarea'
import type { ReactElement } from 'react'
import type { Draft } from '../app/session-draft.ts'
import { networkAllowlistModeLabels, type NetworkAllowlistMode } from '../app/network-allowlist.ts'
import { applyReasoningValue, reasoningOptions, selectedReasoningValue } from '../settings/model-reasoning.ts'
import { availableModelSelection, modelSelectionAvailable, scheduleModelOptions } from './schedule-model-options.ts'
import {
  commandPermissionLabels,
  executionPolicyLabels,
  kinds,
  schedulePresets,
  targetLabels,
  timeText,
  type ExecutionPolicyChoice,
  type ScheduleDraft,
  type previewOccurrence,
} from './schedule-utils.ts'

type DraftChange = Draft<ScheduleDraft>['change']
type SchedulePreview = ReturnType<typeof previewOccurrence>
type LocalProject = LocalSnapshot['projects'][number]

const projectFolderPath = (projects: LocalProject[], projectId: string): string => projects.find((project) => project.id === projectId)?.folder?.path ?? ''

export interface NetworkAllowlistFieldValue {
  networkAllowlistMode: NetworkAllowlistMode
  networkAllowlist: string
  networkAllowlistError: string
}

export type NetworkAllowlistContext = 'project' | 'group-create' | 'group-edit' | 'event-trigger'

const networkAllowlistHints: Record<NetworkAllowlistContext, Record<NetworkAllowlistMode, string>> = {
  project: {
    inherit: '保存时快照当前项目白名单；之后项目白名单变化不会自动扩大此日程。',
    custom: '每行一个域名，支持 *.example.com 和 host:port；留空表示拒绝全部网络。',
  },
  'group-create': {
    inherit: '保存时按各项目当前白名单快照；之后项目白名单变化不会自动扩大此日程。',
    custom: '每行一个域名，支持 *.example.com 和 host:port；留空表示拒绝全部网络。保存时会提交此列表覆盖全部副本。',
  },
  'group-edit': {
    inherit: '保存时不提交新的白名单（不传新列表），保留各副本现有快照（不会按当前项目白名单重算）。',
    custom: '每行一个域名，支持 *.example.com 和 host:port；留空表示拒绝全部网络。保存时会显式提交此列表覆盖组内全部副本。',
  },
  'event-trigger': {
    inherit: '保存新目标时按当前项目白名单快照；之后项目白名单变化不会自动扩大此触发器。',
    custom: '每行一个域名，支持 *.example.com 和 host:port；留空表示拒绝全部网络。保存时会以此列表作为触发器网络白名单快照。',
  },
}

const NetworkAllowlistFields = ({
  networkAllowlistMode,
  networkAllowlist,
  networkAllowlistError,
  context: contextInput,
  busy,
  onChange,
}: NetworkAllowlistFieldValue & { context?: NetworkAllowlistContext | undefined; busy: boolean; onChange: (update: Partial<NetworkAllowlistFieldValue>) => void }): ReactElement => {
  const context = contextInput ?? 'project'
  const hintId = 'schedule-network-allowlist-hint'
  const errorId = 'schedule-network-allowlist-error'
  const inheritLabel = context === 'group-edit' ? '保留各副本现有快照' : context === 'group-create' ? '按各项目当前白名单快照' : networkAllowlistModeLabels.inherit
  const options = (Object.keys(networkAllowlistModeLabels) as NetworkAllowlistMode[]).map((value) => ({
    value,
    label: value === 'inherit' ? inheritLabel : networkAllowlistModeLabels[value],
  }))
  return (
    <>
      <Field>
        <FieldLabel htmlFor="schedule-network-allowlist-mode">网络白名单</FieldLabel>
        <SelectControl
          id="schedule-network-allowlist-mode"
          triggerClassName="w-full"
          value={networkAllowlistMode}
          disabled={busy}
          onValueChange={(value): void => onChange({ networkAllowlistMode: value === 'custom' ? 'custom' : 'inherit' })}
          options={options}
        />
        {networkAllowlistMode === 'inherit' ? (
          <p id={hintId} className="text-muted-foreground text-xs">
            {networkAllowlistHints[context].inherit}
          </p>
        ) : null}
      </Field>
      {networkAllowlistMode === 'custom' ? (
        <Field>
          <FieldLabel htmlFor="schedule-network-allowlist">自定义网络白名单</FieldLabel>
          <Textarea
            id="schedule-network-allowlist"
            rows={2}
            value={networkAllowlist}
            disabled={busy}
            aria-invalid={networkAllowlistError ? true : undefined}
            aria-describedby={networkAllowlistError ? `${hintId} ${errorId}` : hintId}
            placeholder="每行一个域名，支持 *.example.com 和 host:port"
            onChange={(event): void => onChange({ networkAllowlist: event.target.value })}
          />
          <p id={hintId} className="text-muted-foreground text-xs">
            {networkAllowlistHints[context].custom}
          </p>
          {networkAllowlistError ? (
            <p id={errorId} role="alert" className="text-destructive text-sm">
              {networkAllowlistError}
            </p>
          ) : null}
        </Field>
      ) : null}
    </>
  )
}

export interface NewSessionFieldValue extends NetworkAllowlistFieldValue {
  model: ModelSelection | undefined
  worktreeEnabled: boolean
  worktreeRepository: string
  worktreeFrom: string
  worktreeCleanupAfterDays: string
  executionPolicy: ExecutionPolicyChoice
}

/** Model, reasoning, optional worktree and unattended execution policy shared by schedules and MCP event triggers. */
export const NewSessionFields = ({
  model,
  models,
  worktreeEnabled,
  worktreeRepository,
  worktreeFrom,
  worktreeCleanupAfterDays,
  executionPolicy,
  networkAllowlistMode,
  networkAllowlist,
  networkAllowlistError,
  networkAllowlistContext,
  grouped,
  defaultWorktreeRepository,
  busy,
  onChange,
}: NewSessionFieldValue & {
  networkAllowlistContext?: NetworkAllowlistContext | undefined
  models: LocalSnapshot['models'] | undefined
  grouped: boolean
  defaultWorktreeRepository: string
  busy: boolean
  onChange: (update: Partial<NewSessionFieldValue>) => void
}): ReactElement => {
  const modelOptions = scheduleModelOptions(models)
  const selectedOption = modelSelectionAvailable(modelOptions, model) ? modelOptions.find((option) => option.value === JSON.stringify([model.provider, model.model])) : undefined
  const modelSelectOptions = modelOptions.map(({ value, label }) => ({ value, label }))
  const selectedModelValue = selectedOption?.value ?? ''
  const reasoningAvailable = !!selectedOption && selectedOption.reasoning
  const readOnlyPolicy = executionPolicy === 'read-only'
  const worktreeDisabled = busy || grouped || readOnlyPolicy
  return (
    <>
      <Field>
        <FieldLabel htmlFor="schedule-model">模型</FieldLabel>
        <SelectControl
          id="schedule-model"
          triggerClassName="w-full"
          placeholder="请选择模型"
          value={selectedModelValue}
          disabled={busy || !modelSelectOptions.length}
          onValueChange={(value): void => {
            const parsed: unknown = JSON.parse(value)
            if (!Array.isArray(parsed) || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') return
            const provider = parsed[0] as string
            const modelId = parsed[1] as string
            onChange({
              model: {
                provider,
                model: modelId,
                ...(model && model.provider === provider && model.model === modelId && model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
              },
            })
          }}
          options={modelSelectOptions}
        />
        {modelSelectOptions.length ? (
          selectedOption ? null : (
            <p className="text-muted-foreground text-xs">请选择可用模型后再保存。</p>
          )
        ) : (
          <p className="text-muted-foreground text-xs">暂无可选模型，请先在“本机设置 → 模型”连接服务并同步模型目录。</p>
        )}
      </Field>
      {model && selectedOption && reasoningAvailable ? (
        <Field>
          <FieldLabel htmlFor="schedule-model-reasoning">推理强度</FieldLabel>
          <SelectControl
            id="schedule-model-reasoning"
            triggerClassName="w-full"
            value={selectedReasoningValue(model, selectedOption)}
            disabled={busy}
            onValueChange={(value): void => onChange({ model: applyReasoningValue(model, value, selectedOption) })}
            options={reasoningOptions(selectedOption, model.reasoningEffort)}
          />
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor="schedule-execution-policy">执行策略</FieldLabel>
        <SelectControl
          id="schedule-execution-policy"
          triggerClassName="w-full"
          value={executionPolicy}
          disabled={busy}
          onValueChange={(value): void => {
            const choice = value as ExecutionPolicyChoice
            onChange(choice === 'read-only' ? { executionPolicy: choice, worktreeEnabled: false } : { executionPolicy: choice })
          }}
          options={(Object.keys(executionPolicyLabels) as ExecutionPolicyChoice[]).map((value) => ({ value, label: executionPolicyLabels[value] }))}
        />
        <p className="text-muted-foreground text-xs">无人值守仅用于新建会话：需要逐次确认的操作会被拒绝而不是挂起，不会自动批准高风险操作。</p>
      </Field>
      <NetworkAllowlistFields
        networkAllowlistMode={networkAllowlistMode}
        networkAllowlist={networkAllowlist}
        networkAllowlistError={networkAllowlistError}
        context={networkAllowlistContext}
        busy={busy}
        onChange={onChange}
      />
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          id="schedule-worktree-enabled"
          aria-label="启动时创建 Worktree"
          checked={worktreeEnabled && !grouped}
          disabled={worktreeDisabled}
          onCheckedChange={(checked): void => {
            const enabled = checked === true
            onChange({
              worktreeEnabled: enabled,
              ...(enabled && !worktreeRepository.trim() ? { worktreeRepository: defaultWorktreeRepository, worktreeFrom: worktreeFrom || 'HEAD' } : {}),
            })
          }}
        />
        启动时创建 Worktree
      </label>
      {grouped ? <p className="text-muted-foreground text-xs">多项目组日程不支持 Worktree。</p> : null}
      {readOnlyPolicy ? (
        <p role="status" className="text-muted-foreground text-xs">
          只读执行策略不能使用 Worktree{worktreeEnabled && !grouped ? '，请更改执行策略或清除 Worktree' : ''}。
        </p>
      ) : null}
      {worktreeEnabled && !grouped && !readOnlyPolicy ? (
        <>
          <Field>
            <FieldLabel htmlFor="schedule-worktree-repository">Worktree 仓库路径</FieldLabel>
            <Input
              id="schedule-worktree-repository"
              value={worktreeRepository}
              disabled={busy}
              placeholder="项目授权范围内的 Git 仓库绝对路径"
              onChange={(event): void => onChange({ worktreeRepository: event.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="schedule-worktree-from">Worktree 起点（ref）</FieldLabel>
            <Input id="schedule-worktree-from" value={worktreeFrom} disabled={busy} placeholder="HEAD、分支、标签或提交" onChange={(event): void => onChange({ worktreeFrom: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="schedule-worktree-cleanup">Worktree 清理天数（1-90，可留空）</FieldLabel>
            <Input
              id="schedule-worktree-cleanup"
              type="number"
              min={1}
              max={90}
              step={1}
              value={worktreeCleanupAfterDays}
              disabled={busy}
              placeholder={`留空使用默认（${DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS} 天）`}
              onChange={(event): void => onChange({ worktreeCleanupAfterDays: event.target.value })}
            />
          </Field>
          <p className="text-muted-foreground text-xs">启动时按当时 ref 解析并创建 Worktree；清理天数留空使用默认 {DEFAULT_SCHEDULE_WORKTREE_CLEANUP_DAYS} 天，到期后由清理任务移除。</p>
        </>
      ) : null}
    </>
  )
}

/** Project checkboxes for single-project or multi-project group new-session schedules. */
const ScheduleProjectFields = ({
  projects,
  projectIds,
  locked,
  busy,
  onChange,
}: {
  projects: LocalProject[]
  projectIds: string[]
  locked: boolean
  busy: boolean
  onChange: (projectIds: string[]) => void
}): ReactElement => (
  <FieldSet>
    <FieldLegend>项目（可多选）</FieldLegend>
    <div className="grid gap-2">
      {projects.map((project) => {
        const checked = projectIds.includes(project.id)
        return (
          <label key={project.id} className="flex items-center gap-2 text-sm">
            <Checkbox
              id={`schedule-project-${project.id}`}
              checked={checked}
              disabled={locked || busy || (!checked && projectIds.length >= 20)}
              onCheckedChange={(value): void => {
                const selected = value === true ? [...projectIds, project.id] : projectIds.filter((id) => id !== project.id)
                onChange(projects.map((entry) => entry.id).filter((id) => selected.includes(id)))
              }}
            />
            {project.name}
          </label>
        )
      })}
    </div>
    <p className="text-muted-foreground text-xs">
      {locked && projectIds.length > 1 ? '多项目组项目已锁定，保存会同步更新所有副本。' : '选择 2–20 个项目会创建多项目组日程（最多 20 个）；组日程不支持 Worktree。'}
    </p>
  </FieldSet>
)

const ScheduleNewSessionFields = ({
  models,
  projects,
  projectIds,
  locked,
  grouped,
  model,
  worktreeEnabled,
  worktreeRepository,
  worktreeFrom,
  worktreeCleanupAfterDays,
  executionPolicy,
  networkAllowlistMode,
  networkAllowlist,
  networkAllowlistError,
  networkAllowlistContext,
  busy,
  updateDraft,
}: {
  models: LocalSnapshot['models'] | undefined
  projects: LocalProject[]
  projectIds: string[]
  locked: boolean
  grouped: boolean
  model: ScheduleDraft['model']
  worktreeEnabled: boolean
  worktreeRepository: string
  worktreeFrom: string
  worktreeCleanupAfterDays: string
  executionPolicy: ExecutionPolicyChoice
  networkAllowlistMode: ScheduleDraft['networkAllowlistMode']
  networkAllowlist: string
  networkAllowlistError: string
  networkAllowlistContext: NetworkAllowlistContext
  busy: boolean
  updateDraft: DraftChange
}): ReactElement => (
  <>
    <ScheduleProjectFields
      projects={locked ? projects.filter((project) => projectIds.includes(project.id)) : projects}
      projectIds={projectIds}
      locked={locked}
      busy={busy}
      onChange={(next): void =>
        updateDraft(() => ({
          projectIds: next,
          ...(next.length > 1 ? { worktreeEnabled: false } : {}),
        }))
      }
    />
    <NewSessionFields
      model={model}
      models={models}
      worktreeEnabled={worktreeEnabled}
      worktreeRepository={worktreeRepository}
      worktreeFrom={worktreeFrom}
      worktreeCleanupAfterDays={worktreeCleanupAfterDays}
      executionPolicy={executionPolicy}
      networkAllowlistMode={networkAllowlistMode}
      networkAllowlist={networkAllowlist}
      networkAllowlistError={networkAllowlistError}
      networkAllowlistContext={networkAllowlistContext}
      grouped={grouped}
      defaultWorktreeRepository={projectFolderPath(projects, projectIds[0] ?? '')}
      busy={busy}
      onChange={updateDraft}
    />
  </>
)

export interface CommandFieldValue extends NetworkAllowlistFieldValue {
  commandCwd: string
  commandTimeoutSeconds: string
  commandPermissionPreset: ScheduleDraft['commandPermissionPreset']
}

/** Command target fields shared by schedule and event-trigger editors (no shell/model fields). */
export const CommandTargetFields = ({
  commandCwd,
  commandTimeoutSeconds,
  commandPermissionPreset,
  networkAllowlistMode,
  networkAllowlist,
  networkAllowlistError,
  networkAllowlistContext,
  busy,
  onChange,
}: CommandFieldValue & { networkAllowlistContext?: NetworkAllowlistContext | undefined; busy: boolean; onChange: (update: Partial<CommandFieldValue>) => void }): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="schedule-command-cwd">工作目录（可选）</FieldLabel>
      <Input
        id="schedule-command-cwd"
        value={commandCwd}
        maxLength={2048}
        disabled={busy}
        placeholder="相对项目根目录或已授权路径，留空使用项目根"
        onChange={(event): void => onChange({ commandCwd: event.target.value })}
      />
      <p className="text-muted-foreground text-xs">相对路径以项目根目录解析，也可填写已授权路径；留空时在项目根目录执行。</p>
    </Field>
    <Field>
      <FieldLabel htmlFor="schedule-command-timeout">超时秒数（1-300）</FieldLabel>
      <Input
        id="schedule-command-timeout"
        type="number"
        min={1}
        max={300}
        step={1}
        value={commandTimeoutSeconds}
        disabled={busy}
        required
        onChange={(event): void => onChange({ commandTimeoutSeconds: event.target.value })}
      />
    </Field>
    <Field>
      <FieldLabel htmlFor="schedule-command-preset">沙箱策略</FieldLabel>
      <SelectControl
        id="schedule-command-preset"
        triggerClassName="w-full"
        value={commandPermissionPreset}
        disabled={busy}
        onValueChange={(value): void => onChange({ commandPermissionPreset: value === 'read-only' ? 'read-only' : 'workspace-write' })}
        options={(Object.keys(commandPermissionLabels) as ScheduleDraft['commandPermissionPreset'][]).map((value) => ({ value, label: commandPermissionLabels[value] }))}
      />
      <p className="text-muted-foreground text-xs">命令在受监督沙箱 Shell 中执行；仅支持只读或工作区写入，不允许 danger-full-access。</p>
    </Field>
    <NetworkAllowlistFields
      networkAllowlistMode={networkAllowlistMode}
      networkAllowlist={networkAllowlist}
      networkAllowlistError={networkAllowlistError}
      context={networkAllowlistContext}
      busy={busy}
      onChange={onChange}
    />
  </>
)

export interface ScriptFieldValue extends NetworkAllowlistFieldValue {
  scriptTimeoutSeconds: string
  scriptPermissionPreset: ScheduleDraft['scriptPermissionPreset']
}

/** Script target fields shared by schedule and event-trigger editors (Node sandbox, no cwd/shell). */
export const ScriptTargetFields = ({
  scriptTimeoutSeconds,
  scriptPermissionPreset,
  networkAllowlistMode,
  networkAllowlist,
  networkAllowlistError,
  networkAllowlistContext,
  busy,
  onChange,
}: ScriptFieldValue & { networkAllowlistContext?: NetworkAllowlistContext | undefined; busy: boolean; onChange: (update: Partial<ScriptFieldValue>) => void }): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor="schedule-script-timeout">超时秒数（1-300）</FieldLabel>
      <Input
        id="schedule-script-timeout"
        type="number"
        min={1}
        max={300}
        step={1}
        value={scriptTimeoutSeconds}
        disabled={busy}
        required
        onChange={(event): void => onChange({ scriptTimeoutSeconds: event.target.value })}
      />
    </Field>
    <Field>
      <FieldLabel htmlFor="schedule-script-preset">沙箱策略</FieldLabel>
      <SelectControl
        id="schedule-script-preset"
        triggerClassName="w-full"
        value={scriptPermissionPreset}
        disabled={busy}
        onValueChange={(value): void => onChange({ scriptPermissionPreset: value === 'read-only' ? 'read-only' : 'workspace-write' })}
        options={(Object.keys(commandPermissionLabels) as ScheduleDraft['scriptPermissionPreset'][]).map((value) => ({ value, label: commandPermissionLabels[value] }))}
      />
      <p className="text-muted-foreground text-xs">脚本在受监督 Node 沙箱中执行，不经过 shell；仅支持只读或工作区写入，不允许 danger-full-access。</p>
    </Field>
    <NetworkAllowlistFields
      networkAllowlistMode={networkAllowlistMode}
      networkAllowlist={networkAllowlist}
      networkAllowlistError={networkAllowlistError}
      context={networkAllowlistContext}
      busy={busy}
      onChange={onChange}
    />
  </>
)

/** Target destination, title and prompt inputs shared by create and edit modes. */
export const ScheduleDeliveryFields = ({
  sessions,
  sessionId,
  targetKind,
  projectIds,
  model,
  projects,
  models,
  grouped,
  worktreeEnabled,
  worktreeRepository,
  worktreeFrom,
  worktreeCleanupAfterDays,
  executionPolicy,
  networkAllowlistMode,
  networkAllowlist,
  networkAllowlistError,
  networkAllowlistContext,
  commandCwd,
  commandTimeoutSeconds,
  commandPermissionPreset,
  scriptTimeoutSeconds,
  scriptPermissionPreset,
  title,
  prompt,
  locked,
  busy,
  allowNewSession: allowNewSessionInput,
  updateDraft,
}: {
  sessions: SessionEntry[]
  sessionId: string
  targetKind: ScheduleDraft['targetKind']
  projectIds: string[]
  model: ScheduleDraft['model']
  projects: LocalProject[]
  models: LocalSnapshot['models'] | undefined
  grouped: boolean
  worktreeEnabled: boolean
  worktreeRepository: string
  worktreeFrom: string
  worktreeCleanupAfterDays: string
  executionPolicy: ExecutionPolicyChoice
  networkAllowlistMode: ScheduleDraft['networkAllowlistMode']
  networkAllowlist: string
  networkAllowlistError: string
  networkAllowlistContext?: NetworkAllowlistContext | undefined
  commandCwd: string
  commandTimeoutSeconds: string
  commandPermissionPreset: ScheduleDraft['commandPermissionPreset']
  scriptTimeoutSeconds: string
  scriptPermissionPreset: ScheduleDraft['scriptPermissionPreset']
  title: string
  prompt: string
  locked: boolean
  busy: boolean
  allowNewSession?: boolean | undefined
  updateDraft: DraftChange
}): ReactElement => {
  const allowNewSession = allowNewSessionInput === undefined ? true : allowNewSessionInput
  const session = sessions.find((entry) => entry.id === sessionId)
  const targetKinds: ScheduleDraft['targetKind'][] = locked && grouped ? ['new-session'] : allowNewSession ? (Object.keys(targetLabels) as ScheduleDraft['targetKind'][]) : ['session']
  const targetOptions = targetKinds.map((value) => ({ value, label: targetLabels[value] }))
  const fallbackModel = availableModelSelection(models, models?.selection)
  return (
    <>
      <Field>
        <FieldLabel htmlFor="schedule-target-kind">日程目标</FieldLabel>
        <SelectControl
          id="schedule-target-kind"
          triggerClassName="w-full"
          value={targetKind}
          disabled={locked || busy}
          onValueChange={(value): void =>
            updateDraft((state) => {
              const next = value as ScheduleDraft['targetKind']
              const nextSession = sessions.find((entry) => entry.id === state.sessionId) ?? session
              const fallbackProject = [nextSession?.projectId || projects[0]?.id || ''].filter(Boolean)
              const singleProject = next === 'command' || next === 'script'
              const nextProjectIds = singleProject
                ? state.projectIds.length
                  ? [state.projectIds[0]!]
                  : fallbackProject
                : next === 'new-session'
                  ? state.projectIds.length
                    ? state.projectIds
                    : fallbackProject
                  : state.projectIds
              const currentModel = availableModelSelection(models, state.model)
              return {
                targetKind: next,
                ...(next === 'new-session' ? { model: currentModel ?? fallbackModel } : {}),
                ...(nextProjectIds.length ? { projectIds: nextProjectIds } : {}),
                ...(singleProject
                  ? {
                      worktreeEnabled: false,
                      executionPolicy: 'inherit',
                      policyOverlap: 'skip',
                      policyRetryMaxRetries: '',
                      policyRetryBackoffSeconds: '',
                    }
                  : {}),
                ...(next === 'script' ? { commandCwd: '' } : {}),
              }
            })
          }
          options={targetOptions}
        />
      </Field>
      {targetKind === 'session' ? (
        <Field>
          <FieldLabel htmlFor="schedule-session">投递到会话</FieldLabel>
          <SelectControl
            id="schedule-session"
            triggerClassName="w-full"
            placeholder="请选择会话"
            value={sessionId}
            disabled={locked || busy}
            onValueChange={(sessionId) =>
              updateDraft(() => {
                const projectId = sessions.find((entry) => entry.id === sessionId)?.projectId
                return { sessionId, ...(projectId ? { projectIds: [projectId] } : {}) }
              })
            }
            options={sessions.map((entry) => ({ value: entry.id, label: entry.title }))}
          />
        </Field>
      ) : targetKind === 'command' || targetKind === 'script' ? (
        <>
          <Field>
            <FieldLabel htmlFor={targetKind === 'command' ? 'schedule-command-project' : 'schedule-script-project'}>项目</FieldLabel>
            <SelectControl
              id={targetKind === 'command' ? 'schedule-command-project' : 'schedule-script-project'}
              triggerClassName="w-full"
              placeholder="请选择项目"
              value={projectIds[0] ?? ''}
              disabled={locked || busy}
              onValueChange={(projectId): void => updateDraft({ projectIds: projectId ? [projectId] : [] })}
              options={(locked ? projects.filter((project) => projectIds.includes(project.id)) : projects).map((project) => ({ value: project.id, label: project.name }))}
            />
          </Field>
          {targetKind === 'command' ? (
            <CommandTargetFields
              commandCwd={commandCwd}
              commandTimeoutSeconds={commandTimeoutSeconds}
              commandPermissionPreset={commandPermissionPreset}
              networkAllowlistMode={networkAllowlistMode}
              networkAllowlist={networkAllowlist}
              networkAllowlistError={networkAllowlistError}
              busy={busy}
              onChange={(update): void => updateDraft(update)}
            />
          ) : (
            <ScriptTargetFields
              scriptTimeoutSeconds={scriptTimeoutSeconds}
              scriptPermissionPreset={scriptPermissionPreset}
              networkAllowlistMode={networkAllowlistMode}
              networkAllowlist={networkAllowlist}
              networkAllowlistError={networkAllowlistError}
              busy={busy}
              onChange={(update): void => updateDraft(update)}
            />
          )}
        </>
      ) : (
        <ScheduleNewSessionFields
          models={models}
          projects={projects}
          projectIds={projectIds}
          locked={locked}
          grouped={grouped}
          model={model}
          worktreeEnabled={worktreeEnabled}
          worktreeRepository={worktreeRepository}
          worktreeFrom={worktreeFrom}
          worktreeCleanupAfterDays={worktreeCleanupAfterDays}
          executionPolicy={executionPolicy}
          networkAllowlistMode={networkAllowlistMode}
          networkAllowlist={networkAllowlist}
          networkAllowlistError={networkAllowlistError}
          networkAllowlistContext={networkAllowlistContext ?? 'project'}
          busy={busy}
          updateDraft={updateDraft}
        />
      )}
      <Field>
        <FieldLabel htmlFor="schedule-title">日程名称</FieldLabel>
        <Input id="schedule-title" value={title} maxLength={120} onChange={(event): void => updateDraft({ title: event.target.value })} required disabled={busy} />
      </Field>
      <Field>
        <FieldLabel htmlFor="schedule-prompt">{targetKind === 'command' ? '命令' : targetKind === 'script' ? '脚本内容' : '投递内容'}</FieldLabel>
        <Textarea
          id="schedule-prompt"
          className={targetKind === 'command' || targetKind === 'script' ? 'font-mono' : undefined}
          value={prompt}
          maxLength={6000}
          placeholder={targetKind === 'command' ? 'echo hello' : targetKind === 'script' ? "console.log('hello')" : undefined}
          onChange={(event): void => updateDraft({ prompt: event.target.value })}
          required
          disabled={busy}
        />
        {targetKind === 'command' ? (
          <p className="text-muted-foreground text-xs">命令会先去除首尾空白，再按原样在受监督沙箱 Shell 中执行；不会发送给模型，也不会自动批准高风险操作。</p>
        ) : targetKind === 'script' ? (
          <p className="text-muted-foreground text-xs">脚本会先去除首尾空白，再在受监督 Node 沙箱中按原样执行且不经过 shell；不会发送给模型，也不会自动批准高风险操作。</p>
        ) : null}
      </Field>
    </>
  )
}

const ScheduleKindField = ({ kind, locked, busy, updateDraft }: { kind: ScheduleRecord['kind']; locked: boolean; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-kind">定时规则</FieldLabel>
    <SelectControl
      id="schedule-kind"
      triggerClassName="w-full"
      value={kind}
      disabled={busy}
      onValueChange={(value): void => updateDraft({ kind: value as ScheduleRecord['kind'] })}
      options={(Object.keys(kinds) as ScheduleRecord['kind'][]).filter((value) => !locked || value !== 'after').map((value) => ({ value, label: kinds[value] }))}
    />
  </Field>
)

const ScheduleSecondsField = ({ kind, seconds, busy, updateDraft }: { kind: ScheduleRecord['kind']; seconds: number; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-seconds">{kind === 'after' ? '延时秒数' : '间隔秒数（至少 60）'}</FieldLabel>
    <Input
      id="schedule-seconds"
      type="number"
      min={kind === 'every' ? 60 : 1}
      step={1}
      value={seconds}
      onChange={(event): void => updateDraft({ seconds: event.target.valueAsNumber })}
      required
      disabled={busy}
    />
  </Field>
)

const ScheduleAtField = ({ at, busy, updateDraft }: { at: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-at">当地日期与时间</FieldLabel>
    <Input id="schedule-at" type="datetime-local" step="0.001" value={at} onChange={(event): void => updateDraft({ at: event.target.value })} required disabled={busy} />
  </Field>
)

const ScheduleRruleStartField = ({ at, busy, updateDraft }: { at: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-rrule-start">起始当地日期与时间</FieldLabel>
    <Input id="schedule-rrule-start" type="datetime-local" step="0.001" value={at} onChange={(event): void => updateDraft({ at: event.target.value })} required disabled={busy} />
  </Field>
)

const ScheduleTimeField = ({ time, busy, updateDraft }: { time: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-time">当地时间</FieldLabel>
    <Input id="schedule-time" type="time" step="0.001" value={time} onChange={(event): void => updateDraft({ time: event.target.value })} required disabled={busy} />
  </Field>
)

const ScheduleWeekdayField = ({ weekdays, busy, updateDraft }: { weekdays: number[]; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <FieldSet>
    <FieldLegend>星期</FieldLegend>
    <div className="flex flex-wrap gap-x-4 gap-y-3">
      {['一', '二', '三', '四', '五', '六', '日'].map((label, index) => (
        <label key={label} className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={weekdays.includes(index + 1)}
            disabled={busy}
            onCheckedChange={(checked): void => updateDraft((state) => ({ weekdays: checked ? [...state.weekdays, index + 1].sort() : state.weekdays.filter((day) => day !== index + 1) }))}
          />
          周{label}
        </label>
      ))}
    </div>
  </FieldSet>
)

const ScheduleCronField = ({ expression, busy, updateDraft }: { expression: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-cron">Cron（分钟 小时 日 月 星期）</FieldLabel>
    <Input id="schedule-cron" value={expression} maxLength={256} onChange={(event): void => updateDraft({ expression: event.target.value })} required disabled={busy} />
  </Field>
)

const ScheduleRruleField = ({ expression, busy, updateDraft }: { expression: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-rrule">RRULE 表达式</FieldLabel>
    <Input
      id="schedule-rrule"
      value={expression}
      maxLength={512}
      placeholder="FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9;BYMINUTE=0"
      onChange={(event): void => updateDraft({ rruleExpression: event.target.value })}
      required
      disabled={busy}
    />
    <p className="text-muted-foreground text-xs">支持 FREQ=HOURLY/DAILY/WEEKLY/MONTHLY/YEARLY 及 INTERVAL、BYDAY、BYMONTHDAY、BYMONTH、BYHOUR、BYMINUTE、COUNT、UNTIL、WKST；不支持分钟以下频率。</p>
  </Field>
)

const ScheduleZoneField = ({ zone, busy, updateDraft }: { zone: string; busy: boolean; updateDraft: DraftChange }): ReactElement => (
  <Field>
    <FieldLabel htmlFor="schedule-zone">时区（UTC 或 IANA 名称）</FieldLabel>
    <Input id="schedule-zone" value={zone} onChange={(event): void => updateDraft({ zone: event.target.value })} placeholder="Asia/Shanghai" required disabled={busy} />
  </Field>
)

/** Kind selector plus every rule-specific field in the same order as the form. */
export const ScheduleRuleFields = ({
  kind,
  seconds,
  at,
  time,
  weekdays,
  expression,
  rruleExpression,
  zone,
  locked,
  busy,
  updateDraft,
}: {
  kind: ScheduleRecord['kind']
  seconds: number
  at: string
  time: string
  weekdays: number[]
  expression: string
  rruleExpression: string
  zone: string
  locked: boolean
  busy: boolean
  updateDraft: DraftChange
}): ReactElement => (
  <>
    {!locked ? (
      <div role="group" aria-label="快捷预设" className="flex flex-wrap gap-2">
        {schedulePresets.map((preset) => (
          <Button key={preset.id} type="button" size="sm" variant="outline" disabled={busy} onClick={() => updateDraft(preset.apply)}>
            {preset.label}
          </Button>
        ))}
      </div>
    ) : null}
    <ScheduleKindField kind={kind} locked={locked} busy={busy} updateDraft={updateDraft} />
    {kind === 'after' || kind === 'every' ? <ScheduleSecondsField kind={kind} seconds={seconds} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'at' ? <ScheduleAtField at={at} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'daily' || kind === 'weekly' ? <ScheduleTimeField time={time} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'weekly' ? <ScheduleWeekdayField weekdays={weekdays} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'cron' ? <ScheduleCronField expression={expression} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'rrule' ? <ScheduleRruleField expression={rruleExpression} busy={busy} updateDraft={updateDraft} /> : null}
    {kind === 'rrule' ? <ScheduleRruleStartField at={at} busy={busy} updateDraft={updateDraft} /> : null}
    {kind !== 'after' && kind !== 'every' ? <ScheduleZoneField zone={zone} busy={busy} updateDraft={updateDraft} /> : null}
  </>
)

/** Optional scheduling policy fields rendered inside a collapsed secondary disclosure. */
export const SchedulePolicyFields = ({
  targetKind,
  jitterSeconds,
  expiresAt,
  maxRuns,
  overlap,
  retryMaxRetries,
  retryBackoffSeconds,
  policyError,
  busy,
  updateDraft,
}: {
  targetKind: ScheduleDraft['targetKind']
  jitterSeconds: string
  expiresAt: string
  maxRuns: string
  overlap: 'skip' | 'parallel'
  retryMaxRetries: string
  retryBackoffSeconds: string
  policyError: string
  busy: boolean
  updateDraft: DraftChange
}): ReactElement => (
  <>
    {policyError ? (
      <p role="alert" className="text-destructive text-sm">
        {policyError}
      </p>
    ) : null}
    <p className="text-muted-foreground text-xs font-medium">高级选项</p>
    <Disclosure summary="调度策略（可选）" triggerClassName="cursor-pointer text-sm font-medium">
      <div className="mt-3 grid gap-4">
        <Field>
          <FieldLabel htmlFor="schedule-policy-jitter">随机延迟秒数（0-3600，可留空）</FieldLabel>
          <Input
            id="schedule-policy-jitter"
            type="number"
            min={0}
            max={3600}
            step={1}
            value={jitterSeconds}
            disabled={busy}
            placeholder="0-3600"
            onChange={(event): void => updateDraft({ policyJitterSeconds: event.target.value })}
          />
          <p className="text-muted-foreground text-xs">按日程 ID 与 occurrence 确定性计算固定延迟，每次执行不会随机漂移。</p>
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-policy-expires">过期时间（本机时区，可留空）</FieldLabel>
          <Input id="schedule-policy-expires" type="datetime-local" step="0.001" value={expiresAt} disabled={busy} onChange={(event): void => updateDraft({ policyExpiresAt: event.target.value })} />
          <p className="text-muted-foreground text-xs">提交时转换并保存为 UTC 时间；过期后不再自动执行。</p>
        </Field>
        <Field>
          <FieldLabel htmlFor="schedule-policy-max-runs">最大自动执行次数（1-1000000，可留空）</FieldLabel>
          <Input
            id="schedule-policy-max-runs"
            type="number"
            min={1}
            max={1_000_000}
            step={1}
            value={maxRuns}
            disabled={busy}
            placeholder="1-1000000"
            onChange={(event): void => updateDraft({ policyMaxRuns: event.target.value })}
          />
        </Field>
        {targetKind === 'new-session' ? (
          <Field>
            <FieldLabel htmlFor="schedule-policy-overlap">重叠策略</FieldLabel>
            <SelectControl
              id="schedule-policy-overlap"
              triggerClassName="w-full"
              value={overlap}
              disabled={busy}
              onValueChange={(value): void => updateDraft({ policyOverlap: value === 'parallel' ? 'parallel' : 'skip' })}
              options={[
                { value: 'skip', label: '跳过（默认）' },
                { value: 'parallel', label: '允许并行' },
              ]}
            />
          </Field>
        ) : null}
        {targetKind !== 'command' && targetKind !== 'script' ? (
          <>
            <Field>
              <FieldLabel htmlFor="schedule-policy-retry-max">最多重试次数（0-5，可留空）</FieldLabel>
              <Input
                id="schedule-policy-retry-max"
                type="number"
                min={0}
                max={5}
                step={1}
                value={retryMaxRetries}
                disabled={busy}
                placeholder="0-5"
                onChange={(event): void => updateDraft({ policyRetryMaxRetries: event.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="schedule-policy-retry-backoff">重试退避秒数（30-86400，可留空）</FieldLabel>
              <Input
                id="schedule-policy-retry-backoff"
                type="number"
                min={30}
                max={86400}
                step={1}
                value={retryBackoffSeconds}
                disabled={busy}
                placeholder="30-86400"
                onChange={(event): void => updateDraft({ policyRetryBackoffSeconds: event.target.value })}
              />
              <p className="text-muted-foreground text-xs">重试次数与退避秒数需同时填写；退避后等待重试期间日程保持启用。</p>
            </Field>
          </>
        ) : null}
      </div>
    </Disclosure>
  </>
)

/** Next three occurrences with both schedule-zone and local timezone renderings. */
export const SchedulePreviewStatus = ({ preview, zone }: { preview: SchedulePreview; zone: string }): ReactElement => (
  <p role="status" className="text-muted-foreground text-xs">
    {preview.error ? (
      preview.error
    ) : (
      <>
        {preview.relative ? (
          <>
            {preview.relative}
            {preview.occurrences.length ? <br /> : null}
          </>
        ) : null}
        {preview.occurrences[0] ? (
          <>
            {preview.relative ? '预计执行：' : '预计下次：'}
            <time dateTime={preview.occurrences[0]}>{timeText(preview.occurrences[0], zone)}</time>（日程时区 {zone}）<br />
            本机时间：{timeText(preview.occurrences[0])}
            {preview.occurrences.length > 1 ? (
              <>
                <br />
                未来 {preview.occurrences.length} 次（后续 {preview.occurrences.length - 1} 次）：
                {preview.occurrences.slice(1).map((at, index) => (
                  <span key={at}>
                    {index ? ' · ' : ''}
                    <time dateTime={at}>{timeText(at, zone)}</time>
                  </span>
                ))}
              </>
            ) : null}
          </>
        ) : null}
      </>
    )}
  </p>
)
