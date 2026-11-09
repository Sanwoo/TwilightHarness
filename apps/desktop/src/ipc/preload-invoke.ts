import { ipcRenderer } from 'electron'
import type { Static, TSchema } from 'typebox'
import { parseDto, type IpcBridge } from '@workspace/shared'

/** Bind a fixed internal channel and validate both DTOs; the page receives only the named operation. */
export const validatedInvoke =
  <Input extends TSchema, Output extends TSchema>(channel: string, input: Input, output: Output): ((value: Static<Input>) => Promise<Static<Output>>) =>
  async (value: Static<Input>): Promise<Static<Output>> =>
    parseDto(output, await ipcRenderer.invoke(channel, parseDto(input, value)))

/** Invoke a code-owned operation with no payload argument. */
export const validatedNoInput =
  <Output extends TSchema>(channel: string, output: Output): (() => Promise<Static<Output>>) =>
  async (): Promise<Static<Output>> =>
    parseDto(output, await ipcRenderer.invoke(channel))

/** Preserve void-returning operations while validating their input once at the preload boundary. */
export const validatedVoid =
  <Input extends TSchema>(channel: string, input: Input): ((value: Static<Input>) => Promise<void>) =>
  async (value: Static<Input>): Promise<void> => {
    await ipcRenderer.invoke(channel, parseDto(input, value))
  }

/** Keep channel selection and decoding in preload; never expose Electron events to the page. */
export const validatedSubscribe =
  <T>(channel: string, decode: (value: unknown) => T): ((listener: (value: T) => void) => () => void) =>
  (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: unknown): void => listener(decode(value))
    ipcRenderer.on(channel, receive)
    return (): void => {
      ipcRenderer.removeListener(channel, receive)
    }
  }

/** Only code-owned contract keys become methods; channel selection never crosses the preload boundary. */
export const validatedMethods = <Inputs extends Record<string, TSchema>, Outputs extends Record<keyof Inputs, TSchema>>(
  channels: { [Name in keyof Inputs]: string },
  inputs: Inputs,
  outputs: Outputs,
): IpcBridge<Inputs, Outputs> =>
  Object.fromEntries((Object.keys(inputs) as (keyof Inputs)[]).map((name) => [name, validatedInvoke(channels[name], inputs[name]!, outputs[name])])) as IpcBridge<Inputs, Outputs>
