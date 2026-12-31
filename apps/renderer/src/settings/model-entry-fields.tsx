/**
 * Module: renderer/settings/model-entry-fields
 * Responsibility: direct identity, capability and capacity fields for one manual model entry.
 * Boundary: controlled fields inside the model entry view; persistence stays with ModelSettings.
 */
import type { ReactElement, RefObject } from 'react'
import type { ModelProvider } from '@workspace/shared/capabilities'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldError, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'

export type ModelEntry = ModelProvider['models'][number]
export type ModelEntryDraft = Omit<ModelEntry, 'contextWindow' | 'maxTokens'> & {
  contextWindow: number | undefined
  maxTokens: number | undefined
}

interface ModelEntryFieldsProps {
  model: ModelEntryDraft
  onUpdate: (patch: Partial<ModelEntryDraft>) => void
  idError: string
  idInputRef: RefObject<HTMLInputElement | null>
}

const parseNumberDraft = (value: string): number | undefined => (value === '' ? undefined : Number(value))

/** Model identity, optional capabilities and request/compaction capacity shown without extra disclosure. */
export const ModelEntryFields = ({ model, onUpdate, idError, idInputRef }: ModelEntryFieldsProps): ReactElement => (
  <div className="model-entry-sections">
    <FieldGroup className="settings-field-grid">
      <Field className="settings-field" data-invalid={idError ? true : undefined}>
        <FieldLabel htmlFor="model-entry-id">模型 ID</FieldLabel>
        <Input
          ref={idInputRef}
          id="model-entry-id"
          required
          autoFocus
          maxLength={160}
          value={model.id}
          aria-invalid={idError ? true : undefined}
          aria-describedby={idError ? 'model-entry-id-error' : undefined}
          onChange={(event): void => onUpdate({ id: event.target.value, name: model.name === model.id ? event.target.value : model.name })}
        />
        {idError ? (
          <FieldError id="model-entry-id-error" role="alert">
            {idError}
          </FieldError>
        ) : null}
      </Field>
      <Field className="settings-field">
        <FieldLabel htmlFor="model-entry-name">显示名称</FieldLabel>
        <Input id="model-entry-name" maxLength={160} value={model.name} placeholder={model.id || '默认同模型 ID'} onChange={(event): void => onUpdate({ name: event.target.value })} />
      </Field>
    </FieldGroup>
    <FieldGroup className="settings-field-grid">
      <Field className="settings-field">
        <FieldLabel htmlFor="model-entry-context">上下文窗口</FieldLabel>
        <Input
          id="model-entry-context"
          type="number"
          required
          min={1}
          step={1}
          value={model.contextWindow ?? ''}
          onChange={(event): void => onUpdate({ contextWindow: parseNumberDraft(event.target.value) })}
        />
      </Field>
      <Field className="settings-field">
        <FieldLabel htmlFor="model-entry-output">最大输出</FieldLabel>
        <Input
          id="model-entry-output"
          type="number"
          required
          min={1}
          step={1}
          value={model.maxTokens ?? ''}
          onChange={(event): void => onUpdate({ maxTokens: parseNumberDraft(event.target.value) })}
        />
      </Field>
    </FieldGroup>
    <FieldGroup className="settings-field-grid">
      <Field orientation="horizontal" className="settings-field">
        <Checkbox id="model-entry-image" checked={model.input.includes('image')} onCheckedChange={(checked): void => onUpdate({ input: checked === true ? ['text', 'image'] : ['text'] })} />
        <FieldLabel htmlFor="model-entry-image">支持图片</FieldLabel>
      </Field>
      <Field orientation="horizontal" className="settings-field">
        <Checkbox id="model-entry-reasoning" checked={model.reasoning} onCheckedChange={(checked): void => onUpdate({ reasoning: checked === true })} />
        <FieldLabel htmlFor="model-entry-reasoning">推理模型</FieldLabel>
      </Field>
    </FieldGroup>
  </div>
)
