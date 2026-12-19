/**
 * Module: sessions/session-entry-state
 * Responsibility: derive session directory status and attention facts from task metadata.
 * Boundary: pure projection over session resources; no storage mutation or scheduling.
 */
import type { SessionEntry, SessionMetadata } from '@workspace/shared/sessions'
import type { TaskApi } from '../kernel/contracts/profile.ts'
import type { ConversationIdentity } from './conversation-store.ts'
import type { SessionDirectoryResources } from './session-manager.ts'

type SessionTaskSummary = ReturnType<TaskApi['taskSummaries']>[number]
type SessionExecutionIndex = { conversations: Map<string, ConversationIdentity>; tasks: Map<string, SessionTaskSummary> }
type SessionExecutionIdentity = {
  conversation: ConversationIdentity | undefined
  task: SessionTaskSummary | undefined
  taskId: string
  phase: SessionTaskSummary['phase'] | undefined
  draft: boolean
  blank: boolean
  version: number
  completion: string
}
type SessionExecutionView = Pick<SessionEntry, 'taskId' | 'taskVersion' | 'status' | 'local' | 'draft' | 'blank' | 'completion' | 'unread' | 'needsAttention'>

const executionLabels: Record<string, string> = {
  ready: '准备就绪',
  running: '执行中',
  waiting: '等待用户',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已停止',
  requires_review: '需要核验',
}

const resolveExecutionIdentity = (resources: SessionDirectoryResources, metadata: SessionMetadata, index?: SessionExecutionIndex): SessionExecutionIdentity => {
  const conversation = index ? index.conversations.get(metadata.id) : resources.conversations.identities().find((row) => row.id === metadata.id)
  const taskId = conversation?.latestTaskId ?? metadata.rootTaskId
  const task = index ? index.tasks.get(taskId) : resources.taskSummaries().find((row) => row.taskId === taskId)
  const phase = task?.phase
  const draft = !!conversation && !task
  const blank = draft && !metadata.source && !resources.conversations.findById(metadata.id)?.turns.length
  const version = task?.version ?? 0
  const completion = phase === 'completed' ? `${taskId}:${version}:${task?.attempt ?? 0}` : ''
  return { conversation, task, taskId, phase, draft, blank, version, completion }
}

const resolveExecutionStatus = (
  phase: SessionTaskSummary['phase'] | undefined,
  draft: boolean,
  metadata: SessionMetadata,
  task: SessionTaskSummary | undefined,
  conversation: ConversationIdentity | undefined,
): string => {
  const failure = task?.failure
  let status = draft ? (metadata.source ? '分支待发送' : '新会话') : failure ? '失败 · 需要核验' : (executionLabels[phase ?? ''] ?? '状态不可用')
  if (task?.agentStatus === 'waiting_human') status = '等待用户处理'
  else if (task?.agentStatus === 'waiting_children') status = '等待子任务'
  else if (phase === 'completed' && conversation?.lastFailed) status = '后续要求失败 · 待处理'
  return status
}

const resolveExecutionNeedsAttention = (phase: SessionTaskSummary['phase'] | undefined, draft: boolean, task: SessionTaskSummary | undefined): boolean =>
  task?.agentStatus === 'waiting_human' || task?.agentStatus === 'waiting_children' || (!draft && !task?.failure && (phase === 'running' || phase === 'waiting'))

/** Describe durable local execution separately from remote liveness; never infer completion from visibility. */
export const sessionEntryExecution = (resources: SessionDirectoryResources, metadata: SessionMetadata, index?: SessionExecutionIndex): SessionExecutionView => {
  const identity = resolveExecutionIdentity(resources, metadata, index)
  const status = resolveExecutionStatus(identity.phase, identity.draft, metadata, identity.task, identity.conversation)
  return {
    needsAttention: resolveExecutionNeedsAttention(identity.phase, identity.draft, identity.task),
    taskId: identity.taskId,
    taskVersion: identity.version,
    status,
    local: !!identity.task || identity.draft,
    draft: identity.draft,
    blank: identity.blank,
    completion: identity.completion,
    unread: !!identity.completion && identity.completion !== metadata.seen,
  }
}
