import { type LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from '@workspace/ui/components/field'
import type { ReactElement } from 'react'
import { DraftConflict } from '../app/draft-conflict.tsx'
import { useExecutionSettingsController } from './execution-settings-state.ts'
import { ExecutionLimitsFields, ExecutionPolicyFields, ExecutionQuestionFields } from './execution-settings-parts.tsx'

export const ExecutionSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const controller = useExecutionSettingsController(snapshot)
  const { draft, conflict, settings, valid, saving, message, save, setValues, setAllowParallelInProgress, setQuestionMode, setTimeoutValue, setPermissionPreset, setApprovalPolicy } = controller
  const disabled = busy || saving
  return (
    <FieldSet>
      <FieldLegend>执行设置</FieldLegend>
      {conflict ? <DraftConflict disabled={disabled} reload={() => draft.reset()} rebase={() => draft.change({ revision: snapshot.executionSettings.revision })} /> : null}
      <FieldDescription>每个根任务独立使用活跃名额，嵌套后代共享。任务历史数量不受此设置限制。</FieldDescription>
      <FieldGroup>
        <ExecutionPolicyFields
          allowParallelInProgress={draft.value.allowParallelInProgress}
          permissionPreset={draft.value.permissionPreset}
          approvalPolicy={draft.value.approvalPolicy}
          disabled={disabled}
          onAllowParallelChange={setAllowParallelInProgress}
          onPermissionPresetChange={setPermissionPreset}
          onApprovalPolicyChange={setApprovalPolicy}
        />
        <ExecutionLimitsFields values={draft.value.values} settings={settings} disabled={disabled} onValuesChange={setValues} />
        <ExecutionQuestionFields questionMode={draft.value.questionMode} timeout={draft.value.timeout} disabled={disabled} onQuestionModeChange={setQuestionMode} onTimeoutChange={setTimeoutValue} />
        <Button
          type="button"
          disabled={disabled || conflict || !valid}
          onClick={(): void => {
            void save()
          }}
        >
          保存执行设置
        </Button>
        {message ? <p role="status">{message}</p> : null}
      </FieldGroup>
    </FieldSet>
  )
}
