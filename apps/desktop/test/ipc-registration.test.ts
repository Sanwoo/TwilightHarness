import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { Type } from 'typebox'
import { createIpcRegistration } from '../src/ipc/ipc-registration.ts'

test('IPC accepts valid input and rejects untrusted senders, frames, documents and extra fields', async (): Promise<void> => {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>()
  const ipc: Pick<IpcMain, 'handle' | 'removeHandler'> = {
    handle: (channel, listener): void => {
      handlers.set(channel, listener)
    },
    removeHandler: (channel): void => {
      handlers.delete(channel)
    },
  }
  const url = 'file:///app/index.html'
  const frame = { url }
  const contents = { mainFrame: frame }
  const window = { isDestroyed: (): boolean => false, webContents: contents } as unknown as BrowserWindow
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  const schema = Type.Object({ value: Type.Integer() }, { additionalProperties: false })
  const registration = createIpcRegistration(ipc, window, url)
  registration.input('owned', schema, (input): number => input.value)
  const listener = handlers.get('owned')!
  assert.equal(await listener(event, { value: 3 }), 3)
  await assert.rejects(listener(event, { value: 3, path: '/private' }))
  await assert.rejects(listener(event, { value: 3 }, 'extra'))
  await assert.rejects(listener({ ...event, sender: {} } as unknown as IpcMainInvokeEvent, { value: 3 }))
  await assert.rejects(listener({ ...event, senderFrame: { url } } as unknown as IpcMainInvokeEvent, { value: 3 }))
  frame.url = 'https://untrusted.invalid'
  await assert.rejects(listener(event, { value: 3 }))
  registration.dispose()
})
