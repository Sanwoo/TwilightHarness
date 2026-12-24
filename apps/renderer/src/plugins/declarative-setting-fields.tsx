/** Module: renderer/plugins/declarative-setting-fields; presents schema-driven declarative plugin setting controls. */
import type { ReactElement } from 'react'
import { Checkbox } from '@workspace/ui/components/checkbox'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@workspace/ui/components/field'
import { Input } from '@workspace/ui/components/input'
import { SelectControl } from '@workspace/ui/composites/select-control'
import type { DeclarativeSchemaForm, SchemaField, SchemaFormValue, SchemaFormValues } from './declarative-schema.ts'

const unsetOption = '__unset__'

interface CommonFieldProps {
  pluginId: string
  id: string
  value: SchemaFormValue
  error: string | undefined
  disabled: boolean
  onChange: (value: SchemaFormValue) => void
}
type BooleanFieldProps = CommonFieldProps & { field: Extract<SchemaField, { kind: 'boolean' }> }
type InputFieldProps = CommonFieldProps & { field: Extract<SchemaField, { kind: 'string' | 'number' | 'integer' }> }
type EnumFieldProps = CommonFieldProps & { field: Extract<SchemaField, { kind: 'enum' }> }

const BooleanSchemaField = ({ pluginId, id, field, value, error, disabled, onChange }: BooleanFieldProps): ReactElement => (
  <Field orientation="horizontal" className="settings-field" data-invalid={!!error}>
    <Checkbox id={`${pluginId}-${id}-${field.key}`} checked={value === true} disabled={disabled} onCheckedChange={(checked): void => onChange(checked === true)} />
    <FieldLabel htmlFor={`${pluginId}-${id}-${field.key}`}>{field.label}</FieldLabel>
    {error ? <FieldError>{error}</FieldError> : null}
  </Field>
)

const InputSchemaField = ({ pluginId, id, field, value, error, disabled, onChange }: InputFieldProps): ReactElement => {
  const inputId = `${pluginId}-${id}-${field.key}`
  const text = typeof value === 'string' ? value : ''
  const numeric = field.kind === 'number' || field.kind === 'integer'
  return (
    <Field className="settings-field" data-invalid={!!error}>
      <FieldLabel htmlFor={inputId}>{field.label}</FieldLabel>
      <Input
        id={inputId}
        type={numeric ? 'number' : 'text'}
        required={field.required}
        min={numeric ? field.minimum : undefined}
        max={numeric ? field.maximum : undefined}
        minLength={field.kind === 'string' ? field.minLength : undefined}
        maxLength={field.kind === 'string' ? field.maxLength : undefined}
        step={field.kind === 'integer' ? 1 : field.kind === 'number' ? 'any' : undefined}
        value={text}
        disabled={disabled}
        aria-invalid={!!error}
        aria-describedby={error ? `${inputId}-error` : undefined}
        onChange={(event): void => onChange(event.target.value)}
      />
      {field.description ? <FieldDescription>{field.description}</FieldDescription> : null}
      {error ? <FieldError id={`${inputId}-error`}>{error}</FieldError> : null}
    </Field>
  )
}

const EnumSchemaField = ({ pluginId, id, field, value, error, disabled, onChange }: EnumFieldProps): ReactElement => {
  const inputId = `${pluginId}-${id}-${field.key}`
  const selected = typeof value === 'string' && value !== '' ? value : unsetOption
  return (
    <Field className="settings-field" data-invalid={!!error}>
      <FieldLabel htmlFor={inputId}>{field.label}</FieldLabel>
      <SelectControl
        id={inputId}
        ariaLabel={field.label}
        ariaInvalid={!!error}
        ariaDescribedBy={error ? `${inputId}-error` : undefined}
        value={selected}
        disabled={disabled}
        options={[...(field.required ? [] : [{ value: unsetOption, label: '未设置' }]), ...field.options.map((option, index) => ({ value: String(index), label: option.label }))]}
        onValueChange={(next): void => onChange(next === unsetOption ? '' : next)}
      />
      {field.description ? <FieldDescription>{field.description}</FieldDescription> : null}
      {error ? <FieldError id={`${inputId}-error`}>{error}</FieldError> : null}
    </Field>
  )
}

/** Render controls for every supported field in a declarative schema form. */
export const DeclarativeSchemaFields = ({
  pluginId,
  id,
  form,
  values,
  errors,
  disabled,
  onChange,
}: {
  pluginId: string
  id: string
  form: DeclarativeSchemaForm
  values: SchemaFormValues
  errors: Map<string, string>
  disabled: boolean
  onChange: (key: string, value: SchemaFormValue) => void
}): ReactElement => (
  <FieldGroup className="settings-fields">
    {form.fields.map((field) => {
      const common: CommonFieldProps = {
        pluginId,
        id,
        value: values[field.key],
        error: errors.get(field.key),
        disabled,
        onChange: (value) => onChange(field.key, value),
      }
      if (field.kind === 'boolean') return <BooleanSchemaField key={field.key} {...common} field={field} />
      if (field.kind === 'enum') return <EnumSchemaField key={field.key} {...common} field={field} />
      return <InputSchemaField key={field.key} {...common} field={field} />
    })}
  </FieldGroup>
)
