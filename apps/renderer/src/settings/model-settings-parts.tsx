/**
 * Module: renderer/settings/model-settings-parts
 * Responsibility: provider service inventory, actions and notices for model settings.
 * Boundary: presentational layout parts; draft, IPC and mutation state live in model-settings-state.
 */
import type { ReactElement } from 'react'
import type { ModelProvider, ModelProviderView } from '@workspace/shared/capabilities'
import { Trash2 } from 'lucide-react'
import { Button } from '@workspace/ui/components/button'
import { ConfirmAction } from '../app/confirm-action.tsx'
import { matchingPresetKey, modelProviderPresets, type ModelProviderPreset } from './model-presets.ts'
import { providerStatusSummary, type ProviderStatusTone } from './model-status.ts'
import { SettingsListRow, SettingsServiceRow } from './settings-list-row.tsx'
import { SettingsQuietButton } from './settings-feedback.tsx'

const providerMetaClass = (tone: ProviderStatusTone): string => {
  if (tone === 'error') return 'settings-row-meta is-error'
  if (tone === 'attention') return 'settings-row-meta is-warning'
  return 'settings-row-meta'
}

const SavedProviderRow = ({
  name,
  provider,
  onEditProvider,
  onRemoveProvider,
}: {
  name: string
  provider: ModelProviderView
  onEditProvider: (id: string) => void
  onRemoveProvider: (provider: { id: string; name: string }) => void
}): ReactElement => {
  const status = providerStatusSummary(provider)
  return (
    <div className="settings-list-row model-provider-row">
      <button type="button" className="model-provider-open" onClick={(): void => onEditProvider(provider.id)}>
        <span className="settings-row-copy">
          <span className="settings-row-name">{name}</span>
          <span className={providerMetaClass(status.tone)}>{status.label}</span>
        </span>
      </button>
      <div className="settings-row-actions">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="model-provider-remove"
          aria-label={`移除服务 ${name}`}
          title="移除服务"
          onClick={(): void => onRemoveProvider({ id: provider.id, name })}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}

/** Common services plus saved custom services; saved rows open the dialog and expose row removal. */
export const ModelProviderList = ({
  providers,
  onSelectPreset,
  onEditProvider,
  onRemoveProvider,
}: {
  providers: readonly ModelProviderView[]
  onSelectPreset: (preset: ModelProviderPreset) => void
  onEditProvider: (id: string) => void
  onRemoveProvider: (provider: { id: string; name: string }) => void
}): ReactElement => {
  const matched = modelProviderPresets.flatMap((preset) => {
    const saved = providers.find((provider) => matchingPresetKey(provider) === preset.key)
    return saved ? [{ key: preset.key, saved }] : []
  })
  const matchedIds = new Set(matched.map(({ saved }) => saved.id))
  const extraProviders = providers.filter((provider) => !matchedIds.has(provider.id))
  const matchedByPreset = new Map(matched.map(({ key, saved }) => [key, saved] as const))
  const hasSavedCustom = extraProviders.length > 0
  return (
    <>
      <section className="settings-section" aria-label="常用服务">
        <div className="settings-list is-flush">
          {modelProviderPresets.map((preset) => {
            const saved = matchedByPreset.get(preset.key)
            if (!saved) {
              const name = preset.key === 'custom' && hasSavedCustom ? '添加自定义兼容接口' : preset.name
              return <SettingsServiceRow key={preset.key} name={name} description={preset.description} onSelect={(): void => onSelectPreset(preset)} />
            }
            return <SavedProviderRow key={preset.key} name={preset.name} provider={saved} onEditProvider={onEditProvider} onRemoveProvider={onRemoveProvider} />
          })}
        </div>
      </section>
      {extraProviders.length ? (
        <section className="settings-section" aria-label="自定义服务">
          <div className="settings-section-head">
            <h3 className="settings-section-title">自定义服务</h3>
          </div>
          <div className="settings-list">
            {extraProviders.map((provider) => (
              <SavedProviderRow key={provider.id} name={provider.name} provider={provider} onEditProvider={onEditProvider} onRemoveProvider={onRemoveProvider} />
            ))}
          </div>
        </section>
      ) : null}
    </>
  )
}

const modelEntrySummary = (model: ModelProvider['models'][number]): string =>
  [model.input.includes('image') ? '图片' : null, model.reasoning ? '推理' : null, model.compaction !== undefined ? '自定义压缩' : null]
    .filter((label): label is string => label !== null)
    .join(' · ') || '默认配置'

/** Compact manual-model rows; clicking one switches the main dialog to the model entry view. */
export const ManualModelList = ({ models, modelKeys, onEdit }: { models: readonly ModelProvider['models'][number][]; modelKeys: readonly string[]; onEdit: (index: number) => void }): ReactElement => (
  <div className="model-entry-list">
    {models.map((model, index) => {
      const displayName = model.name || model.id || `未命名模型 ${index + 1}`
      return (
        <SettingsListRow
          key={modelKeys[index] ?? index}
          className="model-entry-row"
          data-model-entry-key={modelKeys[index] ?? `model-${index}`}
          onSelect={(): void => onEdit(index)}
          content={
            <>
              <span className="model-entry-name">{displayName}</span>
              <span className="model-entry-summary">{modelEntrySummary(model)}</span>
            </>
          }
        />
      )
    })}
  </div>
)

/** Primary dialog actions aligned to the trailing edge. */
export const ModelSettingsActions = ({ onCancel, submitLabel, submitDisabled }: { onCancel: () => void; submitLabel: string; submitDisabled: boolean }): ReactElement => (
  <div className="settings-form-actions is-end">
    <SettingsQuietButton onClick={onCancel}>取消</SettingsQuietButton>
    <Button type="submit" disabled={submitDisabled}>
      {submitLabel}
    </Button>
  </div>
)

/** Confirmation dialog shown before deleting a saved model provider. */
export const RemoveProviderDialog = ({
  removing,
  pending,
  onCancel,
  onConfirm,
}: {
  removing: { id: string; name: string } | null
  pending: boolean
  onCancel: () => void
  onConfirm: (id: string) => void
}): ReactElement | null =>
  removing ? (
    <ConfirmAction title={`删除模型接口“${removing.name}”？`} confirm={pending ? '正在删除…' : '删除服务'} pending={pending} onCancel={onCancel} onConfirm={(): void => onConfirm(removing.id)} />
  ) : null
