import { canonicalJson } from '../common/json.js'
import { Type, type Static } from 'typebox'
import { LocalId, Revision } from '../common/local.js'
import { CapabilityPinSchema, ToolCapabilityPinSchema } from '../capabilities/capabilities.js'

const exact = { additionalProperties: false }
const hash = Type.String({ pattern: '^[a-f0-9]{64}$' })
export const InputDependenciesSchema = Type.Object(
  {
    complete: Type.Boolean(),
    files: Type.Array(Type.Object({ fileId: LocalId, version: Revision, hash }, exact), { maxItems: 100 }),
    skills: Type.Array(CapabilityPinSchema, { maxItems: 4 }),
    tools: Type.Array(ToolCapabilityPinSchema, { maxItems: 64 }),
  },
  exact,
)
export type InputDependencies = Static<typeof InputDependenciesSchema>

/** Create explicit empty provenance; callers must record every scheduler input and actual read. */
export const emptyDependencies = (): InputDependencies => ({ complete: true, files: [], skills: [], tools: [] })

/** Union trusted observations and supplemental claims; conflicting pins fail instead of narrowing provenance. */
export const mergeDependencies = (...inputs: InputDependencies[]): InputDependencies => {
  const result = emptyDependencies()
  result.complete = inputs.every((input): boolean => input.complete)
  for (const field of ['files', 'skills', 'tools'] as const) {
    const values = new Map<string, unknown>()
    for (const input of inputs)
      for (const row of input[field]) {
        const key = 'fileId' in row ? row.fileId : row.name
        if (values.has(key) && canonicalJson(values.get(key)) !== canonicalJson(row)) throw new Error('Conflicting dependency version')
        values.set(key, row)
      }
    Object.assign(result, { [field]: [...values.values()] })
  }
  return result
}
