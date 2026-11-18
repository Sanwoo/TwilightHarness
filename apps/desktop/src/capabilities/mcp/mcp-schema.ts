import type { JsonValue } from '@workspace/shared'
import { snapshotJsonValue } from '@workspace/shared/common'
import { Type, type TSchema } from 'typebox'
import { Format } from 'typebox/format'

const annotations = new Set(['title', 'description', 'default', 'examples', '$schema', '$id', 'deprecated', 'readOnly', 'writeOnly'])
const scalars: Record<string, 'string' | 'number' | 'boolean'> = {
  pattern: 'string',
  format: 'string',
  minimum: 'number',
  maximum: 'number',
  exclusiveMinimum: 'number',
  exclusiveMaximum: 'number',
  multipleOf: 'number',
  minLength: 'number',
  maxLength: 'number',
  minItems: 'number',
  maxItems: 'number',
  minProperties: 'number',
  maxProperties: 'number',
  uniqueItems: 'boolean',
}

/** The tool broker validates this admitted JSON Schema subset; unsupported assertions must never be ignored. */
export const admitMcpSchema = (input: unknown): TSchema => {
  const value = snapshotJsonValue(input)
  if (Buffer.byteLength(JSON.stringify(value)) > 65536) throw new Error('MCP schema exceeds 64 KiB')
  const references: string[] = []
  const visit = (node: JsonValue, depth: number): void => {
    if (typeof node === 'boolean') return
    if (depth > 32 || !node || typeof node !== 'object' || Array.isArray(node)) throw new Error('Invalid MCP JSON Schema')
    Object.entries(node).forEach(([key, child]) => {
      if (annotations.has(key) || key.startsWith('x-') || key === 'const') return
      if (key === 'type') {
        const types = Array.isArray(child) ? child : [child]
        if (!types.length || types.some((type) => typeof type !== 'string' || !['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'].includes(type)))
          throw new Error('Invalid MCP schema type')
      } else if (key === '$ref') {
        if (typeof child !== 'string' || !child.startsWith('#/')) throw new Error('Only local MCP schema references are supported')
        references.push(child)
      } else if (['properties', 'patternProperties', '$defs', 'definitions'].includes(key)) {
        if (!child || typeof child !== 'object' || Array.isArray(child)) throw new Error('Invalid MCP schema properties')
        Object.entries(child).forEach(([name, schema]) => {
          if (key === 'patternProperties') new RegExp(name)
          visit(schema, depth + 1)
        })
      } else if (['items', 'additionalProperties', 'not', 'contains', 'propertyNames'].includes(key)) visit(child, depth + 1)
      else if (['anyOf', 'oneOf', 'allOf', 'prefixItems'].includes(key)) {
        if (!Array.isArray(child) || !child.length) throw new Error('Invalid MCP schema union')
        child.forEach((schema) => visit(schema, depth + 1))
      } else if (key === 'required' || key === 'enum') {
        if (!Array.isArray(child) || (key === 'required' && child.some((item) => typeof item !== 'string'))) throw new Error('Invalid MCP schema array')
      } else if (scalars[key]) {
        if (
          typeof child !== scalars[key] ||
          (typeof child === 'number' &&
            (!Number.isFinite(child) || ((key.startsWith('min') || key.startsWith('max')) && !['minimum', 'maximum'].includes(key) && (!Number.isInteger(child) || child < 0))))
        )
          throw new Error('Invalid MCP schema constraint')
        if (key === 'pattern') new RegExp(String(child))
        if (key === 'format' && !Format.Has(String(child))) throw new Error('Unsupported MCP schema format')
      } else throw new Error(`Unsupported MCP schema assertion: ${key}`)
    })
  }
  visit(value, 0)
  references.forEach((reference) => {
    const target = decodeURIComponent(reference.slice(2))
      .split('/')
      .reduce<JsonValue | undefined>((node, key) => {
        if (!node || typeof node !== 'object' || Array.isArray(node)) return undefined
        return node[key.replaceAll('~1', '/').replaceAll('~0', '~')]
      }, value)
    if (target === undefined || (typeof target !== 'boolean' && (!target || typeof target !== 'object' || Array.isArray(target)))) throw new Error('Unresolved MCP schema reference')
  })
  return Type.Unsafe(value as TSchema)
}
