import {
  type CreateSessionRequest,
  type ForkSessionRequest,
  type ManageSessionRequest,
  type SessionDirectory,
  type SessionEntry,
  type SessionListRequest,
  type SessionMetadata,
  type SessionProjectSorts,
  sortSessions,
  sortSessionsByProject,
} from '@workspace/shared/sessions'
import type { LocalScopeInput } from '@workspace/shared/shell'
import type { TaskState } from '@workspace/shared/tasks'
import { canonicalJson } from '@workspace/shared/common'
import { randomUUID } from 'node:crypto'
import type {
  CapabilityResources,
  ConversationResources,
  ModelChatResources,
  PluginRuntime,
  ProfileScopeResources,
  ExecutionPolicyResources,
  ProjectResources,
  TaskApi,
  WorkspaceResources,
} from '../kernel/contracts/profile.ts'
import { hasUnknownPiEffects } from '../execution/agent/pi-recovery.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { verifyConversationHistory } from '../execution/control/conversation-execution.ts'
import { LocalOperationError } from '../kernel/errors/domain-error.ts'
import { parseForkSeed } from './history-pin.ts'
import { sessionEntryExecution } from './session-entry-state.ts'
import { buildForkSeed } from './session-fork.ts'
import { deleteSession } from './session-delete.ts'

export type SessionDirectoryResources = Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'> &
  Pick<WorkspaceResources, 'readArtifact'> &
  Pick<TaskApi, 'findTask' | 'taskSummaries'> &
  Pick<ConversationResources, 'conversations'>

export type SessionManagerResources = SessionDirectoryResources &
  Pick<ProfileScopeResources, 'scope' | 'projectSnapshot' | 'revision' | 'deviceId' | 'removeSessionPreferences' | 'snapshot'> &
  Pick<ExecutionPolicyResources, 'executionPolicy'> &
  Pick<ProjectResources, 'artifactIds'> &
  Pick<TaskApi, 'readTask' | 'readTaskVersion' | 'findTask' | 'taskSummaries' | 'removeTasks'> &
  Pick<ConversationResources, 'conversations' | 'journal' | 'sessionHeader' | 'sessionEvents'> &
  Pick<WorkspaceResources, 'readArtifact' | 'writeArtifact' | 'removeArtifact' | 'readText' | 'workspace'> &
  Pick<PluginRuntime, 'registry'> &
  Partial<Pick<ModelChatResources, 'verifyChatInput'>> &
  Pick<CapabilityResources, 'jobs' | 'schedules' | 'jobHistory' | 'workflowHistory'> &
  Partial<Pick<CapabilityResources, 'web'>>

/** Reject stale generations and deleted projects before reading directory or body data. */
export const assertSessionScope = (resources: Pick<ProfileScopeResources, 'scope' | 'projectSnapshot'>, input: LocalScopeInput, projectId?: string): void => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new LocalOperationError('会话工作区已变化，请刷新后重试。')
  if (projectId && !resources.projectSnapshot(projectId)) throw new LocalOperationError('项目不存在或不可访问，请刷新工作区后重试。')
}
/** Keep only sort overrides for projects still present in this profile. */
const accessibleProjectSorts = (resources: SessionDirectoryResources, sorts: SessionProjectSorts): SessionProjectSorts =>
  Object.fromEntries(Object.entries(sorts).filter(([projectId]) => !!resources.projectSnapshot(projectId)))
/** Generate a bounded deterministic title once; missing authority never reads a cached prompt. */
const defaultTitle = (resources: SessionDirectoryResources, task?: TaskState): string | undefined => {
  if (!task?.agent) return undefined
  try {
    const project = resources.projectSnapshot(task.projectId)
    if (
      !project ||
      task.agent.inputs?.files.some(
        (pin): boolean => !project.permissions.fileAccess || !project.files.some((file): boolean => file.readable && file.id === pin.fileId && file.hash === pin.hash && file.version === pin.version),
      )
    )
      return undefined
    return resources.readArtifact(task.projectId, task.agent.prompt).replace(/\s+/g, ' ').trim().slice(0, 48) || undefined
  } catch {
    return undefined
  }
}
/** Archive only quiescent sessions; queued work and uncertain side effects require explicit existing controls. */
export const sessionDirectory = async (resources: SessionDirectoryResources): Promise<SessionDirectory> => {
  const index = { conversations: new Map(resources.conversations.identities().map((row) => [row.id, row])), tasks: new Map(resources.taskSummaries().map((row) => [row.taskId, row])) }
  const projects = new Map<string, ReturnType<SessionDirectoryResources['projectSnapshot']>>()
  const project = (projectId: string): ReturnType<SessionDirectoryResources['projectSnapshot']> => {
    if (!projects.has(projectId)) projects.set(projectId, resources.projectSnapshot(projectId))
    return projects.get(projectId)
  }
  const catalog = resources.conversations.catalog()
  const entries = structuredClone(catalog.entries)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const views = new Map<string, ReturnType<typeof sessionEntryExecution>>()
  const local = [...index.conversations.values()].map((row) => ({ id: row.id, projectId: row.projectId, rootTaskId: row.rootTaskId }))
  for (const identity of local) {
    if (!project(identity.projectId)) continue
    let entry = byId.get(identity.id)
    if (!entry) {
      entry = {
        ...identity,
        title: defaultTitle(resources, resources.findTask(identity.rootTaskId)) ?? `会话 ${identity.rootTaskId.slice(0, 8)}`,
        titleSource: 'default',
        pinned: false,
        archived: false,
        order: entries.length,
        updatedAt: Date.now(),
        observed: '',
        seen: '',
      }
      entries.push(entry)
      byId.set(entry.id, entry)
    }
    const view = sessionEntryExecution(resources, entry, index)
    views.set(entry.id, view)
    // Only meaningful task/version/status transitions affect recency, never polling, heartbeat or a rename.
    const observed = `${view.taskId}:${view.taskVersion}:${view.status.replace('等待执行设备 · ', '')}:${view.completion}`
    if (entry.observed !== observed) {
      entry.observed = observed
      entry.updatedAt = Date.now()
    }
  }
  let current = catalog
  if (canonicalJson(entries) !== canonicalJson(catalog.entries)) current = await resources.conversations.editCatalog((saved) => ({ ...saved, entries }))
  const projectSorts = accessibleProjectSorts(resources, current.projectSorts)
  projects.clear()
  return {
    revision: current.revision,
    sort: current.sort,
    projectSorts,
    entries: sortSessionsByProject(
      current.entries
        .filter((row): boolean => !!project(row.projectId) && !row.deleting)
        .map((row): SessionEntry => ({ ...row, ...(views.get(row.id) ?? sessionEntryExecution(resources, row, index)) })),
      (projectId) => projectSorts[projectId] ?? current.sort,
    ),
  }
}
/** Archive only quiescent sessions; queued work and uncertain side effects require explicit existing controls. */
const assertArchivable = (resources: SessionManagerResources, entry: SessionMetadata): void => {
  if (resources.schedules?.list({ sessionId: entry.id }).tasks.some((task) => task.status === 'active')) throw new LocalOperationError('此会话仍有启用的日程，请先在定时日程中停止会话日程，再归档。')
  if (resources.jobs?.list().some((job) => job.source.conversationId === entry.id && (job.status === 'running' || job.status === 'stopping')))
    throw new LocalOperationError('仍有活动后台 Job。请先取消并等待进程清理后再归档。')
  const conversation = resources.conversations.findById(entry.id)
  if (conversation?.turns.some((turn): boolean => ['waiting', 'claimed', 'processing'].includes(turn.status))) throw new LocalOperationError('仍有排队或执行中的要求。请先处理队列，再归档。')
  const view = sessionEntryExecution(resources, entry)
  if (view.draft) return
  const task = resources.findTask(view.taskId)
  if (!task) throw new LocalOperationError('请在原执行设备确认任务结束后归档。')
  if (!['completed', 'cancelled'].includes(task.phase) || hasUnknownPiEffects(task)) throw new LocalOperationError('任务仍在活动或需要核验。归档不会停止任务，请先在会话中处理。')
}
/** Apply a version-bound directory action inside the same serialization boundary as conversation admission. */
export const manageSession = async (resources: SessionManagerResources, input: ManageSessionRequest): Promise<SessionDirectory> => {
  assertSessionScope(resources, input)
  if (input.action.kind === 'delete') {
    await deleteSession(resources, input, input.action.id)
    return sessionDirectory(resources)
  }
  if (input.action.kind === 'sort') assertSessionScope(resources, input, input.action.projectId)
  await resources.conversations.editCatalog((catalog) => {
    if (catalog.revision !== input.revision) throw new LocalOperationError('会话列表已更新，请刷新后重试。')
    const action = input.action
    if (action.kind === 'sort') {
      return { ...catalog, projectSorts: { ...accessibleProjectSorts(resources, catalog.projectSorts), [action.projectId]: action.value } }
    }
    const entry = catalog.entries.find((row): boolean => row.id === action.id)
    if (!entry) throw new LocalOperationError('会话不存在或已被删除，请刷新列表。')
    assertSessionScope(resources, input, entry.projectId)
    if (action.kind === 'rename') {
      const title = action.title.replace(/\s+/g, ' ').trim()
      if (!title) throw new LocalOperationError('请输入会话名称。')
      entry.title = title
      entry.titleSource = 'manual'
    } else if (action.kind === 'pin') entry.pinned = action.value
    else if (action.kind === 'archive') {
      if (action.value) assertArchivable(resources, entry)
      entry.archived = action.value
    } else if (action.kind === 'seen') {
      if (sessionEntryExecution(resources, entry).completion === action.completion) entry.seen = action.completion
    } else if (action.kind === 'move') {
      const peers = sortSessions(
        catalog.entries.filter((row): boolean => row.projectId === entry.projectId && row.archived === entry.archived && row.pinned === entry.pinned),
        'manual',
      )
      const index = peers.findIndex((row): boolean => row.id === entry.id)
      const target = index + (action.direction === 'up' ? -1 : 1)
      if (target >= 0 && target < peers.length) [peers[index], peers[target]] = [peers[target]!, peers[index]!]
      peers.forEach((row, order): void => {
        row.order = order
      })
      return { ...catalog, projectSorts: { ...accessibleProjectSorts(resources, catalog.projectSorts), [entry.projectId]: 'manual' } }
    }
    return catalog
  })
  return sessionDirectory(resources)
}
/** Freeze one durable source prefix; creating a branch never starts an actor or changes its parent. */
export const forkSession = async (resources: SessionManagerResources, input: ForkSessionRequest): Promise<SessionEntry> => {
  assertSessionScope(resources, input, input.projectId)
  const selection = {
    taskId: input.taskId,
    taskVersion: input.taskVersion,
    attempt: input.attempt,
    ...(input.atSeq !== undefined ? { atSeq: input.atSeq } : {}),
    ...(input.child ? { child: input.child } : {}),
  }
  const catalog = resources.conversations.catalog()
  const old = catalog.entries.find((row) => row.source?.requestId === input.requestId)
  if (old?.source) {
    if (old.projectId !== input.projectId || old.source.conversationId !== input.conversationId || canonicalJson(old.source.selection ?? {}) !== canonicalJson(selection))
      throw new LocalOperationError('分支请求身份已变化，请重新创建分支。')
    if (!old.source.seed) throw new LocalOperationError('分支缺少已确认的持久种子，请重新创建分支。')
    const seed = parseForkSeed(JSON.parse(resources.readArtifact(input.projectId, old.source.seed)) as unknown)
    if (seed.task.agent?.mode === 'fake' && !resources.executionPolicy.allowFakeModel) throw new LocalOperationError('演示会话仅用于开发与测试，不能作为分支来源。')
    verifyPiInputs(resources.registry, seed.task, seed.task.agent!, resources.projectSnapshot(input.projectId))
    verifyConversationHistory(resources, seed.task)
    return { ...old, ...sessionEntryExecution(resources, old) }
  }
  const { source, boundary, seed, log, workspace } = buildForkSeed(resources, input)
  const entry = await resources.conversations.create(
    {
      id: randomUUID(),
      projectId: source.projectId,
      rootTaskId: randomUUID(),
      title: `${catalog.entries.find((row): boolean => row.id === input.conversationId)?.title ?? '会话'} · 分支`.slice(0, 80),
      titleSource: 'default',
      pinned: false,
      archived: false,
      order: catalog.entries.length,
      updatedAt: Date.now(),
      observed: '',
      seen: '',
      source: {
        requestId: input.requestId,
        conversationId: input.conversationId,
        taskId: source.taskId,
        version: source.version,
        attempt: source.attempt,
        boundary,
        revision: source.revision,
        seed,
        selection,
        mode: source.agent!.mode,
      },
    },
    source.owner_device_id!,
    { events: log, inheritedEventCount: boundary + 1 },
    workspace,
    resources.conversations.goalAt(source.conversation?.id ?? input.conversationId, boundary),
  )
  return { ...entry, ...sessionEntryExecution(resources, entry) }
}

/** Revalidate a proposed blank against durable admission and workspace identity before reusing it. */
export const createSession = async (resources: SessionManagerResources, input: CreateSessionRequest): Promise<SessionEntry> => {
  assertSessionScope(resources, input, input.projectId)
  const directory = await sessionDirectory(resources)
  const candidate = input.sessionId ? directory.entries.find((entry) => entry.id === input.sessionId) : undefined
  const identity = input.sessionId ? resources.conversations.identities().find((row) => row.id === input.sessionId) : undefined
  const rootTaskId = randomUUID()
  const cwd = resources.workspace.cwd(input.projectId, rootTaskId)
  if (identity) {
    const conversation = resources.conversations.findById(identity.id)!
    if (identity.projectId !== input.projectId || conversation.ownerDeviceId !== resources.deviceId || resources.sessionHeader(identity.id).origin === 'subagent')
      throw new LocalOperationError('会话不属于当前工作区或执行设备，请刷新工作区后重试。')
    if (candidate?.blank && !candidate.archived && conversation.cwd === cwd && !conversation.turns.length && !resources.findTask(identity.rootTaskId)) return candidate
  }
  const entry = await resources.conversations.create(
    {
      id: randomUUID(),
      projectId: input.projectId,
      rootTaskId,
      title: '新会话',
      titleSource: 'default',
      pinned: false,
      archived: false,
      order: directory.entries.length,
      updatedAt: Date.now(),
      observed: '',
      seen: '',
    },
    resources.deviceId,
    undefined,
    { ...(cwd ? { cwd } : {}) },
  )
  return { ...entry, ...sessionEntryExecution(resources, entry) }
}

/** Page lightweight directory metadata; history bodies remain unopened. */
export const listSessions = async (resources: SessionManagerResources, input: SessionListRequest): Promise<SessionDirectory> => {
  assertSessionScope(resources, input)
  return sessionDirectory(resources)
}
