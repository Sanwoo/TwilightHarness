/**
 * Module: renderer/settings/model-settings-parts
 * Responsibility: provider service inventory, actions and notices for model settings.
 * Boundary: presentational layout parts; draft, IPC and mutation state live in model-settings-state.
 */
import type { ReactElement } from 'react'
import type { ModelProviderView } from '@workspace/shared/capabilities'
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

/** Common services plus saved custom services; every row opens the provider connection dialog. */
export const ModelProviderList = ({
  providers,
  onSelectPreset,
  onEditProvider,
}: {
  providers: readonly ModelProviderView[]
  onSelectPreset: (preset: ModelProviderPreset) => void
  onEditProvider: (id: string) => void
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
      <div className="settings-list is-flush">
        {modelProviderPresets.map((preset) => {
          const saved = matchedByPreset.get(preset.key)
          if (!saved) {
            const name = preset.key === 'custom' && hasSavedCustom ? '添加自定义兼容接口' : preset.name
            return <SettingsServiceRow key={preset.key} name={name} description={preset.description} onSelect={(): void => onSelectPreset(preset)} />
          }
          const status = providerStatusSummary(saved)
          return (
            <SettingsListRow
              key={preset.key}
              onSelect={(): void => onEditProvider(saved.id)}
              content={
                <>
                  <span className="settings-row-name">{preset.name}</span>
                  <span className={providerMetaClass(status.tone)}>{status.label}</span>
                </>
              }
            />
          )
        })}
      </div>
      {extraProviders.length ? (
        <section className="settings-section" aria-label="自定义服务">
          <h3 className="settings-section-title">自定义服务</h3>
          <div className="settings-list">
            {extraProviders.map((provider) => {
              const status = providerStatusSummary(provider)
              return (
                <SettingsListRow
                  key={provider.id}
                  onSelect={(): void => onEditProvider(provider.id)}
                  content={
                    <>
                      <span className="settings-row-name">{provider.name}</span>
                      <span className={providerMetaClass(status.tone)}>{status.label}</span>
                    </>
                  }
                />
              )
            })}
          </div>
        </section>
      ) : null}
    </>
  )
}

/** Primary dialog actions aligned to the trailing edge. */
export const ModelSettingsActions = ({ onCancel }: { onCancel: () => void }): ReactElement => (
  <div className="settings-form-actions is-end">
    <SettingsQuietButton onClick={onCancel}>取消</SettingsQuietButton>
    <Button type="submit">连接</Button>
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
