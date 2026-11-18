import type { ReactElement } from 'react'
import type { CompactionPolicy } from '@workspace/shared'
import { compactionDefaults } from '@workspace/shared/tasks'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'

/** Empty fields inherit the fixed policy; overrides belong to this exact provider/model entry. */
export const CompactionSettings = ({ id, policy, change }: { id: string; policy?: CompactionPolicy; change: (policy: CompactionPolicy | undefined) => void }): ReactElement => {
  const update = (key: keyof CompactionPolicy, value: number | undefined): void => {
    const next = { ...policy, [key]: value }
    if (key === 'retainTokens' && value !== undefined) delete next.retainRatio
    if (key === 'retainRatio' && value !== undefined) delete next.retainTokens
    change(Object.values(next).some((entry) => entry !== undefined) ? next : undefined)
  }
  return (
    <details className="@container/compaction col-span-full min-w-0">
      <summary className="cursor-pointer text-sm">上下文压缩 · 模型策略覆盖</summary>
      <p className="text-muted-foreground my-3 text-sm">空值使用默认策略。小窗口需显式降低 headroom；headroom 为 0 时必须设置摘要输出上限。token 数为本地估算，费用以接口返回用量为准。</p>
      <FieldGroup className="grid gap-x-4 gap-y-6 @min-[480px]/compaction:grid-cols-2">
        {(
          [
            { key: 'thresholdRatio', label: '触发比例', fallback: compactionDefaults.thresholdRatio, min: 0.01, max: 1, step: 0.01 },
            { key: 'headroomTokens', label: '额外预留 headroom', fallback: compactionDefaults.headroomTokens, min: 0, max: undefined, step: 1 },
            { key: 'retainRatio', label: '尾部保留比例', fallback: compactionDefaults.retainRatio, min: 0, max: 0.99, step: 0.01 },
            { key: 'retainTokens', label: '尾部保留 tokens（替代比例）', fallback: undefined, min: 0, max: undefined, step: 1 },
            { key: 'maxTokens', label: '摘要输出上限', fallback: policy?.headroomTokens ?? compactionDefaults.headroomTokens, min: 1, max: undefined, step: 1 },
            { key: 'compactionRetries', label: '额外压缩次数', fallback: compactionDefaults.compactionRetries, min: 0, max: undefined, step: 1 },
            { key: 'maxOverflowRetries', label: '溢出恢复上限', fallback: compactionDefaults.maxOverflowRetries, min: 0, max: undefined, step: 1 },
          ] as const
        ).map(({ key, label, fallback, min, max, step }) => (
          <Field key={key}>
            <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
            <Input
              id={`${id}-${key}`}
              type="number"
              min={min}
              max={max}
              step={step}
              value={policy?.[key] ?? ''}
              placeholder={fallback === undefined ? '按比例保留' : String(fallback)}
              onChange={(event): void => update(key, event.target.value === '' ? undefined : Number(event.target.value))}
            />
          </Field>
        ))}
        <Field>
          <FieldLabel htmlFor={`${id}-summary-provider`}>摘要接口 ID（可选）</FieldLabel>
          <Input
            id={`${id}-summary-provider`}
            placeholder="沿用原请求路由"
            value={policy?.summaryTarget?.provider ?? ''}
            onChange={(event): void =>
              change({ ...policy, summaryTarget: event.target.value || policy?.summaryTarget?.model ? { provider: event.target.value, model: policy?.summaryTarget?.model ?? '' } : undefined })
            }
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-summary-model`}>摘要模型 ID（与接口成对填写）</FieldLabel>
          <Input
            id={`${id}-summary-model`}
            value={policy?.summaryTarget?.model ?? ''}
            onChange={(event): void =>
              change({ ...policy, summaryTarget: event.target.value || policy?.summaryTarget?.provider ? { provider: policy?.summaryTarget?.provider ?? '', model: event.target.value } : undefined })
            }
          />
        </Field>
      </FieldGroup>
    </details>
  )
}
