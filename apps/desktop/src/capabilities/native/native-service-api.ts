/**
 * Module: capabilities/native/native-service-api
 * Responsibility: public native service facade methods over the live state and binding.
 * Boundary: delegates state, session checks and binding to native-service-state and native-binding.
 */
import type { ImageAttachmentRef, NativeStatus } from '@workspace/shared/capabilities'
import type { NativeService } from './native-contracts.ts'
import type { NativeServiceState } from './native-service-state.ts'

const requestNativePermission = (state: NativeServiceState, permission: 'accessibility' | 'screenRecording', action: 'request' | 'settings'): Promise<NativeStatus> =>
  state.queue.run(async () => {
    const owner = await state.session('catalog')
    await owner.runtime.request(action === 'request' ? 'requestPermission' : 'openPermissionSettings', { permission }, owner.abort.signal)
    return state.status()
  })

const authorizeNativeImage = (state: NativeServiceState, id: string, ref: ImageAttachmentRef): void => {
  const owner = state.sessions.get(id)
  const screenshot = owner && [...owner.screenshots.values()].find((row) => row.ref?.fileId === ref.fileId && row.ref.hash === ref.hash && row.ref.version === ref.version)
  if (!owner || !screenshot || !owner.selections.has(screenshot.appHandle)) throw new Error('截图访问许可已失效。')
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
  await state.queue.run(async (): Promise<void> => {})
}

/** Build the public native service facade from live state and a native binding factory. */
export const createNativeServiceApi = (state: NativeServiceState, bind: NativeService['bind']): NativeService => ({
  status: () => state.queue.run(state.status),
  discover: (query) => state.queue.run(() => state.discover(query)),
  permission: (permission, action) => requestNativePermission(state, permission, action),
  bind,
  view: (id) => structuredClone(state.sessions.get(id)?.view ?? state.emptyView()),
  authorizeImage: (id, ref): void => authorizeNativeImage(state, id, ref),
  cancel: (id) => cancelNativeSession(state, id),
  suspend: () => suspendNativeService(state),
  close: () => closeNativeService(state),
})
