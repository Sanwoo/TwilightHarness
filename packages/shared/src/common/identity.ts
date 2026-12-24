import { Type } from 'typebox'

export const LocalId = Type.String({ pattern: '^[a-zA-Z0-9_-]{1,128}$' })
export const Revision = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
export const PositiveRevision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
export const exact = { additionalProperties: false }

export const LocalName = Type.String({ minLength: 1, maxLength: 160, pattern: '^[^\\x00-\\x1f\\x7f/\\\\]+$' })
