import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Field, FieldError, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { ExecutionSettingsSchema } from '@workspace/shared/tasks'
import { useState, type ReactElement } from 'react'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { useSetting } from './use-setting.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'

const parallelDrafts = createSessionDraft<{ value: string; revision: number }>()
const parallelSchema = ExecutionSettingsSchema.properties.maxParallelToolCalls

export const ParallelSetting = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const [setting, setSetting] = useState<{ revision: number; value: number } | null>(null)
  const scope = useLocalView((state) => state.snapshot)
  const draft = parallelDrafts.useDraft(scope, 'parallel', { value: setting ? String(setting.value) : '', revision: setting?.revision ?? 0 })
  const { value } = draft.value
  const conflict = draft.edited && !!setting && draft.value.revision !== setting.revision
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const reading = useSetting(
    bridge,
    'parallel',
    (saved: { revision: number; value: number }): void => {
      setSetting(saved)
    },
    '工具设置读取失败。',
  )
  const number = Number(value)
  const fieldError =
    setting && (!Number.isInteger(number) || number < parallelSchema.minimum || number > parallelSchema.maximum) ? `请输入 ${parallelSchema.minimum}–${parallelSchema.maximum} 之间的整数。` : ''
  const save = async (): Promise<void> => {
    if (!setting || fieldError || conflict || saving || reading.loading) return
    setSaving(true)
    setFeedback(null)
    try {
      const saved = await bridge.writeSetting('parallel', draft.value.revision, number)
      setSetting(saved)
      draft.reset(draft.value)
      setFeedback({ message: '已保存，下一个工具批次生效。', error: false })
    } catch {
      setFeedback({ message: '保存未确认，请重新读取设置。', error: true })
    } finally {
      setSaving(false)
    }
  }
  return (
    <FieldGroup role="region" aria-label="工具执行设置">
      <Field data-invalid={!!fieldError}>
        <FieldLabel htmlFor="tool-parallel">工具并发上限</FieldLabel>
        <Input
          id="tool-parallel"
          type="number"
          min={parallelSchema.minimum}
          max={parallelSchema.maximum}
          step={1}
          value={value}
          disabled={!setting || saving}
          aria-invalid={!!fieldError}
          aria-describedby={fieldError ? 'tool-parallel-error' : undefined}
          onChange={(event): void => draft.change({ value: event.target.value })}
        />
        {fieldError ? <FieldError id="tool-parallel-error">{fieldError}</FieldError> : null}
      </Field>
      <Button
        disabled={!setting || saving || reading.loading || conflict || !!fieldError}
        onClick={(): void => {
          void save()
        }}
      >
        保存工具设置
      </Button>
      {conflict ? <DraftConflict disabled={saving || reading.loading} reload={() => draft.reset()} rebase={() => draft.change({ revision: setting!.revision })} /> : null}
      <Button
        variant="outline"
        disabled={saving || reading.loading}
        onClick={(): void => {
          setFeedback(null)
          reading.reload()
        }}
      >
        {reading.loading ? '正在读取…' : '重新读取设置'}
      </Button>
      {reading.error ? <p role="alert">{reading.error}</p> : null}
      {feedback ? <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p> : null}
    </FieldGroup>
  )
}
