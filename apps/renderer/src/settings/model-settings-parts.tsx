/**
 * Module: renderer/settings/model-settings-parts
 * Responsibility: provider inventory, service chooser, detail heading, actions and notices for model settings.
 * Boundary: presentational layout parts; draft, IPC and mutation state live in model-settings-state.
 */
import type { ReactElement, RefObject } from 'react'
import type { ModelProviderView } from '@workspace/shared/capabilities'
import { Alert, AlertDescription } from '@workspace/ui/components/alert'
import { Button } from '@workspace/ui/components/button'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { ConfirmAction } from '../app/confirm-action.tsx'
import { modelProviderPresets, type ModelProviderPreset } from './model-presets.ts'
import { providerStatusSummary, type ProviderStatusTone } from './model-status.ts'

const providerToneClass = (tone: ProviderStatusTone): string => (tone === 'muted' ? '' : ` is-${tone}`)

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
  <section className="model-provider-section" aria-labelledby="model-services-title">
    <div className="model-section-head">
      <h2 id="model-services-title" ref={headingRef} tabIndex={-1}>
        模型服务
      </h2>
      <Button type="button" variant="ghost" size="sm" className="model-text-action" onClick={onAdd}>
        <Plus aria-hidden="true" />
        添加服务
      </Button>
    </div>
    <div className="model-provider-list">
      {providers.map((provider) => {
        const status = providerStatusSummary(provider)
        return (
          <button key={provider.id} type="button" className="model-provider-row" onClick={(): void => onOpen(provider.id)}>
            <span className="model-provider-copy">
              <span className="model-provider-name">{provider.name}</span>
              <span className={`model-provider-status${providerToneClass(status.tone)}`}>{status.label}</span>
            </span>
            <ChevronRight aria-hidden="true" className="model-row-chevron" />
          </button>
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
  <section className="model-choose" aria-labelledby="model-choose-title">
    {hasSavedProviders ? (
      <button type="button" className="model-back-link" onClick={onBack}>
        <ChevronLeft aria-hidden="true" />
        模型服务
      </button>
    ) : null}
    <header className="model-choose-heading">
      <h2 id="model-choose-title" ref={headingRef} tabIndex={-1}>
        连接模型服务
      </h2>
      <p>选择服务并填入 API Key。API Key 只保存在本机。</p>
    </header>
    <div className="model-service-options">
      {modelProviderPresets.map((preset) => (
        <button key={preset.key} type="button" className="model-service-option" onClick={(): void => onSelect(preset)}>
          <span className="model-service-option-name">{preset.name}</span>
          <span className="model-service-option-meta">{preset.description}</span>
          <ChevronRight aria-hidden="true" className="model-row-chevron" />
        </button>
      ))}
    </div>
  </section>
)

/** Provider title and a one-line indication of protocol and connection state. */
export const ModelDetailHeader = ({ title, subtitle, headingRef }: { title: string; subtitle: string; headingRef: RefObject<HTMLHeadingElement | null> }): ReactElement => (
  <header className="model-detail-head">
    <h2 ref={headingRef} tabIndex={-1}>
      {title}
    </h2>
    <p>{subtitle}</p>
  </header>
)

/** Primary save/cancel cluster; secondary model actions live beside the models they affect. */
export const ModelSettingsActions = ({
  provider,
  editing,
  onCancel,
}: {
  provider: { listing?: boolean | undefined; models: readonly unknown[] }
  editing: boolean
  onCancel: () => void
}): ReactElement => (
  <div className="model-form-actions">
    <Button disabled={provider.listing === false && !provider.models.length} type="submit">
      {editing ? '保存更改' : '连接模型服务'}
    </Button>
    <Button type="button" variant="ghost" className="model-cancel-action" onClick={onCancel}>
      取消
    </Button>
  </div>
)

/** Mutation and validation failures stay attached to the detail form that produced them. */
export const ModelSettingsNotices = ({ message }: { message: string }): ReactElement | null =>
  message ? (
    <Alert variant="destructive" className="model-form-alert">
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
