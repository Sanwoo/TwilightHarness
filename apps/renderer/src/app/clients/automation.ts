/**
 * Module: renderer/app/clients/automation
 * Responsibility: typed automation desktop client for schedules, jobs and workflows.
 * Boundary: narrow DesktopBridge facade; no direct window access.
 */
import type { JobBridge, RuntimeResourcesBridge, WorkflowBridge } from '@workspace/shared/capabilities'
import type { ScheduleBridge } from '@workspace/shared/schedules'
import type { DesktopBridge, LocalBridge } from '@workspace/shared/shell'
import { createDesktopClient } from './desktop-bridge.ts'

/** Typed automation-domain desktop client for schedules, jobs and workflows. */
export type AutomationClient = Pick<DesktopBridge, keyof JobBridge | keyof LocalBridge | keyof RuntimeResourcesBridge | keyof ScheduleBridge | keyof WorkflowBridge>

/** Typed proxy over the mounted preload bridge for this domain. */
export const desktopClient = createDesktopClient<AutomationClient>()
