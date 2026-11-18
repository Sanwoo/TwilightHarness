import { type LocalSnapshot } from '@workspace/shared/shell'
import { defaultExecutionSettings, isValidExecutionSettings, permissionPresets, type ApprovalPolicy, type PermissionPreset } from '@workspace/shared/tasks'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { useState, type ReactElement } from 'react'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'

interface ExecutionDraft {
  revision: number
  values: { maxActiveSubagents: string; maxDepth: string }
  allowParallelInProgress: boolean
  questionMode: 'legacy' | 'timed'
  timeout: string
  permissionPreset: PermissionPreset
  approvalPolicy: ApprovalPolicy
}
const executionDrafts = createSessionDraft<ExecutionDraft>()

export const ExecutionSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const draft = executionDrafts.useDraft(snapshot, 'execution', {
    revision: snapshot.executionSettings.revision,
    values: { maxActiveSubagents: String(snapshot.executionSettings.settings.maxActiveSubagents), maxDepth: String(snapshot.executionSettings.settings.maxDepth) },
    allowParallelInProgress: snapshot.executionSettings.settings.allowParallelInProgress ?? true,
    questionMode: snapshot.executionSettings.settings.userQuestions?.mode ?? 'legacy',
    timeout: String(snapshot.executionSettings.settings.userQuestions?.timeout ?? 120),
    permissionPreset: snapshot.executionSettings.settings.permissionPreset ?? 'workspace-write',
    approvalPolicy: snapshot.executionSettings.settings.approvalPolicy ?? permissionPresets[snapshot.executionSettings.settings.permissionPreset ?? 'workspace-write'].approval,
  })
  const { values, allowParallelInProgress, questionMode, timeout, permissionPreset, approvalPolicy } = draft.value
  const conflict = draft.edited && draft.value.revision !== snapshot.executionSettings.revision
  const setValues = (update: (values: ExecutionDraft['values']) => ExecutionDraft['values']): void => draft.change((current) => ({ values: update(current.values) }))
  const setAllowParallelInProgress = (allowParallelInProgress: boolean): void => draft.change({ allowParallelInProgress })
  const setQuestionMode = (questionMode: ExecutionDraft['questionMode']): void => draft.change({ questionMode })
  const setTimeoutValue = (timeout: string): void => draft.change({ timeout })
  const setPermissionPreset = (permissionPreset: PermissionPreset): void => draft.change({ permissionPreset })
  const setApprovalPolicy = (approvalPolicy: ApprovalPolicy): void => draft.change({ approvalPolicy })
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const settings = {
    ...snapshot.executionSettings.settings,
    maxActiveSubagents: Number(values.maxActiveSubagents),
    maxDepth: Number(values.maxDepth),
    userQuestions: { mode: questionMode, timeout: Number(timeout) },
    permissionPreset,
    approvalPolicy,
    allowParallelInProgress,
  }
  const valid = values.maxActiveSubagents.trim() !== '' && values.maxDepth.trim() !== '' && isValidExecutionSettings(settings)
  const save = async (): Promise<void> => {
    setSaving(true)
    setMessage('')
    try {
      await window.harness!.saveExecutionSettings({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: draft.value.revision, settings })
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
  return (
    <FieldSet>
      <FieldLegend>执行设置</FieldLegend>
      {conflict ? <DraftConflict disabled={busy || saving} reload={() => draft.reset()} rebase={() => draft.change({ revision: snapshot.executionSettings.revision })} /> : null}
      <FieldDescription>每个根任务独立使用活跃名额，嵌套后代共享。任务历史数量不受此设置限制。</FieldDescription>
      <FieldGroup>
        <Field orientation="horizontal">
          <Checkbox
            id="todo-parallel"
            aria-describedby="todo-parallel-description"
            checked={allowParallelInProgress}
            disabled={busy || saving}
            onCheckedChange={(checked): void => setAllowParallelInProgress(checked === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor="todo-parallel">允许多项待办同时进行</FieldLabel>
            <FieldDescription id="todo-parallel-description">关闭后，执行清单最多一项处于进行中。后续启动生效。</FieldDescription>
          </FieldContent>
        </Field>
        <Field>
          <FieldLabel htmlFor="permission-preset">新会话权限预设</FieldLabel>
          <Select
            value={permissionPreset}
            disabled={busy || saving}
            onValueChange={(value): void => {
              if (value !== 'read-only' && value !== 'workspace-write' && value !== 'danger-full-access') return
              setPermissionPreset(value)
              setApprovalPolicy(permissionPresets[value].approval)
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
          <FieldDescription>预设不扩大项目授权。需额外审批的操作仍受以下策略约束。</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="default-approval-policy">新会话审批策略</FieldLabel>
          <Select value={approvalPolicy} disabled={busy || saving} onValueChange={(value): void => setApprovalPolicy(value === 'never' ? 'never' : 'ask')}>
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
        {(
          [
            { key: 'maxActiveSubagents', label: '活跃子代理上限', minimum: 1 },
            { key: 'maxDepth', label: '最大委派深度', minimum: 0 },
          ] satisfies { key: keyof typeof values; label: string; minimum: number }[]
        ).map(({ key, label, minimum }) => (
          <Field key={key}>
            <FieldLabel htmlFor={`execution-${key}`}>{label}</FieldLabel>
            <Input
              id={`execution-${key}`}
              type="number"
              min={minimum}
              max={Number.MAX_SAFE_INTEGER}
              step={1}
              value={values[key]}
              aria-invalid={values[key].trim() === '' || !Number.isSafeInteger(settings[key]) || settings[key] < minimum}
              disabled={busy || saving}
              onChange={(event): void => setValues((saved) => ({ ...saved, [key]: event.target.value }))}
            />
            <Button type="button" variant="ghost" size="sm" disabled={busy || saving} onClick={(): void => setValues((saved) => ({ ...saved, [key]: String(defaultExecutionSettings()[key]) }))}>
              恢复默认值
            </Button>
          </Field>
        ))}
        <Field>
          <FieldLabel htmlFor="question-wait-mode">问答等待</FieldLabel>
          <Select value={questionMode} disabled={busy || saving} onValueChange={(mode): void => setQuestionMode(mode === 'timed' ? 'timed' : 'legacy')}>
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
          <Field>
            <FieldLabel htmlFor="question-timeout">默认等待秒数</FieldLabel>
            <Input id="question-timeout" type="number" min={-1} max={2_147_483} step={1} value={timeout} disabled={busy || saving} onChange={(event): void => setTimeoutValue(event.target.value)} />
            <FieldDescription>正整数；-1 表示持续等待。超时不会选择默认答案。正文评审始终等待提交。</FieldDescription>
          </Field>
        ) : null}
        <Button
          type="button"
          disabled={busy || saving || conflict || !valid}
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
