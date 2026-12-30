/**
 * Module: renderer/plugins/declarative-schema
 * Responsibility: parse simple object JSON Schemas into form fields and serialize validated drafts.
 * Boundary: pure schema/value conversion; plugin slot reads and writes stay in declarative-setting-state.
 */
import type { JsonValue } from '@workspace/shared/common'

type Primitive = string | number | boolean
type SchemaOption = { value: Primitive; label: string }
export type SchemaField =
  | { key: string; label: string; description?: string; kind: 'boolean'; required: boolean }
  | { key: string; label: string; description?: string; kind: 'string'; required: boolean; minLength?: number; maxLength?: number }
  | { key: string; label: string; description?: string; kind: 'number' | 'integer'; required: boolean; minimum?: number; maximum?: number }
  | { key: string; label: string; description?: string; kind: 'enum'; required: boolean; options: SchemaOption[] }
export interface DeclarativeSchemaForm {
  fields: SchemaField[]
}
export type SchemaFormValue = string | boolean | undefined
export type SchemaFormValues = Record<string, SchemaFormValue>

const asSchemaRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null)

const isPrimitive = (value: unknown): value is Primitive => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
const boundedNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const boundedString = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined)
const optionalLimit = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined)

const literalOptions = (node: Record<string, unknown>): SchemaOption[] | null => {
  if (Array.isArray(node.enum) && node.enum.length && node.enum.every(isPrimitive)) return node.enum.map((value) => ({ value, label: String(value) }))
  if (!Array.isArray(node.anyOf) || !node.anyOf.length) return null
  const values = node.anyOf.map((entry): Primitive | null => {
    const branch = asSchemaRecord(entry)
    return branch && 'const' in branch && isPrimitive(branch.const) ? branch.const : null
  })
  return values.every((value): value is Primitive => value !== null) ? values.map((value) => ({ value, label: String(value) })) : null
}

const fieldBase = (key: string, node: Record<string, unknown>, required: boolean): { key: string; label: string; description?: string; required: boolean } => ({
  key,
  label: boundedString(node.title) ?? key,
  ...(boundedString(node.description) ? { description: node.description as string } : {}),
  required,
})

const fieldKeywords = new Set(['type', 'enum', 'anyOf', 'title', 'description', 'minimum', 'maximum', 'minLength', 'maxLength'])
const parseSchemaField = (key: string, schema: unknown, required: boolean): SchemaField | null => {
  const node = asSchemaRecord(schema)
  if (!node || Object.keys(node).some((keyword) => !fieldKeywords.has(keyword))) return null
  const base = fieldBase(key, node, required)
  const options = literalOptions(node)
  if (options) return { ...base, kind: 'enum', options }
  if (node.type === 'boolean') return { ...base, kind: 'boolean' }
  if (node.type === 'string') {
    const minLength = optionalLimit(node.minLength)
    const maxLength = optionalLimit(node.maxLength)
    return { ...base, kind: 'string', ...(minLength !== undefined ? { minLength } : {}), ...(maxLength !== undefined ? { maxLength } : {}) }
  }
  if (node.type === 'number' || node.type === 'integer') {
    const minimum = boundedNumber(node.minimum)
    const maximum = boundedNumber(node.maximum)
    return { ...base, kind: node.type, ...(minimum !== undefined ? { minimum } : {}), ...(maximum !== undefined ? { maximum } : {}) }
  }
  return null
}

/** Only plain objects with supported primitive fields use the form renderer; other schemas keep JSON editing. */
const formKeywords = new Set(['type', 'properties', 'required', 'additionalProperties', 'title', 'description', '$schema', '$id'])
const parseSchemaForm = (schema: JsonValue | undefined): DeclarativeSchemaForm | null => {
  const root = asSchemaRecord(schema)
  if (!root || root.type !== 'object' || Object.keys(root).some((keyword) => !formKeywords.has(keyword))) return null
  if (root.additionalProperties !== undefined && root.additionalProperties !== false) return null
  const properties = asSchemaRecord(root.properties)
  const keys = properties ? Object.keys(properties) : []
  if (!properties || !keys.length) return null
  const required = new Set(Array.isArray(root.required) ? root.required.filter((key): key is string => typeof key === 'string') : [])
  const fields = keys.map((key) => parseSchemaField(key, properties[key], required.has(key)))
  return fields.every((field): field is SchemaField => field !== null) ? { fields } : null
}

const parsedSchemaForms = new WeakMap<object, DeclarativeSchemaForm | null>()
export const parseDeclarativeSchemaForm = (schema: JsonValue | undefined): DeclarativeSchemaForm | null => {
  if (!schema || typeof schema !== 'object') return parseSchemaForm(schema)
  const cached = parsedSchemaForms.get(schema)
  if (cached !== undefined) return cached
  const parsed = parseSchemaForm(schema)
  parsedSchemaForms.set(schema, parsed)
  return parsed
}

/** Keep raw JSON editing when a saved object contains keys the schema form does not own. */
export const schemaFormAcceptsValue = (form: DeclarativeSchemaForm, value: JsonValue | null | undefined): boolean => {
  const record = asSchemaRecord(value)
  return record !== null && Object.keys(record).every((key) => form.fields.some((field) => field.key === key))
}

const initialFieldValue = (field: SchemaField, value: JsonValue | undefined): SchemaFormValue => {
  if (field.kind === 'boolean') return typeof value === 'boolean' ? value : field.required ? false : undefined
  if (field.kind === 'enum') {
    const index = field.options.findIndex((option) => option.value === value)
    return index >= 0 ? String(index) : ''
  }
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

export const schemaFormValues = (form: DeclarativeSchemaForm, value: JsonValue | undefined): SchemaFormValues => {
  const record = asSchemaRecord(value) ?? {}
  return Object.fromEntries(form.fields.map((field) => [field.key, initialFieldValue(field, record[field.key] as JsonValue | undefined)]))
}

const validateString = (field: Extract<SchemaField, { kind: 'string' }>, value: SchemaFormValue, errors: Map<string, string>): JsonValue | undefined => {
  const text = typeof value === 'string' ? value : ''
  if (!text) {
    if (field.required) errors.set(field.key, `请填写${field.label}`)
    return undefined
  }
  if (field.minLength !== undefined && text.length < field.minLength) errors.set(field.key, `${field.label}至少需要 ${field.minLength} 个字符`)
  if (field.maxLength !== undefined && text.length > field.maxLength) errors.set(field.key, `${field.label}不能超过 ${field.maxLength} 个字符`)
  return text
}

const validateNumber = (field: Extract<SchemaField, { kind: 'number' | 'integer' }>, value: SchemaFormValue, errors: Map<string, string>): JsonValue | undefined => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) {
    if (field.required) errors.set(field.key, `请填写${field.label}`)
    return undefined
  }
  const parsed = Number(text)
  if (!Number.isFinite(parsed) || (field.kind === 'integer' && !Number.isInteger(parsed))) {
    errors.set(field.key, field.kind === 'integer' ? `${field.label}需为整数` : `${field.label}需为数字`)
    return undefined
  }
  if ((field.minimum !== undefined && parsed < field.minimum) || (field.maximum !== undefined && parsed > field.maximum)) {
    errors.set(field.key, `${field.label}超出允许范围`)
    return undefined
  }
  return parsed
}

const validateEnum = (field: Extract<SchemaField, { kind: 'enum' }>, value: SchemaFormValue, errors: Map<string, string>): JsonValue | undefined => {
  const text = typeof value === 'string' ? value : ''
  if (!text) {
    if (field.required) errors.set(field.key, `请选择${field.label}`)
    return undefined
  }
  const option = field.options[Number(text)]
  if (!option) {
    errors.set(field.key, `${field.label}选项无效`)
    return undefined
  }
  return option.value
}

/** Validate and serialize schema form values; optional empty fields are omitted from the submitted JSON object. */
export const validateSchemaForm = (form: DeclarativeSchemaForm, values: SchemaFormValues): { value: JsonValue | null; errors: Map<string, string> } => {
  const errors = new Map<string, string>()
  const result: Record<string, JsonValue> = {}
  for (const field of form.fields) {
    const raw = values[field.key]
    if (field.kind === 'boolean') {
      if (typeof raw === 'boolean') result[field.key] = raw
      else if (field.required) result[field.key] = false
      continue
    }
    const next = field.kind === 'string' ? validateString(field, raw, errors) : field.kind === 'enum' ? validateEnum(field, raw, errors) : validateNumber(field, raw, errors)
    if (next !== undefined) result[field.key] = next
  }
  return errors.size ? { value: null, errors } : { value: result, errors }
}
