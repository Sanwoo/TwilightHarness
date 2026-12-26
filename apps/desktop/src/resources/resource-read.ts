/**
 * Module: resources/resource-read
 * Responsibility: reauthorize and read resource content for turn changes, previews, plugins, receipts and files.
 * Boundary: file text is paged and pinned resources never accept renderer paths or execute content.
 */
import type { Resource, ResourceContent, ResourceReadRequest, ResourceScope, WorkspaceChangesSummary } from '@workspace/shared/resources'
import type { TaskState } from '@workspace/shared/tasks'
import { basename } from 'node:path'
import { readConversationTask } from '../sessions/history-pin.ts'
import type { ResourceResources } from './resource-types.ts'
import { resourceFileTarget } from './resource-targets.ts'
import { readFilePreview, type FilePreviewServices } from './preview/file-preview.ts'
import { resourceTaskIds } from './resource-tasks.ts'
import { workspaceChangesExpired } from './workspace/workspace-changes.ts'
import { workspaceFacts } from './resource-workspace-facts.ts'

/** Recheck current authority both when a turn resource is read and when its result is published. */
export const authorizeTurnChanges = (
  resources: ResourceResources,
  input: ResourceScope,
  resource: Extract<Resource, { kind: 'turn-changes' }>,
): WorkspaceChangesSummary | Extract<ResourceContent, { kind: 'turn-changes-unavailable' }> | undefined => {
  let issued: TaskState | undefined
  for (const taskId of resourceTaskIds(resources, input)) {
    if (!resources.findTask(taskId)) continue
    const task = readConversationTask(resources, { ...input, taskId }).task
    if (task.agent?.workspaceChanges?.sessionId === resource.sessionId && task.agent.workspaceChanges.turnId === resource.id) {
      issued = task
      break
    }
  }
  if (!issued) throw new Error('本轮文件变化资源不属于当前会话')
  if (issued.authorization?.fileAccess === false || !resources.projectSnapshot(input.projectId)?.permissions.fileAccess)
    return { kind: 'turn-changes-unavailable', reason: '本轮未启用文件访问，或文件访问许可已撤销。' }
  const summary = resources.workspaceChanges?.summary(resource.sessionId, resource.id)
  return resource.file === undefined || resource.file < (summary?.files.length ?? 0) ? summary : undefined
}

const readTurnChanges = async (resources: ResourceResources, input: ResourceReadRequest, resource: Extract<Resource, { kind: 'turn-changes' }>, signal: AbortSignal): Promise<ResourceContent> => {
  const summary = authorizeTurnChanges(resources, input, resource)
  if (!summary) return { kind: 'turn-changes-unavailable', reason: workspaceChangesExpired }
  if ('kind' in summary) return summary
  if (resource.file === undefined) return { kind: 'turn-changes', summary }
  const comparison = await resources.workspaceChanges?.diff(resource.sessionId, resource.id, resource.file, signal)
  if (!comparison) return { kind: 'turn-changes-unavailable', reason: workspaceChangesExpired }
  return { kind: 'turn-diff', comparison }
}

const readPreviewResource = (
  resources: ResourceResources,
  input: ResourceReadRequest,
  resource: Extract<Resource, { kind: 'presented-file' | 'workspace-file' }>,
  signal: AbortSignal,
  previews: FilePreviewServices,
): Promise<ResourceContent> => {
  // File tools can issue an extensionless PNG/JPEG identity through read_image.
  const facts = resource.kind === 'workspace-file' ? workspaceFacts(resources, input) : undefined
  const knownImage = !!facts?.targets.get(resource.id)?.image
  return readFilePreview(resources.workspace!, input.projectId, resourceFileTarget(resources, input, resource, facts), input, signal, previews, knownImage)
}

const readPluginResource = (resources: ResourceResources, resource: Extract<Resource, { kind: 'plugin' }>): ResourceContent => {
  if (resource.pluginId !== 'general') throw new Error('Plugin resource unavailable')
  return { kind: 'plugin', pluginId: resource.pluginId, id: resource.id, value: resources.builtin.readResource(resource.id) }
}

const readFileChangeResource = (resources: ResourceResources, input: ResourceReadRequest, resource: Extract<Resource, { kind: 'file-change' }>): ResourceContent => {
  if (!resources.workspace) throw new Error('Workspace service unavailable')
  const facts = workspaceFacts(resources, input)
  const change = facts.changes.find((row) => row.taskId === resource.taskId && row.taskVersion === resource.taskVersion && row.id === resource.id)
  if (!change) throw new Error('File change receipt unavailable')
  resources.workspace.check(input.projectId, change.value.target)
  const before = change.value.before && change.value.beforeText ? resources.readArtifact(input.projectId, change.value.before) : null
  const after = resources.readArtifact(input.projectId, change.value.after)
  const preview = (text: string): string => text.slice(0, /[\uD800-\uDBFF]/u.test(text[15999] ?? '') ? 15999 : 16000)
  return {
    kind: 'file-change',
    name: basename(change.value.target.path).slice(0, 160),
    path: change.value.target.path,
    operation: change.value.operation,
    beforeVersion: change.value.beforeVersion,
    version: change.value.version,
    before: before === null ? null : preview(before),
    beforeText: change.value.beforeText,
    after: preview(after),
    truncated: (before?.length ?? 0) > 16000 || after.length > 16000,
  }
}

const readFileResource = (resources: ResourceResources, input: ResourceReadRequest, resource: Extract<Resource, { kind: 'file' }>): ResourceContent => {
  const project = resources.projectSnapshot(input.projectId)!
  const file = project.files.find((file): boolean => file.id === resource.id && file.version === resource.version && file.readable)
  if (!file || !project.permissions.fileAccess) throw new Error('File authorization unavailable')
  if (file.mediaType) {
    if (!resources.readChatImage) throw new Error('Image resource unavailable')
    const { data, mediaType } = resources.readChatImage(input.projectId, file.id)
    return { kind: 'image', name: file.name, data, mediaType }
  }
  const text = resources.readText(input.projectId, resource.id)
  const offset = input.offset ?? 0
  if (offset > text.length || (offset > 0 && /[\uDC00-\uDFFF]/.test(text[offset] ?? ''))) throw new Error('Invalid file page')
  let end = Math.min(text.length, offset + 16000)
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
  return { kind: 'file', name: file.name, text: text.slice(offset, end), offset, total: text.length, next: end < text.length ? end : null }
}

const assertSupportedResourceKind = (resource: Resource): void => {
  if (resource.kind === 'native') throw new Error('Use the Native resource API')
  if (resource.kind === 'browser') throw new Error('Use the Browser resource API')
  if (resource.kind === 'forge') throw new Error('Use the Forge resource API')
  if (resource.kind === 'subagent') throw new Error('Use authorized subagent history API')
}

/** Reauthorize each pinned resource; file text is paged and never accepts a path or executes content. */
export const readResource = async (resources: ResourceResources, input: ResourceReadRequest, signal: AbortSignal, previews: FilePreviewServices): Promise<ResourceContent> => {
  signal.throwIfAborted()
  const newDraftFile =
    input.taskId === 'new' &&
    input.resource.kind === 'file' &&
    (input.conversationId === 'new' || !!resources.conversations.identities().some((row): boolean => row.id === input.conversationId && row.projectId === input.projectId))
  if (newDraftFile && (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || !resources.projectSnapshot(input.projectId)))
    throw new Error('Resource scope expired')
  if (!newDraftFile) resourceTaskIds(resources, input)
  const resource = input.resource
  if (resource.kind === 'turn-changes') return readTurnChanges(resources, input, resource, signal)
  if (resource.kind === 'presented-file' || resource.kind === 'workspace-file') return readPreviewResource(resources, input, resource, signal, previews)
  assertSupportedResourceKind(resource)
  if (resource.kind === 'plugin') return readPluginResource(resources, resource)
  if (resource.kind === 'file-change') return readFileChangeResource(resources, input, resource)
  if (resource.kind === 'file') return readFileResource(resources, input, resource)
  throw new Error('Unknown resource kind')
}
