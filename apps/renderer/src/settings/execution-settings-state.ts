/**
 * Module: renderer/settings/execution-settings-state
 * Responsibility: session draft synchronization, validation and save controller for execution settings.
 * Boundary: owns form draft and IPC save state; presentation stays in execution-settings-parts.
 */
import { useMemo, useState } from 'react'
import type { LocalSnapshot } from '@workspace/shared/shell'
import {
  defaultExecutionSettings,
  defaultUserQuestionTimeoutSeconds,
  isValidExecutionSettings,
  permissionPresets,
  type ApprovalPolicy,
  type ExecutionSettings,
  type PermissionPreset,
} from '@workspace/shared/tasks'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'
import { createSessionDraft, type Draft } from '../app/session-draft.ts'
import { desktopClient } from '../app/clients/settings.ts'

/** Editable execution settings fields retained across panel re-renders for one profile scope. */
export interface ExecutionDraft {
  revision: number
  values: { maxActiveSubagents: string; maxDepth: string }
  allowParallelInProgress: boolean
  questionTimed: boolean
  timeout: string
  permissionPreset: PermissionPreset
  approvalPolicy: ApprovalPolicy
}

/** State, derived validation and save action returned by the execution settings controller hook. */
export interface ExecutionSettingsController {
  draft: Draft<ExecutionDraft>
  conflict: boolean
  settings: ExecutionSettings
  valid: boolean
  saving: boolean
  message: string
  save: () => Promise<void>
  setValues: (update: (values: ExecutionDraft['values']) => ExecutionDraft['values']) => void
  setAllowParallelInProgress: (value: boolean) => void
  setQuestionTimed: (value: boolean) => void
  setTimeoutValue: (value: string) => void
  setPermissionPreset: (value: PermissionPreset) => void
  setApprovalPolicy: (value: ApprovalPolicy) => void
}

const executionDrafts = createSessionDraft<ExecutionDraft>()

const initialExecutionDraft = (snapshot: LocalSnapshot): ExecutionDraft => {
  const saved = snapshot.executionSettings.settings
  const defaults = defaultExecutionSettings()
  const permissionPreset = saved.permissionPreset ?? 'workspace-write'
  const savedTimeout = saved.userQuestions?.timeout
  return {
    revision: snapshot.executionSettings.revision,
    values: { maxActiveSubagents: String(saved.maxActiveSubagents), maxDepth: String(saved.maxDepth) },
    allowParallelInProgress: saved.allowParallelInProgress ?? defaults.allowParallelInProgress ?? true,
    questionTimed: saved.userQuestions?.mode === 'timed' && saved.userQuestions.timeout !== -1,
    timeout: String(savedTimeout !== undefined && savedTimeout > 0 ? savedTimeout : defaultUserQuestionTimeoutSeconds),
    permissionPreset,
    approvalPolicy: saved.approvalPolicy ?? permissionPresets[permissionPreset].approval,
  }
}

/** Synchronize execution settings edits with the confirmed snapshot and save them through IPC. */
export const useExecutionSettingsController = (snapshot: LocalSnapshot): ExecutionSettingsController => {
  const initialDraft = useMemo(() => initialExecutionDraft(snapshot), [snapshot])
  const draft = executionDrafts.useDraft(snapshot, 'execution', initialDraft)
  const { values, allowParallelInProgress, questionTimed, timeout, permissionPreset, approvalPolicy } = draft.value
  const conflict = draft.edited && draft.value.revision !== snapshot.executionSettings.revision
  const setValues = (update: (values: ExecutionDraft['values']) => ExecutionDraft['values']): void => draft.change((current) => ({ values: update(current.values) }))
  const setAllowParallelInProgress = (value: boolean): void => draft.change({ allowParallelInProgress: value })
  const setQuestionTimed = (value: boolean): void => draft.change({ questionTimed: value })
  const setTimeoutValue = (value: string): void => draft.change({ timeout: value })
  const setPermissionPreset = (value: PermissionPreset): void => draft.change({ permissionPreset: value })
  const setApprovalPolicy = (value: ApprovalPolicy): void => draft.change({ approvalPolicy: value })
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const settings: ExecutionSettings = {
    ...snapshot.executionSettings.settings,
    maxActiveSubagents: Number(values.maxActiveSubagents),
    maxDepth: Number(values.maxDepth),
    userQuestions: questionTimed ? { mode: 'timed', timeout: Number(timeout) } : { mode: 'legacy' },
    permissionPreset,
    approvalPolicy,
    allowParallelInProgress,
  }
  const valid = values.maxActiveSubagents.trim() !== '' && values.maxDepth.trim() !== '' && (!questionTimed || timeout.trim() !== '') && isValidExecutionSettings(settings)
  const save = async (): Promise<void> => {
    setSaving(true)
    setMessage('')
    try {
      await desktopClient.saveExecutionSettings({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: draft.value.revision, settings })
      if (useLocalView.getState().snapshot?.scopeId !== snapshot.scopeId || useLocalView.getState().snapshot?.generation !== snapshot.generation) return
      await refreshLocalView()
      draft.reset(draft.value)
      setMessage('已保存；用于后续启动，不中断正在执行的代理。')
    } catch {
      setMessage('保存未确认，请重新读取设置后重试。')
    } finally {
      setSaving(false)
    }
  }
  return {
    draft,
    conflict,
    settings,
    valid,
    saving,
    message,
    save,
    setValues,
    setAllowParallelInProgress,
    setQuestionTimed,
    setTimeoutValue,
    setPermissionPreset,
    setApprovalPolicy,
  }
}
