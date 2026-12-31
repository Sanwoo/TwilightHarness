import type { ModelProvider, ModelProviderView } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { useLayoutEffect, useRef, useState, type FormEvent, type ReactElement } from 'react'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { ProviderCatalogStatus } from './model-catalog-status.tsx'
import { useModelDiscovery, validEndpoint, type ModelDiscoveryState } from './model-discovery.ts'
import { ModelDiscoverySection } from './model-discovery-section.tsx'
import { ModelEntryView } from './model-entry-view.tsx'
import type { ModelEntry } from './model-entry-fields.tsx'
import { ModelProviderConnectionFields } from './model-provider-fields.tsx'
import { ManualModelList, ModelProviderList, ModelSettingsActions, RemoveProviderDialog } from './model-settings-parts.tsx'
import { SettingsPageHeader } from './settings-page-header.tsx'
import { useModelProviderActions, useModelSettingsController, useModelSettingsFormHandlers, type ModelProviderActions, type ModelSettingsController } from './model-settings-state.ts'
import { providerCatalogKey } from './model-status.ts'

const customProviderHasUsableModels = (provider: ModelProvider, discovery: ModelDiscoveryState, editing: boolean, selectedProvider: ModelProviderView | undefined): boolean => {
  if (provider.models.length > 0) return true
  if (discovery.status === 'ready' && discovery.models.length > 0) return true
  if (!editing || !selectedProvider) return false
  if (selectedProvider.baseURL !== provider.baseURL || selectedProvider.api !== provider.api) return false
  return selectedProvider.catalog.status === 'ready' && selectedProvider.catalog.models.length > 0
}

const ManualModelsSection = ({ models, modelKeys, onEdit }: { models: readonly ModelEntry[]; modelKeys: readonly string[]; onEdit: (index: number) => void }): ReactElement => (
  <section className="model-manual-models" aria-label="手动模型与覆盖">
    <div className="settings-section-head">
      <h4 className="settings-section-title">手动模型与覆盖</h4>
    </div>
    <ManualModelList models={models} modelKeys={modelKeys} onEdit={onEdit} />
  </section>
)

interface ModelProviderFormProps {
  controller: ModelSettingsController
  discovery: ModelDiscoveryState
  customService: boolean
  selectedProvider: ModelProviderView | undefined
  endpointChanged: boolean
  canSave: boolean
  locked: boolean
  onManualAdd: () => void
  onEditModel: (index: number) => void
  onCancel: () => void
  onInvalidCapture: (event: FormEvent<HTMLFormElement>) => void
  onChange: (event: FormEvent<HTMLFormElement>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

const ModelProviderForm = ({
  controller,
  discovery,
  customService,
  selectedProvider,
  endpointChanged,
  canSave,
  locked,
  onManualAdd,
  onEditModel,
  onCancel,
  onInvalidCapture,
  onChange,
  onSubmit,
}: ModelProviderFormProps): ReactElement => {
  const { provider, key, editing, modelKeys, setProvider, setKey } = controller
  return (
    <form aria-label="模型接口配置" onInvalidCapture={onInvalidCapture} onChange={onChange} onSubmit={onSubmit}>
      <FieldSet disabled={locked} className="model-settings-form">
        <FieldLegend className="sr-only">模型服务</FieldLegend>
        <ModelProviderConnectionFields provider={provider} editing={editing} apiKey={key} showEndpoint={customService} onProvider={setProvider} onKey={setKey} />
        {selectedProvider && !customService ? (
          <div className="model-provider-catalog">
            <ProviderCatalogStatus key={providerCatalogKey(selectedProvider)} provider={selectedProvider} />
          </div>
        ) : null}
        {customService ? (
          <div className="model-provider-extra">
            <ModelDiscoverySection discovery={discovery} editing={editing} endpointChanged={endpointChanged} locked={locked} onManualAdd={onManualAdd} />
            {provider.models.length > 0 ? <ManualModelsSection models={provider.models} modelKeys={modelKeys} onEdit={onEditModel} /> : null}
          </div>
        ) : null}
        <ModelSettingsActions onCancel={onCancel} submitLabel={editing ? '保存' : '连接'} submitDisabled={!canSave} />
      </FieldSet>
    </form>
  )
}

interface ModelProviderDialogProps {
  controller: ModelSettingsController
  actions: ModelProviderActions
  savedProviders: readonly ModelProviderView[]
  selectedProvider: ModelProviderView | undefined
  busy: boolean
  onInvalidCapture: (event: FormEvent<HTMLFormElement>) => void
  onChange: (event: FormEvent<HTMLFormElement>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

type ModelEntryTrigger = { kind: 'add' } | { kind: 'row'; key: string }

const useModelEntryEditor = ({
  controller,
  actions,
}: Pick<ModelProviderDialogProps, 'controller' | 'actions'>): {
  entryEditor: { index: number | null; key: string } | null
  editingModel: ModelEntry | undefined
  openNew: () => void
  openEdit: (index: number) => void
  close: () => void
  save: (model: ModelEntry) => void
  remove: () => void
} => {
  const { provider, modelKeys, updateModel, removeModel } = controller
  const [entryEditor, setEntryEditor] = useState<{ index: number | null; key: string } | null>(null)
  const close = (): void => setEntryEditor(null)
  const save = (model: ModelEntry): void => {
    if (!entryEditor) return
    if (entryEditor.index === null) actions.addModel(model)
    else updateModel(entryEditor.index, { ...model, compaction: model.compaction })
    close()
  }
  const remove = (): void => {
    if (entryEditor && entryEditor.index !== null) removeModel(entryEditor.index)
    close()
  }
  return {
    entryEditor,
    editingModel: entryEditor && entryEditor.index !== null ? provider.models[entryEditor.index] : undefined,
    openNew: (): void => setEntryEditor({ index: null, key: 'new-model' }),
    openEdit: (index): void => setEntryEditor({ index, key: modelKeys[index] ?? `model-${index}` }),
    close,
    save,
    remove,
  }
}

const ModelProviderDialog = ({ controller, actions, savedProviders, selectedProvider, busy, onInvalidCapture, onChange, onSubmit }: ModelProviderDialogProps): ReactElement => {
  const { provider, presetKey, key, editing, pending, scope } = controller
  const customService = presetKey === null || presetKey === 'custom'
  const locked = busy || pending
  const focus = useDialogReturnFocus()
  const contentRef = useRef<HTMLDivElement>(null)
  const providerScrollTopRef = useRef(0)
  const previousEntryOpenRef = useRef(false)
  const returnFocusRef = useRef<ModelEntryTrigger | null>(null)
  const discovery = useModelDiscovery({ scopeId: scope.scopeId, generation: scope.generation, provider, apiKey: key, editing, savedProvider: selectedProvider, enabled: customService })
  const editor = useModelEntryEditor({ controller, actions })
  const { entryEditor } = editor
  const openNewModel = (): void => {
    returnFocusRef.current = { kind: 'add' }
    providerScrollTopRef.current = contentRef.current?.scrollTop ?? 0
    editor.openNew()
  }
  const openEditModel = (index: number): void => {
    returnFocusRef.current = { kind: 'row', key: controller.modelKeys[index] ?? `model-${index}` }
    providerScrollTopRef.current = contentRef.current?.scrollTop ?? 0
    editor.openEdit(index)
  }
  useLayoutEffect(() => {
    const content = contentRef.current
    if (!content) return
    const entryOpen = entryEditor !== null
    if (entryOpen && !previousEntryOpenRef.current) {
      content.scrollTop = 0
    } else if (!entryOpen && previousEntryOpenRef.current) {
      content.scrollTop = providerScrollTopRef.current
    }
    if (!entryOpen && previousEntryOpenRef.current) {
      const target = returnFocusRef.current
      returnFocusRef.current = null
      const row = target?.kind === 'row' ? content.querySelector<HTMLElement>(`[data-model-entry-key="${CSS.escape(target.key)}"]`) : null
      const add = content.querySelector<HTMLElement>('[data-model-manual-add]')
      const focusTarget = target?.kind === 'row' ? (row ?? add) : add
      focusTarget?.focus({ preventScroll: true })
    }
    previousEntryOpenRef.current = entryOpen
  }, [entryEditor])
  const entryTitle = entryEditor
    ? entryEditor.index === null
      ? '添加手动模型'
      : `编辑模型 ${editor.editingModel?.name || editor.editingModel?.id || '手动模型'}`
    : `${editing ? '编辑' : '连接'} ${provider.name.trim() || provider.id.trim() || '模型服务'}`
  const endpointChanged = !!selectedProvider && (selectedProvider.baseURL !== provider.baseURL || selectedProvider.api !== provider.api)
  const canSave = !customService || provider.baseURL === '' || (validEndpoint(provider.baseURL) && customProviderHasUsableModels(provider, discovery, editing, selectedProvider))
  return (
    <Dialog
      open
      onOpenChange={(open): void => {
        if (open || locked) return
        if (entryEditor) editor.close()
        else actions.cancelDialog()
      }}
    >
      <DialogContent ref={contentRef} className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" showCloseButton={!locked} {...focus}>
        <DialogHeader>
          <DialogTitle>{entryTitle}</DialogTitle>
          <DialogDescription className="sr-only">{entryEditor ? '配置手动模型参数与压缩覆盖' : '配置模型服务连接'}</DialogDescription>
        </DialogHeader>
        {entryEditor ? (
          <ModelEntryView
            key={entryEditor.key}
            index={entryEditor.index}
            model={editor.editingModel}
            savedProviders={savedProviders}
            draftProvider={provider}
            discoveryModels={discovery.models}
            locked={locked}
            onSave={editor.save}
            onRemove={editor.remove}
            onBack={editor.close}
            onInvalidCapture={onInvalidCapture}
            onChange={onChange}
          />
        ) : (
          <ModelProviderForm
            controller={controller}
            discovery={discovery}
            customService={customService}
            selectedProvider={selectedProvider}
            endpointChanged={endpointChanged}
            canSave={canSave}
            locked={locked}
            onManualAdd={openNewModel}
            onEditModel={openEditModel}
            onCancel={actions.cancelDialog}
            onInvalidCapture={onInvalidCapture}
            onChange={onChange}
            onSubmit={onSubmit}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Saved secrets are write-only; the enclosing profile panel remounts when its scope changes. */
export const ModelSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const controller = useModelSettingsController(snapshot)
  const handlers = useModelSettingsFormHandlers(controller)
  const actions = useModelProviderActions(controller, snapshot.models.providers)
  const selectedProvider = controller.editing ? snapshot.models.providers.find((saved) => saved.id === controller.provider.id) : undefined
  return (
    <div className="settings-column">
      <section className="settings-view" aria-labelledby="model-services-title">
        <SettingsPageHeader title="模型" id="model-services-title" />
        <ModelProviderList providers={snapshot.models.providers} onSelectPreset={actions.openPreset} onEditProvider={actions.editProvider} onRemoveProvider={actions.removeProvider} />
      </section>
      {controller.view === 'dialog' ? (
        <ModelProviderDialog
          controller={controller}
          actions={actions}
          savedProviders={snapshot.models.providers}
          selectedProvider={selectedProvider}
          busy={busy}
          onInvalidCapture={handlers.onInvalidCapture}
          onChange={handlers.onChange}
          onSubmit={handlers.onSubmit}
        />
      ) : null}
      <RemoveProviderDialog removing={controller.removing} pending={controller.pending} onCancel={(): void => controller.setRemoving(null)} onConfirm={actions.confirmRemove} />
    </div>
  )
}
