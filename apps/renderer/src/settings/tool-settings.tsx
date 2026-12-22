import { Input } from '@workspace/ui/components/input'
import { Field, FieldError, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { ExecutionSettingsSchema } from '@workspace/shared/tasks'
import { useState, type ReactElement } from 'react'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { useSetting } from './use-setting.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { SettingsFormActions } from './settings-form-actions.tsx'

const parallelDrafts = createSessionDraft<{ value: string; revision: number }>()
const parallelSchema = ExecutionSettingsSchema.properties.maxParallelToolCalls

interface ParallelSettingController {
  draft: ReturnType<typeof parallelDrafts.useDraft>
  setting: { revision: number; value: number } | null
  conflict: boolean
  fieldError: string
  feedback: { message: string; error: boolean } | null
  saving: boolean
  reading: { error: string; loading: boolean; reload: () => void }
  save: () => Promise<void>
  setFeedback: (value: { message: string; error: boolean } | null) => void
}

const parallelFieldError = (setting: { revision: number; value: number } | null, value: string): string => {
  const number = Number(value)
  return setting && (!Number.isInteger(number) || number < parallelSchema.minimum || number > parallelSchema.maximum) ? `请输入 ${parallelSchema.minimum}–${parallelSchema.maximum} 之间的整数。` : ''
}

const useParallelSettingController = (bridge: BuiltinPluginBridge): ParallelSettingController => {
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
  const fieldError = parallelFieldError(setting, value)
  const save = async (): Promise<void> => {
    if (!setting || fieldError || conflict || saving || reading.loading) return
    setSaving(true)
    setFeedback(null)
    try {
      const saved = await bridge.writeSetting('parallel', draft.value.revision, Number(value))
      setSetting(saved)
      draft.reset(draft.value)
      setFeedback({ message: '已保存，下一个工具批次生效。', error: false })
    } catch {
      setFeedback({ message: '保存未确认，请重新读取设置。', error: true })
    } finally {
      setSaving(false)
    }
  }
  return { draft, setting, conflict, fieldError, feedback, saving, reading, save, setFeedback }
}

const ParallelLimitField = ({ value, fieldError, disabled, onChange }: { value: string; fieldError: string; disabled: boolean; onChange: (value: string) => void }): ReactElement => (
  <Field className="settings-field" data-invalid={!!fieldError}>
    <FieldLabel htmlFor="tool-parallel">工具并发上限</FieldLabel>
    <Input
      id="tool-parallel"
      type="number"
      min={parallelSchema.minimum}
      max={parallelSchema.maximum}
      step={1}
      value={value}
      disabled={disabled}
      aria-invalid={!!fieldError}
      aria-describedby={fieldError ? 'tool-parallel-error' : undefined}
      onChange={(event): void => onChange(event.target.value)}
    />
    {fieldError ? <FieldError id="tool-parallel-error">{fieldError}</FieldError> : null}
  </Field>
)

const ParallelSettingActions = ({ controller }: { controller: ParallelSettingController }): ReactElement => {
  const { draft, setting, conflict, fieldError, feedback, saving, reading, save, setFeedback } = controller
  const revision = setting?.revision
  return (
    <SettingsFormActions
      label="保存工具设置"
      canSave={!!setting && !fieldError}
      saving={saving}
      loading={reading.loading}
      conflict={conflict}
      reload={reading.reload}
      rebase={(): void => {
        if (revision !== undefined) draft.change({ revision })
      }}
      save={(): void => {
        void save()
      }}
      feedback={feedback}
      setFeedback={setFeedback}
      error={reading.error}
    />
  )
}

/** Tool execution concurrency limit with draft conflict and bridge read controls. */
export const ParallelSetting = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const controller = useParallelSettingController(bridge)
  const { draft, setting, saving, fieldError } = controller
  return (
    <section aria-label="工具执行设置" className="settings-section">
      <h3 className="settings-section-title">并行工具调用</h3>
      <FieldGroup className="settings-fields">
        <ParallelLimitField value={draft.value.value} fieldError={fieldError} disabled={!setting || saving} onChange={(value): void => draft.change({ value })} />
        <ParallelSettingActions controller={controller} />
      </FieldGroup>
    </section>
  )
}
