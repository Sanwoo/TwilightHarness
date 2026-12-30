import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import type { IpcMainInvokeEvent } from 'electron'
import type { ExecutionSettings } from '@workspace/shared/tasks'
import type { TrustedConfirmation, TrustedConfirmationRequest } from '../../src/kernel/policy/index.ts'

export const baseSettings: ExecutionSettings = { maxActiveSubagents: 8, maxDepth: 1 }

export const emptyModelCatalog = { revision: 0, status: 'disabled' as const, updatedAt: null, error: null, models: [] }

export const createTrustedRecorder = (
  allow: () => boolean = () => false,
): {
  requests: TrustedConfirmationRequest[]
  trusted: TrustedConfirmation
} => {
  const requests: TrustedConfirmationRequest[] = []
  const trusted: TrustedConfirmation = {
    confirm: async (request): Promise<boolean> => {
      requests.push(request)
      return allow()
    },
  }
  return { requests, trusted }
}

export const loadMainIpcBundle = async (entry: string, electron: unknown): Promise<Record<string, unknown>> => {
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL(`../../src/${entry}`, import.meta.url))],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    // Worker-only import.meta.url paths are unreachable in this CJS test bundle; avoid noisy esbuild warnings.
    logOverride: { 'empty-import-meta': 'silent' },
    define: { 'import.meta.url': JSON.stringify(import.meta.url) },
  })
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  runInNewContext(bundled.outputFiles[0]!.text, {
    URL,
    URLSearchParams,
    fetch,
    Buffer,
    process,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    structuredClone,
    console,
    crypto,
    module,
    exports: module.exports,
    require: (name: string): unknown => (name === 'electron' ? electron : require(name)),
  })
  return module.exports as Record<string, unknown>
}

export const createFakeIpcMain = () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>()
  const ipcMain = {
    handle: (channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>): void => {
      handlers.set(channel, listener)
    },
    removeHandler: (channel: string): void => {
      handlers.delete(channel)
    },
  }
  return { handlers, ipcMain }
}

export const createFakeWindow = (url = 'file:///app/index.html') => {
  const frame = { url }
  const emitter = () => {
    type Entry = { original: (...args: unknown[]) => void; call: (...args: unknown[]) => void }
    const listeners = new Map<string, Entry[]>()
    const removeListener = (name: string, listener: (...args: unknown[]) => void): void => {
      const rows = (listeners.get(name) ?? []).filter((row): boolean => row.original !== listener)
      if (rows.length) listeners.set(name, rows)
      else listeners.delete(name)
    }
    const on = (name: string, listener: (...args: unknown[]) => void): void => {
      listeners.set(name, [...(listeners.get(name) ?? []), { original: listener, call: listener }])
    }
    const once = (name: string, listener: (...args: unknown[]) => void): void => {
      listeners.set(name, [
        ...(listeners.get(name) ?? []),
        {
          original: listener,
          call: (...args: unknown[]): void => {
            removeListener(name, listener)
            listener(...args)
          },
        },
      ])
    }
    const emit = (name: string, ...args: unknown[]): void => {
      for (const row of [...(listeners.get(name) ?? [])]) row.call(...args)
    }
    const count = (name: string): number => (listeners.get(name) ?? []).length
    return { on, once, removeListener, emit, count }
  }
  const contentsEvents = emitter()
  const windowEvents = emitter()
  const contents = {
    mainFrame: frame,
    getURL: (): string => url,
    isDestroyed: (): boolean => false,
    send: (): void => {},
    on: contentsEvents.on,
    once: contentsEvents.once,
    removeListener: contentsEvents.removeListener,
  }
  const window = {
    isDestroyed: (): boolean => false,
    webContents: contents,
    on: windowEvents.on,
    once: windowEvents.once,
    removeListener: windowEvents.removeListener,
  }
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  return {
    window,
    event,
    emitWindow: windowEvents.emit,
    emitContents: contentsEvents.emit,
    windowListenerCount: windowEvents.count,
    contentsListenerCount: contentsEvents.count,
  }
}
