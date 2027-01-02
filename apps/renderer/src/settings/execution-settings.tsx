import { type LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useExecutionSettingsController } from './execution-settings-state.ts'
import { ExecutionApprovalField, ExecutionPermissionField } from './execution-settings-parts.tsx'
import { WindowsSandboxSetupSection } from './windows-sandbox-setup.tsx'

const isWindowsClient = (): boolean => navigator.userAgent.includes('Windows')

const ExecutionSettingsActions = ({ disabled, conflict, save }: { disabled: boolean; conflict: boolean; save: () => Promise<void> }): ReactElement => (
  <div className="settings-form-actions is-end">
    <Button type="button" disabled={disabled || conflict} onClick={(): void => void save()}>
      保存
    </Button>
  </div>
)

export const ExecutionSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const controller = useExecutionSettingsController(snapshot)
  const { draft, conflict, saving, save, setPermissionPreset, setApprovalPolicy } = controller
  const disabled = busy || saving
  return (
    <>
      {conflict ? (
        <div className="settings-notice">
          <DraftConflict disabled={disabled} reload={() => draft.reset()} rebase={() => draft.change({ revision: snapshot.executionSettings.revision })} />
        </div>
      ) : null}
      <section aria-label="权限" className="settings-section">
        <h3 className="settings-section-title">权限与审批</h3>
        <div className="settings-fields">
          <ExecutionPermissionField permissionPreset={draft.value.permissionPreset} disabled={disabled} onPermissionPresetChange={setPermissionPreset} />
          <ExecutionApprovalField approvalPolicy={draft.value.approvalPolicy} disabled={disabled} onApprovalPolicyChange={setApprovalPolicy} />
          {isWindowsClient() ? <WindowsSandboxSetupSection /> : null}
        </div>
        {draft.value.permissionPreset === 'danger-full-access' || draft.value.approvalPolicy === 'never' ? <p className="settings-status-line">保存时需系统原生确认</p> : null}
      </section>
      <ExecutionSettingsActions disabled={disabled} conflict={conflict} save={save} />
    </>
  )
}
