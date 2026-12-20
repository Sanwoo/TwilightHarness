import { Script } from 'node:vm'
import { type JsonValue, matchesSchema } from '@workspace/shared/common'
import { Value } from 'typebox/value'
import { type WorkflowErrorCode, type WorkflowInput, WorkflowError, WorkflowMetaSchema } from '@workspace/shared/capabilities'

const schemaKeys = ['label', 'phase', 'schema', 'provider', 'model']
const supportedTypes = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']
const schemaKeywords = ['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples']
const schemaFieldTypes: Record<string, string[]> = {
  properties: ['object'],
  required: ['object'],
  additionalProperties: ['object'],
  items: ['array'],
  enum: ['string', 'number', 'integer', 'boolean', 'null'],
  const: ['string', 'number', 'integer', 'boolean', 'null'],
}

const isJsonRecord = (value: JsonValue | undefined): value is Record<string, JsonValue> => !!value && typeof value === 'object' && !Array.isArray(value)

const scalarMatchesType = (type: JsonValue | undefined, value: JsonValue | undefined): boolean =>
  type === 'null' ? value === null : type === 'integer' ? typeof value === 'number' && Number.isInteger(value) : ['string', 'number', 'boolean'].includes(String(type)) && typeof value === type

const validateSchemaKeys = (node: Record<string, JsonValue>, path: string, violations: string[]): void => {
  Object.keys(node)
    .filter((key) => !schemaKeywords.includes(key))
    .forEach((key) => violations.push(`${path}.${key} is unsupported`))
  ;['title', 'description'].forEach((key) => {
    if (key in node && typeof node[key] !== 'string') violations.push(`${path}.${key} must be a string`)
  })
}

const validateSchemaOneOf = (node: Record<string, JsonValue>, path: string, violations: string[], visit: (node: JsonValue, path: string) => void): boolean => {
  if (!('oneOf' in node)) return false
  if ('type' in node || Object.keys(schemaFieldTypes).some((key) => key in node)) violations.push(`${path}.oneOf cannot have sibling constraints`)
  if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) violations.push(`${path}.oneOf requires at least two schemas`)
  else node.oneOf.forEach((branch, index) => visit(branch, `${path}.oneOf[${index}]`))
  return true
}

const validateSchemaType = (node: Record<string, JsonValue>, path: string, violations: string[]): boolean => {
  if (!('type' in node)) return true
  if (typeof node.type !== 'string' || !supportedTypes.includes(node.type)) {
    violations.push(`${path}.type must be a single supported type`)
    return false
  }
  return true
}

const validateSchemaStructure = (node: Record<string, JsonValue>, path: string, violations: string[], visit: (node: JsonValue, path: string) => void): void => {
  Object.entries(schemaFieldTypes).forEach(([key, types]) => {
    if (key in node && !types.includes(String(node.type))) violations.push(`${path}.${key} is misplaced`)
  })
  if ('properties' in node) {
    if (!isJsonRecord(node.properties)) violations.push(`${path}.properties must be an object`)
    else Object.entries(node.properties).forEach(([key, child]) => visit(child, `${path}.properties.${key}`))
  }
  if ('required' in node && (!Array.isArray(node.required) || node.required.some((key) => typeof key !== 'string' || !isJsonRecord(node.properties) || !Object.hasOwn(node.properties, key))))
    violations.push(`${path}.required must name declared properties`)
  if ('additionalProperties' in node && typeof node.additionalProperties !== 'boolean') violations.push(`${path}.additionalProperties must be boolean`)
  if ('items' in node) visit(node.items!, `${path}.items`)
}

const validateSchemaConstraints = (node: Record<string, JsonValue>, path: string, violations: string[]): void => {
  if ('enum' in node && (!Array.isArray(node.enum) || !node.enum.length || node.enum.some((value) => !scalarMatchesType(node.type, value))))
    violations.push(`${path}.enum must contain type-correct scalars`)
  if ('const' in node && (!scalarMatchesType(node.type, node.const) || (Array.isArray(node.enum) && !node.enum.includes(node.const!))))
    violations.push(`${path}.const must be type-correct and belong to enum`)
}

const validateSchemaNode = (node: JsonValue, path: string, violations: string[], visit: (node: JsonValue, path: string) => void): void => {
  if (!isJsonRecord(node)) {
    violations.push(`${path} must be an object`)
    return
  }
  validateSchemaKeys(node, path, violations)
  if (validateSchemaOneOf(node, path, violations, visit)) return
  if (!validateSchemaType(node, path, violations)) return
  validateSchemaStructure(node, path, violations, visit)
  validateSchemaConstraints(node, path, violations)
}

const validateWorkflowSchema = (schema: JsonValue, opts: WorkflowAgentOptions, fail: (code: WorkflowErrorCode, message: string) => never): WorkflowAgentOptions => {
  const violations: string[] = []
  const visit = (node: JsonValue, path: string): void => validateSchemaNode(node, path, violations, visit)
  visit(schema, 'schema')
  if (!isJsonRecord(schema) || schema.type !== 'object') return fail('UNSUPPORTED_SCHEMA', [...violations, 'schema root must declare type object'].join('; '))
  if (violations.length) return fail('UNSUPPORTED_SCHEMA', violations.join('; '))
  return { ...opts, schema }
}

export const validateWorkflow = (input: WorkflowInput): void => {
  if (!matchesSchema(WorkflowMetaSchema, input.meta))
    throw new WorkflowError('META_INVALID', [...Value.Errors(WorkflowMetaSchema, input.meta)].map((error) => `${error.instancePath}: ${error.message}`).join('; '))
  try {
    new Script(`(async () => {\n${input.script}\n})()`)
  } catch (error: unknown) {
    throw new WorkflowError('SCRIPT_PARSE', String(error))
  }
}

export type WorkflowAgentOptions = {
  label?: string
  phase?: string
  provider?: string
  model?: string
  schema?: Record<string, JsonValue>
}

/** Self-contained for installation in the script realm; each caller owns its fatal error identity. */
export const validateWorkflowAgentOptions = (raw: JsonValue, fail: (code: WorkflowErrorCode, message: string) => never): WorkflowAgentOptions => {
  if (!isJsonRecord(raw)) return fail('INVALID_ARGUMENT', 'agent() options must be an object')
  const unknown = Object.keys(raw).filter((key) => !schemaKeys.includes(key))
  if (unknown.length) return fail('UNSUPPORTED_OPTION', `Unsupported agent options: ${unknown.join(', ')}`)
  const opts: WorkflowAgentOptions = {}
  ;(['label', 'phase', 'provider', 'model'] as const).forEach((key) => {
    const value = raw[key]
    if (value === undefined) return
    if (typeof value !== 'string') return fail('INVALID_ARGUMENT', `agent() option "${key}" must be a string`)
    opts[key] = value
  })
  if (raw.schema === undefined) return opts
  // DSH f3803c9 object-rooted subset. TypeBox enforces the eventual result value.
  return validateWorkflowSchema(raw.schema, opts, fail)
}
