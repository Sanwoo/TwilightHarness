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

const sortedKeys = (record: Record<string, unknown>): string[] => {
  const keys = Object.keys(record)
  const length = keys.length
  if (length < 2) return keys
  if (length > 8) return keys.sort()
  for (let index = 1; index < length; index += 1) {
    const key = keys[index]!
    let position = index - 1
    while (position >= 0 && keys[position]! > key) {
      keys[position + 1] = keys[position]!
      position -= 1
    }
    keys[position + 1] = key
  }
  return keys
}

const encodedKeyCache = new Map<string, string>()
const maxCachedKeyLength = 128
const encodeJsonKey = (key: string): string => {
  const cached = key.length <= maxCachedKeyLength ? encodedKeyCache.get(key) : undefined
  if (cached !== undefined) return cached
  const encoded = encodeJsonString(key)
  if (key.length <= maxCachedKeyLength) {
    if (encodedKeyCache.size >= 1024) encodedKeyCache.clear()
    encodedKeyCache.set(key, encoded)
  }
  return encoded
}

/** Encode approved business fields deterministically; object key order is never a wire hash dependency. */
export const canonicalJson = (value: unknown): string => {
  switch (typeof value) {
    case 'string':
      return encodeJsonString(value)
    case 'number':
      return Number.isFinite(value) ? String(value) : 'null'
    case 'boolean':
      return value ? 'true' : 'false'
    case 'object': {
      if (value === null) return 'null'
      if (Array.isArray(value)) {
        let text = '['
        for (let index = 0; index < value.length; index += 1) {
          if (index > 0) text += ','
          text += canonicalJson(value[index])
        }
        return `${text}]`
      }
      const record = value as Record<string, unknown>
      const keys = sortedKeys(record)
      let text = '{'
      for (let index = 0; index < keys.length; index += 1) {
        if (index > 0) text += ','
        const key = keys[index]!
        text += `${encodeJsonKey(key)}:${canonicalJson(record[key])}`
      }
      return `${text}}`
    }
    default:
      return JSON.stringify(value) ?? 'null'
  }
}

const snapshotError = (message: string): Error => new Error(message)
const snapshotProperty = (item: object, key: string): unknown => {
  const descriptor = Object.getOwnPropertyDescriptor(item, key)
  if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) throw snapshotError('Tool value contains non-JSON properties')
  return descriptor.value
}

const indexPattern = /^(0|[1-9][0-9]*)$/

const snapshotArray = (item: unknown[], ancestors: object[]): JsonValue[] => {
  for (const key of Reflect.ownKeys(item)) {
    if (key === 'length') continue
    if (typeof key !== 'string') throw snapshotError('Tool value contains non-JSON properties')
    snapshotProperty(item, key)
  }
  const keys = Object.keys(item)
  if (keys.length !== item.length || keys.some((key) => !indexPattern.test(key) || Number(key) >= item.length)) throw snapshotError('Tool value contains a sparse or decorated array')
  const result = new Array<JsonValue>(item.length)
  for (let index = 0; index < item.length; index += 1) result[index] = visitSnapshotValue(item[index], ancestors)
  return result
}

const snapshotRecord = (item: Record<string, unknown>, ancestors: object[]): JsonValue => {
  const result: Record<string, JsonValue> = {}
  for (const key of Reflect.ownKeys(item)) {
    if (typeof key !== 'string') throw snapshotError('Tool value contains non-JSON properties')
    const value = visitSnapshotValue(snapshotProperty(item, key), ancestors)
    // Assignment would invoke the inherited __proto__ setter; define only that own key explicitly.
    if (key === '__proto__') Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true })
    else result[key] = value
  }
  return result
}

const visitSnapshotValue = (item: unknown, ancestors: object[]): JsonValue => {
  if (item === null || typeof item === 'string' || typeof item === 'boolean') return item
  if (typeof item === 'number') {
    if (Number.isFinite(item) && !Object.is(item, -0)) return item
    throw new Error('Tool value must be lossless JSON')
  }
  if (typeof item !== 'object' || !item || ancestors.includes(item)) throw new Error('Tool value must be lossless JSON')
  if (!Array.isArray(item)) {
    const prototype = Object.getPrototypeOf(item)
    if (prototype !== Object.prototype && prototype !== null) throw new Error('Tool value must be plain JSON')
  }
  ancestors.push(item)
  const result = Array.isArray(item) ? snapshotArray(item, ancestors) : snapshotRecord(item as Record<string, unknown>, ancestors)
  ancestors.pop()
  Object.freeze(result)
  return result
}

/** Snapshot only lossless JSON, rejecting cycles, class instances, accessors and non-finite numbers. */
export const snapshotJsonValue = (value: unknown): JsonValue => visitSnapshotValue(value, [])
