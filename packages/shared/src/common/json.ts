import { Type } from 'typebox'

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export const JsonValueSchema = Type.Unsafe<JsonValue>(
  Type.Cyclic(
    { JsonValue: Type.Union([Type.Null(), Type.Boolean(), Type.Number(), Type.String(), Type.Array(Type.Ref('JsonValue')), Type.Record(Type.String(), Type.Ref('JsonValue'))]) },
    'JsonValue',
  ),
)

const encodeJsonString = (value: string): string => {
  if (value.length === 0) return '""'
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x22 || code === 0x5c || (code >= 0xd800 && code <= 0xdfff)) return JSON.stringify(value)
  }
  return `"${value}"`
}

/** Encode approved business fields deterministically; object key order is never a wire hash dependency. */
export const canonicalJson = (value: unknown): string => {
  if (typeof value === 'string') return encodeJsonString(value)
  if (value === null) return 'null'
  const kind = typeof value
  if (kind === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (kind === 'boolean') return value ? 'true' : 'false'
  if (kind === 'object') {
    if (Array.isArray(value)) {
      let text = '['
      for (let index = 0; index < value.length; index++) {
        if (index > 0) text += ','
        text += canonicalJson(value[index])
      }
      return `${text}]`
    }
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
    if (keys.length > 1) keys.sort()
    let text = '{'
    for (let index = 0; index < keys.length; index++) {
      if (index > 0) text += ','
      const key = keys[index]!
      text += `${encodeJsonString(key)}:${canonicalJson(record[key])}`
    }
    return `${text}}`
  }
  return JSON.stringify(value) ?? 'null'
}

const assertPlainJsonObject = (item: object): void => {
  if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) throw new Error('Tool value must be plain JSON')
}

const snapshotProperty = (item: object, key: PropertyKey): PropertyDescriptor => {
  if (typeof key !== 'string') throw new Error('Tool value contains non-JSON properties')
  const descriptor = Object.getOwnPropertyDescriptor(item, key)
  if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) throw new Error('Tool value contains non-JSON properties')
  return descriptor
}

const snapshotArray = (item: unknown[], seen: Set<object>): JsonValue => {
  for (const key of Reflect.ownKeys(item)) if (key !== 'length') snapshotProperty(item, key)
  const keys = Object.keys(item)
  if (keys.length !== item.length || keys.some((key) => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= item.length)) throw new Error('Tool value contains a sparse or decorated array')
  const result = new Array<JsonValue>(item.length)
  for (let index = 0; index < item.length; index++) result[index] = visitSnapshotValue(item[index], seen)
  return result
}

const snapshotRecord = (item: Record<string, unknown>, seen: Set<object>): JsonValue => {
  const result: Record<string, JsonValue> = {}
  for (const key of Reflect.ownKeys(item)) {
    const descriptor = snapshotProperty(item, key)
    Object.defineProperty(result, key as string, { value: visitSnapshotValue(descriptor.value, seen), enumerable: true, writable: true, configurable: true })
  }
  return result
}

const visitSnapshotValue = (item: unknown, seen: Set<object>): JsonValue => {
  if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
  if (typeof item === 'number') {
    if (Number.isFinite(item) && !Object.is(item, -0)) return item
    throw new Error('Tool value must be lossless JSON')
  }
  if (typeof item !== 'object' || !item || seen.has(item)) throw new Error('Tool value must be lossless JSON')
  assertPlainJsonObject(item)
  seen.add(item)
  const result = Array.isArray(item) ? snapshotArray(item, seen) : snapshotRecord(item as Record<string, unknown>, seen)
  seen.delete(item)
  Object.freeze(result)
  return result
}

/** Snapshot only lossless JSON, rejecting cycles, class instances, accessors and non-finite numbers. */
export const snapshotJsonValue = (value: unknown): JsonValue => visitSnapshotValue(value, new Set())
