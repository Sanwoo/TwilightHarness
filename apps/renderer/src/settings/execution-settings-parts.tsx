/**
 * Module: renderer/settings/execution-settings-parts
 * Responsibility: presentational sandbox permission and approval policy fields.
 * Boundary: controlled fields only; draft ownership and saving stay in the controller hook.
 */
import type { ReactElement } from 'react'
import { type ApprovalPolicy, type PermissionPreset } from '@workspace/shared/tasks'
import { SelectControl } from '@workspace/ui/composites/select-control'

const permissionPresetLabels: Record<PermissionPreset, { label: string }> = {
  'read-only': { label: '只读' },
  'workspace-write': { label: '工作区可写' },
  'danger-full-access': { label: '完全访问' },
}

const permissionPresetOptions = (Object.keys(permissionPresetLabels) as PermissionPreset[]).map((value) => ({ value, label: permissionPresetLabels[value].label }))

const approvalPolicyLabels: Record<ApprovalPolicy, string> = {
  ask: '需要时询问',
  never: '不询问，直接拒绝',
}

const approvalPolicyOptions = (Object.keys(approvalPolicyLabels) as ApprovalPolicy[]).map((value) => ({ value, label: approvalPolicyLabels[value] }))

interface ExecutionPermissionFieldProps {
  permissionPreset: PermissionPreset
  disabled: boolean
  onPermissionPresetChange: (value: PermissionPreset) => void
}

/** Sandbox permission row with a high-risk marker; independent from approval. */
export const ExecutionPermissionField = ({ permissionPreset, disabled, onPermissionPresetChange }: ExecutionPermissionFieldProps): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name" id="permission-preset-label">
        沙箱权限
        {permissionPreset === 'danger-full-access' ? <span className="settings-tag is-danger">高风险</span> : null}
      </span>
    </span>
    <SelectControl
      id="permission-preset"
      ariaLabel="沙箱权限"
      triggerClassName="settings-row-select"
      value={permissionPreset}
      disabled={disabled}
      options={permissionPresetOptions}
      onValueChange={(value): void => {
        if (value !== 'read-only' && value !== 'workspace-write' && value !== 'danger-full-access') return
        onPermissionPresetChange(value)
      }}
    />
  </div>
)

interface ExecutionApprovalFieldProps {
  approvalPolicy: ApprovalPolicy
  disabled: boolean
  onApprovalPolicyChange: (value: ApprovalPolicy) => void
}

/** Independent approval policy row shown beside sandbox permission. */
export const ExecutionApprovalField = ({ approvalPolicy, disabled, onApprovalPolicyChange }: ExecutionApprovalFieldProps): ReactElement => (
  <div className="settings-item-row">
    <span className="settings-item-copy">
      <span className="settings-row-name" id="default-approval-policy-label">
        审批策略
      </span>
    </span>
    <SelectControl
      id="default-approval-policy"
      ariaLabel="审批策略"
      triggerClassName="settings-row-select"
      value={approvalPolicy}
      disabled={disabled}
      onValueChange={(value): void => onApprovalPolicyChange(value === 'never' ? 'never' : 'ask')}
      options={approvalPolicyOptions}
    />
  </div>
)
