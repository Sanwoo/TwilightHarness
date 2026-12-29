import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ImageAttachmentRef, NativeObservation, NativeSessionView, NativeToolInput } from '@workspace/shared/capabilities'
import { createNativeBinding } from '../src/capabilities/native/native-binding.ts'
import type { Selection, Session } from '../src/capabilities/native/native-contracts.ts'
import { createNativeServiceApi } from '../src/capabilities/native/native-service-api.ts'
import { createNativeServiceState } from '../src/capabilities/native/native-service-state.ts'
import { openNativeService } from '../src/capabilities/native/native-service.ts'
import { ToolExecutionError } from '../src/execution/tools/tool-registry.ts'

const emptyView = (): NativeSessionView => ({ selection: null, appHandle: null, observation: null, lastResult: null, error: null })
const identity = { id: 'a'.repeat(64), name: 'Example App', executablePath: '/Applications/Example.app', persistable: true }
const observation = (snapshotId = 'snapshot'): NativeObservation => ({
  appHandle: 'handle',
  pid: 42,
  windowId: 1,
  focusedWindowId: 1,
  snapshotId,
  tree: 'Window',
  elements: [],
  windows: [
    {
      windowId: 1,
      pid: 42,
      appName: 'Example App',
      title: 'Main',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      isOnScreen: true,
      onCurrentSpace: true,
    },
  ],
  truncated: false,
})

const bindingContext = (owner: Session, overrides: Partial<Parameters<typeof createNativeBinding>[0]> = {}): Parameters<typeof createNativeBinding>[0] => ({
  options: { changed: (): void => {} },
  queue: { run: async <T>(action: () => Promise<T>): Promise<T> => action() },
  session: async (): Promise<Session> => owner,
  select: async (): Promise<Selection> => {
    throw new Error('not used')
  },
  invalidate: async (): Promise<void> => {},
  discover: async () => [],
  emptyView,
  ...overrides,
})

test('native binding selects and executes an application without application consent', async () => {
  const calls: string[] = []
  let changed = 0
  let guardCount = 0
  let selections = 0
  const owner = {
    id: 'session',
    abort: new AbortController(),
    selections: new Map<string, Selection>(),
    observations: new Map(),
    screenshots: new Map(),
    view: emptyView(),
    runtime: {
      unavailable: () => false,
      close: async (): Promise<void> => {},
      request: async (method: string): Promise<unknown> => {
        calls.push(method)
        if (method === 'getCapabilities') return { platform: 'darwin' }
        if (method === 'permissionStatus') return { accessibility: true, screenRecording: true, helper: null, parent: null }
        if (method === 'getState') return observation()
        if (method === 'click') return { dispatched: true, verified: false }
        throw new Error(`unexpected native request: ${method}`)
      },
    },
  } as unknown as Session
  const selection: Selection = {
    value: { selectionId: 'selection', identity, bundleId: 'com.example.app', pid: 42 },
    appHandle: 'handle',
    session: owner,
  }
  const binding = createNativeBinding(
    bindingContext(owner, {
      options: {
        changed: (): void => {
          changed++
        },
      },
      select: async (): Promise<Selection> => {
        selections++
        return selection
      },
    }),
  )
  const guard = async (): Promise<void> => {
    guardCount++
  }
  const tool = binding({ sessionId: 'session', signal: new AbortController().signal, guard })
  assert.deepEqual(Object.keys(tool).sort(), ['execute', 'prepare'])
  assert.equal(selection.session, owner)
  await tool.prepare({ method: 'getCapabilities', params: {} } as NativeToolInput)
  await tool.prepare({ method: 'getApp', params: { selector: 'Example App' } } as NativeToolInput)
  const capabilities = await tool.execute({ method: 'getCapabilities', params: {} } as NativeToolInput)
  assert.equal(capabilities.method, 'getCapabilities')
  assert.equal((capabilities.value as { coordinateSpace: string }).coordinateSpace, 'screenshot-pixels')
  const selected = await tool.execute({ method: 'getApp', params: { selector: 'Example App' } } as NativeToolInput)
  assert.equal(selected.method, 'getApp')
  assert.equal((selected.value as { appHandle: string }).appHandle, 'handle')
  assert.equal(owner.selections.get('handle'), selection)
  assert.equal(owner.view.selection, selection.value)
  const observed = await tool.execute({ method: 'getState', params: { appHandle: 'handle' } } as NativeToolInput)
  assert.equal(observed.method, 'getState')
  assert.equal((observed.value as { snapshotId: string }).snapshotId, 'snapshot')
  assert.equal(owner.view.observation?.snapshotId, 'snapshot')
  const clicked = await tool.execute({ method: 'click', params: { appHandle: 'handle', snapshotId: 'snapshot', elementIndex: 0 } } as NativeToolInput)
  assert.equal(clicked.method, 'click')
  assert.deepEqual(clicked.value, { dispatched: true, verified: false })
  assert.equal(owner.observations.size, 0)
  assert.equal(owner.view.observation, null)
  assert.deepEqual(calls, ['getCapabilities', 'permissionStatus', 'getState', 'permissionStatus', 'click'])
  assert.equal(selections, 1)
  assert.equal(guardCount, 9)
  assert.equal(changed, 4)
})

test('native binding rejects stale observations, unscoped coordinates and unknown effects', async () => {
  const clickFailures: Error[] = []
  const owner = {
    id: 'session',
    abort: new AbortController(),
    selections: new Map<string, Selection>(),
    observations: new Map(),
    screenshots: new Map(),
    view: emptyView(),
    runtime: {
      unavailable: () => false,
      close: async (): Promise<void> => {},
      request: async (method: string): Promise<unknown> => {
        if (method === 'permissionStatus') return { accessibility: true, screenRecording: true, helper: null, parent: null }
        if (method === 'getState') return observation()
        if (method === 'click') {
          const failure = clickFailures.shift()
          if (failure) throw failure
          return { dispatched: true, verified: false }
        }
        throw new Error(`unexpected native request: ${method}`)
      },
    },
  } as unknown as Session
  const selection: Selection = {
    value: { selectionId: 'selection', identity, pid: 42 },
    appHandle: 'handle',
    session: owner,
  }
  const tool = createNativeBinding(bindingContext(owner, { select: async (): Promise<Selection> => selection }))({
    sessionId: 'session',
    signal: new AbortController().signal,
    guard: async (): Promise<void> => {},
  })
  await tool.prepare({ method: 'getApp', params: { selector: 'Example App' } } as NativeToolInput)
  await tool.execute({ method: 'getApp', params: { selector: 'Example App' } } as NativeToolInput)
  await assert.rejects(tool.execute({ method: 'click', params: { appHandle: 'handle', snapshotId: 'snapshot', elementIndex: 0 } } as NativeToolInput), /观察已过期/)
  await tool.execute({ method: 'getState', params: { appHandle: 'handle' } } as NativeToolInput)
  await assert.rejects(
    tool.execute({ method: 'click', params: { appHandle: 'handle', snapshotId: 'snapshot', windowId: 1, x: 10, y: 10, screenshotId: 'missing' } } as NativeToolInput),
    /坐标输入必须对应最近 AX 观察及该窗口的截图/,
  )
  clickFailures.push(new ToolExecutionError('NATIVE_CANCELLED', 'cancelled'))
  await assert.rejects(tool.execute({ method: 'click', params: { appHandle: 'handle', snapshotId: 'snapshot', elementIndex: 0 } } as NativeToolInput), /原生操作可能已产生部分效果/)
  assert.equal(owner.observations.size, 0)
})

test('native binding rejects execution when the guard revokes the session before dispatch', async () => {
  const owner = {
    id: 'session',
    abort: new AbortController(),
    selections: new Map(),
    observations: new Map(),
    screenshots: new Map(),
    view: emptyView(),
    runtime: {
      unavailable: () => false,
      close: async (): Promise<void> => {},
      request: async (): Promise<never> => {
        throw new Error('must not dispatch')
      },
    },
  } as unknown as Session
  const binding = createNativeBinding(bindingContext(owner))
  const tool = binding({
    sessionId: 'session',
    signal: new AbortController().signal,
    guard: async (): Promise<void> => {
      throw new Error('authority revoked')
    },
  })
  await assert.rejects(tool.execute({ method: 'getCapabilities', params: {} } as NativeToolInput), /authority revoked/)
})

test('native binding rejects observation and screenshots when macOS system permissions are missing', async () => {
  let calls = 0
  let permissions = { accessibility: false, screenRecording: false, helper: null, parent: null }
  const owner = {
    id: 'session',
    abort: new AbortController(),
    selections: new Map<string, Selection>(),
    observations: new Map(),
    screenshots: new Map(),
    view: emptyView(),
    runtime: {
      unavailable: () => false,
      close: async (): Promise<void> => {},
      request: async (method: string): Promise<unknown> => {
        calls++
        assert.equal(method, 'permissionStatus')
        return permissions
      },
    },
  } as unknown as Session
  const selection: Selection = {
    value: { selectionId: 'selection', identity, pid: 42 },
    appHandle: 'handle',
    session: owner,
  }
  owner.selections.set('handle', selection)
  const tool = createNativeBinding(bindingContext(owner))({ sessionId: 'session', signal: new AbortController().signal, guard: async (): Promise<void> => {} })
  await assert.rejects(tool.execute({ method: 'getState', params: { appHandle: 'handle', snapshotId: 'snapshot' } } as NativeToolInput), /PERMISSION_DENIED|辅助功能权限/)
  permissions = { accessibility: true, screenRecording: false, helper: null, parent: null }
  await assert.rejects(tool.execute({ method: 'screenshot', params: { appHandle: 'handle', snapshotId: 'snapshot', windowId: 1 } } as NativeToolInput), /PERMISSION_DENIED|屏幕录制权限/)
  assert.equal(calls, 2)
})

test('native screenshot saves an image reference and authorizeImage follows the live session selection', async () => {
  const png = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a', 'hex').copy(png)
  png.writeUInt32BE(10, 16)
  png.writeUInt32BE(20, 20)
  const savedImages: { data: Buffer; mediaType: 'image/png'; name: string }[] = []
  const imageRef: ImageAttachmentRef = {
    kind: 'image',
    projectId: 'project',
    fileId: 'file',
    version: 1,
    hash: 'b'.repeat(64),
    bytes: 24,
    mediaType: 'image/png',
    width: 10,
    height: 20,
  }
  const owner = {
    id: 'session',
    abort: new AbortController(),
    selections: new Map<string, Selection>(),
    observations: new Map(),
    screenshots: new Map(),
    view: emptyView(),
    runtime: {
      unavailable: () => false,
      close: async (): Promise<void> => {},
      request: async (method: string): Promise<unknown> => {
        if (method === 'permissionStatus') return { accessibility: true, screenRecording: true, helper: null, parent: null }
        if (method === 'getState') return observation()
        if (method === 'screenshot')
          return {
            mimeType: 'image/png',
            data: png.toString('base64'),
            pixelWidth: 10,
            pixelHeight: 20,
            bounds: { x: 0, y: 0, width: 100, height: 100 },
            coordinateSpace: 'window-points',
            windowId: 1,
          }
        throw new Error(`unexpected native request: ${method}`)
      },
    },
  } as unknown as Session
  const selection: Selection = {
    value: { selectionId: 'selection', identity, pid: 42 },
    appHandle: 'handle',
    session: owner,
  }
  const tool = createNativeBinding(bindingContext(owner, { select: async (): Promise<Selection> => selection }))({
    sessionId: 'session',
    signal: new AbortController().signal,
    guard: async (): Promise<void> => {},
    saveImages: async (images) => {
      savedImages.push(...images)
      return [imageRef]
    },
  })
  await tool.prepare({ method: 'getApp', params: { selector: 'Example App' } } as NativeToolInput)
  await tool.execute({ method: 'getApp', params: { selector: 'Example App' } } as NativeToolInput)
  await tool.execute({ method: 'getState', params: { appHandle: 'handle' } } as NativeToolInput)
  const screenshot = await tool.execute({ method: 'screenshot', params: { appHandle: 'handle', snapshotId: 'snapshot', windowId: 1 } } as NativeToolInput)
  assert.equal(savedImages.length, 1)
  assert.deepEqual(savedImages[0]?.data, png)
  assert.equal(savedImages[0]?.mediaType, 'image/png')
  assert.deepEqual(screenshot.screenshot, imageRef)
  assert.equal(owner.screenshots.size, 1)
  const state = createNativeServiceState({ directory: '', processes: {} as never, changed: (): void => {} })
  state.sessions.set('session', owner)
  const service = createNativeServiceApi(state, () => ({
    prepare: async (): Promise<void> => {},
    execute: async (): Promise<never> => {
      throw new Error('not used')
    },
  }))
  service.authorizeImage('session', imageRef)
  owner.selections.delete('handle')
  assert.throws(() => service.authorizeImage('session', imageRef), /截图访问许可已失效/)
})

test('native service works without a native-permissions store, rejects missing image authorization and closes idempotently', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-native-service-'))
  try {
    const legacy = JSON.stringify({ revision: 3, applications: { [identity.id]: { identity, revoked: 0, always: true, sessions: { session: 'allow' } } } })
    await writeFile(join(directory, 'native-permissions.json'), legacy)
    const service = openNativeService({ directory, processes: {} as never, changed: (): void => {} })
    assert.deepEqual(service.view('missing'), emptyView())
    assert.equal('describe' in service, false)
    assert.equal('inspect' in service, false)
    assert.equal('consent' in service, false)
    assert.equal('revoke' in service, false)
    await service.cancel('missing')
    assert.throws(
      () => service.authorizeImage('missing', { kind: 'image', fileId: 'f', hash: 'a'.repeat(64), version: 1, projectId: 'p', mediaType: 'image/png', width: 1, height: 1, bytes: 1 }),
      /截图访问许可已失效/,
    )
    const status = await service.status()
    assert.ok(['ready', 'unsupported', 'missing', 'failed'].includes(status.phase))
    assert.equal('applications' in status, false)
    await assert.rejects(service.permission('accessibility', 'settings'))
    assert.equal(await readFile(join(directory, 'native-permissions.json'), 'utf8'), legacy)
    assert.deepEqual(await readdir(directory), ['native-permissions.json'])
    await service.close()
    await service.close()
    await assert.rejects(service.discover('selector'), /原生 CUA 已关闭/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
