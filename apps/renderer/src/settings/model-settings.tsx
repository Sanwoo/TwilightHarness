import type { ModelProviderView } from '@workspace/shared/capabilities'
import type { LocalSnapshot } from '@workspace/shared/shell'
import { Button } from '@workspace/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@workspace/ui/components/dialog'
import { FieldLegend, FieldSet } from '@workspace/ui/components/field'
import { Skeleton } from '@workspace/ui/components/skeleton'
import { Plus } from 'lucide-react'
import { useState, type FormEvent, type ReactElement } from 'react'
import { useDialogReturnFocus } from '../hooks/use-dialog-return-focus.ts'
import { ProviderCatalogStatus } from './model-catalog-status.tsx'
import { useModelDiscovery } from './model-discovery.ts'
import { ModelEntryFields } from './model-entry-fields.tsx'
import { ModelProviderAdvancedFields, ModelProviderConnectionFields } from './model-provider-fields.tsx'
import { ModelProviderList, ModelSettingsActions, RemoveProviderDialog } from './model-settings-parts.tsx'
import { SettingsTextButton } from './settings-feedback.tsx'
import { SettingsPageHeader } from './settings-page-header.tsx'
import { useModelProviderActions, useModelSettingsController, useModelSettingsFormHandlers, type ModelProviderActions, type ModelSettingsController } from './model-settings-state.ts'
import { providerCatalogKey } from './model-status.ts'

interface ModelProviderDialogProps {
  controller: ModelSettingsController
  actions: ModelProviderActions
  selectedProvider: ModelProviderView | undefined
  busy: boolean
  onInvalidCapture: (event: FormEvent<HTMLFormElement>) => void
  onChange: (event: FormEvent<HTMLFormElement>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

const ModelProviderDialog = ({ controller, actions, selectedProvider, busy, onInvalidCapture, onChange, onSubmit }: ModelProviderDialogProps): ReactElement => {
  const { provider, presetKey, key, editing, modelKeys, pending, setProvider, setKey, updateModel, removeModel, scope } = controller
  const customService = presetKey === null || presetKey === 'custom'
  const displayName = provider.name.trim() || provider.id.trim() || '模型服务'
  const title = editing ? `编辑 ${displayName}` : `连接 ${displayName}`
  const locked = busy || pending
  const focus = useDialogReturnFocus()
  const discovery = useModelDiscovery({ scopeId: scope.scopeId, generation: scope.generation, provider, apiKey: key, editing, savedProvider: selectedProvider, enabled: customService })
  const [manualOpen, setManualOpen] = useState(false)
  const showManualModels = customService && (provider.models.length > 0 || manualOpen || discovery.status === 'error' || (discovery.status === 'ready' && discovery.models.length === 0))
  const discoveryButton = discovery.status === 'ready' ? '重新获取' : discovery.status === 'error' ? '重试' : '获取模型列表'
  const endpointChanged = !!selectedProvider && (selectedProvider.baseURL !== provider.baseURL || selectedProvider.api !== provider.api)
  const discoveryMessage =
    discovery.status === 'ready'
      ? discovery.models.length
        ? `已获取 ${discovery.models.length} 个模型：${discovery.models.slice(0, 8).join('、')}${discovery.models.length > 8 ? '…' : ''}`
        : '接口未返回模型，可手动添加模型。'
      : discovery.needsKey
        ? editing && !endpointChanged
          ? '已保存服务缺少 API Key，请输入 API Key 后获取模型列表。'
          : '已修改 Base URL 或 API 协议，请输入 API Key 后获取模型列表。'
        : discovery.canFetch
          ? editing || key.trim()
            ? '即将自动获取模型列表…'
            : '填写 API Key 后自动获取模型列表，也可点击“获取模型列表”。'
          : '填写 Base URL 后将自动获取模型列表。'
  return (
    <Dialog
      open
      onOpenChange={(open): void => {
        if (!open && !locked) actions.cancelDialog()
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl" showCloseButton={!locked} {...focus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">配置模型服务连接</DialogDescription>
        </DialogHeader>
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
                <ModelProviderAdvancedFields provider={provider} onProvider={setProvider} />
                <div className="model-discovery" aria-label="模型列表">
                  <div className="settings-section-head">
                    <h4 className="settings-section-title">模型列表</h4>
                    <span className="settings-row-actions">
                      {showManualModels ? null : (
                        <SettingsTextButton disabled={locked} onClick={(): void => setManualOpen(true)}>
                          手动配置模型
                        </SettingsTextButton>
                      )}
                      <SettingsTextButton disabled={locked || !discovery.canFetch || discovery.status === 'loading'} onClick={discovery.refresh}>
                        {discoveryButton}
                      </SettingsTextButton>
                    </span>
                  </div>
                  {discovery.status === 'loading' ? (
                    <Skeleton className="h-4 w-56 max-w-full" role="status" aria-busy="true" aria-label="正在获取模型列表…" />
                  ) : (
                    <p role={discovery.status === 'error' ? 'alert' : 'status'} className={discovery.status === 'error' ? 'settings-status-line is-error' : 'settings-status-line'}>
                      {discovery.status === 'error' ? `获取模型列表失败：${discovery.error}` : discoveryMessage}
                    </p>
                  )}
                </div>
                {showManualModels ? (
                  <div className="model-manual-models">
                    <div className="settings-section-head">
                      <h4 className="settings-section-title">手动模型</h4>
                      <SettingsTextButton onClick={actions.addModel}>
                        <Plus aria-hidden="true" />
                        添加模型
                      </SettingsTextButton>
                    </div>
                    {provider.models.length ? (
                      <div className="model-entry-list">
                        {provider.models.map((model, index) => (
                          <ModelEntryFields key={modelKeys[index] ?? index} index={index} model={model} onUpdate={updateModel} onRemove={(): void => removeModel(index)} />
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            <ModelSettingsActions onCancel={actions.cancelDialog} />
            {editing ? (
              <div className="settings-danger-zone">
                <Button type="button" variant="ghost" className="settings-danger-link" onClick={(): void => actions.removeProvider({ id: provider.id, name: provider.name })}>
                  移除服务…
                </Button>
              </div>
            ) : null}
          </FieldSet>
        </form>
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
        <ModelProviderList providers={snapshot.models.providers} onSelectPreset={actions.openPreset} onEditProvider={actions.editProvider} />
      </section>
      {controller.view === 'dialog' ? (
        <ModelProviderDialog
          controller={controller}
          actions={actions}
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
