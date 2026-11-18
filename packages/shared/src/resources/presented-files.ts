import { Type, type Static, type TObject, type TArray } from 'typebox'
import { LocalId } from '../common/identity.js'

const exact = { additionalProperties: false }
const fileInput = Type.Object({ path: Type.String({ minLength: 1, maxLength: 32768, pattern: '\\S' }), description: Type.Optional(Type.String({ maxLength: 2000 })) }, exact)
export const PresentedFileSchema = Type.Object({ ...fileInput.properties, path: Type.String({ minLength: 1, maxLength: 32768, pattern: '^(?:/|[A-Za-z]:[\\\\/]|\\\\\\\\)' }) }, exact)
export type PresentedFile = Static<typeof PresentedFileSchema>
/** One schema owns both the model declaration and the Host's input validation. */
export const presentParameters = (maxFiles = 8): TObject<{ files: TArray<typeof fileInput> }> => {
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1) throw new RangeError('present requires a positive integer maxFiles')
  return Type.Object({ files: Type.Array(fileInput, { minItems: 1, maxItems: maxFiles }) }, exact)
}
export const PresentResultSchema = Type.Object({ turnId: LocalId, files: Type.Array(PresentedFileSchema, { minItems: 1 }) }, exact)
export type PresentResult = Static<typeof PresentResultSchema>
export const PresentedEventSchema = Type.Object(
  {
    namespace: Type.Literal('harness.deliverables'),
    type: Type.Literal('deliverables/presented'),
    id: LocalId,
    sessionId: LocalId,
    turnId: LocalId,
    callId: Type.String({ minLength: 1, maxLength: 256 }),
    files: Type.Array(PresentedFileSchema, { minItems: 1 }),
  },
  exact,
)
export type PresentedEvent = Static<typeof PresentedEventSchema>
