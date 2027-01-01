import type { BlobRef, JsonValue } from '@workspace/shared/common'
import type { ModelRoute, ProcessPolicy, ToolResult } from '@workspace/shared/capabilities'
import type { OperationApprovalScope } from '@workspace/shared/tasks'
import type { WorkspaceReadResult, WorkspaceTarget } from '@workspace/shared/resources'
import type { ChatImageType } from '../attachments/chat-image.ts'
import { createSearchOutputCache } from './workspace-search-output.ts'
import { createWorkspaceBinding } from './workspace-tool-binding.ts'
import {
  authorizeSearchOutputSource,
  authorizeWorkspaceFile,
  checkIssuedWorkspaceTarget,
  imageWorkspaceToolTarget,
  readWorkspaceToolTarget,
  relatedWorkspaceTarget,
  resolveProjectRoot,
  resolveWorkspaceToolTarget,
  workspaceCwd,
  workspaceProcessPolicy,
} from './workspace-tool-targets.ts'
import type { WorkspaceCall, WorkspaceHost, WorkspaceSearchTask, WorkspaceToolContext } from './workspace-tool-context.ts'

export interface WorkspaceToolExecution {
  mutationTarget: () => WorkspaceTarget | undefined
  authorize: (...call: WorkspaceCall) => Promise<void>
  approval: () => OperationApprovalScope
  beforeExecute: () => Promise<void>
  execute: () => Promise<JsonValue>
  afterExecute: (result: ToolResult) => Promise<void>
  artifacts: () => BlobRef[]
}
export interface WorkspaceFiles {
  releaseSession: (sessionId: string) => void
  clearObservations: () => void
  cancelSearches: (projectId?: string) => Promise<void>
  cwd: (projectId: string, taskId: string, sessionId?: string) => string | undefined
  projectRoot: (projectId: string) => string | undefined
  file: (projectId: string, taskId: string, sessionId: string, path: string) => WorkspaceTarget
  bind: (input: {
    projectId: string
    taskId: string
    sessionId: string
    signal: AbortSignal
    authorized: () => boolean
    model: () => ModelRoute | undefined
    nested?: boolean
  }) => WorkspaceToolExecution
  read: (projectId: string, target: WorkspaceTarget, offset: number, signal?: AbortSignal) => Promise<WorkspaceReadResult>
  image: (projectId: string, target: WorkspaceTarget) => { data: string; mediaType: ChatImageType }
  check: (projectId: string, target: WorkspaceTarget) => void
  related: (projectId: string, source: WorkspaceTarget, relativePath: string) => WorkspaceTarget
  authorizePath: (projectId: string, taskId: string, sessionId: string, path: string) => WorkspaceTarget
  processPolicy: (projectId: string, taskId: string, sessionId: string, directory?: string) => { cwd: string; policy: ProcessPolicy }
}

const releaseWorkspaceSession = (context: WorkspaceToolContext, sessionId: string): void => {
  context.observations.delete(sessionId)
  for (const search of context.searches) if (search.sessionId === sessionId) search.controller.abort()
}

const cancelWorkspaceSearches = async (searches: Set<WorkspaceSearchTask>, projectId?: string): Promise<void> => {
  const active = [...searches].filter((search) => !projectId || search.projectId === projectId)
  active.forEach((search) => search.controller.abort())
  await Promise.all(active.map((search) => search.done))
}

/** Observation state is session-owned and intentionally expires on restart; historical results never grant freshness. */
export const createWorkspaceFiles = (host: WorkspaceHost): WorkspaceFiles => {
  const outputs = host.searchOutputDirectory
    ? createSearchOutputCache(host.searchOutputDirectory, (projectId, source, grantIds) => authorizeSearchOutputSource(host, projectId, source, grantIds))
    : undefined
  const context: WorkspaceToolContext = {
    host,
    observations: new Map(),
    searches: new Set(),
    outputs,
  }
  return {
    releaseSession: (sessionId) => releaseWorkspaceSession(context, sessionId),
    clearObservations: () => context.observations.clear(),
    cancelSearches: (projectId) => cancelWorkspaceSearches(context.searches, projectId),
    cwd: (projectId, taskId, sessionId) => workspaceCwd(host, projectId, taskId, sessionId),
    projectRoot: (projectId) => resolveProjectRoot(host, projectId),
    file: (projectId, taskId, sessionId, path) => authorizeWorkspaceFile(context, projectId, taskId, sessionId, path),
    authorizePath: (projectId, taskId, sessionId, path) => resolveWorkspaceToolTarget(context, projectId, path, path, host.grantIds?.(taskId, sessionId)),
    processPolicy: (projectId, taskId, sessionId, directory) => workspaceProcessPolicy(context, projectId, taskId, sessionId, directory),
    check: (projectId, target) => checkIssuedWorkspaceTarget(context, projectId, target),
    related: (projectId, source, relativePath) => relatedWorkspaceTarget(context, projectId, source, relativePath),
    read: (projectId, target, offset, signal = new AbortController().signal) => readWorkspaceToolTarget(context, projectId, target, offset, signal),
    image: (projectId, target) => imageWorkspaceToolTarget(context, projectId, target),
    bind: (input) => createWorkspaceBinding(context, input),
  }
}

export { registerWorkspaceTools } from './workspace-tool-registration.ts'
