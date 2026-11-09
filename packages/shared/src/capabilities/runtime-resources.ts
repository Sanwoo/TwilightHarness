import { Type, type Static } from 'typebox'

export const runtimeResourceChannels = {
  status: 'harness:runtime-resources:status',
  prepare: 'harness:runtime-resources:prepare',
  cancel: 'harness:runtime-resources:cancel',
  changed: 'harness:runtime-resources:changed',
} as const

export const RuntimeResourcesSchema = Type.Object(
  {
    phase: Type.Union([Type.Literal('unprepared'), Type.Literal('preparing'), Type.Literal('ready'), Type.Literal('failed'), Type.Literal('cancelled'), Type.Literal('unsupported')]),
    platform: Type.String(),
    arch: Type.String(),
    versions: Type.Object({ node: Type.String(), pnpm: Type.String(), python: Type.String(), office: Type.String() }, { additionalProperties: false }),
    pythonPackages: Type.Record(Type.String(), Type.String()),
    officeEngine: Type.Union([Type.Literal('native'), Type.Literal('wasm')]),
    progress: Type.String({ maxLength: 500 }),
    diagnostic: Type.Union([
      Type.Object(
        {
          code: Type.Union([Type.Literal('not_prepared'), Type.Literal('missing'), Type.Literal('integrity'), Type.Literal('incompatible'), Type.Literal('execution'), Type.Literal('cancelled')]),
          message: Type.String({ maxLength: 1000 }),
          retryable: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
      Type.Null(),
    ]),
  },
  { additionalProperties: false },
)
export type RuntimeResources = Static<typeof RuntimeResourcesSchema>

/** Main owns the payload and destination; this bridge never accepts paths, commands or URLs. */
export interface RuntimeResourcesBridge {
  getRuntimeResources: () => Promise<RuntimeResources>
  prepareRuntimeResources: () => Promise<RuntimeResources>
  cancelRuntimeResources: () => Promise<RuntimeResources>
  onRuntimeResourcesChanged: (listener: (status: RuntimeResources) => void) => () => void
}
