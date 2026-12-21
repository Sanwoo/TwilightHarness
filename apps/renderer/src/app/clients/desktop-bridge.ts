/**
 * Module: renderer/app/clients/desktop-bridge
 * Responsibility: preload bridge access, availability error and lazy typed proxy factory.
 * Boundary: the only renderer module allowed to read window.harness directly.
 */
import { isTestHarnessMarker, type DesktopBridge } from '@workspace/shared/shell'

/** Read the single preload-owned desktop bridge; components access it through domain clients. */
export const getDesktopBridge = (): DesktopBridge | undefined => window.harness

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
