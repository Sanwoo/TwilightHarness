import type { Static, TSchema } from 'typebox'

/** Named request/response operations only; event and native-value adapters remain explicit. */
export type IpcBridge<Inputs extends Record<string, TSchema>, Outputs extends { [M in keyof Inputs]: TSchema }, NoInput extends keyof Inputs = never> = {
  [M in keyof Inputs]: M extends NoInput ? () => Promise<Static<Outputs[M]>> : (input: Static<Inputs[M]>) => Promise<Static<Outputs[M]>>
}
