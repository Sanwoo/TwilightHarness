/**
 * Module: renderer/app/clients/app
 * Responsibility: typed app-shell desktop client for local state, profile, quit, theme and runtime status.
 * Boundary: narrow DesktopBridge facade; no direct window access.
 */
import type { RuntimeResourcesBridge } from '@workspace/shared/capabilities'
import type { DesktopBridge, LocalBridge, ProfileBridge, QuitBridge } from '@workspace/shared/shell'
import { createDesktopClient } from './desktop-bridge.ts'

/** Typed app-shell desktop client for profile/local state, quit preparation, theme and runtime status. */
export type AppClient = Pick<DesktopBridge, keyof LocalBridge | keyof ProfileBridge | keyof QuitBridge | keyof RuntimeResourcesBridge | 'getStatus' | 'initialTheme' | 'onStatus' | 'startProbe'>

/** Typed proxy over the mounted preload bridge for this domain. */
export const desktopClient = createDesktopClient<AppClient>()
export { getDesktopBridge } from './desktop-bridge.ts'
