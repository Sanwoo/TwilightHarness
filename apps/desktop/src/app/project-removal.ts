/**
 * Module: app/project-removal
 * Responsibility: precheck and idempotent cleanup for deleting one local project and all project-owned profile data.
 * Boundary: runs inside the serialized profile queue; never removes project folder files on disk or renderer state.
 */
import { relative, sep } from 'node:path'
import { jobTerminal } from '@workspace/shared/capabilities'
import type { LocalInput, LocalSnapshot } from '@workspace/shared/shell'
import { hasUnknownPiEffects } from '../execution/agent/pi-recovery.ts'
import { operationApprovals } from '../execution/approvals/operation-approvals.ts'
import { assertProjectSessionsDeletable, deleteProjectSessions } from '../sessions/session-delete.ts'
import { LocalOperationError } from '../storage/local-error.ts'
import type { ProfileResources } from './profile-resources.ts'

const terminalTaskPhase = (phase: string): boolean => phase === 'completed' || phase === 'cancelled'

const projectTaskIds = (resources: ProfileResources, projectId: string): string[] => {
  const ids = new Set<string>([
    ...resources
      .taskSummaries()
      .filter((row): boolean => row.projectId === projectId)
      .map((row): string => row.taskId),
  ])
  for (const entry of resources.journal.entries('task:')) {
    const metadata = asRecord(entry.metadata)
    if (metadata?.projectId === projectId && typeof metadata.taskId === 'string') ids.add(metadata.taskId)
  }
  return [...ids]
}

const asRecord = (value: unknown): Record<string, unknown> | undefined => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined)

/** Extract only structured project ownership fields used by persisted Journal schemas; never scan arbitrary arrays/strings. */
const projectRefs = (value: unknown): string[] => {
  const row = asRecord(value)
  if (!row) return []
  const ids: string[] = []
  const add = (candidate: unknown): void => {
    if (typeof candidate === 'string') ids.push(candidate)
  }
  add(row.projectId)
  add(asRecord(row.task)?.projectId)
  add(asRecord(row.input)?.projectId)
  add(asRecord(asRecord(row.job)?.source)?.projectId)
  add(asRecord(row.source)?.projectId)
  return ids
}

const commandTaskId = (value: unknown): string | undefined => {
  const taskId = asRecord(asRecord(value)?.command)?.task_id
  return typeof taskId === 'string' ? taskId : undefined
}

const ownsProject = (value: unknown, projectId: string, taskIds: ReadonlySet<string>): boolean => {
  if (projectRefs(value).includes(projectId)) return true
  const taskId = commandTaskId(value)
  return taskId !== undefined && taskIds.has(taskId)
}

const locationParts = (location: string): string[] => {
  const parts = location.split('/')
  return parts.map((part): string => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  })
}

const entrySessionId = (location: string): string | undefined => locationParts(location).at(-1)
const entryLocationProjectId = (location: string): string | undefined => locationParts(location)[0]

const journalFileSession = (resources: ProfileResources, path: string): { projectId: string | undefined; sessionId: string | undefined } => {
  const parts = relative(resources.journal.root, path).split(sep)
  if (parts.length < 2) return { projectId: undefined, sessionId: undefined }
  return {
    projectId: locationParts(parts[0] ?? '')[0],
    sessionId: locationParts(parts[1] ?? '')[0],
  }
}

interface JournalOwnershipScan {
  /** Sessions owned by the project (by folder, header, metadata or value). */
  owned: Set<string>
  /** Sessions owned by another project/host that still contain project ownership. */
  foreign: Set<string>
}

const scanProjectJournal = (resources: ProfileResources, projectId: string, taskIds: ReadonlySet<string>): JournalOwnershipScan => {
  const owned = new Set<string>()
  const foreign = new Set<string>()
  const classify = (sessionId: string, headerProjectId?: string | undefined): void => {
    const owner = headerProjectId ?? resources.journal.header(sessionId).projectId
    if (owner === projectId) owned.add(sessionId)
    else foreign.add(sessionId)
  }
  for (const path of resources.journal.files()) {
    const parsed = journalFileSession(resources, path)
    if (parsed.projectId === projectId && parsed.sessionId) owned.add(parsed.sessionId)
  }
  resources.journal.visit((_key, value, sessionId, headerProjectId): void => {
    if (headerProjectId === projectId) owned.add(sessionId)
    else if (ownsProject(value, projectId, taskIds)) foreign.add(sessionId)
  })
  for (const entry of resources.journal.entries('')) {
    const locationProjectId = entryLocationProjectId(entry.session)
    const sessionId = entrySessionId(entry.session)
    if (!sessionId) continue
    if (locationProjectId === projectId) {
      owned.add(sessionId)
      continue
    }
    if (entry.key.startsWith(`draft:${projectId}:`) || ownsProject(entry.metadata, projectId, taskIds)) classify(sessionId)
  }
  return { owned, foreign }
}

/** Task ids referenced inside owned Journal input/intent entries, including stale/orphan references outside catalog task ids. */
const journalEntryTaskIds = (resources: ProfileResources, owned: ReadonlySet<string>): string[] => {
  const ids = new Set<string>()
  for (const entry of resources.journal.entries('input:')) {
    const sessionId = entrySessionId(entry.session)
    if (!sessionId || !owned.has(sessionId)) continue
    const taskId = (entry.metadata as { input?: { taskId?: string } }).input?.taskId
    if (taskId) ids.add(taskId)
  }
  for (const entry of resources.journal.entries('intent:')) {
    const sessionId = entrySessionId(entry.session)
    if (!sessionId || !owned.has(sessionId)) continue
    const taskId = (entry.metadata as { command?: { task_id?: string } }).command?.task_id
    if (taskId) ids.add(taskId)
  }
  return [...ids]
}

const closeJournalSessionHandles = async (resources: ProfileResources, projectId: string, sessionId: string, sessionIds: readonly string[], taskIds: readonly string[]): Promise<void> => {
  await resources.jobHistory?.removeSessions(sessionId, sessionIds)
  await resources.workflowHistory?.removeSessions(sessionId, sessionIds)
  await resources.conversations.closeSessionHandles(sessionId, projectId, taskIds, sessionIds)
}

const foreignDescendantSessions = (resources: ProfileResources, projectId: string, owned: ReadonlySet<string>): string[] =>
  resources.journal.sessionTreeIds([...owned]).filter((sessionId) => {
    if (owned.has(sessionId)) return false
    try {
      return resources.journal.header(sessionId).projectId !== projectId
    } catch {
      return true
    }
  })

const cleanupProjectJournal = async (resources: ProfileResources, projectId: string, taskIds: ReadonlySet<string>): Promise<void> => {
  for (let attempt = 0; attempt < 4; attempt++) {
    const scan = scanProjectJournal(resources, projectId, taskIds)
    if (scan.foreign.size || foreignDescendantSessions(resources, projectId, scan.owned).length) {
      throw new LocalOperationError('项目 Journal 仍有跨项目残留数据，无法删除项目，请先核验。')
    }
    if (!scan.owned.size) return
    const ownedSessions = [...scan.owned]
    const ownedTasks = [...new Set([...taskIds, ...journalEntryTaskIds(resources, scan.owned)])]
    for (const sessionId of ownedSessions) await closeJournalSessionHandles(resources, projectId, sessionId, ownedSessions, ownedTasks)
    await resources.journal.removeSessions(ownedSessions)
  }
  const scan = scanProjectJournal(resources, projectId, taskIds)
  if (scan.owned.size || scan.foreign.size) throw new LocalOperationError('项目会话日志清理未完成，请重试。')
}

const assertProjectJournalClean = (resources: ProfileResources, projectId: string, taskIds: ReadonlySet<string>): void => {
  const scan = scanProjectJournal(resources, projectId, taskIds)
  if (scan.owned.size || scan.foreign.size) throw new LocalOperationError('项目 Journal 仍有该项目归属数据，无法删除项目，请重试。')
}

const cleanupProjectPreferences = async (resources: ProfileResources, projectId: string): Promise<void> => {
  const preferences = resources.loadPreferences(resources.scope).preferences
  const sessionIds = new Set([
    ...(preferences.reading ?? []).filter((row): boolean => row.projectId === projectId).map((row): string => row.conversationId),
    ...(preferences.resources ?? []).filter((row): boolean => row.projectId === projectId).map((row): string => row.conversationId),
  ])
  for (const conversationId of sessionIds) await resources.removeSessionPreferences(resources.scope, projectId, conversationId)
}

/** Reject any active or uncertain project-owned work before a destructive step starts. */
export const assertProjectRemovable = (resources: ProfileResources, projectId: string): void => {
  if (!resources.projectSnapshot(projectId)) throw new LocalOperationError('项目不存在或已删除。')
  const activeJob = resources.jobs?.list().find((job): boolean => job.source.projectId === projectId && !jobTerminal(job.status))
  if (activeJob) throw new LocalOperationError('项目仍有活动后台 Job，请先取消并等待进程清理后再删除项目。')
  const sessionIds = new Set([
    ...resources.conversations
      .catalog()
      .entries.filter((row): boolean => row.projectId === projectId)
      .map((row): string => row.id),
    ...resources.conversations
      .identities()
      .filter((row): boolean => row.projectId === projectId)
      .map((row): string => row.id),
  ])
  for (const sessionId of sessionIds) {
    if (resources.workflowHistory.summary(projectId, sessionId).active > 0) throw new LocalOperationError('项目仍有活动 Workflow，请先停止并等待结束后再删除项目。')
  }
  for (const summary of resources.taskSummaries().filter((row): boolean => row.projectId === projectId)) {
    const task = resources.findTask(summary.taskId)
    if (!task) continue
    if (!terminalTaskPhase(task.phase) || hasUnknownPiEffects(task)) {
      throw new LocalOperationError('项目任务仍在活动或需要核验。删除不会停止任务，请先停止并等待任务结束后再删除项目。')
    }
    if (task.children.some((child): boolean => !terminalTaskPhase(child.phase))) throw new LocalOperationError('项目子 Agent 任务仍在活动，请先停止后再删除项目。')
  }
  const taskIds = new Set(projectTaskIds(resources, projectId))
  for (const identity of resources.conversations.identities().filter((row): boolean => row.projectId === projectId)) {
    taskIds.add(identity.rootTaskId)
    taskIds.add(identity.latestTaskId)
    for (const id of identity.taskIds) taskIds.add(id)
  }
  const journalScan = scanProjectJournal(resources, projectId, taskIds)
  if (journalScan.foreign.size || foreignDescendantSessions(resources, projectId, journalScan.owned).length) throw new LocalOperationError('项目 Journal 仍有跨项目残留数据，无法删除项目，请先核验。')
  if (resources.conversations.outgoing().some((command): boolean => taskIds.has(command.task_id) || resources.findTask(command.task_id)?.projectId === projectId))
    throw new LocalOperationError('项目仍有待处理的排队输入，请先处理后再删除项目。')
  assertProjectSessionsDeletable(resources, projectId)
  const state = resources.scheduleStore.read()
  const tasks = state.tasks.filter((row): boolean => row.projectId === projectId)
  const triggers = (state.eventTriggers ?? []).filter((row): boolean => row.projectId === projectId)
  const activity = resources.schedules?.projectActivity?.(projectId)
  if (tasks.some((row): boolean => row.pendingLaunch !== undefined) || triggers.some((row): boolean => row.pendingLaunch !== undefined) || activity?.pendingLaunch === true)
    throw new LocalOperationError('项目仍有启动中的日程或事件触发器，请等待完成或恢复对账后再删除项目。')
  const deliveryActive =
    activity !== undefined
      ? activity.scheduleDeliveryActive || activity.eventDeliveryActive
      : resources.schedules?.isEventTriggerDeliveryActive !== undefined && triggers.some((row): boolean => resources.schedules!.isEventTriggerDeliveryActive!(row.id))
  if (deliveryActive) throw new LocalOperationError('项目仍有投递中的日程或事件触发器，请稍后重试。')
  if (resources.ptc?.isActive?.(projectId)) throw new LocalOperationError('项目仍有活动 PTC 执行，请等待结束后再删除项目。')
  if (resources.processes?.isActive?.(projectId)) throw new LocalOperationError('项目仍有活动进程或命令执行，请等待结束后再删除项目。')
}

const clearProjectScheduleStores = async (resources: ProfileResources, projectId: string): Promise<void> => {
  const state = resources.scheduleStore.read()
  const tasks = state.tasks.some((row): boolean => row.projectId === projectId)
  const triggers = (state.eventTriggers ?? []).some((row): boolean => row.projectId === projectId)
  if (tasks || triggers) {
    await resources.scheduleStore.commit(
      state.revision,
      (): void => resources.assertScope(resources.scope),
      (saved) => ({
        ...saved,
        revision: saved.revision + 1,
        tasks: saved.tasks.filter((row): boolean => row.projectId !== projectId),
        ...(saved.eventTriggers ? { eventTriggers: saved.eventTriggers.filter((row): boolean => row.projectId !== projectId) } : {}),
      }),
    )
  }
  const history = resources.scheduleHistoryStore.read()
  if (history.records.some((record): boolean => record.projectId === projectId)) {
    await resources.scheduleHistoryStore.commit(
      history.revision,
      (): void => resources.assertScope(resources.scope),
      (saved) => ({ revision: saved.revision + 1, records: saved.records.filter((record): boolean => record.projectId !== projectId) }),
    )
  }
}

/** Delete one project's profile-owned data in safe order, keeping the project row until the end for retryable failure. */
export const removeProjectData = async (resources: ProfileResources, input: LocalInput<'removeProject'>): Promise<LocalSnapshot> => {
  resources.assertScope(input)
  if (!resources.projectSnapshot(input.projectId)) throw new LocalOperationError('项目不存在或已删除。')
  if (resources.revision() !== input.expectedRevision) throw new LocalOperationError('项目列表已变化，请刷新后重新确认。')
  assertProjectRemovable(resources, input.projectId)
  const projectId = input.projectId
  const taskIds = new Set(projectTaskIds(resources, projectId))
  for (const identity of resources.conversations.identities().filter((row): boolean => row.projectId === projectId)) {
    taskIds.add(identity.rootTaskId)
    taskIds.add(identity.latestTaskId)
    for (const id of identity.taskIds) taskIds.add(id)
  }
  // 1. Cancel project-level external activity before touching durable project-owned data.
  await operationApprovals(resources).cancel(undefined, 'cancelled', projectId)
  await Promise.all([resources.processes?.cancel(projectId), resources.ptc?.invalidate({ projectId }), resources.workspace.cancelSearches(projectId)])
  // 2. Remove all project schedules, event triggers and schedule history; each store commits once.
  if (resources.schedules) await resources.schedules.removeProject(projectId)
  else await clearProjectScheduleStores(resources, projectId)
  // 3. Delete every session tree (including tombstones) and all project task checkpoints.
  await deleteProjectSessions(resources, projectId)
  await cleanupProjectPreferences(resources, projectId)
  if (taskIds.size) await resources.removeTasks([...taskIds])
  // 4. Remove stale project Journal sessions, including actor/intent/fork entries without metadata projectId.
  await cleanupProjectJournal(resources, projectId, taskIds)
  // 5. Remove immutable artifact/draft files for this project only; never touch the project folder on disk.
  resources.removeProjectArtifacts(projectId)
  // 6. Revalidate Journal ownership immediately before the final project-row commit; never leave backup-breaking orphans.
  assertProjectJournalClean(resources, projectId, taskIds)
  return resources.removeProject(input)
}
