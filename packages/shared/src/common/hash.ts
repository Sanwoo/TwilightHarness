import { Type } from 'typebox'

export const Sha256Schema = Type.String({ pattern: '^[a-f0-9]{64}$' })
