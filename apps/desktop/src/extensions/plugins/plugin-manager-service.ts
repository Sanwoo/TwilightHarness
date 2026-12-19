/**
 * Plugin manager service facade: serialized operation tracking, idempotency, cancellation and closure drain.
 * Operation ids bind to exact request payloads for the lifetime of the manager.
 */
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { PluginActionSchema, type PluginAction, type PluginInspection, type PluginManagerView, type PluginReceipt } from '@workspace/shared/capabilities'
import { performPluginOperation } from './plugin-manager-operation.ts'
import { inspectPluginSource } from './plugin-manager-process.ts'
import type { PluginManagerState, TrackedPluginOperation } from './plugin-manager-state.ts'
import type { PluginManager, PluginOperationAuthority } from './plugin-manager-types.ts'
import { protectedPluginIds } from './plugin-manager-utils.ts'

const trackPluginOperation = <T>(
  state: PluginManagerState,
  operationId: string,
  request: PluginAction,
  kind: 'operate' | 'inspect',
  abort: AbortController,
  signal: AbortSignal,
  execute: () => Promise<T>,
): Promise<T> => {
  let started = false
  let rejectQueued: (error: Error) => void = () => {}
  const cancelledBeforeStart = new Promise<never>((_, reject): void => {
    rejectQueued = reject
  })
  const cancelWhileQueued = (): void => {
    if (!started) rejectQueued(new Error('Package operation cancelled before start'))
  }
  signal.addEventListener('abort', cancelWhileQueued, { once: true })
  if (signal.aborted) cancelWhileQueued()
  const underlying = state.queue.run(async (): Promise<T> => {
    started = true
    signal.removeEventListener('abort', cancelWhileQueued)
    return execute()
  })
  const work = Promise.race([underlying, cancelledBeforeStart])
  state.running.set(operationId, { abort, work, request, kind } satisfies TrackedPluginOperation)
  const release = (): void => {
    if (state.running.get(operationId)?.abort === abort) state.running.delete(operationId)
  }
  void underlying.finally(release).catch((): void => {})
  void work.then(release, release)
  return work
}

const inspectPluginSourceOperation = (state: PluginManagerState, operationId: string, source: string, authority: Pick<PluginOperationAuthority, 'signal' | 'guard'>): Promise<PluginInspection> => {
  if (state.closed) return Promise.reject(new Error('Plugin manager is closed'))
  const request = parseDto(PluginActionSchema, { action: 'inspect', source })
  const active = state.running.get(operationId)
  if (active) {
    if (active.kind === 'inspect' && canonicalJson(active.request) === canonicalJson(request)) return active.work as Promise<PluginInspection>
    return Promise.reject(new Error('Operation id is already bound to another request'))
  }
  const abort = new AbortController()
  const bound = { signal: AbortSignal.any([authority.signal, abort.signal]), guard: authority.guard }
  const receipt: PluginReceipt = {
    operationId,
    request,
    phase: 'started',
    startedAt: Date.now(),
    changed: false,
    application: 'unchanged',
    stage: 'inspect',
    error: null,
    packageResult: null,
    pendingBuilds: [],
  }
  return trackPluginOperation(state, operationId, request, 'inspect', abort, bound.signal, async (): Promise<PluginInspection> => {
    if (state.closed) throw new Error('Plugin manager is closed')
    await bound.guard()
    bound.signal.throwIfAborted()
    const inspection = await inspectPluginSource(state, source, { signal: bound.signal, guard: bound.guard, approveBuilds: async (): Promise<boolean> => false }, receipt)
    await bound.guard()
    bound.signal.throwIfAborted()
    return inspection
  })
}

const operatePluginOperation = (state: PluginManagerState, operationId: string, action: PluginAction, authority: PluginOperationAuthority): Promise<PluginReceipt> => {
  if (state.closed) return Promise.reject(new Error('Plugin manager is closed'))
  const active = state.running.get(operationId)
  if (active)
    return active.kind === 'operate' && canonicalJson(active.request) === canonicalJson(action)
      ? (active.work as Promise<PluginReceipt>)
      : Promise.reject(new Error('Operation id is already bound to another request'))
  const abort = new AbortController()
  const bound = { ...authority, signal: AbortSignal.any([authority.signal, abort.signal]) }
  return trackPluginOperation(state, operationId, structuredClone(action), 'operate', abort, bound.signal, () => performPluginOperation(state, operationId, action, bound))
}

const cancelPluginOperation = async (state: PluginManagerState, id: string): Promise<void> => {
  const operation = state.running.get(id)
  operation?.abort.abort()
  await operation?.work.catch((): void => {})
}

const closePluginManager = async (state: PluginManagerState): Promise<void> => {
  state.closed = true
  state.running.forEach(({ abort }) => abort.abort())
  await state.queue.drain()
  await state.store.close()
  state.listeners.clear()
}

/** Build the public plugin manager facade over initialized runtime state. */
export const createPluginManagerFacade = (state: PluginManagerState): PluginManager => {
  const view = (): PluginManagerView => ({ ...state.store.read(), active: state.host.catalog(), protectedIds: protectedPluginIds, restartRequired: [...state.restart] })
  return {
    view,
    inspectSource: (operationId, source, authority) => inspectPluginSourceOperation(state, operationId, source, authority),
    subscribe: state.listeners.subscribe,
    operate: (operationId, action, authority) => operatePluginOperation(state, operationId, action, authority),
    cancel: (id) => cancelPluginOperation(state, id),
    close: () => closePluginManager(state),
  }
}
