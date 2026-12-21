/**
 * Module: platform/ipc/preload-invoke
 * Responsibility: preload DTO validation, fixed-channel invoke helpers and subscription wrappers.
 * Boundary: Electron preload adapter; never exposes raw ipcRenderer.
 */
import { parseDto, type IpcMethod, type IpcMethodsBridge } from '@workspace/shared/common'
import { ipcRenderer } from 'electron'
import type { Static, TSchema } from 'typebox'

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
export const validatedMethods = <Methods extends Record<string, IpcMethod>>(methods: Methods): IpcMethodsBridge<Methods> =>
  Object.fromEntries(
    Object.entries(methods).map(([name, method]) => [
      name,
      method.noInput ? validatedNoInput(method.channel, method.output) : method.voidOutput ? validatedVoid(method.channel, method.input) : validatedInvoke(method.channel, method.input, method.output),
    ]),
  ) as IpcMethodsBridge<Methods>
