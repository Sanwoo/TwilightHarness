/**
 * Module: renderer/settings/model-entry-fields
 * Responsibility: one manually configured model entry inside the provider form.
 * Boundary: controlled form component.
 */
import type { ModelProvider } from '@workspace/shared/capabilities'
import { Button } from '@workspace/ui/components/button'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import type { ReactElement } from 'react'
import { CompactionSettings } from './compaction-settings.tsx'
import type { ModelEntryPatch } from './model-settings-state.ts'

interface ModelEntryFieldsProps {
  index: number
  model: ModelProvider['models'][number]
  provider: ModelProvider
  onUpdate: (index: number, patch: ModelEntryPatch) => void
  onProvider: (provider: ModelProvider) => void
}

const ModelIdentityFields = ({ index, model, onUpdate }: Pick<ModelEntryFieldsProps, 'index' | 'model' | 'onUpdate'>): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor={`model-id-${index}`}>模型 ID {index + 1}</FieldLabel>
      <Input id={`model-id-${index}`} required value={model.id} onChange={(event) => onUpdate(index, { id: event.target.value, name: model.name === model.id ? event.target.value : model.name })} />
    </Field>
    <Field>
      <FieldLabel htmlFor={`model-name-${index}`}>模型名称 {index + 1}</FieldLabel>
      <Input id={`model-name-${index}`} value={model.name} onChange={(event) => onUpdate(index, { name: event.target.value })} />
    </Field>
  </>
)

const ModelLimitFields = ({ index, model, onUpdate }: Pick<ModelEntryFieldsProps, 'index' | 'model' | 'onUpdate'>): ReactElement => (
  <>
    <Field>
      <FieldLabel htmlFor={`model-context-${index}`}>上下文容量 {index + 1}</FieldLabel>
      <Input id={`model-context-${index}`} type="number" required min={1} step={1} value={model.contextWindow} onChange={(event) => onUpdate(index, { contextWindow: Number(event.target.value) })} />
    </Field>
    <Field>
      <FieldLabel htmlFor={`model-output-${index}`}>最大输出 {index + 1}</FieldLabel>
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

/** One manually configured model entry inside the provider form. */
export const ModelEntryFields = ({ index, model, provider, onUpdate, onProvider }: ModelEntryFieldsProps): ReactElement => (
  <FieldGroup key={index} className="grid shrink-0 gap-x-4 gap-y-6 rounded-xl border p-4 @min-[560px]/model-settings:grid-cols-2">
    <ModelIdentityFields index={index} model={model} onUpdate={onUpdate} />
    <ModelLimitFields index={index} model={model} onUpdate={onUpdate} />
    <ModelCapabilityFields index={index} model={model} onUpdate={onUpdate} />
    <CompactionSettings id={`model-compaction-${index}`} policy={model.compaction} change={(compaction): void => onUpdate(index, { compaction })} />
    {provider.models.length > 0 ? (
      <Button type="button" variant="outline" onClick={(): void => onProvider({ ...provider, models: provider.models.filter((_model, position) => position !== index) })}>
        移除模型
      </Button>
    ) : null}
  </FieldGroup>
)
