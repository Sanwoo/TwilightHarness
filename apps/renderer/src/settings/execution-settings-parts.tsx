/**
 * Module: renderer/settings/execution-settings-parts
 * Responsibility: presentational execution policy, numeric limit and question waiting fields.
 * Boundary: controlled fields only; draft ownership and saving stay in the controller hook.
 */
import type { ReactElement } from 'react'
import { defaultExecutionSettings, permissionPresets, type ApprovalPolicy, type ExecutionSettings, type PermissionPreset } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import type { ExecutionDraft } from './execution-settings-state.ts'

interface ExecutionPolicyFieldsProps {
  allowParallelInProgress: boolean
  permissionPreset: PermissionPreset
  approvalPolicy: ApprovalPolicy
  disabled: boolean
  onAllowParallelChange: (value: boolean) => void
  onPermissionPresetChange: (value: PermissionPreset) => void
  onApprovalPolicyChange: (value: ApprovalPolicy) => void
}

const ExecutionParallelField = ({
  allowParallelInProgress,
  disabled,
  onAllowParallelChange,
}: Pick<ExecutionPolicyFieldsProps, 'allowParallelInProgress' | 'disabled' | 'onAllowParallelChange'>): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <label className="settings-row-name" htmlFor="todo-parallel">
        允许多项待办同时进行
      </label>
      <span className="settings-item-desc" id="todo-parallel-description">
        关闭后，执行清单最多一项处于进行中。后续启动生效。
      </span>
    </span>
    <Checkbox
      id="todo-parallel"
      aria-label="允许多项待办同时进行"
      aria-describedby="todo-parallel-description"
      className="settings-switch"
      checked={allowParallelInProgress}
      disabled={disabled}
      onCheckedChange={(checked): void => onAllowParallelChange(checked === true)}
    />
  </div>
)

/** Parallel todo execution, new-session permission preset and approval policy controls. */
export const ExecutionPolicyFields = ({
  allowParallelInProgress,
  permissionPreset,
  approvalPolicy,
  disabled,
  onAllowParallelChange,
  onPermissionPresetChange,
  onApprovalPolicyChange,
}: ExecutionPolicyFieldsProps): ReactElement => (
  <>
    <div className="settings-field-grid">
      <Field className="settings-field">
        <FieldLabel htmlFor="permission-preset">权限预设</FieldLabel>
        <Select
          value={permissionPreset}
          disabled={disabled}
          onValueChange={(value): void => {
            if (value !== 'read-only' && value !== 'workspace-write' && value !== 'danger-full-access') return
            onPermissionPresetChange(value)
            onApprovalPolicyChange(permissionPresets[value].approval)
          }}
        >
          <SelectTrigger id="permission-preset">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="read-only">read-only · 需要时询问</SelectItem>
              <SelectItem value="workspace-write">workspace-write · 需要时询问</SelectItem>
              <SelectItem value="danger-full-access">danger-full-access · 不询问</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
        <FieldDescription>预设不扩大项目授权。需额外审批的操作仍受审批策略约束。</FieldDescription>
      </Field>
      <Field className="settings-field">
        <FieldLabel htmlFor="default-approval-policy">审批策略</FieldLabel>
        <Select value={approvalPolicy} disabled={disabled} onValueChange={(value): void => onApprovalPolicyChange(value === 'never' ? 'never' : 'ask')}>
          <SelectTrigger id="default-approval-policy">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="ask">ask · 需要时询问</SelectItem>
              <SelectItem value="never">never · 拒绝审批请求</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
    </div>
    <ExecutionParallelField allowParallelInProgress={allowParallelInProgress} disabled={disabled} onAllowParallelChange={onAllowParallelChange} />
  </>
)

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

interface ExecutionQuestionFieldsProps {
  questionMode: ExecutionDraft['questionMode']
  timeout: string
  disabled: boolean
  onQuestionModeChange: (value: ExecutionDraft['questionMode']) => void
  onTimeoutChange: (value: string) => void
}

/** User-question waiting mode and timeout controls. */
export const ExecutionQuestionFields = ({ questionMode, timeout, disabled, onQuestionModeChange, onTimeoutChange }: ExecutionQuestionFieldsProps): ReactElement => (
  <>
    <Field className="settings-field">
      <FieldLabel htmlFor="question-wait-mode">问答等待</FieldLabel>
      <Select value={questionMode} disabled={disabled} onValueChange={(mode): void => onQuestionModeChange(mode === 'timed' ? 'timed' : 'legacy')}>
        <SelectTrigger id="question-wait-mode">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="legacy">等待回答（默认）</SelectItem>
            <SelectItem value="timed">超时后继续独立工作</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
    {questionMode === 'timed' ? (
      <Field className="settings-field">
        <FieldLabel htmlFor="question-timeout">默认等待秒数</FieldLabel>
        <Input id="question-timeout" type="number" min={-1} max={2_147_483} step={1} value={timeout} disabled={disabled} onChange={(event): void => onTimeoutChange(event.target.value)} />
        <FieldDescription>正整数；-1 表示持续等待。超时不会选择默认答案。正文评审始终等待提交。</FieldDescription>
      </Field>
    ) : null}
  </>
)
