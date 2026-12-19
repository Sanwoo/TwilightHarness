/**
 * Module: renderer/app/clients/resources
 * Responsibility: typed resource desktop client for previews, browser/native/forge panels and attachments.
 * Boundary: narrow DesktopBridge facade; no direct window access.
 */
import type { BrowserBridge, ForgeBridge, NativeBridge, PluginBridge, ProcessBridge, RuntimeResourcesBridge } from '@workspace/shared/capabilities'
import type { ResourceBridge, WorkbenchBridge } from '@workspace/shared/resources'
import type { DesktopBridge, LocalBridge } from '@workspace/shared/shell'
import { createDesktopClient } from './desktop-bridge.ts'

/** Typed workspace-resource desktop client for file previews, browser/native/forge panels and attachments. */
export type ResourcesClient = Pick<
  DesktopBridge,
  | keyof BrowserBridge
  | keyof ForgeBridge
  | keyof LocalBridge
  | keyof NativeBridge
  | keyof PluginBridge
  | keyof ProcessBridge
  | keyof ResourceBridge
  | keyof RuntimeResourcesBridge
  | keyof WorkbenchBridge
>

/** Typed proxy over the mounted preload bridge for this domain. */
export const desktopClient = createDesktopClient<ResourcesClient>()
export { getDesktopBridge } from './desktop-bridge.ts'
