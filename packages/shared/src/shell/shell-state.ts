import { StoredUiPreferencesSchema, UiPreferencesSchema, projectPreferences } from './local.js'
import { Type, type Static } from 'typebox'
import { Value } from 'typebox/value'

export const CheckpointSchema = Type.Object({ completedProbes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }) }, { additionalProperties: false })
export const SnapshotSchema = Type.Object({ preferences: UiPreferencesSchema, checkpoint: CheckpointSchema }, { additionalProperties: false })
export const StoredSnapshotSchema = Type.Object(
  { state: Type.Object({ ...SnapshotSchema.properties, preferences: StoredUiPreferencesSchema }, { additionalProperties: false }), version: Type.Literal(1) },
  { additionalProperties: false },
)
export type Checkpoint = Static<typeof CheckpointSchema>
export type Snapshot = Static<typeof SnapshotSchema>
export type StoredSnapshot = Static<typeof StoredSnapshotSchema>

export const RuntimeStatusSchema = Type.Object(
  {
    phase: Type.Union([Type.Literal('starting'), Type.Literal('ready'), Type.Literal('failed'), Type.Literal('stopping')]),
    pid: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    completedProbes: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    probeRunning: Type.Boolean(),
    error: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
    versions: Type.Union([Type.Object({ node: Type.String(), electron: Type.String(), abi: Type.String(), pi: Type.String() }, { additionalProperties: false }), Type.Null()]),
  },
  { additionalProperties: false },
)
export type RuntimeStatus = Static<typeof RuntimeStatusSchema>

/** Validate the exact versioned disk envelope, failing closed on unknown versions. */
export const parseStoredSnapshot = (value: unknown): StoredSnapshot => {
  if (!Value.Check(StoredSnapshotSchema, value)) throw new Error('Invalid stored snapshot')
  return { version: 1, state: { preferences: projectPreferences(value.state.preferences), checkpoint: { completedProbes: value.state.checkpoint.completedProbes } } }
}

/** Validate untrusted IPC status and return its finite DTO or throw. */
export const parseStatus = (value: unknown): RuntimeStatus => {
  if (!Value.Check(RuntimeStatusSchema, value)) throw new Error('Invalid runtime status')
  return value
}

/** Create the serializable initial Runtime status. */
export const initialStatus = (): RuntimeStatus => ({ phase: 'starting', pid: null, completedProbes: 0, probeRunning: false, error: null, versions: null })
