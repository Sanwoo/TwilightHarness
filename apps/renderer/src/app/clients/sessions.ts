/**
 * Module: renderer/app/clients/sessions
 * Responsibility: typed sessions desktop client for conversations, tasks, execution, speech and worktrees.
 * Boundary: narrow DesktopBridge facade; no direct window access.
 */
import type { RuntimeResourcesBridge, SpeechBridge } from '@workspace/shared/capabilities'
import type { ResourceBridge, WorkbenchBridge } from '@workspace/shared/resources'
import type { ChatBridge, SessionBridge, WorktreeBridge } from '@workspace/shared/sessions'
import type { DesktopBridge, LocalBridge } from '@workspace/shared/shell'
import type { OperationApprovalBridge, TaskBridge, TeamBridge } from '@workspace/shared/tasks'
import { createDesktopClient } from './desktop-bridge.ts'

/** Typed session/workbench desktop client for conversations, tasks, execution and session navigation. */
export type SessionsClient = Pick<
  DesktopBridge,
  | keyof ChatBridge
  | keyof LocalBridge
  | keyof OperationApprovalBridge
  | keyof ResourceBridge
  | keyof RuntimeResourcesBridge
  | keyof SessionBridge
  | keyof SpeechBridge
  | keyof TaskBridge
  | keyof TeamBridge
  | keyof WorkbenchBridge
  | keyof WorktreeBridge
  | 'testHarness'
>

/** Typed proxy over the mounted preload bridge for this domain. */
export const desktopClient = createDesktopClient<SessionsClient>()
export { getDesktopBridge } from './desktop-bridge.ts'
