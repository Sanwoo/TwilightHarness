/**
 * Module: resources/workspace/workspace-tool-context
 * Responsibility: shared host port and per-instance session state for workspace file tools.
 * Boundary: holds injected host callbacks and ephemeral observation/search state; no filesystem authorization policy.
 */
import type { BlobRef } from '@workspace/shared/common'
import type { ImageAttachmentRef } from '@workspace/shared/capabilities'
import type { PermissionPreset } from '@workspace/shared/tasks'
import type { WorkspaceTarget, WorkspaceToolName } from '@workspace/shared/resources'
import { workspaceToolSchemas } from '@workspace/shared/resources'
import type { ChatImageType } from '../attachments/chat-image.ts'
import type { ProjectState } from '../../storage/profile-storage-schema.ts'
import type { createSearchOutputCache } from './workspace-search-output.ts'

/** One validated workspace tool invocation captured by the call binding. */
export type WorkspaceCall = { [Name in WorkspaceToolName]: [name: Name, args: import('typebox').Static<(typeof workspaceToolSchemas)[Name]>] }[WorkspaceToolName]

/** Host services injected into a workspace file service instance. */
export interface WorkspaceHost {
  searchOutputDirectory?: string
  project: (id: string) => ProjectState
  cwd: (taskId: string, sessionId?: string) => string | undefined
  setCwd: (taskId: string, cwd: string, sessionId?: string) => Promise<void>
  grantIds?: (taskId: string, sessionId: string) => readonly string[] | undefined
  preset: (taskId: string, sessionId: string) => PermissionPreset
  networkAllowlist?: (projectId: string, taskId: string, sessionId: string) => readonly string[]
  readDenyPaths?: () => readonly string[]
  readableRoots?: () => readonly { pluginId: string; root: string }[]
  artifact: (projectId: string, bytes: Buffer) => BlobRef
  saveImage: (projectId: string, target: WorkspaceTarget, bytes: Buffer, mediaType: ChatImageType) => Promise<ImageAttachmentRef>
  attachment: (projectId: string, path: string) => { ref: ImageAttachmentRef; data: Buffer } | undefined
}

/** Active search recorded so session release and host cancellation can abort and await it. */
export interface WorkspaceSearchTask {
  projectId: string
  sessionId: string
  controller: AbortController
  done: Promise<void>
}

/** Mutable per-instance observation and search state shared by workspace tool operations. */
export interface WorkspaceToolContext {
  host: WorkspaceHost
  observations: Map<string, Map<string, string | null>>
  searches: Set<WorkspaceSearchTask>
  outputs: ReturnType<typeof createSearchOutputCache> | undefined
}
