/**
 * Module: renderer/settings/execution-settings-parts
 * Responsibility: presentational permission preset, question waiting and advanced execution fields.
 * Boundary: controlled fields only; draft ownership and saving stay in the controller hook.
 */
import type { ReactElement } from 'react'
import { defaultExecutionSettings, permissionPresets, type ApprovalPolicy, type ExecutionSettings, type PermissionPreset } from '@workspace/shared/tasks'
import { FieldError } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/composites/select-control'
import type { ExecutionDraft } from './execution-settings-state.ts'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsSwitchRow, SettingsTextButton } from './settings-feedback.tsx'

const permissionPresetCopy: Record<PermissionPreset, { label: string; description: string }> = {
  'read-only': { label: '只读', description: '仅可读取已授权目录；默认需要时询问。' },
  'workspace-write': { label: '工作区可写', description: '可修改已授权工作区；默认需要时询问。' },
  'danger-full-access': { label: '完全访问', description: '不受工作区沙箱限制；默认不询问，保存时需系统原生确认。' },
}

const permissionPresetOptions = (Object.keys(permissionPresetCopy) as PermissionPreset[]).map((value) => ({ value, label: permissionPresetCopy[value].label }))

const approvalPolicyCopy: Record<ApprovalPolicy, string> = {
  ask: '需要审批的操作会请求本机确认。',
  never: '需要审批的操作直接拒绝，不弹出确认；保存时需系统原生确认。',
}

interface ExecutionPermissionFieldProps {
  permissionPreset: PermissionPreset
  disabled: boolean
  onPermissionPresetChange: (value: PermissionPreset) => void
  onApprovalPolicyChange: (value: ApprovalPolicy) => void
}

/** Permission preset row with a human-readable description and high-risk marker. */
export const ExecutionPermissionField = ({ permissionPreset, disabled, onPermissionPresetChange, onApprovalPolicyChange }: ExecutionPermissionFieldProps): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name" id="permission-preset-label">
        权限预设
        {permissionPreset === 'danger-full-access' ? <span className="settings-tag is-danger">高风险</span> : null}
      </span>
      <span className="settings-item-desc">{permissionPresetCopy[permissionPreset].description}</span>
    </span>
    <SelectControl
      id="permission-preset"
      ariaLabel="权限预设"
      triggerClassName="settings-row-select"
      value={permissionPreset}
      disabled={disabled}
      options={permissionPresetOptions}
      onValueChange={(value): void => {
        if (value !== 'read-only' && value !== 'workspace-write' && value !== 'danger-full-access') return
        onPermissionPresetChange(value)
        onApprovalPolicyChange(permissionPresets[value].approval)
      }}
    />
  </div>
)

interface ExecutionApprovalFieldProps {
  approvalPolicy: ApprovalPolicy
  disabled: boolean
  onApprovalPolicyChange: (value: ApprovalPolicy) => void
}

/** Independent approval override, shown under advanced options so it does not compete with the preset. */
const ExecutionApprovalField = ({ approvalPolicy, disabled, onApprovalPolicyChange }: ExecutionApprovalFieldProps): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name" id="default-approval-policy-label">
        审批策略
      </span>
      <span className="settings-item-desc">{approvalPolicyCopy[approvalPolicy]}</span>
    </span>
    <SelectControl
      id="default-approval-policy"
      ariaLabel="审批策略"
      triggerClassName="settings-row-select"
      value={approvalPolicy}
      disabled={disabled}
      onValueChange={(value): void => onApprovalPolicyChange(value === 'never' ? 'never' : 'ask')}
      options={[
        { value: 'ask', label: '需要时询问' },
        { value: 'never', label: '不询问，直接拒绝' },
      ]}
    />
  </div>
)

interface ExecutionQuestionFieldsProps {
  questionTimed: boolean
  timeout: string
  disabled: boolean
  onQuestionTimedChange: (value: boolean) => void
  onTimeoutChange: (value: string) => void
}

/** One waiting toggle plus optional timeout seconds; waits indefinitely by default. */
export const ExecutionQuestionFields = ({ questionTimed, timeout, disabled, onQuestionTimedChange, onTimeoutChange }: ExecutionQuestionFieldsProps): ReactElement => {
  const timeoutInvalid = questionTimed && (timeout.trim() === '' || !Number.isInteger(Number(timeout)) || Number(timeout) < 1 || Number(timeout) > 2_147_483)
  return (
    <>
      <SettingsSwitchRow
        id="question-timed"
        label="超时后继续独立工作"
        description="默认持续等待回答。开启后等待指定时间，超时不会自动选择答案；正文评审始终等待提交。"
        descriptionId="question-timed-description"
        checked={questionTimed}
        disabled={disabled}
        onChange={onQuestionTimedChange}
      />
      {questionTimed ? (
        <div className="settings-item-row">
          <span className="settings-item-copy">
            <label className="settings-row-name" htmlFor="question-timeout">
              等待时长
            </label>
            <span className="settings-item-desc" id="question-timeout-description">
              超时后模型继续处理独立任务，仍可稍后回答。
            </span>
          </span>
          <span className="settings-row-input-group">
            <Input
              id="question-timeout"
              className="settings-row-input"
              type="number"
              min={1}
              max={2_147_483}
              step={1}
              value={timeout}
              disabled={disabled}
              aria-invalid={timeoutInvalid}
              aria-describedby={timeoutInvalid ? 'question-timeout-error' : 'question-timeout-description'}
              onChange={(event): void => onTimeoutChange(event.target.value)}
            />
            <span>秒</span>
          </span>
        </div>
      ) : null}
      {timeoutInvalid ? (
        <FieldError id="question-timeout-error" className="settings-row-error">
          请输入 1–2147483 之间的整数秒。
        </FieldError>
      ) : null}
    </>
  )
}

interface ExecutionLimitsFieldsProps {
  values: ExecutionDraft['values']
  settings: ExecutionSettings
  disabled: boolean
  onValuesChange: (update: (values: ExecutionDraft['values']) => ExecutionDraft['values']) => void
}

const limitFields = [
  { key: 'maxActiveSubagents', label: '最大活跃子代理', minimum: 1 },
  { key: 'maxDepth', label: '最大嵌套深度', minimum: 0 },
] satisfies { key: keyof ExecutionDraft['values']; label: string; minimum: number }[]

/** Bounded subagent concurrency and delegation depth rows with defaults in their descriptions. */
const ExecutionLimitsFields = ({ values, settings, disabled, onValuesChange }: ExecutionLimitsFieldsProps): ReactElement => {
  const defaults = defaultExecutionSettings()
  const descriptions: Record<keyof ExecutionDraft['values'], string> = {
    maxActiveSubagents: `每个根任务独立计算；默认 ${defaults.maxActiveSubagents}。`,
    maxDepth: `限制子代理继续委派的层级；默认 ${defaults.maxDepth}。`,
  }
  return (
    <>
      {limitFields.map(({ key, label, minimum }) => (
        <div key={key} className="settings-item-row">
          <span className="settings-item-copy">
            <label className="settings-row-name" htmlFor={`execution-${key}`}>
              {label}
            </label>
            <span className="settings-item-desc">{descriptions[key]}</span>
          </span>
          <span className="settings-row-input-group">
            <Input
              id={`execution-${key}`}
              className="settings-row-input"
              type="number"
              min={minimum}
              max={Number.MAX_SAFE_INTEGER}
              step={1}
              value={values[key]}
              aria-invalid={values[key].trim() === '' || !Number.isSafeInteger(settings[key]) || settings[key] < minimum}
              disabled={disabled}
              onChange={(event): void => onValuesChange((saved) => ({ ...saved, [key]: event.target.value }))}
            />
          </span>
        </div>
      ))}
    </>
  )
}

interface ExecutionAdvancedFieldsProps extends ExecutionLimitsFieldsProps {
  allowParallelInProgress: boolean
  approvalPolicy: ApprovalPolicy
  permissionPreset: PermissionPreset
  onAllowParallelChange: (value: boolean) => void
  onApprovalPolicyChange: (value: ApprovalPolicy) => void
}

/** Collapsed engine concurrency controls with cost warning and explicit defaults. */
export const ExecutionAdvancedFields = ({
  values,
  settings,
  allowParallelInProgress,
  approvalPolicy,
  permissionPreset,
  disabled,
  onValuesChange,
  onAllowParallelChange,
  onApprovalPolicyChange,
}: ExecutionAdvancedFieldsProps): ReactElement => {
  const defaults = defaultExecutionSettings()
  const resetDefaults = (): void => {
    onValuesChange(() => ({ maxActiveSubagents: String(defaults.maxActiveSubagents), maxDepth: String(defaults.maxDepth) }))
    onAllowParallelChange(defaults.allowParallelInProgress ?? true)
    onApprovalPolicyChange(permissionPresets[permissionPreset].approval)
  }
  return (
    <SettingsDetails summary="高级选项">
      <ExecutionApprovalField approvalPolicy={approvalPolicy} disabled={disabled} onApprovalPolicyChange={onApprovalPolicyChange} />
      <ExecutionLimitsFields values={values} settings={settings} disabled={disabled} onValuesChange={onValuesChange} />
      <SettingsSwitchRow
        id="todo-parallel"
        label="允许多项待办同时进行"
        description="关闭后，执行清单同时最多一项处于进行中；默认开启。"
        descriptionId="todo-parallel-description"
        checked={allowParallelInProgress}
        disabled={disabled}
        onChange={onAllowParallelChange}
      />
      <div className="settings-inline-actions">
        <SettingsTextButton disabled={disabled} onClick={resetDefaults}>
          恢复默认值
        </SettingsTextButton>
      </div>
      <p className="settings-status-line">提高并发或嵌套深度会增加并行模型调用、token 消耗与费用；每个根任务独立使用活跃名额。</p>
    </SettingsDetails>
  )
}
