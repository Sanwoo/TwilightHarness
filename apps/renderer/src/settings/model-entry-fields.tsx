/**
 * Module: renderer/settings/model-entry-fields
 * Responsibility: collapsible manual model entries inside the selected provider detail.
 * Boundary: controlled form rows; model list mutations stay in ModelSettings.
 */
import { useRef, type ReactElement } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { ChevronDown, Trash2 } from 'lucide-react'
import { CompactionSettings } from './compaction-settings.tsx'
import type { ModelEntryPatch } from './model-settings-draft.ts'

interface ModelEntryFieldsProps {
  index: number
  model: ModelProvider['models'][number]
  onUpdate: (index: number, patch: ModelEntryPatch) => void
  onRemove: () => void
}

const ModelIdentityFields = ({ index, model, onUpdate }: Pick<ModelEntryFieldsProps, 'index' | 'model' | 'onUpdate'>): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor={`model-id-${index}`}>模型 ID</FieldLabel>
      <Input id={`model-id-${index}`} required value={model.id} onChange={(event) => onUpdate(index, { id: event.target.value, name: model.name === model.id ? event.target.value : model.name })} />
    </Field>
    <Field>
      <FieldLabel htmlFor={`model-name-${index}`}>模型名称</FieldLabel>
      <Input id={`model-name-${index}`} value={model.name} placeholder="显示名称" onChange={(event) => onUpdate(index, { name: event.target.value })} />
    </Field>
  </>
)

const ModelLimitFields = ({ index, model, onUpdate }: Pick<ModelEntryFieldsProps, 'index' | 'model' | 'onUpdate'>): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor={`model-context-${index}`}>上下文容量</FieldLabel>
      <Input id={`model-context-${index}`} type="number" required min={1} step={1} value={model.contextWindow} onChange={(event) => onUpdate(index, { contextWindow: Number(event.target.value) })} />
    </Field>
    <Field>
      <FieldLabel htmlFor={`model-output-${index}`}>最大输出</FieldLabel>
      <Input id={`model-output-${index}`} type="number" required min={1} step={1} value={model.maxTokens} onChange={(event) => onUpdate(index, { maxTokens: Number(event.target.value) })} />
    </Field>
  </>
)

const ModelCapabilityFields = ({ index, model, onUpdate }: Pick<ModelEntryFieldsProps, 'index' | 'model' | 'onUpdate'>): ReactElement => (
  <>
    <Field orientation="horizontal">
      <Checkbox id={`model-image-${index}`} checked={model.input.includes('image')} onCheckedChange={(checked): void => onUpdate(index, { input: checked === true ? ['text', 'image'] : ['text'] })} />
      <FieldLabel htmlFor={`model-image-${index}`}>支持图片</FieldLabel>
    </Field>
    <Field orientation="horizontal">
      <Checkbox id={`model-reasoning-${index}`} checked={model.reasoning} onCheckedChange={(checked): void => onUpdate(index, { reasoning: checked === true })} />
      <FieldLabel htmlFor={`model-reasoning-${index}`}>推理模型</FieldLabel>
    </Field>
  </>
)

/** One manually configured model entry; limits and compaction overrides stay in collapsed advanced details. */
export const ModelEntryFields = ({ index, model, onUpdate, onRemove }: ModelEntryFieldsProps): ReactElement => {
  const initialized = useRef(false)
  const setInitialOpen = (node: HTMLDetailsElement | null): void => {
    if (!node || initialized.current) return
    initialized.current = true
    node.open = model.id === ''
  }
  const displayName = model.name || model.id || `未命名模型 ${index + 1}`
  const summary = [model.input.includes('image') ? '图片' : null, model.reasoning ? '推理' : null].filter((label): label is string => label !== null).join(' · ')
  return (
    <div className="model-entry">
      <details className="model-entry-details" ref={setInitialOpen}>
        <summary className="model-entry-toggle">
          <ChevronDown aria-hidden="true" className="model-entry-chevron" />
          <span className="model-entry-name">{displayName}</span>
          <span className="model-entry-summary">{summary}</span>
        </summary>
        <FieldGroup className="model-entry-body">
          <ModelIdentityFields index={index} model={model} onUpdate={onUpdate} />
          <ModelCapabilityFields index={index} model={model} onUpdate={onUpdate} />
          <details className="model-advanced col-span-full min-w-0">
            <summary>
              <span>高级选项</span>
              <ChevronDown aria-hidden="true" className="model-advanced-chevron" />
            </summary>
            <FieldGroup className="model-advanced-grid">
              <ModelLimitFields index={index} model={model} onUpdate={onUpdate} />
            </FieldGroup>
            <CompactionSettings id={`model-compaction-${index}`} policy={model.compaction} change={(compaction): void => onUpdate(index, { compaction })} />
          </details>
          <div className="model-entry-footer">
            <Button type="button" variant="ghost" size="sm" className="model-entry-remove" aria-label={`移除模型 ${displayName}`} onClick={onRemove}>
              <Trash2 aria-hidden="true" />
              移除模型
            </Button>
          </div>
        </FieldGroup>
      </details>
    </div>
  )
}
