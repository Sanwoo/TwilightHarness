/**
 * Module: renderer/settings/compaction-settings
 * Responsibility: per-model compaction mode, directly grouped override fields and summary model routing.
 * Boundary: controlled policy editor; model persistence and validation stay in ModelEntryView.
 */
import { useState, type ReactElement } from 'react'
import type { CompactionPolicy } from '@workspace/shared/tasks'
import { compactionDefaults } from '@workspace/shared/tasks'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { SelectControl } from '@workspace/ui/composites/select-control'
import { CompactionBudgetFields, CompactionPrimaryFields, SummaryModelField, type CompactionNumericKey, type SummaryModelOption } from './compaction-settings-fields.tsx'

export type { SummaryModelOption } from './compaction-settings-fields.tsx'

const updateCompaction = (policy: CompactionPolicy | undefined, change: (policy: CompactionPolicy | undefined) => void, key: CompactionNumericKey, value: number | undefined): void => {
  const next: CompactionPolicy = { ...(policy ?? {}) }
  if (value === undefined) delete next[key]
  else next[key] = value
  change(next)
}

interface RetainDraft {
  ratio: number | undefined
  tokens: number | undefined
}

const applyRetainBudget = (policy: CompactionPolicy | undefined, change: (policy: CompactionPolicy | undefined) => void, mode: 'ratio' | 'tokens', draft: RetainDraft): void => {
  const next: CompactionPolicy = { ...(policy ?? {}) }
  delete next.retainRatio
  delete next.retainTokens
  if (mode === 'ratio' && draft.ratio !== undefined) next.retainRatio = draft.ratio
  if (mode === 'tokens' && draft.tokens !== undefined) next.retainTokens = draft.tokens
  change(next)
}

const changeSummaryTarget = (policy: CompactionPolicy | undefined, change: (policy: CompactionPolicy | undefined) => void, value: string): void => {
  const next: CompactionPolicy = { ...(policy ?? {}) }
  const slash = value.indexOf('/')
  if (value === '__current__') delete next.summaryTarget
  else if (slash > 0) next.summaryTarget = { provider: value.slice(0, slash), model: value.slice(slash + 1) }
  else return
  change(next)
}

/** Per-model compaction override editor: default/custom mode with all custom fields shown in clear groups. */
export const CompactionFields = ({
  id,
  policy,
  change,
  contextWindow,
  maxTokens,
  summaryOptions,
}: {
  id: string
  policy: CompactionPolicy | undefined
  change: (policy: CompactionPolicy | undefined) => void
  contextWindow: number
  maxTokens: number
  summaryOptions: readonly SummaryModelOption[]
}): ReactElement => {
  const [retainMode, setRetainMode] = useState<'ratio' | 'tokens'>(policy?.retainTokens !== undefined ? 'tokens' : 'ratio')
  const [retainDraft, setRetainDraft] = useState<RetainDraft>(() => ({ ratio: policy?.retainRatio, tokens: policy?.retainTokens }))
  const defaultRetainTokens = Math.max(0, Math.floor((Math.max(1, contextWindow) - Math.max(1, maxTokens)) * compactionDefaults.retainRatio))
  const selectMode = (mode: 'ratio' | 'tokens'): void => {
    const nextDraft = mode === 'tokens' && retainDraft.tokens === undefined ? { ...retainDraft, tokens: defaultRetainTokens } : retainDraft
    setRetainMode(mode)
    setRetainDraft(nextDraft)
    applyRetainBudget(policy, change, mode, nextDraft)
  }
  const selectCompactionMode = (mode: string): void => {
    if (mode === 'default') {
      setRetainMode('ratio')
      setRetainDraft({ ratio: undefined, tokens: undefined })
      change(undefined)
    } else if (mode === 'custom' && policy === undefined) {
      setRetainMode('ratio')
      setRetainDraft({ ratio: undefined, tokens: undefined })
      change({})
    }
  }
  const update = (key: CompactionNumericKey, value: number | undefined): void => {
    if (key === 'retainRatio') {
      const nextDraft: RetainDraft = { ...retainDraft, ratio: value }
      setRetainMode('ratio')
      setRetainDraft(nextDraft)
      applyRetainBudget(policy, change, 'ratio', nextDraft)
      return
    }
    if (key === 'retainTokens') {
      if (value === undefined) {
        const nextDraft: RetainDraft = { ...retainDraft, tokens: undefined }
        setRetainMode('ratio')
        setRetainDraft(nextDraft)
        applyRetainBudget(policy, change, 'ratio', nextDraft)
      } else {
        const nextDraft: RetainDraft = { ...retainDraft, tokens: value }
        setRetainMode('tokens')
        setRetainDraft(nextDraft)
        applyRetainBudget(policy, change, 'tokens', nextDraft)
      }
      return
    }
    updateCompaction(policy, change, key, value)
  }
  return (
    <div className="model-compaction">
      <Field className="settings-field">
        <FieldLabel htmlFor={`${id}-mode`}>上下文压缩</FieldLabel>
        <SelectControl
          id={`${id}-mode`}
          ariaLabel="上下文压缩"
          value={policy === undefined ? 'default' : 'custom'}
          options={[
            { value: 'default', label: '使用默认策略（推荐）' },
            { value: 'custom', label: '自定义' },
          ]}
          onValueChange={selectCompactionMode}
        />
      </Field>
      {policy !== undefined ? (
        <div className="model-compaction-custom">
          <section className="model-compaction-group" aria-labelledby={`${id}-trigger-title`}>
            <h3 id={`${id}-trigger-title`} className="model-compaction-group-title">
              触发与保留
            </h3>
            <CompactionPrimaryFields id={id} policy={policy} retainMode={retainMode} defaultRetainTokens={defaultRetainTokens} onRetainModeChange={selectMode} update={update} />
          </section>
          <section className="model-compaction-group" aria-labelledby={`${id}-summary-title`}>
            <h3 id={`${id}-summary-title`} className="model-compaction-group-title">
              摘要模型
            </h3>
            <SummaryModelField id={id} policy={policy} summaryOptions={summaryOptions} onChange={(value): void => changeSummaryTarget(policy, change, value)} />
          </section>
          <section className="model-compaction-group" aria-labelledby={`${id}-budget-title`}>
            <h3 id={`${id}-budget-title`} className="model-compaction-group-title">
              预算与重试
            </h3>
            <FieldGroup className="settings-field-grid">
              <CompactionBudgetFields id={id} policy={policy} update={update} />
            </FieldGroup>
          </section>
        </div>
      ) : null}
    </div>
  )
}
