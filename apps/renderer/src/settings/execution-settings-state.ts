/**
 * Module: renderer/settings/execution-settings-state
 * Responsibility: session draft synchronization, validation and save controller for execution settings.
 * Boundary: owns form draft and IPC save state; presentation stays in execution-settings-parts.
 */
import { useState } from 'react'
import { toast } from 'sonner'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { defaultExecutionSettings, permissionPresets, type ApprovalPolicy, type ExecutionSettings, type PermissionPreset } from '@workspace/shared/tasks'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { desktopClient } from '../app/clients/settings.ts'
import { settleAsync } from '../app/async-result.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'

/** Editable execution settings fields retained across panel re-renders for one profile scope. */
interface ExecutionDraft {
  revision: number
  permissionPreset: PermissionPreset
  approvalPolicy: ApprovalPolicy
}

/** State, derived validation and save action returned by the execution settings controller hook. */
export interface ExecutionSettingsController {
  draft: Draft<ExecutionDraft>
  conflict: boolean
  settings: ExecutionSettings
  saving: boolean
  save: () => Promise<void>
  setPermissionPreset: (value: PermissionPreset) => void
  setApprovalPolicy: (value: ApprovalPolicy) => void
}

const executionDrafts = createSessionDraft<ExecutionDraft>()
const executionDefaults = defaultExecutionSettings()

const defaultFields: Pick<ExecutionDraft, 'permissionPreset' | 'approvalPolicy'> = {
  permissionPreset: 'workspace-write',
  approvalPolicy: permissionPresets['workspace-write'].approval,
}

const initialExecutionDraft = (snapshot: LocalSnapshot): ExecutionDraft => {
  const saved = snapshot.executionSettings.settings
  const permissionPreset = saved.permissionPreset ?? defaultFields.permissionPreset
  return {
    revision: snapshot.executionSettings.revision,
    permissionPreset,
    approvalPolicy: saved.approvalPolicy ?? permissionPresets[permissionPreset].approval,
  }
}

/** Synchronize execution settings edits with the confirmed snapshot and save them through IPC. */
export const useExecutionSettingsController = (snapshot: LocalSnapshot): ExecutionSettingsController => {
  const initialDraft = initialExecutionDraft(snapshot)
  const draft = executionDrafts.useDraft(snapshot, 'execution', initialDraft)
  const { permissionPreset, approvalPolicy } = draft.value
  const saved = snapshot.executionSettings.settings
  const conflict = draft.edited && draft.value.revision !== snapshot.executionSettings.revision
  const [saving, setSaving] = useState(false)
  const setPermissionPreset = (value: PermissionPreset): void => draft.change({ permissionPreset: value })
  const setApprovalPolicy = (value: ApprovalPolicy): void => draft.change({ approvalPolicy: value })
  const settings: ExecutionSettings = {
    maxActiveSubagents: executionDefaults.maxActiveSubagents,
    maxDepth: executionDefaults.maxDepth,
    permissionPreset,
    approvalPolicy,
    ...(saved.ptc ? { ptc: saved.ptc } : {}),
    ...(saved.browserEnabled !== undefined ? { browserEnabled: saved.browserEnabled } : {}),
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    const outcome = await settleAsync(async () => {
      await desktopClient.saveExecutionSettings({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: draft.value.revision, settings })
      if (useLocalView.getState().snapshot?.scopeId !== snapshot.scopeId || useLocalView.getState().snapshot?.generation !== snapshot.generation) return false
      await refreshLocalView()
      draft.reset(draft.value)
      return true
    })
    setSaving(false)
    if (!outcome.ok) toast.error(`执行设置未保存：${ipcErrorMessage(outcome.error, '请重新读取设置后重试。')}`, { id: 'execution-settings-save' })
    else if (outcome.value) toast.success('已保存；用于后续启动，不中断正在执行的代理。', { id: 'execution-settings-save' })
  }
  return {
    draft,
    conflict,
    settings,
    saving,
    save,
    setPermissionPreset,
    setApprovalPolicy,
  }
}
