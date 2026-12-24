import type { ReactElement } from 'react'
import { type CompactionPolicy } from '@workspace/shared/tasks'
import { FieldGroup } from '@workspace/ui/components/field'
import { CompactionNumericFields, CompactionSummaryFields } from './compaction-settings-fields.tsx'
import { SettingsDetails } from './settings-details.tsx'

/** Empty fields inherit the fixed policy; overrides belong to this exact provider/model entry. */
export const CompactionSettings = ({ id, policy, change }: { id: string; policy?: CompactionPolicy | undefined; change: (policy: CompactionPolicy | undefined) => void }): ReactElement => {
  const update = (key: keyof CompactionPolicy, value: number | undefined): void => {
    const next = { ...policy, [key]: value }
    if (key === 'retainTokens' && value !== undefined) delete next.retainRatio
    if (key === 'retainRatio' && value !== undefined) delete next.retainTokens
    change(Object.values(next).some((entry) => entry !== undefined) ? next : undefined)
  }
  return (
    <SettingsDetails summary="上下文压缩 · 模型策略覆盖" className="@container/compaction">
      <p className="text-muted-foreground text-sm">空值使用默认策略。小窗口需显式降低 headroom；headroom 为 0 时必须设置摘要输出上限。token 数为本地估算，费用以接口返回用量为准。</p>
      <FieldGroup className="grid gap-x-4 gap-y-6 @min-[480px]/compaction:grid-cols-2">
        <CompactionNumericFields id={id} policy={policy} update={update} />
      </FieldGroup>
      <SettingsDetails summary="摘要路由（可选）">
        <FieldGroup className="grid gap-x-4 gap-y-6 @min-[480px]/compaction:grid-cols-2">
          <CompactionSummaryFields id={id} policy={policy} change={change} />
        </FieldGroup>
      </SettingsDetails>
    </SettingsDetails>
  )
}
