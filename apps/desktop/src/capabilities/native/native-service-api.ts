/**
 * Module: capabilities/native/native-service-api
 * Responsibility: public native service facade methods over the live state and binding.
 * Boundary: delegates state, permissions and binding to native-service-state and native-binding.
 */
import type { ImageAttachmentRef, NativeSelection, NativeStatus } from '@workspace/shared/capabilities'
import type { NativeService } from './native-contracts.ts'
import type { NativeServiceState } from './native-service-state.ts'

const inspectNativeApp = (state: NativeServiceState, selector: string): Promise<NativeSelection> =>
  state.queue.run(async () => {
    const owner = await state.session('catalog')
    return (await state.select(owner, selector, owner.abort.signal)).value
  })

const consentNativeApp = (state: NativeServiceState, selectionId: string, decision: 'always' | 'deny'): Promise<NativeStatus> =>
  state.queue.run(async () => {
    const selected = state.candidates.get(selectionId)
    if (!selected) throw new Error('应用选择已过期，请重新选择。')
    await state.save(selected.value.identity, (previous) => ({
      identity: selected.value.identity,
      revoked: previous.revoked + 1,
      always: decision === 'always',
      sessions: decision === 'always' ? {} : Object.fromEntries(Object.keys(previous.sessions).map((id) => [id, 'deny' as const])),
    }))
    await Promise.all([...state.sessions.values()].filter((owner) => [...owner.selections.values()].some((row) => row.value.identity.id === selected.value.identity.id)).map(state.invalidate))
    state.options.changed()
    return state.status()
  })

const revokeNativeApp = (state: NativeServiceState, id: string): Promise<NativeStatus> => {
  state.blocked.add(id)
  const affected = [...state.sessions.values()].filter((owner) => [...owner.selections.values(), ...state.candidates.values()].some((row) => row.session === owner && row.value.identity.id === id))
  const cleanup = Promise.all(affected.map(state.invalidate))
  return state.queue
    .run(async () => {
      try {
        const previous = state.store.select((current) => current.applications[id])
        if (previous)
          await state.save(previous.identity, (app) => ({
            ...app,
            revoked: app.revoked + 1,
            always: false,
            sessions: Object.fromEntries(Object.keys(app.sessions).map((id) => [id, 'deny' as const])),
          }))
      } finally {
        await cleanup
      }
      state.options.changed()
      return state.status()
    })
    .finally((): void => {
      state.blocked.delete(id)
    })
}

const requestNativePermission = (state: NativeServiceState, permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings'): Promise<NativeStatus> =>
  state.queue.run(async () => {
    const owner = await state.session('catalog')
    await owner.runtime.request(action === 'request' ? 'requestPermission' : 'openPermissionSettings', { permission }, owner.abort.signal)
    return state.status()
  })

const authorizeNativeImage = (state: NativeServiceState, id: string, ref: ImageAttachmentRef): void => {
  const owner = state.sessions.get(id)
  const screenshot = owner && [...owner.screenshots.values()].find((row) => row.ref?.fileId === ref.fileId && row.ref.hash === ref.hash && row.ref.version === ref.version)
  if (!owner || !screenshot || !state.allowed(owner.selections.get(screenshot.appHandle)!)) throw new Error('截图访问许可已失效。')
}

const cancelNativeSession = async (state: NativeServiceState, id: string): Promise<void> => {
  const owner = state.sessions.get(id)
  if (owner) await state.invalidate(owner)
}

const suspendNativeService = async (state: NativeServiceState): Promise<void> => {
  await Promise.all([...state.sessions.values()].map(state.invalidate))
  await state.queue.run(async (): Promise<void> => {})
}

const closeNativeService = async (state: NativeServiceState): Promise<void> => {
  state.closed = true
  await Promise.all([...state.sessions.values()].map(state.invalidate))
  await state.queue.run(() => state.store.close())
}

/** Build the public native service facade from live state and a native binding factory. */
export const createNativeServiceApi = (state: NativeServiceState, bind: NativeService['bind']): NativeService => ({
  status: () => state.queue.run(state.status),
  discover: (query) => state.queue.run(() => state.discover(query)),
  inspect: (selector) => inspectNativeApp(state, selector),
  describe: (selectionId) => {
    const selected = state.candidates.get(selectionId)
    return selected ? structuredClone(selected.value) : undefined
  },
  consent: (selectionId, decision) => consentNativeApp(state, selectionId, decision),
  revoke: (id) => revokeNativeApp(state, id),
  permission: (permission, action) => requestNativePermission(state, permission, action),
  bind,
  view: (id) => structuredClone(state.sessions.get(id)?.view ?? state.emptyView()),
  authorizeImage: (id, ref): void => authorizeNativeImage(state, id, ref),
  cancel: (id) => cancelNativeSession(state, id),
  suspend: () => suspendNativeService(state),
  close: () => closeNativeService(state),
})
