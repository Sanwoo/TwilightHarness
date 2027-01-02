/**
 * Module: platform/ipc/ipc-registration
 * Responsibility: per-window IPC handler ownership, sender/URL/args validation and public error sanitization.
 * Boundary: Electron adapter; depends only on window policy and kernel errors.
 */
import { parseDto, type IpcMethod } from '@workspace/shared/common'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { Type, type Static, type TSchema } from 'typebox'
import { LocalOperationError, domainErrorCode } from '../../kernel/errors/domain-error.ts'
import { isTrustedDocument } from '../electron/window-policy.ts'
import { notifyIpcFailure } from './ipc-observer.ts'

const emptyInput = Type.Object({}, { additionalProperties: false })

/** Keep backend paths, credentials and causes inside main; preserve only explicitly public domain guidance. */
export interface IpcErrorBoundary {
  fallback: string
  message?: (error: unknown) => string | undefined
  preserveCause?: boolean
}

const defaultIpcErrorBoundary: IpcErrorBoundary = {
  fallback: '本地操作未完成，请检查授权、文件格式、限额或磁盘后重试。',
  message: (error) => (error instanceof LocalOperationError ? error.message : undefined),
}

/** Own exactly the handlers installed for one window and decode each fixed input once. */
export const createIpcRegistration = (
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>,
  window: BrowserWindow,
  url: string,
  boundary: IpcErrorBoundary = defaultIpcErrorBoundary,
): {
  noInput: <R>(channel: string, action: () => R) => void
  input: <S extends TSchema, R>(channel: string, schema: S, action: (input: Static<S>) => R, count?: 0 | 1) => void
  method: <M extends IpcMethod>(method: M, action: (input: Static<M['input']>) => Static<M['output']> | Promise<Static<M['output']>>) => void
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
      if (
        window.isDestroyed() ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        !isTrustedDocument(event.senderFrame.url, url) ||
        args.length !== count
      ) {
        notifyIpcFailure('rejected', channel)
        throw new Error('Unauthorized local resource request')
      }
      let value: Static<S>
      try {
        value = parseDto(schema, count === 0 ? {} : args[0])
      } catch (error: unknown) {
        notifyIpcFailure('failed', channel)
        throw error
      }
      try {
        return await action(value)
      } catch (error: unknown) {
        notifyIpcFailure('failed', channel)
        const message = boundary.message?.(error) ?? boundary.fallback
        const publicError = new Error(message, boundary.preserveCause ? { cause: error } : undefined)
        // Only expose the safe category name so Renderer can present storage recovery without transport text matching.
        if (domainErrorCode(error) === 'storage-recovery') publicError.name = 'StorageRecoveryError'
        throw publicError
      }
    })
  }
  return {
    input,
    method: <M extends IpcMethod>(method: M, action: (value: Static<M['input']>) => Static<M['output']> | Promise<Static<M['output']>>): void =>
      input<M['input'], Static<M['output']> | Promise<Static<M['output']>>>(method.channel, method.input, action, method.noInput ? 0 : 1),
    /** Bind a fixed operation that accepts no payload. */
    noInput: (channel, action): void => input(channel, emptyInput, action, 0),
    /** Remove only owned handlers; repeated cleanup is harmless. */
    dispose: (): void => {
      for (const channel of channels) ipc.removeHandler(channel)
      channels.clear()
    },
  }
}
