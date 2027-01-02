/**
 * Module: sessions/session-delete
 * Responsibility: guard, tombstone and cascade a permanent conversation deletion across journal, tasks, preferences and artifacts.
 * Boundary: runs inside the serialized main profile queue; no Renderer or IPC authority lives here.
 */
import type { SessionMetadata } from '@workspace/shared/sessions'
import type { BlobRef } from '@workspace/shared/common'
import { hasUnknownPiEffects } from '../execution/agent/pi-recovery.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import type { SessionManagerResources } from './session-manager.ts'

type DeleteArtifact = NonNullable<SessionMetadata['deleteArtifacts']>[number]
type RemovedSession = Awaited<ReturnType<SessionManagerResources['journal']['removeSessions']>>['removed'][number]
type SessionRef = Pick<SessionMetadata, 'id' | 'projectId' | 'rootTaskId'>

const terminalTaskPhase = (phase: string): boolean => phase === 'completed' || phase === 'cancelled'

const isBlobRef = (value: unknown): value is BlobRef => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length === 3 && 'id' in value && 'bytes' in value && 'hash' in value && typeof value.id === 'string' && typeof value.bytes === 'number' && typeof value.hash === 'string'
}

const assertScope = (resources: Pick<SessionManagerResources, 'scope'>, input: { scopeId: string; generation: string }): void => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new LocalOperationError('会话工作区已变化，请刷新后重试。')
}

const taskIdsForEntry = (
  resources: SessionManagerResources,
  entry: SessionRef,
  extraTaskIds: readonly string[] = [],
): { conversation: ReturnType<SessionManagerResources['conversations']['findById']>; taskIds: string[] } => {
  const conversation = resources.conversations.findById(entry.id)
  const ids = new Set<string>([entry.rootTaskId, ...extraTaskIds])
  if (conversation) {
    ids.add(conversation.rootTaskId)
    for (const turn of conversation.turns) if (turn.taskId) ids.add(turn.taskId)
  }
  for (const row of resources.journal.entries('task:')) {
    const folder = row.session.split('/').at(-1)
    if (!folder || decodeURIComponent(folder) !== entry.id) continue
    const metadata = row.metadata as { taskId?: string }
    if (metadata.taskId) ids.add(metadata.taskId)
  }
  return { conversation, taskIds: [...ids] }
}

const journalSessionId = (location: string): string | undefined => {
  const folder = location.split('/').at(-1)
  return folder ? decodeURIComponent(folder) : undefined
}

const addSessionId = (ids: Set<string>, location: string): void => {
  const id = journalSessionId(location)
  if (id) ids.add(id)
}

const draftMatches = (row: { key: string }, entry: SessionRef): boolean => row.key === `draft:${entry.projectId}:${entry.id}`
const inputMatches = (metadata: unknown, entry: SessionRef, taskIds: readonly string[]): boolean => {
  const saved = (metadata as { input?: { conversationId?: string; taskId?: string } }).input
  return saved?.conversationId === entry.id || (saved?.taskId !== undefined && taskIds.includes(saved.taskId))
}
const intentMatches = (metadata: unknown, taskIds: readonly string[]): boolean => {
  const command = (metadata as { command?: { task_id?: string } }).command
  return command?.task_id !== undefined && taskIds.includes(command.task_id)
}
const jobMatches = (metadata: unknown, entry: SessionRef): boolean => {
  const job = metadata as { job?: { source?: { conversationId?: string } } }
  return job.job?.source?.conversationId === entry.id
}
const workflowMatches = (metadata: unknown, entry: SessionRef): boolean => {
  const workflow = metadata as { source?: { conversationId?: string } }
  return workflow.source?.conversationId === entry.id
}
const taskMatches = (metadata: unknown, taskIds: readonly string[]): boolean => {
  const taskId = (metadata as { taskId?: string }).taskId
  return taskId !== undefined && taskIds.includes(taskId)
}

const auxSessionIds = (resources: SessionManagerResources, entry: SessionRef, taskIds: readonly string[]): string[] => {
  const ids = new Set<string>()
  for (const row of resources.journal.entries('draft:')) if (draftMatches(row, entry)) addSessionId(ids, row.session)
  for (const row of resources.journal.entries('input:')) if (inputMatches(row.metadata, entry, taskIds)) addSessionId(ids, row.session)
  for (const row of resources.journal.entries('intent:')) if (intentMatches(row.metadata, taskIds)) addSessionId(ids, row.session)
  for (const row of resources.journal.entries('job:')) if (jobMatches(row.metadata, entry)) addSessionId(ids, row.session)
  for (const row of resources.journal.entries('workflow:')) if (workflowMatches(row.metadata, entry)) addSessionId(ids, row.session)
  for (const row of resources.journal.entries('task:')) if (taskMatches(row.metadata, taskIds)) addSessionId(ids, row.session)
  const independent = new Set([...resources.conversations.catalog().entries.map((row): string => row.id), ...resources.conversations.identities().map((row): string => row.id)])
  independent.delete(entry.id)
  for (const id of independent) ids.delete(id)
  ids.delete(entry.id)
  return [...ids]
}

const rootSessionIds = (resources: SessionManagerResources, entry: SessionRef, taskIds: readonly string[]): string[] => [entry.id, ...auxSessionIds(resources, entry, taskIds)]

const assertDeletable = (
  resources: SessionManagerResources,
  entry: SessionRef,
  conversation: ReturnType<SessionManagerResources['conversations']['findById']>,
  taskIds: readonly string[],
  sessionIds: readonly string[],
  options: { ignoreActiveSchedules?: boolean } = {},
): void => {
  if (!options.ignoreActiveSchedules && resources.schedules?.list({ sessionId: entry.id }).tasks.some((task) => task.status === 'active'))
    throw new LocalOperationError('此会话仍有启用的日程，请先在定时日程中停止，再删除会话。')
  if (conversation?.pendingWorktree && !conversation.worktree) throw new LocalOperationError('此会话的 Worktree 尚未就绪，请先处理后再删除。')
  if (conversation?.turns.some((turn): boolean => ['waiting', 'claimed', 'processing'].includes(turn.status))) throw new LocalOperationError('仍有排队或执行中的要求。请先处理队列，再删除会话。')
  const deleted = new Set(sessionIds)
  const active = resources.jobs
    ?.list()
    .find(
      (job): boolean =>
        (job.status === 'running' || job.status === 'stopping') &&
        (job.owner === entry.id || deleted.has(job.owner) || job.source.conversationId === entry.id || (job.source.childId !== undefined && deleted.has(job.source.childId))),
    )
  if (active) throw new LocalOperationError('仍有活动后台 Job。请先取消并等待进程清理后再删除会话。')
  for (const id of taskIds) {
    const task = resources.findTask(id)
    if (!task) continue
    if (!terminalTaskPhase(task.phase) || hasUnknownPiEffects(task)) throw new LocalOperationError('任务仍在活动或需要核验。删除不会停止任务，请先停止并等待任务结束。')
    if (task.children.some((child): boolean => !terminalTaskPhase(child.phase))) throw new LocalOperationError('子代理任务仍在活动，请先停止后再删除会话。')
  }
}

interface ArtifactScan {
  resources: SessionManagerResources
  refs: Map<string, DeleteArtifact>
  queue: DeleteArtifact[]
  bytes: number
}

const newArtifactScan = (resources: SessionManagerResources): ArtifactScan => ({ resources, refs: new Map(), queue: [], bytes: 0 })

const scanRefs = (scan: ArtifactScan, value: unknown, projectId?: string): void => {
  if (isBlobRef(value)) {
    if (!projectId) return
    const key = `${projectId}/${value.id}`
    if (scan.refs.has(key)) return
    const item = { projectId, ref: value }
    scan.refs.set(key, item)
    scan.queue.push(item)
    return
  }
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const row of value) scanRefs(scan, row, projectId)
    return
  }
  const nestedProjectId = typeof (value as { projectId?: unknown }).projectId === 'string' ? (value as { projectId: string }).projectId : projectId
  for (const [key, row] of Object.entries(value)) if (key !== 'deleteArtifacts') scanRefs(scan, row, nestedProjectId)
}

/** Follow JSON blob dependencies so deleting a fork seed or structured input does not strand nested artifacts. */
const expandBlobRefs = (scan: ArtifactScan): void => {
  const byteLimit = 32 * 1024 * 1024
  while (scan.queue.length) {
    const item = scan.queue.shift()!
    if (scan.bytes + item.ref.bytes > byteLimit) continue
    scan.bytes += item.ref.bytes
    let text: string
    try {
      text = scan.resources.readArtifact(item.projectId, item.ref)
    } catch {
      continue
    }
    const trimmed = text.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue
    try {
      scanRefs(scan, JSON.parse(trimmed), item.projectId)
    } catch {
      /* Non-JSON artifact text carries no nested references. */
    }
  }
}

const scanJournalArtifacts = (resources: SessionManagerResources, sessionIds: readonly string[]): DeleteArtifact[] => {
  const scan = newArtifactScan(resources)
  const targets = new Set(sessionIds)
  resources.journal.visit((_key, value, sessionId, projectId): void => {
    if (targets.has(sessionId)) scanRefs(scan, value, projectId)
  })
  expandBlobRefs(scan)
  return [...scan.refs.values()]
}

const removeUnreferencedArtifacts = async (resources: SessionManagerResources, artifacts: readonly DeleteArtifact[], removed: readonly RemovedSession[]): Promise<void> => {
  const target = newArtifactScan(resources)
  for (const item of artifacts) {
    const key = `${item.projectId}/${item.ref.id}`
    if (target.refs.has(key)) continue
    target.refs.set(key, item)
    target.queue.push(item)
  }
  for (const session of removed) for (const value of session.values) scanRefs(target, value, session.projectId === '_host' ? undefined : session.projectId)
  expandBlobRefs(target)
  if (!target.refs.size) return
  const live = newArtifactScan(resources)
  for (const project of resources.snapshot().projects)
    for (const id of resources.artifactIds(project.id)) live.refs.set(`${project.id}/${id}`, { projectId: project.id, ref: { id, bytes: 0, hash: '' } })
  resources.journal.visit((_key, value, _sessionId, projectId): void => {
    scanRefs(live, value, projectId)
  })
  expandBlobRefs(live)
  for (const [key, item] of target.refs) {
    if (live.refs.has(key)) continue
    resources.removeArtifact(item.projectId, item.ref.id)
  }
}

const persistDeleteArtifacts = async (resources: SessionManagerResources, entry: SessionMetadata): Promise<SessionMetadata> => {
  if (entry.deleteArtifacts) return entry
  const { taskIds } = taskIdsForEntry(resources, entry)
  const sessionIds = resources.journal.sessionTreeIds(rootSessionIds(resources, entry, taskIds))
  const deleteArtifacts = scanJournalArtifacts(resources, sessionIds)
  if (!resources.conversations.catalog().entries.some((row): boolean => row.id === entry.id)) return { ...entry, deleteArtifacts }
  const saved = await resources.conversations.editCatalog((catalog) => {
    const row = catalog.entries.find((entryRow): boolean => entryRow.id === entry.id)
    if (!row) return catalog
    if (row.deleting !== true) throw new LocalOperationError('会话不存在或已被删除，请刷新列表。')
    return { ...catalog, entries: catalog.entries.map((entryRow) => (entryRow.id === entry.id ? { ...entryRow, deleteArtifacts } : entryRow)) }
  })
  return saved.entries.find((row): boolean => row.id === entry.id) ?? { ...entry, deleteArtifacts }
}

const finishSessionDelete = async (resources: SessionManagerResources, entry: SessionMetadata): Promise<void> => {
  const current = await persistDeleteArtifacts(resources, entry)
  const { taskIds } = taskIdsForEntry(resources, current)
  const roots = rootSessionIds(resources, current, taskIds)
  const sessionIds = resources.journal.sessionTreeIds(roots)
  await resources.conversations.closeSessionHandles(current.id, current.projectId, taskIds, sessionIds)
  await resources.removeTasks(taskIds)
  await resources.jobHistory.removeSessions(current.id, sessionIds)
  await resources.workflowHistory.removeSessions(current.id, sessionIds)
  const removed = await resources.journal.removeSessions(roots)
  await resources.schedules?.removeSession(current.id)
  await resources.removeSessionPreferences(resources.scope, current.projectId, current.id)
  await removeUnreferencedArtifacts(resources, current.deleteArtifacts ?? [], removed.removed)
  if (resources.conversations.catalog().entries.some((row): boolean => row.id === current.id)) {
    await resources.conversations.editCatalog((catalog) => ({ ...catalog, entries: catalog.entries.filter((row): boolean => row.id !== current.id) }))
  }
  for (const id of new Set([current.id, ...sessionIds])) resources.web?.search.forgetSession?.(id)
}

/** Validate an explicit session delete, persist hidden tombstone and artifact candidates, then finish irreversible cleanup. */
export const deleteSession = async (resources: SessionManagerResources, input: { scopeId: string; generation: string; revision: number }, id: string): Promise<void> => {
  assertScope(resources, input)
  const catalog = resources.conversations.catalog()
  if (catalog.revision !== input.revision) throw new LocalOperationError('会话列表已更新，请刷新后重试。')
  const entry = catalog.entries.find((row): boolean => row.id === id)
  if (!entry) throw new LocalOperationError('会话不存在或已被删除，请刷新列表。')
  if (!resources.projectSnapshot(entry.projectId)) throw new LocalOperationError('项目不存在或不可访问，请刷新工作区后重试。')
  if (entry.deleting) {
    await finishSessionDelete(resources, entry)
    return
  }
  const { conversation, taskIds } = taskIdsForEntry(resources, entry)
  const roots = rootSessionIds(resources, entry, taskIds)
  const sessionIds = resources.journal.sessionTreeIds(roots)
  assertDeletable(resources, entry, conversation, taskIds, sessionIds)
  const deleteArtifacts = scanJournalArtifacts(resources, sessionIds)
  await resources.conversations.editCatalog((saved) => {
    if (saved.revision !== input.revision) throw new LocalOperationError('会话列表已更新，请刷新后重试。')
    if (!saved.entries.some((row): boolean => row.id === entry.id && !row.deleting)) throw new LocalOperationError('会话不存在或已被删除，请刷新列表。')
    return { ...saved, entries: saved.entries.map((row) => (row.id === entry.id ? { ...row, deleting: true as const, deleteArtifacts } : row)) }
  })
  await finishSessionDelete(resources, { ...entry, deleting: true, deleteArtifacts })
}

/** Project-wide precheck: all non-tombstone sessions must be quiescent before any project data is removed. */
export const assertProjectSessionsDeletable = (resources: SessionManagerResources, projectId: string): void => {
  const catalogEntries = resources.conversations.catalog().entries.filter((row): boolean => row.projectId === projectId)
  const seen = new Set(catalogEntries.map((row): string => row.id))
  for (const entry of catalogEntries) {
    if (entry.deleting) continue
    const { conversation, taskIds } = taskIdsForEntry(resources, entry)
    const sessionIds = resources.journal.sessionTreeIds(rootSessionIds(resources, entry, taskIds))
    assertDeletable(resources, entry, conversation, taskIds, sessionIds, { ignoreActiveSchedules: true })
  }
  for (const identity of resources.conversations.identities().filter((row): boolean => row.projectId === projectId && !seen.has(row.id))) {
    if (identity.pending) throw new LocalOperationError('仍有排队或执行中的要求。请先处理队列，再删除会话。')
    const ref: SessionRef = { id: identity.id, projectId: identity.projectId, rootTaskId: identity.rootTaskId }
    const { conversation, taskIds } = taskIdsForEntry(resources, ref, identity.taskIds)
    const sessionIds = resources.journal.sessionTreeIds(rootSessionIds(resources, ref, taskIds))
    assertDeletable(resources, ref, conversation, taskIds, sessionIds, { ignoreActiveSchedules: true })
  }
}

/** Remove every project-owned session, completing tombstones and cleaning orphan identities idempotently. */
export const deleteProjectSessions = async (resources: SessionManagerResources, projectId: string): Promise<void> => {
  for (;;) {
    const catalog = resources.conversations.catalog()
    const entry = catalog.entries.find((row): boolean => row.projectId === projectId)
    if (!entry) break
    await deleteSession(resources, { ...resources.scope, revision: catalog.revision }, entry.id)
  }
  if (resources.conversations.catalog().entries.some((row): boolean => row.projectId === projectId)) throw new LocalOperationError('项目会话清理失败，请重试。')
  const catalogIds = new Set(resources.conversations.catalog().entries.map((row): string => row.id))
  const identities = resources.conversations.identities().filter((row): boolean => row.projectId === projectId && !catalogIds.has(row.id))
  for (const identity of identities) {
    const entry: SessionMetadata = {
      id: identity.id,
      projectId,
      rootTaskId: identity.rootTaskId,
      title: '已删除会话',
      titleSource: 'default',
      pinned: false,
      archived: false,
      order: 0,
      updatedAt: 0,
      observed: '',
      seen: '',
    }
    await finishSessionDelete(resources, entry)
  }
  const catalog = resources.conversations.catalog()
  if (catalog.projectSorts && Object.hasOwn(catalog.projectSorts, projectId)) {
    await resources.conversations.editCatalog((saved) => {
      const { projectSorts: existingSorts, ...withoutSorts } = saved
      const nextSorts = Object.fromEntries(Object.entries(existingSorts ?? {}).filter(([key]): boolean => key !== projectId))
      return {
        ...withoutSorts,
        ...(Object.keys(nextSorts).length ? { projectSorts: nextSorts } : {}),
      }
    })
  }
}

/** Complete deletes interrupted after tombstone commit; safe because every underlying delete is idempotent. */
export const reconcileSessionDeletions = async (resources: SessionManagerResources): Promise<void> => {
  const pending = resources.conversations.catalog().entries.filter((row): boolean => row.deleting === true)
  for (const entry of pending) await finishSessionDelete(resources, entry)
}
