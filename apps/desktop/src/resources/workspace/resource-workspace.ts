import {
  normalizeResourceLayout,
  resourceTabLimit,
  BrowserObservationSchema,
  resourceKey,
  WorkspaceReadResultSchema,
  WorkspaceMutationResultSchema,
  WorkspaceImageResultSchema,
  WorkspaceSearchResultSchema,
  type TaskState,
  type WorkspaceTarget,
  type WorkspaceMutationResult,
  type WorkspaceChangesSummary,
  type ResourceScope,
  type ResourceList,
  type ResourceContent,
  type ResourceReadRequest,
  type ResourceLayout,
  type Resource,
  type PresentedFilesInput,
} from '@workspace/shared'
import type { Static } from 'typebox'
import { Value } from 'typebox/value'
import { basename } from 'node:path'
import { LRUCache } from 'lru-cache'
import { PiReplySchema } from '../../execution/runtime/runtime-protocol.ts'
import type { ProfileResources } from '../../app/profile-services.ts'
import { readConversationTask } from '../../sessions/history-pin.ts'
import { resolveSubagent } from '../../execution/agent/subagent-access.ts'
import { presentedRows, findPresentedFile } from '../presented-files.ts'
import { readFilePreview, type FilePreviewServices } from '../preview/file-preview.ts'
import { ToolExecutionError } from '../../tools/tool-registry.ts'
import { workspaceChangesExpired } from './workspace-changes.ts'

export type ResourceResources = Pick<ProfileResources, 'scope' | 'projectSnapshot' | 'findTask' | 'readTask' | 'readTaskVersion' | 'readText' | 'readArtifact' | 'writeArtifact'> & {
  readChatImage?: ProfileResources['readChatImage']
  workspace?: ProfileResources['workspace']
  workspaceChanges?: ProfileResources['workspaceChanges']
  pluginHost: ProfileResources['pluginHost']
  conversations: ProfileResources['conversations']
}

type ToolFact = {
  id: string
  actorId?: string
  value:
    | Static<typeof WorkspaceMutationResultSchema>
    | Static<typeof WorkspaceReadResultSchema>
    | Static<typeof WorkspaceImageResultSchema>
    | Static<typeof WorkspaceSearchResultSchema>
    | Pick<Static<typeof BrowserObservationSchema>, 'screenshot' | 'downloads'>
}
type ToolFactResources = Pick<ResourceResources, 'scope' | 'readArtifact'>
const toolFacts = new WeakMap<ToolFactResources, { scope: string; entries: LRUCache<string, { value: ToolFact['value'] | null }> }>()
export const clearResourceFacts = (resources: ToolFactResources): void => {
  toolFacts.delete(resources)
}
/** Cache only issued metadata from committed results, never live grants or resolved filesystem targets. */
export const resourceToolFacts = (resources: ToolFactResources, task: Pick<TaskState, 'projectId' | 'tools'>): ToolFact[] => {
  const scope = `${resources.scope.scopeId}:${resources.scope.generation}`
  let cache = toolFacts.get(resources)
  if (!cache || cache.scope !== scope) {
    cache = { scope, entries: new LRUCache({ max: 1024 }) }
    toolFacts.set(resources, cache)
  }
  const facts: ToolFact[] = []
  for (const tool of task.tools) {
    if (!tool.result || tool.isError) continue
    const key = `${task.projectId}/${tool.result.id}/${tool.result.hash}/${tool.result.bytes}`
    let cached = cache.entries.get(key)
    if (!cached) {
      const reply: unknown = JSON.parse(resources.readArtifact(task.projectId, tool.result))
      const value = Value.Check(PiReplySchema, reply) && !reply.isError ? reply.result?.value : undefined
      let metadata: ToolFact['value'] | null = null
      if (Value.Check(BrowserObservationSchema, value)) metadata = { screenshot: value.screenshot, downloads: value.downloads }
      else if (Value.Check(WorkspaceReadResultSchema, value)) metadata = { ...value, lines: [] }
      else if (Value.Check(WorkspaceSearchResultSchema, value)) metadata = { ...value, matches: value.matches.map((row) => ({ ...row, text: '' })) }
      else if (Value.Check(WorkspaceMutationResultSchema, value) || Value.Check(WorkspaceImageResultSchema, value)) metadata = value
      cached = { value: metadata }
      cache.entries.set(key, cached)
    }
    const { value } = cached
    if (value) facts.push({ id: tool.id, actorId: tool.actorId, value })
  }
  return facts
}

/** Reconstruct only issued identities from this Session's durable tool facts, never from Renderer paths. */
const workspaceFacts = (
  resources: ResourceResources,
  input: ResourceScope,
): { targets: Map<string, { target: WorkspaceTarget; image: boolean }>; changes: { taskId: string; taskVersion: number; id: string; value: WorkspaceMutationResult }[] } => {
  const targets = new Map<string, { target: WorkspaceTarget; image: boolean }>()
  const changes: { taskId: string; taskVersion: number; id: string; value: WorkspaceMutationResult }[] = []
  for (const taskId of resourceTaskIds(resources, input)) {
    if (!resources.findTask(taskId)) continue
    const task = readConversationTask(resources, { ...input, taskId }).task
    for (const tool of resourceToolFacts(resources, task)) {
      const value = tool.value
      if ('downloads' in value && resources.workspace) {
        for (const download of value.downloads) {
          try {
            const target = resources.workspace.file(input.projectId, taskId, input.conversationId, download.path)
            targets.set(target.id, { target, image: false })
          } catch (error: unknown) {
            if (!(error instanceof ToolExecutionError) || !['FS_NOT_FOUND', 'FS_ACCESS_DENIED', 'FS_NOT_REGULAR_FILE'].includes(error.code)) throw error
          }
        }
      } else if (Value.Check(WorkspaceMutationResultSchema, value)) {
        targets.set(value.target.id, { target: value.target, image: false })
        changes.push({ taskId, taskVersion: task.version, id: tool.id, value })
      } else if (Value.Check(WorkspaceImageResultSchema, value)) targets.set(value.target.id, { target: value.target, image: true })
      else if (Value.Check(WorkspaceReadResultSchema, value)) targets.set(value.target.id, { target: value.target, image: false })
      else if (Value.Check(WorkspaceSearchResultSchema, value)) {
        for (const file of [...value.files, ...value.matches]) if (!targets.has(file.target.id)) targets.set(file.target.id, { target: file.target, image: false })
      }
    }
  }
  return { targets, changes }
}

/** Resolve the authenticated session and its actual task membership on every operation. */
export const resourceTaskIds = (resources: ResourceResources, input: ResourceScope): Set<string> => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation || !resources.projectSnapshot(input.projectId)) throw new Error('Resource scope expired')
  const addressed = readConversationTask(resources, input)
  if (addressed.inherited) return new Set([input.taskId])
  const conversation = resources.conversations.find(input.taskId)
  // A claimed turn can retain its reserved ID without ever creating a task.
  return new Set(
    conversation ? [conversation.rootTaskId, ...conversation.turns.flatMap((turn): string[] => (turn.taskId && resources.findTask(turn.taskId) ? [turn.taskId] : [])), input.taskId] : [input.taskId],
  )
}

export const listPresentedFiles = (resources: ResourceResources, input: Static<typeof PresentedFilesInput>): ResourceList => {
  const ids = resourceTaskIds(resources, input)
  if (input.child) {
    if (!input.taskVersion) throw new Error('Child task version required')
    const { actor } = resolveSubagent(resources, { ...input, taskVersion: input.taskVersion, child: input.child })
    return presentedRows(actor.agent?.presented ?? [], input.turnId)
  }
  return presentedRows(
    [...ids].flatMap((taskId) => readConversationTask(resources, { ...input, taskId }).task.agent?.presented ?? []).filter((event) => event.sessionId === input.conversationId),
    input.turnId,
  )
}

/** Declarations grant no file authority. Resolve the exact owner and recheck its B11 grants on every operation. */
export const presentedFileTarget = (resources: ResourceResources, input: ResourceScope, resource: Resource): WorkspaceTarget => {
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
export const resourceFileTarget = (resources: ResourceResources, input: ResourceScope, resource: Resource, facts?: ReturnType<typeof workspaceFacts>): WorkspaceTarget => {
  if (resource.kind === 'presented-file') return presentedFileTarget(resources, input, resource)
  resourceTaskIds(resources, input)
  if (resource.kind !== 'workspace-file' || !resources.workspace) throw new Error('Path resource required')
  const issued = (facts ?? workspaceFacts(resources, input)).targets.get(resource.id)
  if (!issued) throw new Error('Workspace target was not issued to this Session')
  resources.workspace.check(input.projectId, issued.target)
  return issued.target
}

/** List finite resource identities; listing never reads raw input or sends it to a model/cloud. */
export const listResources = (resources: ResourceResources, input: ResourceScope): ResourceList => {
  const ids = resourceTaskIds(resources, input)
  const rows: ResourceList = [
    { resource: { kind: 'native', id: 'applications' }, title: '原生应用' },
    { resource: { kind: 'forge', id: 'pr' }, title: 'GitHub PR' },
    { resource: { kind: 'browser', id: input.conversationId }, title: '浏览器' },
  ]
  const roles = { agent: '子会话', browser: '浏览器' }
  for (const taskId of ids) {
    if (!resources.findTask(taskId)) continue
    const task = readConversationTask(resources, { ...input, taskId }).task
    const changes = task.agent?.workspaceChanges
    if (changes?.sessionId === input.conversationId && changes.turnId === task.agent?.execution?.turnId)
      rows.push({ resource: { kind: 'turn-changes', sessionId: changes.sessionId, id: changes.turnId }, title: `工作区变化 · ${changes.turnId.slice(0, 8)}` })
    for (const child of task.children) {
      if (!child.work) continue
      if (child.work.browser) rows.push({ resource: { kind: 'browser', id: child.id }, title: `浏览器 · ${child.id.slice(0, 8)}` })
      for (const attempt of [...child.work.attempts.map((row): number => row.attempt), child.attempt])
        rows.push({
          resource: { kind: 'subagent', taskId, taskVersion: task.version, id: child.id, attempt },
          title: `${roles[child.work.role]} · ${child.id.slice(0, 8)} · 尝试 ${attempt}`,
        })
    }
  }
  const project = resources.projectSnapshot(input.projectId)!
  if (project.permissions.fileAccess)
    for (const file of project.files.filter((file): boolean => file.readable)) rows.push({ resource: { kind: 'file', id: file.id, version: file.version }, title: file.name })
  const facts = workspaceFacts(resources, input)
  rows.push(...listPresentedFiles(resources, input))
  for (const { target } of facts.targets.values()) rows.push({ resource: { kind: 'workspace-file', id: target.id }, title: `${basename(target.path)} · 当前文件`.slice(0, 160) })
  for (const [index, change] of facts.changes.entries())
    rows.push({
      resource: { kind: 'file-change', taskId: change.taskId, taskVersion: change.taskVersion, id: change.id },
      title: `${basename(change.value.target.path)} · 变更回执 ${index + 1}`.slice(0, 160),
    })
  for (const module of resources.pluginHost.catalog()) for (const id of module.resources) rows.push({ resource: { kind: 'plugin', pluginId: module.id, id }, title: id === 'skills' ? '内置技能' : id })
  return rows.slice(0, 1000)
}

/** Recheck current authority both when a turn resource is read and when its result is published. */
export const authorizeTurnChanges = (resources: ResourceResources, input: ResourceScope, resource: Extract<Resource, { kind: 'turn-changes' }>): WorkspaceChangesSummary | undefined => {
  const issued = [...resourceTaskIds(resources, input)].some((taskId): boolean => {
    if (!resources.findTask(taskId)) return false
    const task = readConversationTask(resources, { ...input, taskId }).task
    return task.agent?.workspaceChanges?.sessionId === resource.sessionId && task.agent.workspaceChanges.turnId === resource.id && task.authorization?.fileAccess !== false
  })
  if (!issued || !resources.projectSnapshot(input.projectId)?.permissions.fileAccess) throw new Error('本轮文件变化许可不可用')
  if (resource.sessionId !== input.conversationId) return undefined
  const summary = resources.workspaceChanges?.summary(resource.sessionId, resource.id)
  return resource.file === undefined || resource.file < (summary?.files.length ?? 0) ? summary : undefined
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
  if (resource.kind === 'turn-changes') {
    const summary = authorizeTurnChanges(resources, input, resource)
    if (!summary) return { kind: 'turn-changes-unavailable', reason: workspaceChangesExpired }
    if (resource.file === undefined) return { kind: 'turn-changes', summary }
    const comparison = await resources.workspaceChanges?.diff(resource.sessionId, resource.id, resource.file, signal)
    if (!comparison) return { kind: 'turn-changes-unavailable', reason: workspaceChangesExpired }
    return { kind: 'turn-diff', comparison }
  }
  if (resource.kind === 'presented-file' || resource.kind === 'workspace-file') {
    // B11 can issue an extensionless PNG/JPEG identity through read_image.
    const facts = resource.kind === 'workspace-file' ? workspaceFacts(resources, input) : undefined
    const knownImage = !!facts?.targets.get(resource.id)?.image
    return readFilePreview(resources.workspace!, input.projectId, resourceFileTarget(resources, input, resource, facts), input, signal, previews, knownImage)
  }
  if (resource.kind === 'native') throw new Error('Use the Native resource API')
  if (resource.kind === 'browser') throw new Error('Use the Browser resource API')
  if (resource.kind === 'forge') throw new Error('Use the Forge resource API')
  if (resource.kind === 'subagent') throw new Error('Use authorized subagent history API')
  if (resource.kind === 'plugin') return { kind: 'plugin', pluginId: resource.pluginId, id: resource.id, value: resources.pluginHost.readResource(resource.pluginId, resource.id) }
  if (resource.kind === 'file-change') {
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
  if (resource.kind === 'file') {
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
  throw new Error('Unknown resource kind')
}

/** Validate persisted identities without dropping unavailable tabs, so they can be retried or closed. */
export const checkedResourceLayout = (resources: ResourceResources, input: ResourceScope, layout: ResourceLayout): ResourceLayout => {
  const ids = resourceTaskIds(resources, input)
  for (const tab of layout.tabs) if (tab.kind === 'subagent' && !ids.has(tab.taskId)) readConversationTask(resources, { ...input, taskId: tab.taskId, taskVersion: tab.taskVersion })
  const normalized = normalizeResourceLayout(layout)
  if (new Set(normalized.tabs.map(resourceKey)).size > resourceTabLimit) throw new Error(`Too many resource tabs (maximum ${resourceTabLimit})`)
  return normalized
}
