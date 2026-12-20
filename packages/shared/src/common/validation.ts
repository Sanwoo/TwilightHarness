import type { Static, TSchema } from 'typebox'
import { Compile } from 'typebox/compile'
import { Value } from 'typebox/value'

/** Identify rejected DTO/content input independently of its user-facing wording. */
export class ValidationError extends Error {}

interface ValidatorEntry {
  readonly signature: string | undefined
  readonly fingerprint: string
  readonly validator: ReturnType<typeof Compile> | null
}

type SchemaMode = 'schema' | 'schema-map' | 'schema-array' | 'literal'

const validators = new WeakMap<TSchema, ValidatorEntry>()
const LARGE_SCHEMA = 4096
const SCHEMA_MAP_KEYS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const SCHEMA_LIST_KEYS = new Set(['anyOf', 'oneOf', 'allOf', 'prefixItems'])
const SCHEMA_KEYS = new Set([
  'items',
  'additionalProperties',
  'additionalItems',
  'not',
  'contains',
  'propertyNames',
  'if',
  'then',
  'else',
  'unevaluatedProperties',
  'unevaluatedItems',
  'contentSchema',
])

const objectLike = (source: Record<string, unknown>): boolean =>
  source['type'] === 'object' ||
  (Array.isArray(source['type']) && source['type'].includes('object')) ||
  source['properties'] !== undefined ||
  source['required'] !== undefined ||
  source['patternProperties'] !== undefined

const schemaChildMode = (mode: SchemaMode, name: string | undefined): SchemaMode => {
  if (mode === 'schema-map') return 'schema'
  if (mode !== 'schema' || name === undefined) return 'literal'
  if (SCHEMA_MAP_KEYS.has(name)) return 'schema-map'
  if (SCHEMA_LIST_KEYS.has(name)) return 'schema-array'
  return SCHEMA_KEYS.has(name) ? 'schema' : 'literal'
}

const defineSchemaValue = (target: Record<string, unknown>, key: PropertyKey, value: unknown, descriptor: PropertyDescriptor | undefined): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: descriptor?.enumerable ?? true,
    writable: descriptor?.writable ?? true,
    configurable: descriptor?.configurable ?? true,
  })
}

const cloneSchemaNode = (node: unknown, mode: SchemaMode, seen: Map<object, unknown>): unknown => {
  if (node === null || typeof node !== 'object') return node
  if (seen.has(node)) return seen.get(node)
  if (Array.isArray(node)) {
    const copy: unknown[] = []
    seen.set(node, copy)
    const itemMode: SchemaMode = mode === 'literal' ? 'literal' : 'schema'
    for (const item of node) copy.push(cloneSchemaNode(item, itemMode, seen))
    return copy
  }
  const source = node as Record<string, unknown>
  const copy: Record<string, unknown> = {}
  seen.set(node, copy)
  for (const key of Reflect.ownKeys(source)) {
    const value = source[key as string]
    const name = typeof key === 'string' ? key : undefined
    const rewrite = mode === 'schema' && name === 'additionalProperties' && value === false && objectLike(source)
    const rewritten = rewrite ? { not: {} } : cloneSchemaNode(value, schemaChildMode(mode, name), seen)
    defineSchemaValue(copy, key, rewritten, Object.getOwnPropertyDescriptor(source, key as string))
  }
  return copy
}

const compiledSchema = (schema: TSchema): TSchema => cloneSchemaNode(schema, 'schema', new Map()) as TSchema

const leafFingerprint = (node: unknown): string =>
  node === null
    ? 'null'
    : typeof node === 'string'
      ? `s:${node}`
      : typeof node === 'object'
        ? Array.isArray(node)
          ? `a${node.length}`
          : `o${Reflect.ownKeys(node as object).length}`
        : `${typeof node}:${String(node)}`

const schemaFingerprint = (schema: object): string => {
  const seen = new Set<object>()
  const parts: string[] = []
  const walk = (node: unknown, depth: number): void => {
    if (node === null || typeof node !== 'object') {
      parts.push(leafFingerprint(node))
      return
    }
    if (seen.has(node)) {
      parts.push('cycle')
      return
    }
    seen.add(node)
    if (Array.isArray(node)) {
      parts.push(`[${node.length}`)
      if (depth < 3) for (const item of node) walk(item, depth + 1)
    } else {
      const keys = Reflect.ownKeys(node)
      parts.push(`{${keys.length}`)
      for (const key of keys) {
        const name = typeof key === 'symbol' ? key.toString() : key
        if (depth < 3) {
          parts.push(name)
          walk((node as Record<PropertyKey, unknown>)[key], depth + 1)
        } else parts.push(`${name}:${leafFingerprint((node as Record<PropertyKey, unknown>)[key])}`)
      }
    }
    seen.delete(node)
  }
  walk(schema, 0)
  return parts.join('|')
}

const compileOrCheck = (schema: TSchema, value: unknown): boolean => {
  let signature: string | undefined
  try {
    signature = JSON.stringify(schema)
  } catch {
    signature = undefined
  }
  const fingerprint = schemaFingerprint(schema)
  let validator: ReturnType<typeof Compile> | null = null
  if (signature !== undefined) {
    try {
      validator = Compile(compiledSchema(schema))
    } catch {
      validator = null
    }
  }
  validators.set(schema, { signature, fingerprint, validator })
  return validator !== null ? validator.Check(value) : Value.Check(schema, value)
}

const unchangedSchema = (schema: TSchema, entry: ValidatorEntry): boolean => {
  if (entry.signature === undefined || entry.signature.length > LARGE_SCHEMA) return schemaFingerprint(schema) === entry.fingerprint
  try {
    return JSON.stringify(schema) === entry.signature
  } catch {
    return false
  }
}

const checkSchema = (schema: TSchema, value: unknown): boolean => {
  if (schema === null || (typeof schema !== 'object' && typeof schema !== 'function')) return Value.Check(schema, value)
  const entry = validators.get(schema)
  if (entry === undefined || !unchangedSchema(schema, entry)) return compileOrCheck(schema, value)
  return entry.validator !== null ? entry.validator.Check(value) : Value.Check(schema, value)
}

/** Validate a shared schema with the cached compiled validator, preserving type-predicate narrowing. */
export const matchesSchema = <T extends TSchema>(schema: T, value: unknown): value is Static<T> => checkSchema(schema, value)

/** Validate an exact shared DTO and return its typed value; reject extra properties. */
export const parseDto = <T extends TSchema>(schema: T, value: unknown): Static<T> => {
  if (!matchesSchema(schema, value)) throw new ValidationError('Invalid request or response')
  return value
}
