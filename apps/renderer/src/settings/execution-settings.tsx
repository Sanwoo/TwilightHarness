import { type LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useExecutionSettingsController } from './execution-settings-state.ts'
import { ExecutionLimitsFields, ExecutionPolicyFields, ExecutionQuestionFields } from './execution-settings-parts.tsx'

export const ExecutionSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const controller = useExecutionSettingsController(snapshot)
  const { draft, conflict, settings, valid, saving, message, save, setValues, setAllowParallelInProgress, setQuestionMode, setTimeoutValue, setPermissionPreset, setApprovalPolicy } = controller
  const disabled = busy || saving
  return (
    <>
      {conflict ? (
        <div className="settings-notice">
          <DraftConflict disabled={disabled} reload={() => draft.reset()} rebase={() => draft.change({ revision: snapshot.executionSettings.revision })} />
        </div>
      ) : null}
      <section aria-label="审批与并行" className="settings-section">
        <h3 className="settings-section-title">审批与并行</h3>
        <div className="settings-fields">
          <ExecutionPolicyFields
            allowParallelInProgress={draft.value.allowParallelInProgress}
            permissionPreset={draft.value.permissionPreset}
            approvalPolicy={draft.value.approvalPolicy}
            disabled={disabled}
            onAllowParallelChange={setAllowParallelInProgress}
            onPermissionPresetChange={setPermissionPreset}
            onApprovalPolicyChange={setApprovalPolicy}
          />
        </div>
      </section>
      <section aria-label="并发与追问" className="settings-section">
        <h3 className="settings-section-title">并发与追问</h3>
        <div className="settings-fields">
          <div className="settings-field-grid">
            <ExecutionLimitsFields values={draft.value.values} settings={settings} disabled={disabled} onValuesChange={setValues} />
            <ExecutionQuestionFields
              questionMode={draft.value.questionMode}
              timeout={draft.value.timeout}
              disabled={disabled}
              onQuestionModeChange={setQuestionMode}
              onTimeoutChange={setTimeoutValue}
            />
          </div>
          <p className="settings-status-line">每个根任务独立使用活跃名额，嵌套后代共享。任务历史数量不受此设置限制。</p>
        </div>
      </section>
      <div className="settings-form-actions">
        <Button
          type="button"
          disabled={disabled || conflict || !valid}
          onClick={(): void => {
            void save()
          }}
        >
          保存执行设置
        </Button>
      </div>
      {message ? (
        <p role="status" className="settings-status-line">
          {message}
        </p>
      ) : null}
    </>
  )
}
