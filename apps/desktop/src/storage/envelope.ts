import { parseDto } from '@workspace/shared/common'
import { Type, type TSchema } from 'typebox'

const exact = { additionalProperties: false }

/** Wrap one domain snapshot with its exact format version; key order is stable for disk verification. */
export const snapshotEnvelope = <T>(version: number, state: T): { snapshot: { state: T; version: number } } => ({ snapshot: { state, version } })

const snapshotEnvelopeSchema = <S extends TSchema>(version: number, state: S) => Type.Object({ snapshot: Type.Object({ version: Type.Literal(version), state }, exact) }, exact)

/** Decode only the envelope with a generic state validator, then hand the raw state to the domain boundary. */
export const parseSnapshotState = <T>(value: unknown, version: number, validate: (state: unknown) => T): T => {
  const envelope = parseDto(snapshotEnvelopeSchema(version, Type.Unknown()), value) as { snapshot: { state: unknown } }
  return validate(envelope.snapshot.state)
}

export const parseEnvelopeState = (value: unknown, version: number, state: TSchema): unknown => parseSnapshotState(value, version, (raw) => parseDto(state, raw))
