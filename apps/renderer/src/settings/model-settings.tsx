import type { LocalSnapshot } from '@workspace/shared/shell'
import { FieldLegend, FieldSet } from '@workspace/ui/components/field'
import type { ReactElement } from 'react'
import { ModelCatalogs, ModelPicker } from './model-picker.tsx'
import { ModelProviderFields } from './model-provider-fields.tsx'
import { ModelEntryFields } from './model-entry-fields.tsx'
import { useModelProviderActions, useModelSettingsController, useModelSettingsFormHandlers } from './model-settings-state.ts'
import { ModelSettingsActions, ModelSettingsNotices, RemoveProviderDialog, SavedProviderList } from './model-settings-parts.tsx'

/** Saved secrets are write-only; the enclosing profile panel remounts when its scope changes. */
export const ModelSettings = ({ snapshot, busy }: { snapshot: LocalSnapshot; busy: boolean }): ReactElement => {
  const controller = useModelSettingsController(snapshot)
  const handlers = useModelSettingsFormHandlers(controller)
  const actions = useModelProviderActions(controller)
  const { provider, key, memory, editing, removing, discovered, message, pending, setProvider, setKey, setMemory, setRemoving, reset, updateModel } = controller
  return (
    <form aria-label="模型接口配置" onInvalidCapture={handlers.onInvalidCapture} onChange={handlers.onChange} onSubmit={handlers.onSubmit}>
      <RemoveProviderDialog removing={removing} onCancel={(): void => setRemoving(null)} onConfirm={actions.confirmRemove} />
      <FieldSet disabled={busy || pending} className="@container/model-settings min-w-0 shrink-0">
        <FieldLegend>模型接口</FieldLegend>
        <ModelPicker showSettingsLink={false} />
        <ModelCatalogs />
        <SavedProviderList providers={snapshot.models.providers} onEdit={actions.editProvider} onRemove={actions.removeProvider} />
        <ModelProviderFields provider={provider} editing={editing} apiKey={key} memory={memory} onProvider={setProvider} onKey={setKey} onMemory={setMemory} />
        <p className="text-muted-foreground text-sm">手工模型优先，按配置顺序显示；同 ID 的能力参数覆盖远端目录。</p>
        {provider.models.map((model, index) => (
          <ModelEntryFields key={index} index={index} model={model} provider={provider} onUpdate={updateModel} onProvider={setProvider} />
        ))}
        <ModelSettingsActions provider={provider} editing={editing} onAdd={actions.addModel} onDiscover={actions.discoverModels} onCancel={reset} />
        <ModelSettingsNotices needsManualModel={provider.listing === false && !provider.models.length} discovered={discovered} message={message} />
      </FieldSet>
    </form>
  )
}
