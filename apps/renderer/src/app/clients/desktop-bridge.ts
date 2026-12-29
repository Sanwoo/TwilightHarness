/**
 * Module: renderer/app/clients/desktop-bridge
 * Responsibility: preload bridge access, availability error and lazy typed proxy factory.
 * Boundary: the only renderer module allowed to read window.harness directly.
 */
import { isTestHarnessMarker, type DesktopBridge } from '@workspace/shared/shell'
import { reportStorageRecoveryError } from '../storage-recovery-state.ts'

const wrappedBridges = new WeakMap<DesktopBridge, DesktopBridge>()

/** Observe every bridge rejection centrally without proxying the frozen preload target (which would violate Proxy invariants). */
const wrapBridge = (bridge: DesktopBridge): DesktopBridge => {
  const cached = wrappedBridges.get(bridge)
  if (cached) return cached
  const cachedValues = new Map<PropertyKey, unknown>()
  const read = (property: PropertyKey): unknown => {
    if (cachedValues.has(property)) return cachedValues.get(property)
    const value: unknown = Reflect.get(bridge, property)
    if (typeof value !== 'function') {
      cachedValues.set(property, value)
      return value
    }
    const wrapped = (...args: unknown[]): unknown => {
      const result: unknown = Reflect.apply(value, bridge, args)
      if (!(result instanceof Promise)) return result
      return result.catch((error: unknown): never => {
        reportStorageRecoveryError(error)
        throw error
      })
    }
    cachedValues.set(property, wrapped)
    return wrapped
  }
  const wrapped = new Proxy({} as DesktopBridge, {
    get: (_target, property): unknown => read(property),
  })
  wrappedBridges.set(bridge, wrapped)
  return wrapped
}

/** Read the single preload-owned desktop bridge; components access it through domain clients. */
export const getDesktopBridge = (): DesktopBridge | undefined => {
  const bridge = window.harness
  return bridge ? wrapBridge(bridge) : undefined
}

/** Require a mounted desktop bridge for command paths; throw a domain-facing message in browser previews. */
export const requireDesktopBridge = (): DesktopBridge => {
  const bridge = getDesktopBridge()
  if (!bridge) throw new Error('桌面桥不可用，请在本机应用中重试。')
  return bridge
}

/** Product builds never expose the marker; only the separately assembled test harness sets it. */
export const isTestHarness = (): boolean => isTestHarnessMarker(getDesktopBridge()?.testHarness?.marker)

/** Build a lazy, domain-narrowed bridge facade; tests/browser previews can install or remove the bridge after import. */
export const createDesktopClient = <Client extends object>(): Client =>
  new Proxy({} as Client, {
    get: (_target, property) => Reflect.get(requireDesktopBridge(), property),
  })
