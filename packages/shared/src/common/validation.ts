import type { Static, TSchema } from 'typebox'
import { Value } from 'typebox/value'

/** Identify rejected DTO/content input independently of its user-facing wording. */
export class ValidationError extends Error {}

/** Validate an exact shared DTO and return its typed value; reject extra properties. */
export const parseDto = <T extends TSchema>(schema: T, value: unknown): Static<T> => {
  if (!Value.Check(schema, value)) throw new ValidationError('Invalid request or response')
  return value
}
