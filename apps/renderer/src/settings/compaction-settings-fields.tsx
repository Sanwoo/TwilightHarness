/**
 * Module: renderer/settings/compaction-settings-fields
 * Responsibility: simplified compaction override inputs and percentage conversion for model entries.
 * Boundary: controlled inputs; policy mode and summary routing stay in CompactionFields.
 */
import type { ReactElement } from 'react'
import { type CompactionPolicy, compactionDefaults } from '@workspace/shared/tasks'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/composites/select-control'

export type CompactionNumericKey = 'thresholdRatio' | 'retainRatio' | 'retainTokens' | 'maxTokens' | 'headroomTokens' | 'compactionRetries' | 'maxOverflowRetries'

export interface SummaryModelOption {
  provider: string
  model: string
  label: string
}

const currentSummaryValue = '__current__'
const summaryTargetValue = (target: { provider: string; model: string }): string => `${target.provider}/${target.model}`

const ratioPercent = (ratio: number | undefined): number | string => (ratio === undefined ? '' : Number((ratio * 100).toPrecision(12)))
const percentRatio = (value: string): number | undefined => (value === '' ? undefined : Number(value) / 100)
const numberValue = (value: string): number | undefined => (value === '' ? undefined : Number(value))

const PercentRatioField = ({
  id,
  label,
  ratio,
  fallback,
  min,
  max,
  onChange,
}: {
  id: string
  label: string
  ratio: number | undefined
  fallback: number
  min: number
  max: number
  onChange: (value: number | undefined) => void
}): ReactElement => (
  <Field>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      step={0.01}
      value={ratioPercent(ratio)}
      placeholder={String(ratioPercent(fallback))}
      onChange={(event): void => onChange(percentRatio(event.target.value))}
    />
  </Field>
)

const TokenCountField = ({
  id,
  label,
  value,
  placeholder,
  min,
  onChange,
}: {
  id: string
  label: string
  value: number | undefined
  placeholder: number
  min: number
  onChange: (value: number | undefined) => void
}): ReactElement => (
  <Field>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Input id={id} type="number" min={min} step={1} value={value ?? ''} placeholder={String(placeholder)} onChange={(event): void => onChange(numberValue(event.target.value))} />
  </Field>
)

const RetainBudgetField = ({
  id,
  policy,
  retainMode,
  defaultRetainTokens,
  onRetainModeChange,
  update,
}: {
  id: string
  policy: CompactionPolicy | undefined
  retainMode: 'ratio' | 'tokens'
  defaultRetainTokens: number
  onRetainModeChange: (mode: 'ratio' | 'tokens') => void
  update: (key: CompactionNumericKey, value: number | undefined) => void
}): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor={`${id}-retainMode`}>保留最近上下文</FieldLabel>
      <SelectControl
        id={`${id}-retainMode`}
        ariaLabel="保留最近上下文"
        value={retainMode}
        options={[
          { value: 'ratio', label: '比例' },
          { value: 'tokens', label: '固定 tokens' },
        ]}
        onValueChange={(value): void => {
          if (value === 'ratio' || value === 'tokens') onRetainModeChange(value)
        }}
      />
    </Field>
    {retainMode === 'ratio' ? (
      <PercentRatioField
        id={`${id}-retainRatio`}
        label="保留比例 %"
        ratio={policy?.retainRatio}
        fallback={compactionDefaults.retainRatio}
        min={0}
        max={99.99}
        onChange={(value): void => update('retainRatio', value)}
      />
    ) : (
      <TokenCountField id={`${id}-retainTokens`} label="保留 tokens" value={policy?.retainTokens} placeholder={defaultRetainTokens} min={0} onChange={(value): void => update('retainTokens', value)} />
    )}
  </>
)

/** Primary custom compaction fields: threshold, mutually exclusive retain budget and summary output limit. */
export const CompactionPrimaryFields = ({
  id,
  policy,
  retainMode,
  defaultRetainTokens,
  onRetainModeChange,
  update,
}: {
  id: string
  policy: CompactionPolicy | undefined
  retainMode: 'ratio' | 'tokens'
  defaultRetainTokens: number
  onRetainModeChange: (mode: 'ratio' | 'tokens') => void
  update: (key: CompactionNumericKey, value: number | undefined) => void
}): ReactElement => (
  <FieldGroup className="settings-field-grid">
    <PercentRatioField
      id={`${id}-thresholdRatio`}
      label="触发阈值 %"
      ratio={policy?.thresholdRatio}
      fallback={compactionDefaults.thresholdRatio}
      min={0.01}
      max={100}
      onChange={(value): void => update('thresholdRatio', value)}
    />
    <RetainBudgetField id={id} policy={policy} retainMode={retainMode} defaultRetainTokens={defaultRetainTokens} onRetainModeChange={onRetainModeChange} update={update} />
    <TokenCountField
      id={`${id}-maxTokens`}
      label="摘要输出上限"
      value={policy?.maxTokens}
      placeholder={policy?.headroomTokens ?? compactionDefaults.headroomTokens}
      min={1}
      onChange={(value): void => update('maxTokens', value)}
    />
  </FieldGroup>
)

/** Budget and retry overrides shown directly in the custom compaction budget group. */
export const CompactionBudgetFields = ({
  id,
  policy,
  update,
}: {
  id: string
  policy: CompactionPolicy | undefined
  update: (key: CompactionNumericKey, value: number | undefined) => void
}): ReactElement => (
  <>
    <TokenCountField
      id={`${id}-headroomTokens`}
      label="额外预留 headroom"
      value={policy?.headroomTokens}
      placeholder={compactionDefaults.headroomTokens}
      min={0}
      onChange={(value): void => update('headroomTokens', value)}
    />
    <TokenCountField
      id={`${id}-compactionRetries`}
      label="额外压缩次数"
      value={policy?.compactionRetries}
      placeholder={compactionDefaults.compactionRetries}
      min={0}
      onChange={(value): void => update('compactionRetries', value)}
    />
    <TokenCountField
      id={`${id}-maxOverflowRetries`}
      label="溢出恢复上限"
      value={policy?.maxOverflowRetries}
      placeholder={compactionDefaults.maxOverflowRetries}
      min={0}
      onChange={(value): void => update('maxOverflowRetries', value)}
    />
  </>
)

/** Summary model selector preserving an unavailable saved target instead of clearing it. */
export const SummaryModelField = ({
  id,
  policy,
  summaryOptions,
  onChange,
}: {
  id: string
  policy: CompactionPolicy | undefined
  summaryOptions: readonly SummaryModelOption[]
  onChange: (value: string) => void
}): ReactElement => {
  const savedTarget = policy?.summaryTarget
  const selected = savedTarget ? summaryTargetValue(savedTarget) : currentSummaryValue
  const known = !savedTarget || summaryOptions.some((option) => option.provider === savedTarget.provider && option.model === savedTarget.model)
  const options = [
    { value: currentSummaryValue, label: '沿用当前模型' },
    ...summaryOptions.map((option) => ({ value: summaryTargetValue(option), label: option.label })),
    ...(savedTarget && !known ? [{ value: selected, label: `${savedTarget.provider} / ${savedTarget.model}（当前不可用）` }] : []),
  ]
  return (
    <Field className="settings-field">
      <FieldLabel htmlFor={`${id}-summary-model`}>摘要模型</FieldLabel>
      <SelectControl id={`${id}-summary-model`} ariaLabel="摘要模型" value={selected} options={options} onValueChange={onChange} />
    </Field>
  )
}
