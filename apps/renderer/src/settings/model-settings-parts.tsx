/**
 * Module: renderer/settings/model-settings-parts
 * Responsibility: provider inventory, service chooser, actions and notices for model settings.
 * Boundary: presentational layout parts; draft, IPC and mutation state live in model-settings-state.
 */
import type { ReactElement, RefObject } from 'react'
import type { ModelProviderView } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { Plus } from 'lucide-react'
import { ConfirmAction } from '../app/confirm-action.tsx'
import { modelProviderPresets, type ModelProviderPreset } from './model-presets.ts'
import { providerStatusSummary, type ProviderStatusTone } from './model-status.ts'
import { SettingsListRow, SettingsServiceRow } from './settings-list-row.tsx'
import { SettingsQuietButton, SettingsTextButton } from './settings-feedback.tsx'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'

const providerMetaClass = (tone: ProviderStatusTone): string => {
  if (tone === 'error') return 'settings-row-meta is-error'
  if (tone === 'attention') return 'settings-row-meta is-warning'
  return 'settings-row-meta'
}

/** Saved-service inventory; a row opens the single-column detail view instead of exposing an inline editor. */
export const ModelProviderList = ({
  providers,
  headingRef,
  onAdd,
  onOpen,
}: {
  providers: readonly ModelProviderView[]
  headingRef: RefObject<HTMLHeadingElement | null>
  onAdd: () => void
  onOpen: (id: string) => void
}): ReactElement => (
  <section className="settings-section" aria-labelledby="model-services-title">
    <div className="settings-section-head">
      <h2 id="model-services-title" ref={headingRef} tabIndex={-1} className="settings-section-title">
        模型服务
      </h2>
      <SettingsTextButton onClick={onAdd}>
        <Plus aria-hidden="true" />
        添加服务
      </SettingsTextButton>
    </div>
    <div className="settings-list">
      {providers.map((provider) => {
        const status = providerStatusSummary(provider)
        return (
          <SettingsListRow
            key={provider.id}
            onSelect={(): void => onOpen(provider.id)}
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
)

/** Service-first setup step; the chosen preset prefills the connection form on the next view. */
export const ModelProviderPresets = ({
  hasSavedProviders,
  headingRef,
  onBack,
  onSelect,
}: {
  hasSavedProviders: boolean
  headingRef: RefObject<HTMLHeadingElement | null>
  onBack: () => void
  onSelect: (preset: ModelProviderPreset) => void
}): ReactElement => (
  <section className="settings-view" aria-labelledby="model-choose-title">
    <SettingsDetailBreadcrumb
      items={
        hasSavedProviders
          ? [{ label: '本机设置' }, { label: '模型' }, { label: '模型服务', onClick: onBack }, { label: '连接模型服务' }]
          : [{ label: '本机设置' }, { label: '模型' }, { label: '连接模型服务' }]
      }
    />
    <header className={hasSavedProviders ? 'settings-view-head' : 'settings-view-head is-top'}>
      <h2 id="model-choose-title" ref={headingRef} tabIndex={-1} className="settings-page-title">
        连接模型服务
      </h2>
      <p className="settings-page-subtitle">选择服务并填入 API Key。API Key 会以明文保存在本机配置文件中。</p>
    </header>
    <div className="settings-list is-flush">
      {modelProviderPresets.map((preset) => (
        <SettingsServiceRow key={preset.key} name={preset.name} description={preset.description} onSelect={(): void => onSelect(preset)} />
      ))}
    </div>
  </section>
)

/** Primary save/cancel cluster; secondary model actions live beside the models they affect. */
export const ModelSettingsActions = ({ editing, onCancel }: { editing: boolean; onCancel: () => void }): ReactElement => (
  <div className="settings-form-actions">
    <Button type="submit">{editing ? '保存更改' : '连接模型服务'}</Button>
    <SettingsQuietButton onClick={onCancel}>取消</SettingsQuietButton>
  </div>
)

/** Mutation and validation failures stay attached to the detail form that produced them. */
export const ModelSettingsNotices = ({ message }: { message: string }): ReactElement | null =>
  message ? (
    <Alert variant="destructive" className="settings-notice">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  ) : null

/** Confirmation dialog shown before deleting a saved model provider. */
export const RemoveProviderDialog = ({
  removing,
  onCancel,
  onConfirm,
}: {
  removing: { id: string; name: string } | null
  onCancel: () => void
  onConfirm: (id: string) => void
}): ReactElement | null => (removing ? <ConfirmAction title={`删除模型接口“${removing.name}”？`} confirm="删除服务" onCancel={onCancel} onConfirm={(): void => onConfirm(removing.id)} /> : null)
