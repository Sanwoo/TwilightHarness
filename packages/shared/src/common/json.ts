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

const assertPlainJsonObject = (item: object): void => {
  if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error('Tool value must be plain JSON')
}

const assertJsonProperties = (item: object, descriptors: PropertyDescriptorMap): void => {
  if (Reflect.ownKeys(item).some((key) => typeof key !== 'string' || (!(Array.isArray(item) && key === 'length') && (!descriptors[key]?.enumerable || !('value' in descriptors[key]!)))))
    throw new Error('Tool value contains non-JSON properties')
}

const assertJsonArrayKeys = (item: unknown[]): void => {
  if (Array.isArray(item) && (Object.keys(item).length !== item.length || Object.keys(item).some((key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)))
    throw new Error('Tool value contains a sparse or decorated array')
}

const visitSnapshotValue = (item: unknown, seen: Set<object>): JsonValue => {
  if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
  if (typeof item === 'number' && Number.isFinite(item) && !Object.is(item, -0)) return item
  if (typeof item !== 'object' || !item || seen.has(item)) throw new Error('Tool value must be lossless JSON')
  assertPlainJsonObject(item)
  seen.add(item)
  const descriptors = Object.getOwnPropertyDescriptors(item)
  assertJsonProperties(item, descriptors)
  if (Array.isArray(item)) assertJsonArrayKeys(item)
  const result = Array.isArray(item)
    ? item.map((entry) => visitSnapshotValue(entry, seen))
    : Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, visitSnapshotValue(descriptor.value, seen)]))
  seen.delete(item)
  Object.freeze(result)
  return result
}

/** Snapshot only lossless JSON, rejecting cycles, class instances, accessors and non-finite numbers. */
export const snapshotJsonValue = (value: unknown): JsonValue => visitSnapshotValue(value, new Set())
