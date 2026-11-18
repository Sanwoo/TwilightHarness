import type { CreateSessionRequest, ForkSessionRequest, LocalScopeInput, ManageSessionRequest, SessionDirectory, SessionEntry, SessionListRequest, SessionMetadata, TaskState } from '@workspace/shared'
import { canonicalJson, parseDto } from '@workspace/shared/common'
import { sortSessions } from '@workspace/shared/sessions'
import { randomUUID } from 'node:crypto'
import type { ProfileResources } from '../app/profile-resources.ts'
import { hasUnknownPiEffects } from '../execution/agent/pi-recovery.ts'
import { verifyPiInputs } from '../execution/agent/pi-verifier.ts'
import { verifyConversationHistory } from '../execution/control/conversation-execution.ts'
import type { ConversationIdentity } from './conversation-store.ts'
import { ForkSeedSchema } from './history-pin.ts'
import { buildForkSeed } from './session-fork.ts'

export type SessionDirectoryResources = Pick<ProfileResources, 'scope' | 'projectSnapshot' | 'readArtifact' | 'findTask' | 'taskSummaries' | 'conversations'>

/** Reject stale generations and deleted projects before reading directory or body data. */
export const assertSessionScope = (resources: Pick<ProfileResources, 'scope' | 'projectSnapshot'>, input: LocalScopeInput, projectId?: string): void => {
  if (input.scopeId !== resources.scope.scopeId || input.generation !== resources.scope.generation) throw new Error('会话 Profile已改变，请刷新。')
  if (projectId && !resources.projectSnapshot(projectId)) throw new Error('项目不可访问。')
}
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
/** Describe durable local execution separately from remote liveness; never infer completion from visibility. */
const execution = (
  resources: SessionDirectoryResources,
  metadata: SessionMetadata,
  index?: { conversations: Map<string, ConversationIdentity>; tasks: Map<string, ReturnType<ProfileResources['taskSummaries']>[number]> },
): Pick<SessionEntry, 'taskId' | 'taskVersion' | 'status' | 'local' | 'draft' | 'blank' | 'completion' | 'unread' | 'needsAttention'> => {
  const conversation = index ? index.conversations.get(metadata.id) : resources.conversations.identities().find((row) => row.id === metadata.id)
  const taskId = conversation?.latestTaskId ?? metadata.rootTaskId
  const task = index ? index.tasks.get(taskId) : resources.taskSummaries().find((row) => row.taskId === taskId)
  const phase = task?.phase
  const draft = !!conversation && !task
  const blank = draft && !metadata.source && !resources.conversations.findById(metadata.id)?.turns.length
  const version = task?.version ?? 0
  const completion = phase === 'completed' ? `${taskId}:${version}:${task?.attempt ?? 0}` : ''
  const labels: Record<string, string> = { ready: '准备就绪', running: '执行中', waiting: '等待用户', paused: '已暂停', completed: '已完成', cancelled: '已停止', requires_review: '需要核验' }
  const failure = task?.failure
  let status = draft ? (metadata.source ? '分支待发送' : '新会话') : failure ? '失败 · 需要核验' : (labels[phase ?? ''] ?? '状态不可用')
  if (task?.agentStatus === 'waiting_human') status = '等待用户处理'
  else if (task?.agentStatus === 'waiting_children') status = '等待子任务'
  else if (phase === 'completed' && conversation?.lastFailed) status = '后续要求失败 · 待处理'
  const needsAttention = task?.agentStatus === 'waiting_human' || task?.agentStatus === 'waiting_children' || (!draft && !failure && (phase === 'running' || phase === 'waiting'))
  return { needsAttention, taskId, taskVersion: version, status, local: !!task || draft, draft, blank, completion, unread: !!completion && completion !== metadata.seen }
}
/** Reconcile all known sessions, including unopened tasks, without ever modifying a manual title. */
export const sessionDirectory = async (resources: SessionDirectoryResources): Promise<SessionDirectory> => {
  const index = { conversations: new Map(resources.conversations.identities().map((row) => [row.id, row])), tasks: new Map(resources.taskSummaries().map((row) => [row.taskId, row])) }
  const catalog = resources.conversations.catalog()
  const entries = structuredClone(catalog.entries)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const local = [...index.conversations.values()].map((row) => ({ id: row.id, projectId: row.projectId, rootTaskId: row.rootTaskId }))
  for (const identity of local) {
    if (!resources.projectSnapshot(identity.projectId)) continue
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
    const view = execution(resources, entry, index)
    // Only meaningful task/version/status transitions affect recency, never polling, heartbeat or a rename.
    const observed = `${view.taskId}:${view.taskVersion}:${view.status.replace('等待执行设备 · ', '')}:${view.completion}`
    if (entry.observed !== observed) {
      entry.observed = observed
      entry.updatedAt = Date.now()
    }
  }
  let current = catalog
  if (canonicalJson(entries) !== canonicalJson(catalog.entries)) current = await resources.conversations.editCatalog((saved) => ({ ...saved, entries }))
  return {
    revision: current.revision,
    sort: current.sort,
    entries: sortSessions(
      current.entries.filter((row): boolean => !!resources.projectSnapshot(row.projectId)).map((row): SessionEntry => ({ ...row, ...execution(resources, row, index) })),
      current.sort,
    ),
  }
}
/** Archive only quiescent sessions; queued work and uncertain side effects require explicit existing controls. */
const assertArchivable = (resources: ProfileResources, entry: SessionMetadata): void => {
  if (resources.schedules?.list({ sessionId: entry.id }).tasks.some((task) => task.status === 'active')) throw new Error('此会话仍有启用的日程，请先在定时日程中停止会话日程，再归档。')
  if (resources.jobs?.list().some((job) => job.source.conversationId === entry.id && (job.status === 'running' || job.status === 'stopping')))
    throw new Error('仍有活动后台 Job。请先取消并等待进程清理后再归档。')
  const conversation = resources.conversations.findById(entry.id)
  if (conversation?.turns.some((turn): boolean => ['waiting', 'claimed', 'processing'].includes(turn.status))) throw new Error('仍有排队或执行中的要求。请先处理队列，再归档。')
  const view = execution(resources, entry)
  if (view.draft) return
  const task = resources.findTask(view.taskId)
  if (!task) throw new Error('请在原执行设备确认任务结束后归档。')
  if (!['completed', 'cancelled'].includes(task.phase) || hasUnknownPiEffects(task)) throw new Error('任务仍在活动或需要核验。归档不会停止任务，请先在会话中处理。')
}
/** Apply a version-bound directory action inside the same serialization boundary as conversation admission. */
export const manageSession = async (resources: ProfileResources, input: ManageSessionRequest): Promise<SessionDirectory> => {
  assertSessionScope(resources, input)
  await resources.conversations.editCatalog((catalog) => {
    if (catalog.revision !== input.revision) throw new Error('会话列表已更新，请重试。')
    const action = input.action
    if (action.kind === 'sort') {
      catalog.sort = action.value
      return catalog
    }
    const entry = catalog.entries.find((row): boolean => row.id === action.id)
    if (!entry) throw new Error('会话不存在。')
    assertSessionScope(resources, input, entry.projectId)
    if (action.kind === 'rename') {
      const title = action.title.replace(/\s+/g, ' ').trim()
      if (!title) throw new Error('请输入会话名称。')
      entry.title = title
      entry.titleSource = 'manual'
    } else if (action.kind === 'pin') entry.pinned = action.value
    else if (action.kind === 'archive') {
      if (action.value) assertArchivable(resources, entry)
      entry.archived = action.value
    } else if (action.kind === 'seen') {
      if (execution(resources, entry).completion === action.completion) entry.seen = action.completion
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
      catalog.sort = 'manual'
    }
    return catalog
  })
  return sessionDirectory(resources)
}
/** Freeze one durable source prefix; creating a branch never starts an actor or changes its parent. */
export const forkSession = async (resources: ProfileResources, input: ForkSessionRequest): Promise<SessionEntry> => {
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
      throw new Error('Fork request identity changed')
    if (!old.source.seed) throw new Error('Fork seed unavailable')
    const seed = parseDto(ForkSeedSchema, JSON.parse(resources.readArtifact(input.projectId, old.source.seed)) as unknown)
    verifyPiInputs(resources.registry, seed.task, seed.task.agent!, resources.projectSnapshot(input.projectId))
    verifyConversationHistory(resources, seed.task)
    return { ...old, ...execution(resources, old) }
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
  return { ...entry, ...execution(resources, entry) }
}

/** Revalidate a proposed blank against durable admission and workspace identity before reusing it. */
export const createSession = async (resources: ProfileResources, input: CreateSessionRequest): Promise<SessionEntry> => {
  assertSessionScope(resources, input, input.projectId)
  const directory = await sessionDirectory(resources)
  const candidate = input.sessionId ? directory.entries.find((entry) => entry.id === input.sessionId) : undefined
  const identity = input.sessionId ? resources.conversations.identities().find((row) => row.id === input.sessionId) : undefined
  const rootTaskId = randomUUID()
  const cwd = resources.workspace.cwd(input.projectId, rootTaskId)
  if (identity) {
    const conversation = resources.conversations.findById(identity.id)!
    if (identity.projectId !== input.projectId || conversation.ownerDeviceId !== resources.deviceId || resources.sessionHeader(identity.id).origin === 'subagent')
      throw new Error('会话不属于当前工作区或执行设备。')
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
  return { ...entry, ...execution(resources, entry) }
}

/** Page lightweight directory metadata; history bodies remain unopened. */
export const listSessions = async (resources: ProfileResources, input: SessionListRequest): Promise<SessionDirectory> => {
  assertSessionScope(resources, input)
  return sessionDirectory(resources)
}
