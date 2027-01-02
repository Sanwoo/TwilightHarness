/**
 * Module: renderer/app/clients/settings
 * Responsibility: typed settings desktop client for models, MCP, web, skills, native, speech and local preferences.
 * Boundary: narrow DesktopBridge facade; no direct window access.
 */
import type { ForgeBridge, McpBridge, ModelBridge, NativeBridge, ProcessBridge, RuntimeResourcesBridge, SkillBridge, SpeechBridge, WebBridge } from '@workspace/shared/capabilities'
import type { DesktopBridge, LocalBridge, ProfileBridge } from '@workspace/shared/shell'
import { createDesktopClient } from './desktop-bridge.ts'

/** Typed settings-domain desktop client; components use this facade instead of window.harness. */
export type SettingsClient = Pick<
  DesktopBridge,
  | keyof ForgeBridge
  | keyof LocalBridge
  | keyof McpBridge
  | keyof ModelBridge
  | keyof NativeBridge
  | keyof ProcessBridge
  | keyof ProfileBridge
  | keyof RuntimeResourcesBridge
  | keyof SkillBridge
  | keyof SpeechBridge
  | keyof WebBridge
  | 'getStatus'
  | 'initialTheme'
  | 'onStatus'
>

/** Typed proxy over the mounted preload bridge for this domain. */
export const desktopClient = createDesktopClient<SettingsClient>()
export { getDesktopBridge } from './desktop-bridge.ts'
