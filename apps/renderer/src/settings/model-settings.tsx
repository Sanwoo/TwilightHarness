import type { ModelProviderView } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Plus } from 'lucide-react'
import { useEffect, useRef, type ReactElement, type RefObject } from 'react'
import { ProviderCatalogStatus } from './model-catalog-status.tsx'
import { ModelEntryFields } from './model-entry-fields.tsx'
import { ModelPicker } from './model-picker.tsx'
import { ModelProviderAdvancedFields, ModelProviderConnectionFields } from './model-provider-fields.tsx'
import { ModelProviderList, ModelProviderPresets, ModelSettingsActions, ModelSettingsNotices, RemoveProviderDialog } from './model-settings-parts.tsx'
import { SettingsDetails } from './settings-details.tsx'
import { SettingsTextButton } from './settings-feedback.tsx'
import { SettingsDetailBreadcrumb } from './settings-detail-breadcrumb.tsx'
import { useModelProviderActions, useModelSettingsController, useModelSettingsFormHandlers, type ModelProviderActions, type ModelSettingsController } from './model-settings-state.ts'
import { modelApiLabel, providerCatalogKey, providerStatusSummary } from './model-status.ts'

const ModelDefaultRow = (): ReactElement => (
  <section className="model-default-row" aria-label="默认模型">
    <h2 className="settings-section-title">默认模型</h2>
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
  <>
    <section className="settings-section" aria-label="模型目录">
      <div className="settings-section-head">
        <h3 className="settings-section-title">模型目录</h3>
        {selectedProvider ? null : (
          <SettingsTextButton disabled={!provider.baseURL || !provider.id} onClick={actions.discoverModels}>
            获取模型列表
          </SettingsTextButton>
        )}
      </div>
      {selectedProvider ? (
        <ProviderCatalogStatus key={providerCatalogKey(selectedProvider)} provider={selectedProvider} />
      ) : (
        <p className="settings-status-line">保存服务后自动同步模型目录，也可先获取模型列表。</p>
      )}
      {discovered ? (
        <p role="status" className="settings-status-line">
          已发现 {discovered.length} 个模型
          {discovered.length ? `：${discovered.slice(0, 4).join('、')}${discovered.length > 4 ? '…' : ''}` : ''}。保存服务后自动同步目录。
        </p>
      ) : null}
    </section>
    <section className="settings-section" aria-label="模型参数">
      <div className="settings-section-head">
        <h3 className="settings-section-title">模型参数</h3>
        <SettingsTextButton onClick={actions.addModel}>
          <Plus aria-hidden="true" />
          添加模型
        </SettingsTextButton>
      </div>
      <p className="settings-status-line">上下文、输出与压缩设置会覆盖目录默认值；留空的压缩项沿用默认策略。</p>
      {provider.models.length ? (
        <div className="model-entry-list">
          {provider.models.map((model, index) => (
            <ModelEntryFields key={modelKeys[index] ?? index} index={index} model={model} onUpdate={updateModel} onRemove={(): void => removeModel(index)} />
          ))}
        </div>
      ) : null}
    </section>
  </>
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
    <section className="settings-view" aria-label="模型服务详情">
      <SettingsDetailBreadcrumb
        items={[
          { label: '本机设置' },
          { label: '模型' },
          { label: hasSavedProviders ? '模型服务' : '选择服务', onClick: (): void => setView(hasSavedProviders ? 'list' : 'choose') },
          { label: title },
        ]}
      />
      <header className="settings-view-head">
        <h2 ref={headingRef} tabIndex={-1} className="settings-page-title">
          {title}
        </h2>
        <p className="settings-page-subtitle">{subtitle}</p>
      </header>

      <section className="settings-section" aria-label="连接配置">
        <h3 className="settings-section-title">连接</h3>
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

      <SettingsDetails summary="高级选项" className="model-advanced">
        <ModelProviderAdvancedFields provider={provider} editing={editing} onProvider={setProvider} showEndpoint={showEndpoint} />
      </SettingsDetails>

      <ModelSettingsNotices message={message} />
      <ModelSettingsActions editing={editing} onCancel={cancel} />
      {editing ? (
        <div className="settings-danger-zone">
          <Button type="button" variant="ghost" className="settings-danger-link" onClick={(): void => actions.removeProvider({ id: provider.id, name: provider.name })}>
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
    <div className="settings-column">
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
