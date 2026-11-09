import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import type { TSchema } from 'typebox'
import {
  localInputs,
  localOutputs,
  localChannels,
  modelInputs,
  modelOutputs,
  modelChannels,
  webInputs,
  webOutputs,
  webChannels,
  sessionInputs,
  sessionOutputs,
  sessionMethodChannels,
  browserInputs,
  browserOutputs,
  browserMethodChannels,
  jobInputs,
  jobOutputs,
  jobMethodChannels,
  scheduleInputs,
  scheduleOutputs,
  scheduleMethodChannels,
  mcpMethodInputs,
  mcpOutputs,
  mcpMethodChannels,
  taskInputs,
  taskOutputs,
  taskChannels,
  parseDto,
  type LocalBridge,
  type ModelBridge,
  type WebBridge,
  type BrowserBridge,
  type JobBridge,
  type ScheduleBridge,
  type McpBridge,
  type TaskBridge,
} from '@workspace/shared'
import { createIpcRegistration } from '../src/ipc/ipc-registration.ts'

const domains: { inputs: Record<string, TSchema>; outputs: Record<string, TSchema>; channels: Record<string, string>; expected: string[] }[] = [
  {
    inputs: localInputs,
    outputs: localOutputs,
    channels: localChannels,
    expected: [
      'local:snapshot',
      'local:events',
      'local:create-project',
      'local:choose-directory',
      'local:import-directory',
      'local:revoke-directory',
      'local:permissions',
      'local:draft',
      'local:execution-settings',
      'local:load-ui-preferences',
      'local:save-ui-preferences',
      'local:reset-ui-preferences',
      'local:recover',
    ],
  },
  {
    inputs: modelInputs,
    outputs: modelOutputs,
    channels: modelChannels,
    expected: ['models:saveModelProvider', 'models:removeModelProvider', 'models:setDefaultModel', 'models:selectTaskModel', 'models:discoverModels', 'models:getModelCatalog'],
  },
  { inputs: webInputs, outputs: webOutputs, channels: webChannels, expected: ['web:settings', 'web:save-settings'] },
  { inputs: sessionInputs, outputs: sessionOutputs, channels: sessionMethodChannels, expected: ['sessions:list', 'sessions:create', 'sessions:manage', 'sessions:fork', 'sessions:search'] },
  { inputs: browserInputs, outputs: browserOutputs, channels: browserMethodChannels, expected: ['browser:image', 'browser:view', 'browser:control'] },
  { inputs: jobInputs, outputs: jobOutputs, channels: jobMethodChannels, expected: ['harness:jobs:summary', 'harness:jobs:list', 'harness:jobs:read', 'harness:jobs:cancel'] },
  {
    inputs: scheduleInputs,
    outputs: scheduleOutputs,
    channels: scheduleMethodChannels,
    expected: ['harness:schedule:list', 'harness:schedule:create', 'harness:schedule:update', 'harness:schedule:delete', 'harness:schedule:stop'],
  },
  { inputs: mcpMethodInputs, outputs: mcpOutputs, channels: mcpMethodChannels, expected: ['mcp:settings', 'mcp:save', 'mcp:reconnect', 'mcp:resources', 'mcp:cancel'] },
  { inputs: taskInputs, outputs: taskOutputs, channels: taskChannels, expected: ['control:view', 'control:create', 'control:submit', 'control:confirm-submission'] },
]

test('domain request/response maps cover identical methods and preserve every public channel', (): void => {
  const channels: string[] = []
  for (const domain of domains) {
    const methods = Object.keys(domain.inputs)
    assert.deepEqual(Object.keys(domain.outputs).sort(), [...methods].sort())
    assert.deepEqual(
      methods.map((method) => domain.channels[method]),
      domain.expected,
    )
    for (const method of methods) {
      assert.throws(() => parseDto(domain.inputs[method]!, { unexpected: true }), `${method} rejects unknown input`)
      channels.push(domain.channels[method]!)
    }
  }
  assert.equal(new Set(channels).size, channels.length)
})

interface Bridges {
  localBridge: LocalBridge
  modelBridge: ModelBridge
  webBridge: WebBridge
  browserBridge: BrowserBridge
  jobBridge: JobBridge
  scheduleBridge: ScheduleBridge
  mcpBridge: McpBridge
  taskBridge: TaskBridge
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
  const calls: { channel: string; args: unknown[] }[] = []
  const listeners = new Map<string, (event: unknown, value: unknown) => void>()
  const scope = { scopeId: 'scope', generation: 'generation' }
  const events = { ...scope, version: 1, sequence: 0, resyncRequired: false, events: [] }
  let response: unknown = events
  registration.input(localChannels.getLocalEvents, localInputs.getLocalEvents, () => response)
  registration.input(localChannels.getLocalSnapshot, localInputs.getLocalSnapshot, () => response, 0)
  registration.input(scheduleMethodChannels.deleteSchedule, scheduleInputs.deleteSchedule, () => true)
  registration.input(mcpMethodChannels.cancelMcpResource, mcpMethodInputs.cancelMcpResource, () => false)
  registration.input(taskChannels.confirmTaskSubmission, taskInputs.confirmTaskSubmission, () => null)
  registration.input(browserMethodChannels.getBrowserView, browserInputs.getBrowserView, () => ({
    available: false,
    actionState: 'settled',
    paused: false,
    busy: false,
    reason: '',
    tabs: [],
    downloads: [],
    screenshots: [],
  }))
  const bundled = await build({
    stdin: {
      contents: `export { browserBridge, jobBridge, mcpBridge, taskBridge, webBridge, scheduleBridge } from './ipc/declarative-preload.ts'
      export { localBridge } from './ipc/local-preload.ts'
      export { modelBridge } from './models/model-preload.ts'`,
      resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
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
    assert.deepEqual(await bridges.localBridge.getLocalEvents({ ...scope, after: 0 }), events)
    assert.equal(calls.at(-1)?.channel, 'local:events')
    const before = calls.length
    await assert.rejects(bridges.localBridge.getLocalEvents({ ...scope, after: -1 }))
    assert.equal(calls.length, before, 'preload rejects invalid input before transport')
    response = { ...events, privatePath: '/private' }
    await assert.rejects(bridges.localBridge.getLocalEvents({ ...scope, after: 0 }), /Invalid request or response/)
    await assert.rejects(bridges.localBridge.getLocalSnapshot(), /Invalid request or response/)
    assert.deepEqual(calls.at(-1)?.args, [], 'zero-argument operations retain their transport arity')
    await assert.rejects(handlers.get(localChannels.getLocalSnapshot)!(event, {}))
    assert.equal(await bridges.scheduleBridge.deleteSchedule({ ...scope, projectId: 'project', sessionId: 'session', id: 'schedule' }), true)
    assert.equal(await bridges.mcpBridge.cancelMcpResource({ ...scope, requestId: 'request' }), false)
    const confirmed = { ...scope, commandId: 'command', rejected: false }
    await bridges.taskBridge.confirmTaskSubmission(confirmed)
    assert.equal(calls.at(-1)?.channel, taskChannels.confirmTaskSubmission)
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
  } finally {
    registration.dispose()
  }
  assert.equal(handlers.size, 0)
})
