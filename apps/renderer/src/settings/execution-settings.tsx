import { type LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useExecutionSettingsController } from './execution-settings-state.ts'
import { ExecutionAdvancedFields, ExecutionPolicyFields, ExecutionQuestionFields } from './execution-settings-parts.tsx'
import { SettingsStatusLine } from './settings-feedback.tsx'

const ExecutionSettingsActions = ({ disabled, conflict, valid, message, save }: { disabled: boolean; conflict: boolean; valid: boolean; message: string; save: () => Promise<void> }): ReactElement => (
  <>
    <div className="settings-form-actions">
      <Button type="button" disabled={disabled || conflict || !valid} onClick={(): void => void save()}>
        保存执行设置
      </Button>
    </div>
    {message ? <SettingsStatusLine>{message}</SettingsStatusLine> : null}
  </>
)

export const ExecutionSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const controller = useExecutionSettingsController(snapshot)
  const { draft, conflict, settings, valid, saving, message, save, setValues, setAllowParallelInProgress, setQuestionTimed, setTimeoutValue, setPermissionPreset, setApprovalPolicy } = controller
  const disabled = busy || saving
  return (
    <>
      {conflict ? (
        <div className="settings-notice">
          <DraftConflict disabled={disabled} reload={() => draft.reset()} rebase={() => draft.change({ revision: snapshot.executionSettings.revision })} />
        </div>
      ) : null}
      <section aria-label="审批" className="settings-section">
        <h3 className="settings-section-title">审批</h3>
        <div className="settings-fields">
          <ExecutionPolicyFields
            permissionPreset={draft.value.permissionPreset}
            approvalPolicy={draft.value.approvalPolicy}
            disabled={disabled}
            onPermissionPresetChange={setPermissionPreset}
            onApprovalPolicyChange={setApprovalPolicy}
          />
        </div>
      </section>
      <section aria-label="提问等待" className="settings-section">
        <h3 className="settings-section-title">提问等待</h3>
        <div className="settings-fields">
          <ExecutionQuestionFields
            questionTimed={draft.value.questionTimed}
            timeout={draft.value.timeout}
            disabled={disabled}
            onQuestionTimedChange={setQuestionTimed}
            onTimeoutChange={setTimeoutValue}
          />
        </div>
      </section>
      <ExecutionAdvancedFields
        values={draft.value.values}
        settings={settings}
        allowParallelInProgress={draft.value.allowParallelInProgress}
        disabled={disabled}
        onValuesChange={setValues}
        onAllowParallelChange={setAllowParallelInProgress}
      />
      <ExecutionSettingsActions disabled={disabled} conflict={conflict} valid={valid} message={message} save={save} />
    </>
  )
}
