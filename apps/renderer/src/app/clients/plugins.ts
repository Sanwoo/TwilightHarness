/**
 * Module: renderer/app/clients/plugins
 * Responsibility: typed plugin desktop client for plugin lifecycle, slots and runtime status.
 * Boundary: narrow DesktopBridge facade; no direct window access.
 */
import type { PluginBridge, RuntimeResourcesBridge } from '@workspace/shared/capabilities'
import type { DesktopBridge } from '@workspace/shared/shell'
import { createDesktopClient } from './desktop-bridge.ts'

/** Typed plugin-domain desktop client; plugin panels use this facade instead of window.harness. */
export type PluginClient = Pick<DesktopBridge, keyof PluginBridge | keyof RuntimeResourcesBridge>

/** Typed proxy over the mounted preload bridge for this domain. */
export const desktopClient = createDesktopClient<PluginClient>()
export { getDesktopBridge } from './desktop-bridge.ts'
