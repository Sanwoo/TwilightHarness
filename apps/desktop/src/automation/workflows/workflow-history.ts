import { type WorkflowDirectory, type WorkflowEvent, type WorkflowRecord, WorkflowRecordSchema } from '@workspace/shared/capabilities'
import { parseDto } from '@workspace/shared/common'
import type { SessionJournal } from '../../sessions/session-journal.ts'
import type { DurableStore } from '../../storage/durable-store.ts'

export interface WorkflowHistory {
  summary: (projectId: string, conversationId: string) => { count: number; active: number }
  record: (info: Omit<WorkflowRecord, 'revision' | 'event'>, event: WorkflowEvent) => Promise<void>
  list: (projectId: string, conversationId: string) => WorkflowDirectory
  removeSessions: (conversationId: string, sessionIds: readonly string[]) => Promise<void>
  close: () => Promise<void>
  drain: () => Promise<void>
  recover: () => Promise<void>
}
interface WorkflowHistoryContext {
  journal: SessionJournal
  guard: () => void
  changed: (record: WorkflowRecord) => void
  stores: Map<string, DurableStore<WorkflowRecord>>
  owners: Map<string, { owner: string; conversationId: string }>
  live: Set<string>
}

const historySummary = (context: WorkflowHistoryContext, projectId: string, conversationId: string): { count: number; active: number } => {
  context.guard()
  const records = context.journal
    .entries('workflow:')
    .map((entry) => parseDto(WorkflowRecordSchema, entry.metadata))
    .filter((row) => row.source.projectId === projectId && row.source.conversationId === conversationId)
  return { count: records.length, active: records.filter((row) => context.live.has(row.runId)).length }
}

const recordWorkflowEvent = async (context: WorkflowHistoryContext, info: Omit<WorkflowRecord, 'revision' | 'event'>, event: WorkflowEvent): Promise<void> => {
  let store = context.stores.get(info.runId)
  if (!store) {
    store = context.journal.open({
      session: info.owner,
      key: `workflow:${info.runId}`,
      projectId: info.source.projectId,
      ...(info.source.childId ? { parentSession: info.source.conversationId } : {}),
      initial: { revision: 0, ...info, event },
      validate: (value) => parseDto(WorkflowRecordSchema, value),
      metadata: (value) => value,
    })
    context.stores.set(info.runId, store)
    context.owners.set(info.runId, { owner: info.owner, conversationId: info.source.conversationId })
  }
  const saved = await store.commit(store.revision(), context.guard, (previous) => ({ revision: previous.revision + 1, ...info, event }))
  if (event.type === 'workflow/end') context.live.delete(info.runId)
  else context.live.add(info.runId)
  context.changed(saved)
}

const workflowSessionEvents = (journal: SessionJournal, session: string): Map<string, WorkflowEvent[]> => {
  const grouped = new Map<string, WorkflowEvent[]>()
  for (const event of journal.events(session)) {
    const values = event.operations.flatMap((operation) => (operation.type === 'domain/event' && operation.data.namespace === 'harness.workflow' ? [operation.data] : []))
    if (!values.length) continue
    const prior = grouped.get(event.key)
    if (prior) prior.push(...values)
    else grouped.set(event.key, values)
  }
  return grouped
}

const listWorkflowHistory = (context: WorkflowHistoryContext, projectId: string, conversationId: string): WorkflowDirectory => {
  context.guard()
  const records = context.journal
    .entries('workflow:')
    .map((entry) => ({ entry, record: parseDto(WorkflowRecordSchema, entry.metadata) }))
    .filter(({ record }) => record.source.projectId === projectId && record.source.conversationId === conversationId)
    .slice(-100)
    .reverse()

  const events = new Map<string, Map<string, WorkflowEvent[]>>()
  for (const { entry } of records) {
    if (events.has(entry.session)) continue
    events.set(entry.session, workflowSessionEvents(context.journal, entry.session))
  }
  return records.map(({ entry, record }) => ({ record, events: events.get(entry.session)!.get(entry.key) ?? [] }))
}

const closeWorkflowHistory = async (context: WorkflowHistoryContext): Promise<void> => {
  context.live.clear()
  await Promise.all([...context.stores.values()].map((store) => store.close()))
}

const removeWorkflowSessions = async (context: WorkflowHistoryContext, conversationId: string, sessionIds: readonly string[]): Promise<void> => {
  const deleted = new Set(sessionIds)
  for (const [runId, meta] of context.owners) {
    if (meta.conversationId !== conversationId && !deleted.has(meta.owner)) continue
    const store = context.stores.get(runId)
    if (store) await store.close()
    context.stores.delete(runId)
    context.owners.delete(runId)
    context.live.delete(runId)
  }
}

const drainWorkflowHistory = async (context: WorkflowHistoryContext): Promise<void> => {
  await Promise.all([...context.stores.values()].map((store) => store.drain()))
}

const recoverWorkflowHistory = async (context: WorkflowHistoryContext): Promise<void> => {
  context.live.clear()
  await Promise.all([...context.stores.values()].map((store) => store.recover()))
}

/** Ordinary Session journal facts only: opening history never recreates a process or a Promise. */
export const openWorkflowHistory = (journal: SessionJournal, guard: () => void, changed: (record: WorkflowRecord) => void = () => {}): WorkflowHistory => {
  const context: WorkflowHistoryContext = { journal, guard, changed, stores: new Map(), owners: new Map(), live: new Set() }
  return {
    summary: (projectId, conversationId) => historySummary(context, projectId, conversationId),
    record: (info, event) => recordWorkflowEvent(context, info, event),
    list: (projectId, conversationId) => listWorkflowHistory(context, projectId, conversationId),
    removeSessions: (conversationId, sessionIds) => removeWorkflowSessions(context, conversationId, sessionIds),
    close: () => closeWorkflowHistory(context),
    drain: () => drainWorkflowHistory(context),
    recover: () => recoverWorkflowHistory(context),
  }
}
