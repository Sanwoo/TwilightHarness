import type { ModelProviderView } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { ChevronDown, ChevronLeft, Plus } from 'lucide-react'
import { useEffect, useRef, type ReactElement, type RefObject } from 'react'
import { ProviderCatalogStatus } from './model-catalog-status.tsx'
import { ModelEntryFields } from './model-entry-fields.tsx'
import { ModelPicker } from './model-picker.tsx'
import { ModelProviderAdvancedFields, ModelProviderConnectionFields } from './model-provider-fields.tsx'
import { ModelDetailHeader, ModelProviderList, ModelProviderPresets, ModelSettingsActions, ModelSettingsNotices, RemoveProviderDialog } from './model-settings-parts.tsx'
import { useModelProviderActions, useModelSettingsController, useModelSettingsFormHandlers, type ModelProviderActions, type ModelSettingsController } from './model-settings-state.ts'
import { modelApiLabel, providerCatalogKey, providerStatusSummary } from './model-status.ts'

const ModelDefaultRow = (): ReactElement => (
  <section className="model-default-row" aria-label="默认模型">
    <h2>默认模型</h2>
    <ModelPicker showSettingsLink={false} />
  </section>
)

interface ModelDetailProps {
  snapshot: LocalSnapshot
  controller: ModelSettingsController
  actions: ModelProviderActions
  selectedProvider: ModelProviderView | undefined
  headingRef: RefObject<HTMLHeadingElement | null>
}

const ModelProviderModelsSection = ({
  provider,
  selectedProvider,
  discovered,
  modelKeys,
  actions,
  updateModel,
  removeModel,
}: Pick<ModelDetailProps, 'selectedProvider' | 'actions'> & {
  provider: ModelSettingsController['provider']
  discovered: ModelSettingsController['discovered']
  modelKeys: ModelSettingsController['modelKeys']
  updateModel: ModelSettingsController['updateModel']
  removeModel: ModelSettingsController['removeModel']
}): ReactElement => (
  <section className="model-detail-section" aria-label="模型列表">
    <h3 className="model-section-title">模型</h3>
    {selectedProvider ? <ProviderCatalogStatus key={providerCatalogKey(selectedProvider)} provider={selectedProvider} /> : null}
    {provider.models.length ? (
      <div className="model-entry-list">
        {provider.models.map((model, index) => (
          <ModelEntryFields key={modelKeys[index] ?? index} index={index} model={model} onUpdate={updateModel} onRemove={(): void => removeModel(index)} />
        ))}
      </div>
    ) : null}
    <div className="model-model-actions">
      <Button type="button" variant="ghost" size="sm" className="model-text-action" onClick={actions.addModel}>
        <Plus aria-hidden="true" />
        添加模型
      </Button>
      <Button type="button" variant="ghost" size="sm" className="model-text-action" disabled={!provider.baseURL || !provider.id || provider.listing === false} onClick={actions.discoverModels}>
        获取模型列表
      </Button>
    </div>
    {provider.listing === false && !provider.models.length ? <p className="model-discovery-note">未使用远端目录时，请先手动添加一个模型。</p> : null}
    {discovered ? (
      <p role="status" className="model-discovery-note">
        已发现 {discovered.length} 个模型
        {discovered.length ? `：${discovered.slice(0, 4).join('、')}${discovered.length > 4 ? '…' : ''}` : ''}。保存服务后自动同步目录。
      </p>
    ) : null}
  </section>
)

const ModelProviderDetail = ({ snapshot, controller, actions, selectedProvider, headingRef }: ModelDetailProps): ReactElement => {
  const { provider, presetKey, key, memory, editing, discovered, message, modelKeys, setProvider, setKey, setMemory, reset, setView, updateModel, removeModel } = controller
  const hasSavedProviders = snapshot.models.providers.length > 0
  const showEndpoint = presetKey === null || presetKey === 'custom'
  const title = provider.name.trim() || provider.id.trim() || '连接模型服务'
  const subtitle = `${modelApiLabel(provider.api)} · ${editing && selectedProvider ? providerStatusSummary(selectedProvider).label : '尚未保存'}`
  const cancel = (): void => {
    reset()
    setView(hasSavedProviders ? 'list' : 'choose')
  }

  return (
    <section className="model-detail" aria-label="模型服务详情">
      <button type="button" className="model-back-link" onClick={(): void => setView(hasSavedProviders ? 'list' : 'choose')}>
        <ChevronLeft aria-hidden="true" />
        {hasSavedProviders ? '模型服务' : '选择服务'}
      </button>
      <ModelDetailHeader title={title} subtitle={subtitle} headingRef={headingRef} />

      <section className="model-detail-section" aria-label="连接配置">
        <h3 className="model-section-title">连接</h3>
        <ModelProviderConnectionFields provider={provider} editing={editing} apiKey={key} memory={memory} showEndpoint={showEndpoint} onProvider={setProvider} onKey={setKey} onMemory={setMemory} />
      </section>

      <ModelProviderModelsSection
        provider={provider}
        selectedProvider={selectedProvider}
        discovered={discovered}
        modelKeys={modelKeys}
        actions={actions}
        updateModel={updateModel}
        removeModel={removeModel}
      />

      <div className="model-advanced-zone">
        <details className="model-advanced">
          <summary>
            <span>高级选项</span>
            <ChevronDown aria-hidden="true" className="model-advanced-chevron" />
          </summary>
          <ModelProviderAdvancedFields provider={provider} editing={editing} onProvider={setProvider} showEndpoint={showEndpoint} />
        </details>
      </div>

      <ModelSettingsActions provider={provider} editing={editing} onCancel={cancel} />
      <ModelSettingsNotices message={message} />
      {editing ? (
        <div className="model-remove-zone">
          <Button type="button" variant="ghost" size="sm" className="model-remove-button" onClick={(): void => actions.removeProvider({ id: provider.id, name: provider.name })}>
            移除服务…
          </Button>
        </div>
      ) : null}
    </section>
  )
}

/** Saved secrets are write-only; the enclosing profile panel remounts when its scope changes. */
export const ModelSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const controller = useModelSettingsController(snapshot)
  const handlers = useModelSettingsFormHandlers(controller)
  const actions = useModelProviderActions(controller, snapshot.models.providers)
  const selectedProvider = controller.editing ? snapshot.models.providers.find((saved) => saved.id === controller.provider.id) : undefined
  const hasSavedProviders = snapshot.models.providers.length > 0
  const viewHeading = useRef<HTMLHeadingElement>(null)
  const previousView = useRef(controller.view)
  useEffect((): void => {
    if (previousView.current === controller.view) return
    previousView.current = controller.view
    const scroller = viewHeading.current?.closest<HTMLElement>('.settings-content')
    if (scroller) scroller.scrollTop = 0
    viewHeading.current?.focus({ preventScroll: true })
  }, [controller.view])
  return (
    <div className="model-settings-page">
      {controller.view === 'list' && hasSavedProviders ? <ModelDefaultRow /> : null}
      <form aria-label="模型接口配置" onInvalidCapture={handlers.onInvalidCapture} onChange={handlers.onChange} onSubmit={handlers.onSubmit}>
        <RemoveProviderDialog removing={controller.removing} onCancel={(): void => controller.setRemoving(null)} onConfirm={actions.confirmRemove} />
        <FieldSet disabled={busy || controller.pending} className="model-settings-form">
          <FieldLegend className="sr-only">模型服务</FieldLegend>
          {controller.view === 'list' ? (
            <ModelProviderList providers={snapshot.models.providers} headingRef={viewHeading} onAdd={actions.addProvider} onOpen={actions.editProvider} />
          ) : controller.view === 'choose' ? (
            <ModelProviderPresets hasSavedProviders={hasSavedProviders} headingRef={viewHeading} onBack={(): void => controller.setView('list')} onSelect={actions.applyPreset} />
          ) : (
            <ModelProviderDetail snapshot={snapshot} controller={controller} actions={actions} selectedProvider={selectedProvider} headingRef={viewHeading} />
          )}
        </FieldSet>
      </form>
    </div>
  )
}
