/**
 * Module: renderer/settings/model-entry-view
 * Responsibility: drill-in view for adding or editing one manual model entry and its compaction override inside the provider dialog.
 * Boundary: edits a local copy; persistence into the provider draft happens only on save.
 */
import type { FormEvent, ReactElement, RefObject } from 'react'
import { useRef, useState } from 'react'
import type { CompactionPolicy } from '@workspace/shared/tasks'
import type { ModelProvider, ModelProviderView } from '@workspace/shared/capabilities'
import { ArrowLeft, Trash2 } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { CompactionFields, type SummaryModelOption } from './compaction-settings.tsx'
import { ModelEntryFields, type ModelEntry, type ModelEntryDraft } from './model-entry-fields.tsx'
import { SettingsQuietButton, SettingsTextButton } from './settings-feedback.tsx'

const defaultManualModel = (): ModelEntryDraft => ({ id: '', name: '', contextWindow: 128000, maxTokens: 8192, input: ['text'], reasoning: false })

const summaryModelOptions = (savedProviders: readonly ModelProviderView[], draftProvider: ModelProvider, discoveryModels: readonly string[]): SummaryModelOption[] => {
  const discoveredModels = discoveryModels.map((id) => ({ id, name: id }))
  const providers = savedProviders.map((provider) => {
    if (provider.id === draftProvider.id) {
      const savedManualIds = new Set(provider.models.map((model) => model.id))
      return {
        id: provider.id,
        name: provider.name,
        models: [...discoveredModels, ...provider.catalog.models.filter((model) => !savedManualIds.has(model.id)), ...draftProvider.models],
      }
    }
    return { id: provider.id, name: provider.name, models: [...provider.catalog.models, ...provider.models] }
  })
  if (!providers.some((provider) => provider.id === draftProvider.id)) {
    providers.push({ id: draftProvider.id, name: draftProvider.name || draftProvider.id, models: [...discoveredModels, ...draftProvider.models] })
  }
  return providers.flatMap((provider) => {
    if (!provider.id.trim()) return []
    const models = new Map<string, string>()
    for (const model of provider.models) if (model.id.trim()) models.set(model.id, model.name || model.id)
    return [...models].map(([modelId, modelName]) => ({
      provider: provider.id,
      model: modelId,
      label: `${provider.name || provider.id} · ${modelName !== modelId ? `${modelName}（${modelId}）` : modelId}`,
    }))
  })
}

const normalizedModel = (draft: ModelEntryDraft): ModelEntry => {
  const id = draft.id.trim()
  const { compaction, ...rest } = draft
  const normalized: ModelEntry = { ...rest, id, name: draft.name.trim() || id, contextWindow: Math.trunc(draft.contextWindow ?? 0), maxTokens: Math.trunc(draft.maxTokens ?? 0) }
  if (compaction !== undefined) normalized.compaction = compaction
  return normalized
}

interface ModelEntryFormProps {
  draft: ModelEntryDraft
  displayName: string
  editing: boolean
  locked: boolean
  summaryOptions: readonly SummaryModelOption[]
  idError: string
  idInputRef: RefObject<HTMLInputElement | null>
  onUpdate: (patch: Omit<Partial<ModelEntryDraft>, 'compaction'>) => void
  onChangeCompaction: (compaction: CompactionPolicy | undefined) => void
  onSave: () => void
  onRemove: () => void
  onBack: () => void
  onInvalidCapture: (event: FormEvent<HTMLFormElement>) => void
  onChange: (event: FormEvent<HTMLFormElement>) => void
}

const ModelEntryForm = ({
  draft,
  displayName,
  editing,
  locked,
  summaryOptions,
  idError,
  idInputRef,
  onUpdate,
  onChangeCompaction,
  onSave,
  onRemove,
  onBack,
  onInvalidCapture,
  onChange,
}: ModelEntryFormProps): ReactElement => (
  <form
    aria-label="手动模型配置"
    onInvalidCapture={onInvalidCapture}
    onChange={onChange}
    onSubmit={(event): void => {
      event.preventDefault()
      event.stopPropagation()
      onSave()
    }}
  >
    <FieldSet disabled={locked} className="model-entry-form">
      <FieldLegend className="sr-only">手动模型</FieldLegend>
      <div className="model-entry-view-head">
        <SettingsTextButton className="model-entry-back" disabled={locked} aria-label="返回手动模型" onClick={onBack}>
          <ArrowLeft aria-hidden="true" />
          手动模型
        </SettingsTextButton>
      </div>
      <ModelEntryFields model={draft} onUpdate={onUpdate} idError={idError} idInputRef={idInputRef} />
      <CompactionFields
        id="model-entry-compaction"
        policy={draft.compaction}
        change={onChangeCompaction}
        contextWindow={draft.contextWindow ?? 0}
        maxTokens={draft.maxTokens ?? 0}
        summaryOptions={summaryOptions}
      />
      <div className="settings-form-actions is-end">
        <SettingsQuietButton disabled={locked} onClick={onBack}>
          取消
        </SettingsQuietButton>
        <Button type="submit" disabled={locked}>
          保存
        </Button>
      </div>
      {editing ? (
        <div className="settings-danger-zone model-entry-danger">
          <SettingsTextButton danger disabled={locked} aria-label={`移除模型 ${displayName}`} onClick={onRemove}>
            <Trash2 aria-hidden="true" />
            移除模型
          </SettingsTextButton>
        </div>
      ) : null}
    </FieldSet>
  </form>
)

interface ModelEntryViewProps {
  index: number | null
  model?: ModelEntry | undefined
  savedProviders: readonly ModelProviderView[]
  draftProvider: ModelProvider
  discoveryModels: readonly string[]
  locked: boolean
  onSave: (model: ModelEntry) => void
  onRemove: () => void
  onBack: () => void
  onInvalidCapture: (event: FormEvent<HTMLFormElement>) => void
  onChange: (event: FormEvent<HTMLFormElement>) => void
}

/** In-dialog drill-in view with local draft state so back/cancel never mutates the provider draft. */
export const ModelEntryView = ({ index, model, savedProviders, draftProvider, discoveryModels, locked, onSave, onRemove, onBack, onInvalidCapture, onChange }: ModelEntryViewProps): ReactElement => {
  const [draft, setDraft] = useState<ModelEntryDraft>(() => ({ ...(model ?? defaultManualModel()) }))
  const [idError, setIdError] = useState('')
  const idInputRef = useRef<HTMLInputElement>(null)
  const displayName = model?.name || model?.id || '手动模型'
  const update = (patch: Omit<Partial<ModelEntryDraft>, 'compaction'>): void => {
    if (patch.id !== undefined) setIdError('')
    setDraft((current) => ({ ...current, ...patch }))
  }
  const changeCompaction = (compaction: CompactionPolicy | undefined): void =>
    setDraft((current) => {
      const { compaction: _previous, ...rest } = current
      return compaction === undefined ? rest : { ...rest, compaction }
    })
  const save = (): void => {
    const id = draft.id.trim()
    if (!id) {
      setIdError('请输入模型 ID。')
      idInputRef.current?.focus()
      return
    }
    if (draftProvider.models.some((existing, existingIndex) => existingIndex !== index && existing.id.trim() === id)) {
      setIdError(`模型 ID“${id}”已存在。`)
      idInputRef.current?.focus()
      return
    }
    onSave(normalizedModel(draft))
  }
  const summaryOptions = summaryModelOptions(savedProviders, draftProvider, discoveryModels)
  return (
    <ModelEntryForm
      draft={draft}
      displayName={displayName}
      editing={index !== null}
      locked={locked}
      summaryOptions={summaryOptions}
      idError={idError}
      idInputRef={idInputRef}
      onUpdate={update}
      onChangeCompaction={changeCompaction}
      onSave={save}
      onRemove={onRemove}
      onBack={onBack}
      onInvalidCapture={onInvalidCapture}
      onChange={onChange}
    />
  )
}
