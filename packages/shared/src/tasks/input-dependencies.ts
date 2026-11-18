import { Type, type Static } from 'typebox'
import { CapabilityPinSchema, ToolCapabilityPinSchema } from '../capabilities/capability-state.js'
import { Sha256Schema } from '../common/hash.js'
import { LocalId, Revision } from '../common/identity.js'
import { canonicalJson } from '../common/json.js'

const exact = { additionalProperties: false }
export const InputDependenciesSchema = Type.Object(
  {
    complete: Type.Boolean(),
    files: Type.Array(Type.Object({ fileId: LocalId, version: Revision, hash: Sha256Schema }, exact), { maxItems: 100 }),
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
  return {
    complete: inputs.every((input): boolean => input.complete),
    files: mergePins(
      inputs.flatMap((input) => input.files),
      (row) => row.fileId,
    ),
    skills: mergePins(
      inputs.flatMap((input) => input.skills),
      (row) => row.name,
    ),
    tools: mergePins(
      inputs.flatMap((input) => input.tools),
      (row) => row.name,
    ),
  }
}

const mergePins = <T>(rows: T[], identity: (row: T) => string): T[] => {
  const values = new Map<string, T>()
  rows.forEach((row): void => {
    const key = identity(row)
    if (values.has(key) && canonicalJson(values.get(key)) !== canonicalJson(row)) throw new Error('Conflicting dependency version')
    values.set(key, row)
  })
  return [...values.values()]
}
