import { Type, type Static } from 'typebox'
import { ImageMediaTypeSchema } from '../resources/images.js'
import { Sha256Schema } from '../common/hash.js'
import { JsonValueSchema } from '../common/json.js'
import { LocalId, Revision } from '../common/identity.js'

const exact = { additionalProperties: false }
export const ToolNameSchema = Type.String({ pattern: '^[a-z][A-Za-z0-9_-]{0,63}$' })
export const ImageAttachmentRefSchema = Type.Object(
  {
    kind: Type.Literal('image'),
    projectId: LocalId,
    fileId: LocalId,
    version: Revision,
    hash: Sha256Schema,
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
export const ToolFileRefSchema = Type.Object({ kind: Type.Literal('file'), projectId: LocalId, fileId: LocalId, version: Revision, hash: Sha256Schema, bytes: Revision }, exact)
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
