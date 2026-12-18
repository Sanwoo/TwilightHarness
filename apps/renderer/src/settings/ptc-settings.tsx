import { useSetting } from './use-setting.ts'
import { useState, type ReactElement } from 'react'
import type { PtcSettings } from '@workspace/shared'
import { defaultPtcSettings, isValidPtcSettings, PtcSettingsSchema, ptcMode, ptcSettingsIssues, type PtcSettingsIssue } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Input } from '@workspace/ui/components/input'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldLabel, FieldDescription, FieldError, FieldGroup } from '@workspace/ui/components/field'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectGroup, SelectItem } from '@workspace/ui/components/select'
import type { BuiltinPluginBridge } from '../plugins/builtin-plugin-types.ts'
import { createSessionDraft } from '../app/session-draft.ts'
import { useLocalView } from '../app/local-state.ts'
import { ipcErrorMessage } from '../app/ipc-error.ts'
import { DraftConflict } from '../app/draft-conflict.tsx'

const ptcDrafts = createSessionDraft<{ config: PtcSettings; revision: number }>()

const limits = [
  { key: 'timeoutMs', label: '默认执行时限（毫秒）' },
  { key: 'maxTimeoutMs', label: '最大执行时限（毫秒）' },
  { key: 'maxOutputBytes', label: '输出上限（字节）' },
  { key: 'maxMessageBytes', label: '控制消息上限（字节）' },
  { key: 'maxPendingCalls', label: '待处理工具调用上限' },
  { key: 'maxOldGenerationSizeMb', label: 'Node 堆上限（MiB）' },
] as const
const issueMessages = {
  'script-mode': '保留 Script 变量仅适用于 Script 语法。',
  'timeout-limit': '默认执行时限不能超过最大执行时限。',
  'message-envelope': '控制消息上限至少需要容纳输出上限和 16384 字节的消息封装。',
} satisfies Record<PtcSettingsIssue['code'], string>
export const PtcSettingsPanel = ({ bridge }: { bridge: BuiltinPluginBridge }): ReactElement => {
  const [state, setState] = useState<{ revision: number; value: PtcSettings } | null>(null)
  const scope = useLocalView((state) => state.snapshot)
  const draft = ptcDrafts.useDraft(scope, 'ptc', { config: state?.value ?? defaultPtcSettings(), revision: state?.revision ?? 0 })
  const { config } = draft.value
  const setConfig = (update: PtcSettings | ((config: PtcSettings) => PtcSettings)): void => draft.change((current) => ({ config: typeof update === 'function' ? update(current.config) : update }))
  const conflict = draft.edited && !!state && draft.value.revision !== state.revision
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [limitsOpen, setLimitsOpen] = useState(false)
  const reading = useSetting(
    bridge,
    'ptc',
    (saved: { revision: number; value: PtcSettings }): void => {
      setState(saved)
    },
    'Node 程序设置读取失败。',
  )
  const valid = isValidPtcSettings(config)
  const errors = new Map<keyof PtcSettings, string>(ptcSettingsIssues(config).map(({ field, code }) => [field, issueMessages[code]]))
  limits.forEach(({ key }) => {
    const { minimum, maximum } = PtcSettingsSchema.properties[key]
    if (!Number.isInteger(config[key]) || config[key] < minimum || config[key] > maximum) errors.set(key, `请输入 ${minimum}–${maximum} 之间的整数。`)
  })
  const save = async (): Promise<void> => {
    if (!state || !valid || conflict || saving || reading.loading) return
    setSaving(true)
    setFeedback(null)
    try {
      const saved = await bridge.writeSetting('ptc', draft.value.revision, config)
      setState(saved)
      draft.reset(draft.value)
      setFeedback({ message: '已保存，原保留环境已清理。', error: false })
    } catch (error: unknown) {
      setFeedback({ message: `保存未确认，请重新读取设置。${ipcErrorMessage(error, '')}`, error: true })
    } finally {
      setSaving(false)
    }
  }
  return (
    <section aria-label="Node 程序调用设置" className="@container/ptc-settings flex min-w-0 flex-col gap-4">
      <h3 className="font-medium">Node 程序调用</h3>
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="ptc-mode">程序语法</FieldLabel>
          <Select
            value={config.executionMode}
            disabled={!state || saving}
            onValueChange={(mode): void => {
              if (mode === 'per-call' || mode === 'persistent-in-memory' || mode === 'vm-script')
                setConfig((current) => ({ ...current, executionMode: mode, scriptPersistence: mode === 'vm-script' && current.scriptPersistence }))
            }}
          >
            <SelectTrigger id="ptc-mode" aria-invalid={errors.has('scriptPersistence')} aria-describedby={errors.has('scriptPersistence') ? 'ptc-mode-error' : undefined}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="per-call">async 函数体 · 每次独立</SelectItem>
                <SelectItem value="persistent-in-memory">REPL · 保留内存</SelectItem>
                <SelectItem value="vm-script">Script · 最后表达式</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          {errors.has('scriptPersistence') ? <FieldError id="ptc-mode-error">{errors.get('scriptPersistence')}</FieldError> : null}
          <FieldDescription>
            {config.executionMode === 'per-call' ? '支持顶层 await 和 return；结果需显式 return。' : '支持顶层 await，最后表达式作为结果；不支持顶层 return。'} 使用 await import() 导入模块。
          </FieldDescription>
        </Field>
        {config.executionMode === 'vm-script' ? (
          <Field orientation="horizontal">
            <Checkbox
              id="ptc-persistence"
              checked={config.scriptPersistence}
              disabled={!state || saving}
              onCheckedChange={(checked): void => setConfig((current) => ({ ...current, scriptPersistence: checked === true }))}
            />
            <FieldLabel htmlFor="ptc-persistence">保留 Script 变量</FieldLabel>
          </Field>
        ) : null}
        <p className="text-muted-foreground text-sm">
          {ptcMode(config).retainsState ? '变量仅属于当前代理；取消、重启、恢复或权限变化后清空。' : '每次调用使用全新环境。'} 程序、工具调用和结果保留在会话中。
        </p>
        <details onToggle={(event): void => setLimitsOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer text-sm">执行限额</summary>
          <FieldGroup className="mt-4 grid gap-x-4 gap-y-6 @min-[480px]/ptc-settings:grid-cols-2">
            {limits.map(({ key, label }) => (
              <Field key={key} data-invalid={errors.has(key)}>
                <FieldLabel htmlFor={`ptc-${key}`}>{label}</FieldLabel>
                <Input
                  id={`ptc-${key}`}
                  type="number"
                  min={PtcSettingsSchema.properties[key].minimum}
                  max={PtcSettingsSchema.properties[key].maximum}
                  step={1}
                  value={Number.isFinite(config[key]) ? config[key] : ''}
                  disabled={!state || saving}
                  aria-invalid={errors.has(key)}
                  aria-describedby={errors.has(key) ? `ptc-${key}-error` : undefined}
                  onChange={(event): void => setConfig((current) => ({ ...current, [key]: event.target.value === '' ? NaN : Number(event.target.value) }))}
                />
                {errors.has(key) ? <FieldError id={`ptc-${key}-error`}>{errors.get(key)}</FieldError> : null}
              </Field>
            ))}
          </FieldGroup>
          <p className="text-muted-foreground mt-2 text-xs">时限包含内层工具和审批等待。输出及消息受当前宿主管道上限约束；堆限额不包含原生分配和后代进程。进程清理由公共执行宿主管理。</p>
        </details>
        {!limitsOpen && limits.some(({ key }) => errors.has(key)) ? <FieldError>执行限额存在错误，请展开后修正。</FieldError> : null}
        <Button
          disabled={!state || saving || reading.loading || conflict || !valid}
          onClick={(): void => {
            void save()
          }}
        >
          保存 Node 程序设置
        </Button>
        {conflict ? <DraftConflict disabled={saving || reading.loading} reload={() => draft.reset()} rebase={() => draft.change({ revision: state!.revision })} /> : null}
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
    </section>
  )
}
