import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { Type, type TSchema, type Static } from 'typebox'
import { parseDto } from '@workspace/shared'
import { authorizeLocalIpc } from './ipc-policy.ts'

const emptyInput = Type.Object({}, { additionalProperties: false })

/** Own exactly the handlers installed for one window and decode each fixed input once. */
export const createIpcRegistration = (
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>,
  window: BrowserWindow,
  url: string,
): {
  noInput: <R>(channel: string, action: () => R) => void
  input: <S extends TSchema, R>(channel: string, schema: S, action: (input: Static<S>) => R, count?: 0 | 1) => void
  dispose: () => void
} => {
  const channels = new Set<string>()
  /** Track successful registrations so cleanup never needs a separate channel catalog. */
  const handle: IpcMain['handle'] = (channel, listener): void => {
    ipc.handle(channel, listener)
    channels.add(channel)
  }
  /** Enforce the exact sender and arity before decoding one schema-bound payload. */
  const input = <S extends TSchema, R>(channel: string, schema: S, action: (value: Static<S>) => R, count: 0 | 1 = 1): void => {
    handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<Awaited<R>> => {
      authorizeLocalIpc(event, window, url, args, count)
      return await action(parseDto(schema, count === 0 ? {} : args[0]))
    })
  }
  return {
    input,
    /** Bind a fixed operation that accepts no payload. */
    noInput: (channel, action): void => input(channel, emptyInput, action, 0),
    /** Remove only owned handlers; repeated cleanup is harmless. */
    dispose: (): void => {
      for (const channel of channels) ipc.removeHandler(channel)
      channels.clear()
    },
  }
}
