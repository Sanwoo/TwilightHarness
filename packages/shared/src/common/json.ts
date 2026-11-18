import { Type } from 'typebox'

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export const JsonValueSchema = Type.Unsafe<JsonValue>(
  Type.Cyclic(
    { JsonValue: Type.Union([Type.Null(), Type.Boolean(), Type.Number(), Type.String(), Type.Array(Type.Ref('JsonValue')), Type.Record(Type.String(), Type.Ref('JsonValue'))]) },
    'JsonValue',
  ),
)

/** Encode approved business fields deterministically; object key order is never a wire hash dependency. */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key: string): string => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`
}

/** Snapshot only lossless JSON, rejecting cycles, class instances, accessors and non-finite numbers. */
export const snapshotJsonValue = (value: unknown): JsonValue => {
  const seen = new Set<object>()
  const visit = (item: unknown): JsonValue => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
    if (typeof item === 'number' && Number.isFinite(item) && !Object.is(item, -0)) return item
    if (typeof item !== 'object' || !item || seen.has(item)) throw new Error('Tool value must be lossless JSON')
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error('Tool value must be plain JSON')
    seen.add(item)
    const descriptors = Object.getOwnPropertyDescriptors(item)
    if (Reflect.ownKeys(item).some((key) => typeof key !== 'string' || (!(Array.isArray(item) && key === 'length') && (!descriptors[key]?.enumerable || !('value' in descriptors[key]!)))))
      throw new Error('Tool value contains non-JSON properties')
    if (Array.isArray(item) && (Object.keys(item).length !== item.length || Object.keys(item).some((key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)))
      throw new Error('Tool value contains a sparse or decorated array')
    const result = Array.isArray(item) ? item.map(visit) : Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, visit(descriptor.value)]))
    seen.delete(item)
    Object.freeze(result)
    return result
  }
  return visit(value)
}
