import { browserMethods, mcpMethods, type BrowserBridge, type BrowserView, type McpBridge } from '@workspace/shared/capabilities'
import { channels, quitChannels, quitMethods, type QuitBridge, localChannels, localMethods, type LocalBridge } from '@workspace/shared/shell'
import { taskMethods, type TaskBridge } from '@workspace/shared/tasks'
import { resourceMethods, workbenchMethods, type ResourceBridge } from '@workspace/shared/resources'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { createIpcRegistration } from '../src/platform/ipc/ipc-registration.ts'
import { loadMainIpcBundle } from './fixtures/authorization.ts'

interface Bridges {
  quitBridge: QuitBridge
  localBridge: LocalBridge
  browserBridge: BrowserBridge
  mcpBridge: McpBridge
  taskBridge: TaskBridge
  resourceBridge: ResourceBridge
  workbenchBridge: Pick<import('@workspace/shared/resources').WorkbenchBridge, keyof typeof workbenchMethods>
}

test('real preload bindings and main registration share DTO validation, arity and subscription cleanup', async (): Promise<void> => {
  const handlers = new Map<string, Parameters<IpcMain['handle']>[1]>()
  const url = 'file:///app/index.html'
  const frame = { url }
  const contents = { mainFrame: frame }
  const window = { isDestroyed: (): boolean => false, webContents: contents } as unknown as BrowserWindow
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  const registration = createIpcRegistration(
    {
      handle: (channel, listener) => {
        handlers.set(channel, listener)
      },
      removeHandler: (channel) => {
        handlers.delete(channel)
      },
    },
    window,
    url,
  )
  registration.method(quitMethods.completeQuitPreparation, () => {})
  const calls: { channel: string; args: unknown[] }[] = []
  const listeners = new Map<string, (event: unknown, value: unknown) => void>()
  const scope = { scopeId: 'scope', generation: 'generation' }
  const events = { ...scope, version: 1, sequence: 0, resyncRequired: false }
  let response: unknown = events
  registration.input(localMethods.checkLocalSequence.channel, localMethods.checkLocalSequence.input, () => response)
  registration.input(localMethods.getLocalSnapshot.channel, localMethods.getLocalSnapshot.input, () => response, 0)
  registration.method(mcpMethods.cancelMcpResource, () => false)
  registration.input(taskMethods.confirmTaskSubmission.channel, taskMethods.confirmTaskSubmission.input, () => null)
  registration.method(browserMethods.getBrowserView, (): BrowserView => ({
    available: false,
    actionState: 'settled',
    paused: false,
    busy: false,
    reason: '',
    tabs: [],
    downloads: [],
    screenshots: [],
  }))
  registration.method(resourceMethods.openPreviewWindow, () => ({ opened: true as const }))
  registration.method(workbenchMethods.copyMessage, (): void => {})
  const bundled = await build({
    stdin: {
      contents: `export { browserBridge, mcpBridge, resourceBridge, taskBridge, workbenchBridge } from './app/ipc/declarative-preload.ts'
      export { localBridge } from './app/ipc/local-preload.ts'
      export { quitBridge } from './app/ipc/quit-preload.ts'`,
      resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    // Worker-only import.meta.url paths are unreachable in this CJS test bundle; avoid noisy esbuild warnings.
    logOverride: { 'empty-import-meta': 'silent' },
  })
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  runInNewContext(bundled.outputFiles[0]!.text, {
    TextEncoder,
    TextDecoder,
    module,
    exports: module.exports,
    require: (name: string): unknown =>
      name === 'electron'
        ? {
            ipcRenderer: {
              invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
                calls.push({ channel, args })
                const handler = handlers.get(channel)
                assert.ok(handler, channel)
                return await handler(event, ...args)
              },
              on: (channel: string, listener: (event: unknown, value: unknown) => void): void => {
                listeners.set(channel, listener)
              },
              removeListener: (channel: string, listener: (event: unknown, value: unknown) => void): void => {
                assert.equal(listeners.get(channel), listener)
                listeners.delete(channel)
              },
            },
          }
        : require(name),
  })
  const bridges = module.exports as Bridges
  try {
    assert.equal(await bridges.workbenchBridge.copyMessage({ text: 'selected text' }), undefined)
    assert.equal(calls.at(-1)?.channel, 'workbench:copy-message')
    const previewUrl = 'twilight-preview://00000000-0000-4000-8000-000000000001/document.html'
    assert.deepEqual(await bridges.resourceBridge.openPreviewWindow({ url: previewUrl }), { opened: true })
    assert.equal(calls.at(-1)?.channel, resourceMethods.openPreviewWindow.channel)
    const previewCalls = calls.length
    await assert.rejects(bridges.resourceBridge.openPreviewWindow({ url: 'about:blank#first' }))
    await assert.rejects(bridges.resourceBridge.openPreviewWindow({ url: 'twilight-preview://preview-1/document.html' }))
    assert.equal(calls.length, previewCalls, 'preview URL shape is validated before transport')
    assert.deepEqual(await bridges.localBridge.checkLocalSequence({ ...scope, after: 0 }), events)
    assert.equal(calls.at(-1)?.channel, 'local:sequence')
    const listener = handlers.get(localMethods.checkLocalSequence.channel)!
    await assert.rejects(listener(event, { ...scope, after: 0, path: '/private' }))
    await assert.rejects(listener(event, { ...scope, after: 0 }, 'extra'))
    await assert.rejects(listener({ ...event, sender: {} } as unknown as IpcMainInvokeEvent, { ...scope, after: 0 }))
    await assert.rejects(listener({ ...event, senderFrame: { url } } as unknown as IpcMainInvokeEvent, { ...scope, after: 0 }))
    frame.url = 'https://untrusted.invalid'
    await assert.rejects(listener(event, { ...scope, after: 0 }))
    frame.url = url
    const before = calls.length
    await assert.rejects(bridges.localBridge.checkLocalSequence({ ...scope, after: -1 }))
    assert.equal(calls.length, before, 'preload rejects invalid input before transport')
    response = { ...events, privatePath: '/private' }
    await assert.rejects(bridges.localBridge.checkLocalSequence({ ...scope, after: 0 }), /Invalid request or response/)
    await assert.rejects(bridges.localBridge.getLocalSnapshot(), /Invalid request or response/)
    assert.deepEqual(calls.at(-1)?.args, [], 'zero-argument operations retain their transport arity')
    await assert.rejects(handlers.get(localMethods.getLocalSnapshot.channel)!(event, {}))
    assert.equal(await bridges.mcpBridge.cancelMcpResource({ ...scope, requestId: 'request' }), false)
    const confirmed = { ...scope, commandId: 'command', rejected: false }
    await bridges.taskBridge.confirmTaskSubmission(confirmed)
    assert.equal(calls.at(-1)?.channel, taskMethods.confirmTaskSubmission.channel)
    assert.deepEqual(calls.at(-1)?.args, [confirmed])
    const taskCalls = calls.length
    await assert.rejects(bridges.taskBridge.confirmTaskSubmission({ ...confirmed, commandId: '' }))
    assert.equal(calls.length, taskCalls, 'task input is checked before transport')
    const view = await bridges.browserBridge.getBrowserView({ ...scope, projectId: 'project', conversationId: 'session', taskId: 'task' })
    assert.equal(view.available, false)
    let received: unknown
    const unsubscribe = bridges.localBridge.onLocalChange((notice) => {
      received = notice
    })
    const notice = { ...scope, version: 1, sequence: 1 }
    listeners.get(localChannels.changed)!({ secret: 'electron-event' }, notice)
    assert.deepEqual(received, notice)
    unsubscribe()
    assert.equal(listeners.size, 0)
    const exitResult = { requestId: 'quit-one', status: 'ready' as const, message: '' }
    await bridges.quitBridge.completeQuitPreparation(exitResult)
    assert.equal(calls.at(-1)?.channel, quitMethods.completeQuitPreparation.channel)
    await assert.rejects(handlers.get(quitMethods.completeQuitPreparation.channel)!({ ...event, sender: {} } as unknown as IpcMainInvokeEvent, exitResult))
    await assert.rejects(handlers.get(quitMethods.completeQuitPreparation.channel)!(event, { ...exitResult, status: 'unknown' }))
    const stopQuit = bridges.quitBridge.onQuitPreparation((request) => {
      received = request
    })
    listeners.get(quitChannels.changed)!({}, { requestId: 'quit-one', phase: 'prepare' })
    assert.deepEqual(received, { requestId: 'quit-one', phase: 'prepare' })
    assert.throws(() => listeners.get(quitChannels.changed)!({}, { requestId: 'quit-one', phase: 'unknown' }))
    stopQuit()
    assert.equal(listeners.size, 0)
  } finally {
    registration.dispose()
  }
  assert.equal(handlers.size, 0)
})

test('main keeps the internal runtime probe channel wired to state.runtime.probe', async (): Promise<void> => {
  const module = await loadMainIpcBundle('app/main-window.ts', {
    app: {},
    BrowserWindow: class {},
    ipcMain: {},
    nativeTheme: {},
  })
  const registerWindowCommands = module.registerWindowCommands as (registration: unknown, state: unknown, services: unknown, local: unknown, options: unknown) => void
  assert.equal(typeof registerWindowCommands, 'function')
  const handlers = new Map<string, () => unknown>()
  let probes = 0
  const state = {
    quitting: false,
    runtime: {
      probe: (): void => {
        probes++
      },
    },
  }
  registerWindowCommands(
    {
      noInput: (channel: string, action: () => unknown): void => {
        handlers.set(channel, action)
      },
      method: (): void => {},
    },
    state,
    {},
    {},
    { profileId: 'default' },
  )
  const probe = handlers.get(channels.probe)
  assert.ok(probe, 'runtime probe channel remains registered')
  assert.equal(probe(), undefined)
  assert.equal(probes, 1)
  state.quitting = true
  assert.throws(probe, /Application is quitting/)
  assert.equal(probes, 1)
})
