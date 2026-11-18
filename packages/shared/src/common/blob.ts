import { Type, type Static } from 'typebox'
import { Sha256Schema } from './hash.js'
import { LocalId, Revision } from './identity.js'

export const BlobRefSchema = Type.Object({ id: LocalId, hash: Sha256Schema, bytes: Revision }, { additionalProperties: false })
export type BlobRef = Static<typeof BlobRefSchema>
