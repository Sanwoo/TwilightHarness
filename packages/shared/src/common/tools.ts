import { Type, type Static } from 'typebox'
import { LocalId, Revision } from './local.js'
import { ImageMediaTypeSchema } from '../resources/images.js'

const exact = { additionalProperties: false }
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export const JsonValueSchema = Type.Unsafe<JsonValue>(
  Type.Cyclic(
    { JsonValue: Type.Union([Type.Null(), Type.Boolean(), Type.Number(), Type.String(), Type.Array(Type.Ref('JsonValue')), Type.Record(Type.String(), Type.Ref('JsonValue'))]) },
    'JsonValue',
  ),
)
export const ToolNameSchema = Type.String({ pattern: '^[a-z][A-Za-z0-9_-]{0,63}$' })
export const ImageAttachmentRefSchema = Type.Object(
  {
    kind: Type.Literal('image'),
    projectId: LocalId,
    fileId: LocalId,
    version: Revision,
    hash: Type.String({ pattern: '^[a-f0-9]{64}$' }),
    bytes: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    mediaType: ImageMediaTypeSchema,
    width: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    height: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    // Orientation-applied source dimensions are display information, outside the stored-byte identity.
    originalDimensions: Type.Optional(
      Type.Object({ width: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), height: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) }, exact),
    ),
  },
  exact,
)
export type ImageAttachmentRef = Static<typeof ImageAttachmentRefSchema>
export const ToolFileRefSchema = Type.Object(
  { kind: Type.Literal('file'), projectId: LocalId, fileId: LocalId, version: Revision, hash: Type.String({ pattern: '^[a-f0-9]{64}$' }), bytes: Revision },
  exact,
)
export const ToolHandleSchema = Type.Object({ kind: Type.Literal('handle'), id: LocalId }, exact)
export const ToolContentSchema = Type.Array(
  Type.Union([
    Type.Object({ type: Type.Literal('text'), text: Type.String({ maxLength: 1000000 }) }, exact),
    Type.Object({ type: Type.Literal('image'), ref: Type.Union([ImageAttachmentRefSchema, ToolHandleSchema]) }, exact),
    Type.Object({ type: Type.Literal('file'), ref: Type.Union([ToolFileRefSchema, ToolHandleSchema]) }, exact),
  ]),
  { maxItems: 100 },
)
export type ToolContent = Static<typeof ToolContentSchema>
export const ToolErrorSchema = Type.Object({ code: Type.String({ maxLength: 64 }), message: Type.String({ maxLength: 2000 }), name: Type.String({ maxLength: 100 }) }, exact)
export const ToolResultSchema = Type.Object(
  {
    value: Type.Optional(JsonValueSchema),
    content: ToolContentSchema,
    meta: Type.Optional(Type.Object({ renderer: Type.String({ maxLength: 128 }), data: JsonValueSchema }, exact)),
    error: Type.Optional(ToolErrorSchema),
  },
  exact,
)
export type ToolResult = Static<typeof ToolResultSchema>
export const ToolDeclarationsSchema = Type.Array(Type.Object({ name: ToolNameSchema, description: Type.String({ maxLength: 500 }), parameters: Type.Record(Type.String(), Type.Unknown()) }, exact), {
  maxItems: 64,
})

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
    if (Reflect.ownKeys(item).some((key) => typeof key !== 'string' || (key !== 'length' && (!descriptors[key]?.enumerable || !('value' in descriptors[key]!)))))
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
