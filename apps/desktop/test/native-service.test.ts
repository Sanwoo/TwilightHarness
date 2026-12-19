import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { NativePermissions, NativeSessionView, NativeToolInput } from '@workspace/shared/capabilities'
import { createNativeBinding } from '../src/capabilities/native/native-binding.ts'
import type { Selection, Session } from '../src/capabilities/native/native-contracts.ts'
import { openDurableStore } from '../src/storage/durable-store.ts'
import { openNativeService } from '../src/capabilities/native/native-service.ts'

const emptyView = (): NativeSessionView => ({ selection: null, appHandle: null, observation: null, lastResult: null, error: null })
const identity = { id: 'a'.repeat(64), name: 'Example App', executablePath: '/Applications/Example.app', persistable: true }

test('native binding exposes capabilities through a guarded session and requires approval when not allowed', async () => {
  const calls: string[] = []
  const saved: NativePermissions[] = []
  let changed = 0
  let guardCount = 0
  let invalidated = 0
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
        throw new Error(`unexpected native request: ${method}`)
      },
    },
  } as unknown as Session
  let permissions: NativePermissions = { revision: 0, applications: {} }
  const selection: Selection = {
    value: { selectionId: 'selection', identity, bundleId: 'com.example.app', pid: 42 },
    appHandle: 'handle',
    session: owner,
    revoked: 0,
  }
  const binding = createNativeBinding({
    options: {
      changed: (): void => {
        changed++
      },
    },
    queue: { run: async <T>(action: () => Promise<T>): Promise<T> => action() },
    store: {
      select: <T>(reader: (state: NativePermissions) => T): T => reader(permissions),
    } as never,
    blocked: new Set(),
    session: async (): Promise<Session> => owner,
    allowed: (): boolean => false,
    save: async (_identity, update): Promise<NativePermissions> => {
      const previous = permissions.applications[identity.id] ?? { identity, revoked: 0, always: false, sessions: {} }
      permissions = { revision: permissions.revision + 1, applications: { ...permissions.applications, [identity.id]: update(previous) } }
      saved.push(permissions)
      return permissions
    },
    select: async (): Promise<Selection> => selection,
    invalidate: async (): Promise<void> => {
      invalidated++
    },
    discover: async () => [],
    emptyView,
  })
  const guard = async (): Promise<void> => {
    guardCount++
  }
  const tool = binding({ sessionId: 'session', signal: new AbortController().signal, guard, approvedSelection: true })
  assert.equal(tool.approval(), undefined)
  await tool.prepare({ method: 'getCapabilities', params: {} } as NativeToolInput)
  await tool.prepare({ method: 'getApp', params: { selector: 'Example App' } } as NativeToolInput)
  assert.equal(tool.approval()?.operation, '原生应用访问')
  const result = await tool.execute({ method: 'getCapabilities', params: {} } as NativeToolInput)
  assert.equal(result.method, 'getCapabilities')
  assert.equal((result.value as { coordinateSpace: string }).coordinateSpace, 'screenshot-pixels')
  assert.deepEqual(calls, ['getCapabilities'])
  await tool.denied()
  assert.equal(permissions.applications[identity.id]?.sessions.session, 'deny')
  assert.equal(invalidated, 1)
  assert.equal(changed, 1)
  assert.equal(guardCount, 3)
  assert.equal(saved.length, 1)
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
  const permissions: NativePermissions = { revision: 0, applications: {} }
  const binding = createNativeBinding({
    options: { changed: (): void => {} },
    queue: { run: async <T>(action: () => Promise<T>): Promise<T> => action() },
    store: { select: <T>(reader: (state: NativePermissions) => T): T => reader(permissions) } as never,
    blocked: new Set(),
    session: async (): Promise<Session> => owner,
    allowed: (): boolean => true,
    save: async (): Promise<NativePermissions> => permissions,
    select: async (): Promise<Selection> => {
      throw new Error('not used')
    },
    invalidate: async (): Promise<void> => {},
    discover: async () => [],
    emptyView,
  })
  const tool = binding({
    sessionId: 'session',
    signal: new AbortController().signal,
    guard: async (): Promise<void> => {
      throw new Error('authority revoked')
    },
  })
  await assert.rejects(tool.execute({ method: 'getCapabilities', params: {} } as NativeToolInput), /authority revoked/)
})

test('native service opens empty views from a profile store, rejects missing image authorization and closes idempotently', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-native-service-'))
  try {
    const service = await openNativeService({ directory, processes: {} as never, changed: (): void => {} })
    assert.deepEqual(service.view('missing'), emptyView())
    assert.equal(service.describe('missing'), undefined)
    await service.cancel('missing')
    assert.throws(
      () => service.authorizeImage('missing', { fileId: 'f', hash: 'a'.repeat(64), version: 'b'.repeat(64), projectId: 'p', mediaType: 'image/png', width: 1, height: 1, bytes: 1 } as never),
      /截图访问许可已失效/,
    )
    await assert.rejects(service.consent('missing-selection', 'always'), /应用选择已过期/)
    await assert.rejects(service.permission('accessibility', 'settings'))
    const revoked = await service.revoke('missing-app')
    assert.ok(['ready', 'unsupported', 'missing', 'failed'].includes(revoked.phase))
    await service.close()
    await assert.rejects(service.inspect('selector'), /原生 CUA 已关闭/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('native service restores persisted application permissions after reopening the profile', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'TwilightHarness-native-restore-'))
  try {
    const seeded = await openDurableStore<NativePermissions>({
      directory,
      name: 'native-permissions',
      limit: 4 * 1024 * 1024,
      initial: { revision: 0, applications: {} },
      validate: (value) => value as NativePermissions,
    })
    await seeded.commit(
      0,
      () => {},
      (state) => ({
        revision: state.revision + 1,
        applications: { [identity.id]: { identity, revoked: 0, always: true, sessions: { session: 'allow' } } },
      }),
    )
    await seeded.close()
    const service = await openNativeService({ directory, processes: {} as never, changed: (): void => {} })
    const status = await service.status()
    assert.equal(status.applications.find((app) => app.identity.id === identity.id)?.always, true)
    await service.close()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
