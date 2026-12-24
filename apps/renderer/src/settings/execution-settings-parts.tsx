/**
 * Module: renderer/settings/execution-settings-parts
 * Responsibility: presentational execution policy, question waiting and advanced concurrency fields.
 * Boundary: controlled fields only; draft ownership and saving stay in the controller hook.
 */
import type { ReactElement } from 'react'
import { defaultExecutionSettings, permissionPresets, type ApprovalPolicy, type ExecutionSettings, type PermissionPreset } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/components/select'
import type { ExecutionDraft } from './execution-settings-state.ts'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsSwitchRow } from './settings-feedback.tsx'

interface ExecutionPolicyFieldsProps {
  permissionPreset: PermissionPreset
  approvalPolicy: ApprovalPolicy
  disabled: boolean
  onPermissionPresetChange: (value: PermissionPreset) => void
  onApprovalPolicyChange: (value: ApprovalPolicy) => void
}

/** New-session permission preset and approval policy controls. */
export const ExecutionPolicyFields = ({ permissionPreset, approvalPolicy, disabled, onPermissionPresetChange, onApprovalPolicyChange }: ExecutionPolicyFieldsProps): ReactElement => (
  <div className="settings-field-grid">
    <Field className="settings-field">
      <FieldLabel htmlFor="permission-preset">权限预设</FieldLabel>
      <SelectControl
        id="permission-preset"
        value={permissionPreset}
        disabled={disabled}
        options={[
          { value: 'read-only', label: 'read-only · 需要时询问' },
          { value: 'workspace-write', label: 'workspace-write · 需要时询问' },
          { value: 'danger-full-access', label: 'danger-full-access · 不询问' },
        ]}
        onValueChange={(value): void => {
          if (value !== 'read-only' && value !== 'workspace-write' && value !== 'danger-full-access') return
          onPermissionPresetChange(value)
          onApprovalPolicyChange(permissionPresets[value].approval)
        }}
      />
      <FieldDescription>预设不扩大项目授权。需额外审批的操作仍受审批策略约束。</FieldDescription>
    </Field>
    <Field className="settings-field">
      <FieldLabel htmlFor="default-approval-policy">审批策略</FieldLabel>
      <SelectControl
        id="default-approval-policy"
        value={approvalPolicy}
        disabled={disabled}
        onValueChange={(value): void => onApprovalPolicyChange(value === 'never' ? 'never' : 'ask')}
        options={[
          { value: 'ask', label: 'ask · 需要时询问' },
          { value: 'never', label: 'never · 拒绝审批请求' },
        ]}
      />
    </Field>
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
        description="关闭时持续等待回答（默认）。开启后等待指定秒数，超时不会选择默认答案；正文评审始终等待提交。"
        descriptionId="question-timed-description"
        checked={questionTimed}
        disabled={disabled}
        onChange={onQuestionTimedChange}
      />
      {questionTimed ? (
        <Field className="settings-field" data-invalid={timeoutInvalid}>
          <FieldLabel htmlFor="question-timeout">默认等待秒数</FieldLabel>
          <Input
            id="question-timeout"
            type="number"
            min={1}
            max={2_147_483}
            step={1}
            value={timeout}
            disabled={disabled}
            aria-invalid={timeoutInvalid}
            aria-describedby={timeoutInvalid ? 'question-timeout-error' : undefined}
            onChange={(event): void => onTimeoutChange(event.target.value)}
          />
          {timeoutInvalid ? <FieldError id="question-timeout-error">请输入 1–2147483 之间的整数秒。</FieldError> : null}
        </Field>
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

/** Bounded subagent concurrency and delegation depth inputs with per-field defaults. */
export const ExecutionLimitsFields = ({ values, settings, disabled, onValuesChange }: ExecutionLimitsFieldsProps): ReactElement => (
  <>
    {limitFields.map(({ key, label, minimum }) => (
      <Field key={key} className="settings-field">
        <div className="settings-field-label-row">
          <FieldLabel htmlFor={`execution-${key}`}>{label}</FieldLabel>
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={(): void => onValuesChange((saved) => ({ ...saved, [key]: String(defaultExecutionSettings()[key]) }))}>
            恢复默认值
          </Button>
        </div>
        <Input
          id={`execution-${key}`}
          type="number"
          min={minimum}
          max={Number.MAX_SAFE_INTEGER}
          step={1}
          value={values[key]}
          aria-invalid={values[key].trim() === '' || !Number.isSafeInteger(settings[key]) || settings[key] < minimum}
          disabled={disabled}
          onChange={(event): void => onValuesChange((saved) => ({ ...saved, [key]: event.target.value }))}
        />
      </Field>
    ))}
  </>
)

interface ExecutionAdvancedFieldsProps extends ExecutionLimitsFieldsProps {
  allowParallelInProgress: boolean
  onAllowParallelChange: (value: boolean) => void
}

/** Collapsed engine concurrency controls with cost warning and explicit defaults. */
export const ExecutionAdvancedFields = ({ values, settings, allowParallelInProgress, disabled, onValuesChange, onAllowParallelChange }: ExecutionAdvancedFieldsProps): ReactElement => (
  <SettingsDetails summary="高级选项">
    <div className="settings-field-grid">
      <ExecutionLimitsFields values={values} settings={settings} disabled={disabled} onValuesChange={onValuesChange} />
    </div>
    <SettingsSwitchRow
      id="todo-parallel"
      label="允许多项待办同时进行"
      description="关闭后，执行清单最多一项处于进行中。后续启动生效。"
      descriptionId="todo-parallel-description"
      checked={allowParallelInProgress}
      disabled={disabled}
      onChange={onAllowParallelChange}
    />
    <p className="settings-status-line">提高活跃子代理或嵌套深度会增加并行模型调用、token 消耗与费用。每个根任务独立使用活跃名额，嵌套后代共享；任务历史数量不受此设置限制。</p>
  </SettingsDetails>
)
