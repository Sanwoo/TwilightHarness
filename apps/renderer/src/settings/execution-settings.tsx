import { useSetting } from './use-setting.ts'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { Label } from '@workspace/ui/components/label'
import { useState, type ReactElement } from 'react'
import { defaultExecutionSettings, permissionPresets, type LocalSnapshot, type PermissionPreset, type ApprovalPolicy } from '@workspace/contracts'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@workspace/ui/components/select'
import { Field, FieldGroup, FieldLabel, FieldDescription, FieldSet, FieldLegend } from '@workspace/ui/components/field'
import { refreshLocalView, useLocalView } from '../app/local-state.ts'

export const ExecutionSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const [values, setValues] = useState({ maxActiveSubagents: String(snapshot.executionSettings.settings.maxActiveSubagents), maxDepth: String(snapshot.executionSettings.settings.maxDepth) })
  const [saving, setSaving] = useState(false)
  const [allowParallelInProgress, setAllowParallelInProgress] = useState(snapshot.executionSettings.settings.allowParallelInProgress ?? true)
  const [questionMode, setQuestionMode] = useState(snapshot.executionSettings.settings.userQuestions?.mode ?? 'legacy')
  const [timeout, setTimeoutValue] = useState(String(snapshot.executionSettings.settings.userQuestions?.timeout ?? 120))
  const [message, setMessage] = useState('')
  const [permissionPreset, setPermissionPreset] = useState<PermissionPreset>(snapshot.executionSettings.settings.permissionPreset ?? 'workspace-write')
  const [approvalPolicy, setApprovalPolicy] = useState<ApprovalPolicy>(snapshot.executionSettings.settings.approvalPolicy ?? permissionPresets[permissionPreset].approval)
  const settings = {
    ...snapshot.executionSettings.settings,
    maxActiveSubagents: Number(values.maxActiveSubagents),
    maxDepth: Number(values.maxDepth),
    userQuestions: { mode: questionMode, timeout: Number(timeout) },
    permissionPreset,
    approvalPolicy,
    allowParallelInProgress,
  }
  const valid =
    values.maxActiveSubagents.trim() !== '' &&
    values.maxDepth.trim() !== '' &&
    Number.isSafeInteger(settings.maxActiveSubagents) &&
    settings.maxActiveSubagents >= 1 &&
    Number.isSafeInteger(settings.maxDepth) &&
    settings.maxDepth >= 0 &&
    Number.isInteger(Number(timeout)) &&
    (Number(timeout) === -1 || (Number(timeout) >= 1 && Number(timeout) <= 2_147_483))
  const save = async (): Promise<void> => {
    setSaving(true)
    setMessage('')
    try {
      await window.harness!.saveExecutionSettings({ scopeId: snapshot.scopeId, generation: snapshot.generation, expectedRevision: snapshot.executionSettings.revision, settings })
      if (useLocalView.getState().snapshot?.scopeId !== snapshot.scopeId || useLocalView.getState().snapshot?.generation !== snapshot.generation) return
      await refreshLocalView()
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
      <FieldDescription>每个根任务独立使用活跃名额，嵌套后代共享。任务历史数量不受此设置限制。</FieldDescription>
      <FieldGroup>
        <Field orientation="horizontal">
          <Checkbox id="todo-parallel" checked={allowParallelInProgress} disabled={busy || saving} onCheckedChange={(checked): void => setAllowParallelInProgress(checked === true)} />
          <div>
            <FieldLabel htmlFor="todo-parallel">允许多项待办同时进行</FieldLabel>
            <FieldDescription>关闭后，执行清单最多一项处于进行中。后续启动生效。</FieldDescription>
          </div>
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
          disabled={busy || saving || !valid}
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

export const ParallelSetting = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const [setting, setSetting] = useState<{ revision: number; value: number } | null>(null)
  const [value, setValue] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const reading = useSetting(
    bridge,
    'parallel',
    (saved: { revision: number; value: number }): void => {
      setSetting(saved)
      setValue(String(saved.value))
    },
    '工具设置读取失败。',
  )
  const number = Number(value)
  const save = async (): Promise<void> => {
    if (!setting) return
    setSaving(true)
    try {
      const current = await bridge.readSetting('parallel')
      const saved = await bridge.writeSetting('parallel', current.revision, number)
      setSetting(saved)
      setMessage('已保存，下一个工具批次生效。')
    } catch {
      setMessage('保存未确认，请重新读取设置。')
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className="space-y-3" aria-label="工具执行设置">
      <Label htmlFor="tool-parallel">工具并发上限</Label>
      <Input id="tool-parallel" type="number" min={1} max={32} value={value} onChange={(event): void => setValue(event.target.value)} />
      <Button
        disabled={!setting || saving || !Number.isInteger(number) || number < 1 || number > 32}
        onClick={(): void => {
          void save()
        }}
      >
        保存工具设置
      </Button>
      {message || reading.error ? <p role="status">{message || reading.error}</p> : null}
    </section>
  )
}
