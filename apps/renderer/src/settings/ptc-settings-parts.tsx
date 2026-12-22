/**
 * Module: renderer/settings/ptc-settings-parts
 * Responsibility: PTC syntax, persistence, execution limits and save/reload controls.
 * Boundary: presentational controls bound to the PTC settings controller state.
 */
import type { ReactElement } from 'react'
import { PtcSettingsSchema, ptcMode, type PtcSettings } from '@workspace/shared/capabilities'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldError, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@workspace/ui/components/select'
import { ChevronDown } from 'lucide-react'
import { SettingsFormActions } from './settings-form-actions.tsx'
import { ptcLimitFields, type PtcSettingsController } from './ptc-settings-state.ts'

/** Program syntax selector, Script persistence toggle and syntax guidance. */
export const PtcModeField = ({
  config,
  errors,
  disabled,
  setConfig,
}: {
  config: PtcSettings
  errors: Map<keyof PtcSettings, string>
  disabled: boolean
  setConfig: (update: PtcSettings | ((config: PtcSettings) => PtcSettings)) => void
}): ReactElement => (
  <Field className="settings-field">
    <FieldLabel htmlFor="ptc-mode">程序语法</FieldLabel>
    <Select
      value={config.executionMode}
      disabled={disabled}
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
    {config.executionMode === 'vm-script' ? (
      <div className="settings-checkline">
        <Checkbox
          id="ptc-persistence"
          aria-label="保留 Script 变量"
          checked={config.scriptPersistence}
          disabled={disabled}
          onCheckedChange={(checked): void => setConfig((current) => ({ ...current, scriptPersistence: checked === true }))}
        />
        <label htmlFor="ptc-persistence">保留 Script 变量</label>
      </div>
    ) : null}
    <p className="settings-status-line">{ptcMode(config).retainsState ? '变量仅属于当前代理；取消、重启、恢复或权限变化后清空。' : '每次调用使用全新环境。'} 程序、工具调用和结果保留在会话中。</p>
  </Field>
)

/** Collapsible PTC execution limit inputs with schema validation errors. */
export const PtcLimitsFields = ({
  config,
  errors,
  disabled,
  limitsOpen,
  setLimitsOpen,
  setConfig,
}: {
  config: PtcSettings
  errors: Map<keyof PtcSettings, string>
  disabled: boolean
  limitsOpen: boolean
  setLimitsOpen: (open: boolean) => void
  setConfig: (update: PtcSettings | ((config: PtcSettings) => PtcSettings)) => void
}): ReactElement => (
  <>
    <details className="settings-details" onToggle={(event): void => setLimitsOpen(event.currentTarget.open)}>
      <summary>
        <span>高级选项</span>
        <ChevronDown aria-hidden="true" className="settings-details-chevron" />
      </summary>
      <div className="settings-details-body">
        <div className="settings-field-grid">
          {ptcLimitFields.map(({ key, label }) => (
            <Field key={key} className="settings-field" data-invalid={errors.has(key)}>
              <FieldLabel htmlFor={`ptc-${key}`}>{label}</FieldLabel>
              <Input
                id={`ptc-${key}`}
                type="number"
                min={PtcSettingsSchema.properties[key].minimum}
                max={PtcSettingsSchema.properties[key].maximum}
                step={1}
                value={Number.isFinite(config[key]) ? config[key] : ''}
                disabled={disabled}
                aria-invalid={errors.has(key)}
                aria-describedby={errors.has(key) ? `ptc-${key}-error` : undefined}
                onChange={(event): void => setConfig((current) => ({ ...current, [key]: event.target.value === '' ? NaN : Number(event.target.value) }))}
              />
              {errors.has(key) ? <FieldError id={`ptc-${key}-error`}>{errors.get(key)}</FieldError> : null}
            </Field>
          ))}
        </div>
        <p className="settings-status-line">时限包含内层工具和审批等待。输出及消息受当前宿主管道上限约束；堆限额不包含原生分配和后代进程。进程清理由公共执行宿主管理。</p>
      </div>
    </details>
    {!limitsOpen && ptcLimitFields.some(({ key }) => errors.has(key)) ? <FieldError>执行限额存在错误，请展开后修正。</FieldError> : null}
  </>
)

/** Save, conflict resolution, reload and feedback controls for the PTC settings form. */
export const PtcSettingsActions = ({ controller }: { controller: PtcSettingsController }): ReactElement => {
  const { draft, state, saving, reading, conflict, valid, feedback, setFeedback, save } = controller
  const revision = state?.revision
  return (
    <SettingsFormActions
      label="保存 Node 程序设置"
      canSave={!!state && valid}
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
