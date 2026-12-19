/**
 * Module: renderer/settings/compaction-settings-fields
 * Responsibility: numeric override inputs and summary target routing fields for compaction policies.
 * Boundary: controlled presentational inputs; policy merging stays in CompactionSettings.
 */
import type { ReactElement } from 'react'
import { type CompactionPolicy, compactionDefaults } from '@workspace/shared/tasks'
import { Field, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'

interface CompactionFieldProps {
  id: string
  policy?: CompactionPolicy | undefined
}

const numericFields = [
  { key: 'thresholdRatio', label: '触发比例', fallback: compactionDefaults.thresholdRatio, min: 0.01, max: 1, step: 0.01 },
  { key: 'headroomTokens', label: '额外预留 headroom', fallback: compactionDefaults.headroomTokens, min: 0, max: undefined, step: 1 },
  { key: 'retainRatio', label: '尾部保留比例', fallback: compactionDefaults.retainRatio, min: 0, max: 0.99, step: 0.01 },
  { key: 'retainTokens', label: '尾部保留 tokens（替代比例）', fallback: undefined, min: 0, max: undefined, step: 1 },
  { key: 'maxTokens', label: '摘要输出上限', fallback: (policy?: CompactionPolicy): number => policy?.headroomTokens ?? compactionDefaults.headroomTokens, min: 1, max: undefined, step: 1 },
  { key: 'compactionRetries', label: '额外压缩次数', fallback: compactionDefaults.compactionRetries, min: 0, max: undefined, step: 1 },
  { key: 'maxOverflowRetries', label: '溢出恢复上限', fallback: compactionDefaults.maxOverflowRetries, min: 0, max: undefined, step: 1 },
] as const

/** Numeric compaction override inputs rendered from policy defaults. */
export const CompactionNumericFields = ({ id, policy, update }: CompactionFieldProps & { update: (key: keyof CompactionPolicy, value: number | undefined) => void }): ReactElement => (
  <>
    {numericFields.map(({ key, label, fallback, min, max, step }) => {
      const placeholder = typeof fallback === 'function' ? fallback(policy) : fallback
      return (
        <Field key={key}>
          <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
          <Input
            id={`${id}-${key}`}
            type="number"
            min={min}
            max={max}
            step={step}
            value={policy?.[key] ?? ''}
            placeholder={placeholder === undefined ? '按比例保留' : String(placeholder)}
            onChange={(event): void => update(key, event.target.value === '' ? undefined : Number(event.target.value))}
          />
        </Field>
      )
    })}
  </>
)

/** Optional provider/model routing pair for compaction summaries. */
export const CompactionSummaryFields = ({ id, policy, change }: CompactionFieldProps & { change: (policy: CompactionPolicy | undefined) => void }): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor={`${id}-summary-provider`}>摘要接口 ID（可选）</FieldLabel>
      <Input
        id={`${id}-summary-provider`}
        placeholder="沿用原请求路由"
        value={policy?.summaryTarget?.provider ?? ''}
        onChange={(event): void => {
          const next = { ...policy }
          if (event.target.value || policy?.summaryTarget?.model) next.summaryTarget = { provider: event.target.value, model: policy?.summaryTarget?.model ?? '' }
          else delete next.summaryTarget
          change(next)
        }}
      />
    </Field>
    <Field>
      <FieldLabel htmlFor={`${id}-summary-model`}>摘要模型 ID（与接口成对填写）</FieldLabel>
      <Input
        id={`${id}-summary-model`}
        value={policy?.summaryTarget?.model ?? ''}
        onChange={(event): void => {
          const next = { ...policy }
          if (event.target.value || policy?.summaryTarget?.provider) next.summaryTarget = { provider: policy?.summaryTarget?.provider ?? '', model: event.target.value }
          else delete next.summaryTarget
          change(next)
        }}
      />
    </Field>
  </>
)
