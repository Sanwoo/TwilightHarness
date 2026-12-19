/**
 * Module: resources/resource-targets
 * Responsibility: resolve presented-file and issued workspace targets with per-operation authority checks.
 * Boundary: resolver declarations never grant file authority; every resolution rechecks session membership.
 */
import type { Resource, ResourceScope, WorkspaceTarget } from '@workspace/shared/resources'
import { resolveSubagent } from '../execution/agent/subagent-access.ts'
import { readConversationTask } from '../sessions/history-pin.ts'
import { ToolExecutionError } from '../execution/tools/tool-registry.ts'
import { findPresentedFile } from './presented-files.ts'
import { resourceTaskIds } from './resource-tasks.ts'
import type { ResourceResources } from './resource-types.ts'
import { workspaceFacts, type WorkspaceFactsResult } from './resource-workspace-facts.ts'
import { inspectWorkspaceFile, probeWorkspaceFile, workspaceVersion } from './workspace/workspace-fs.ts'

/** Declarations grant no file authority. Resolve the exact owner and recheck its workspace grants on every operation. */
const presentedFileTarget = (resources: ResourceResources, input: ResourceScope, resource: Resource): WorkspaceTarget => {
  if (resource.kind !== 'presented-file' || !resources.workspace) throw new Error('Presented file required')
  for (const taskId of resourceTaskIds(resources, input)) {
    const task = readConversationTask(resources, { ...input, taskId }).task
    const file = resource.sessionId === input.conversationId ? findPresentedFile(task.agent?.presented ?? [], resource) : undefined
    if (file) {
      if (task.authorization?.fileAccess === false) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Session file authority is unavailable')
      return resources.workspace.file(input.projectId, taskId, resource.sessionId, file.path)
    }
    for (const child of task.children) {
      if (!child.work) continue
      const attempts = [...child.work.attempts, { attempt: child.attempt, agent: child.work.agent }]
      const attempt = attempts.find((attempt) => findPresentedFile(attempt.agent.presented ?? [], resource))
      if (!attempt) continue
      if (child.work.subagent?.authorization.fileAccess === false) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Child Session file authority is unavailable')
      const { actor } = resolveSubagent(resources, { ...input, taskId, taskVersion: task.version, child: { id: child.id, attempt: attempt.attempt } })
      const source = findPresentedFile(actor.agent?.presented ?? [], resource)!
      return resources.workspace.file(input.projectId, taskId, resource.sessionId, source.path)
    }
  }
  throw new Error('File was not presented by this Session')
}

/** Resolve only an identity already issued in this Session, retaining its original full path. */
export const resourceFileTarget = (resources: ResourceResources, input: ResourceScope, resource: Resource, facts?: WorkspaceFactsResult): WorkspaceTarget => {
  if (resource.kind === 'presented-file') return presentedFileTarget(resources, input, resource)
  resourceTaskIds(resources, input)
  if (resource.kind !== 'workspace-file' || !resources.workspace) throw new Error('Path resource required')
  const issued = (facts ?? workspaceFacts(resources, input)).targets.get(resource.id)
  if (!issued) throw new Error('Workspace target was not issued to this Session')
  if (issued.target.grantId === 'search-output') {
    const task = readConversationTask(resources, input).task
    if (task.authorization?.fileAccess === false) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Session file authority is unavailable')
    const current = resources.workspace.file(input.projectId, input.taskId, input.conversationId, issued.target.path)
    if (current.id !== issued.target.id) throw new ToolExecutionError('FS_ACCESS_DENIED', 'Search output identity changed')
  }
  resources.workspace.check(input.projectId, issued.target)
  return issued.target
}

/** Resolve an already-issued regular file and the immutable version shown in trusted confirmation. */
export const resourceOpenTarget = (resources: ResourceResources, input: ResourceScope, resource: Resource): { path: string; version: string } => {
  const target = resourceFileTarget(resources, input, resource)
  inspectWorkspaceFile({ ...target, displayPath: target.path })
  const stat = probeWorkspaceFile(target.path)
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) throw new ToolExecutionError('FS_NOT_REGULAR_FILE', 'Source must be a regular file, not a directory or final symbolic link')
  return { path: target.path, version: workspaceVersion(stat) }
}
